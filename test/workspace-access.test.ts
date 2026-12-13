import { Database } from "bun:sqlite";
import { afterEach, expect, spyOn, test } from "bun:test";
import { lstat, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { fileURLToPath } from "node:url";
import { startApp } from "../src/server.ts";

const windows = process.platform === "win32";
const fixture = fileURLToPath(new URL("./engine-fixture.ts", import.meta.url));
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function launch(separateEngineRoot = false) {
  const base = await realpath(await mkdtemp(join(tmpdir(), "omo-workspace-")));
  cleanups.push(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "root");
  const outside = join(base, "root sibling");
  const child = join(root, "child space");
  const profile = join(base, "agent");
  await Promise.all([mkdir(child, { recursive: true }), mkdir(outside), mkdir(join(profile, "sessions"), { recursive: true })]);
  const engineRoot = separateEngineRoot ? join(base, "engine working dir") : root;
  if (separateEngineRoot) await mkdir(engineRoot);
  async function start(beforeBootstrap?: () => Promise<void>) {
    const prepared: string[] = [];
    const app = await startApp({ dataDir: join(base, "data"), workspaces: separateEngineRoot ? [engineRoot, root] : [root],
      async prepareEngine(cwd) { prepared.push(cwd); return { paths: [] }; },
      engineCommand: [process.execPath, fixture], port: 0, cliAgentDir: profile });
    cleanups.push(() => app.stop());
    const get = (route: string) => fetch(new URL(`/api/${route}`, app.url));
    await beforeBootstrap?.();
    const bootstrap = await (await get("bootstrap")).json();
    const post = (route: string, body: unknown, extra: Record<string, string> = {}) =>
      fetch(new URL(`/api/${route}`, app.url), {
        method: "POST", body: JSON.stringify(body),
        headers: { Origin: app.url.origin, "Content-Type": "application/json", "X-OmO-Token": bootstrap.token, ...extra },
      });
    return { app, bootstrap, get, post, prepared };
  }
  return { base, root, child, outside, profile, engineRoot, start, ...await start() };
}

test("browse is POST-only, token-bound, names-only and confined to the configured tree", async () => {
  const { base, bootstrap, get, post, root, child, outside } = await launch();
  expect(bootstrap.fileBrowser).toEqual({ platform: windows ? "win32" : "posix" });
  await writeFile(join(root, "private.txt"), "a fixture secret that must not appear in any response");
  expect((await get("workspaces/browse")).status).toBe(404);
  expect((await post("workspaces/browse", { path: root }, { "X-OmO-Token": "" })).status).toBe(403);
  expect((await post("workspaces/browse", { path: root, include: "content" })).status).toBe(400);
  expect((await post("workspaces/browse", { path: outside })).status).toBe(403);
  const result = await (await post("workspaces/browse", { path: root })).json();
  expect(result).toEqual({ path: root, parent: base, truncated: false, entries: [
    { name: "child space", path: child, kind: "directory" },
    { name: "private.txt", path: join(root, "private.txt"), kind: "file" },
  ], ...(process.platform === "linux" ? { uploadTarget: expect.stringMatching(/^[a-f0-9]{64}$/u) } : {}) });
  expect(await (await post("workspaces/browse", { path: child })).json()).toEqual({
    path: child, parent: root, entries: [], truncated: false,
    ...(process.platform === "linux" ? { uploadTarget: expect.stringMatching(/^[a-f0-9]{64}$/u) } : {}),
  });
});

test("listing stops at the entry budget and reports truncation", async () => {
  const { post, child } = await launch();
  for (let i = 0; i < 300; i++) await writeFile(join(child, `file-${i}`), "");
  const result = await (await post("workspaces/browse", { path: child })).json();
  expect(result.truncated).toBe(true);
  expect(result.entries).toHaveLength(256);
});

test("strict one-shot confirmation grants only on allow, refreshes history and persists across restarts", async () => {
  const { post, get, base, root, child, outside, profile, start, app } = await launch();
  const bucket = join(profile, "sessions", `--${outside.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`);
  await mkdir(bucket);
  await writeFile(join(bucket, "local.jsonl"), `${JSON.stringify({
    type: "session", version: 3, id: "grant-local", cwd: outside, timestamp: "2026-11-20T00:00:00Z",
  })}\n`);
  expect(await (await get("cli-history")).json()).toEqual({ available: true, sessions: [] });
  const first = await (await post("workspaces/prepare", { path: outside })).json();
  expect(first).toMatchObject({ status: "confirmation_required", path: outside });
  expect((await post("workspaces/browse", { path: outside })).status).toBe(403);
  expect((await post("workspaces/confirm", { confirmation: first.confirmation, allow: true, path: outside })).status).toBe(400);
  expect((await post("workspaces/confirm", { confirmation: first.confirmation, allow: "true" })).status).toBe(400);
  expect(await (await post("workspaces/confirm", { confirmation: first.confirmation, allow: false })).json()).toEqual({ status: "cancelled" });
  expect((await post("workspaces/confirm", { confirmation: first.confirmation, allow: true })).status).toBe(409);
  expect((await post("sessions", { cwd: outside })).status).toBe(403);
  expect((await post("sessions", { cwd: child })).status).toBe(403);
  const second = await (await post("workspaces/prepare", { path: outside })).json();
  const decisions = await Promise.all([true, true].map(allow =>
    post("workspaces/confirm", { confirmation: second.confirmation, allow })));
  expect(decisions.map(r => r.status).sort()).toEqual([200, 409]);
  const accepted = decisions.find(r => r.ok);
  expect(await accepted?.json()).toEqual({ path: outside, workspaces: [root, outside] });
  expect(await (await post("workspaces/prepare", { path: outside })).json()).toEqual({
    status: "authorized", path: outside, workspaces: [root, outside],
  });
  expect((await post("workspaces/browse", { path: outside })).status).toBe(200);
  const created = await post("sessions", { cwd: outside });
  expect(created.status).toBe(201);
  const { session } = await created.json();
  const { sessions } = await (await get("cli-history")).json();
  expect(sessions).toMatchObject([{ cwd: outside }]);
  await app.stop();
  const restarted = await start();
  // The approved folder persists like the opened session: after a restart
  // with only the original config root, the folder and its session return.
  expect(restarted.bootstrap.workspaces).toEqual([root, outside]);
  expect(restarted.bootstrap.sessions).toMatchObject([{ id: session.id, cwd: outside }]);
  expect((await restarted.post("workspaces/browse", { path: outside })).status).toBe(200);
  expect((await restarted.post(`sessions/${session.id}/actions`, { action: "resume" })).status).toBe(200);
  expect((await lstat(join(base, "data", "sessions", `${session.id}.json`))).isFile()).toBe(true);
  // A folder whose directory is really deleted is genuinely unavailable:
  // it is not restored again, and its session cannot resume.
  await restarted.app.stop();
  await rm(outside, { recursive: true, force: true });
  const afterDelete = await start();
  expect(afterDelete.bootstrap.workspaces).toEqual([root]);
  expect((await afterDelete.post("workspaces/browse", { path: outside })).status).toBe(403);
  expect((await afterDelete.post(`sessions/${session.id}/actions`, { action: "resume" })).status).toBe(403);
});

test("a stored key with a stale device number still restores the same folder", async () => {
  const { app, base, outside, root, post, start } = await launch();
  const prepared = await (await post("workspaces/prepare", { path: outside })).json();
  expect((await post("workspaces/confirm", { confirmation: prepared.confirmation, allow: true })).status).toBe(200);
  const created = await post("sessions", { cwd: outside });
  expect(created.status).toBe(201);
  const { session } = await created.json();
  await app.stop();
  // Simulate a reboot: the device number recorded in both the persisted
  // workspace root and the saved session predates the current boot, while
  // inode and birth time still name the same directory.
  const db = new Database(join(base, "data", "workbench.sqlite"));
  const row = db.query<{ directory_key: string }, [string]>(
    "SELECT directory_key FROM workspaces WHERE path = ?").get(outside);
  expect(row).not.toBeNull();
  const stale = (key: string) => `424242:${key.slice(key.indexOf(":") + 1)}`;
  db.query("UPDATE workspaces SET directory_key = ? WHERE path = ?").run(stale(row!.directory_key), outside);
  db.close();
  const index = join(base, "data", "sessions", `${session.id}.json`);
  const saved = JSON.parse(await Bun.file(index).text()) as { workspaceKey?: string };
  expect(saved.workspaceKey).toBeDefined();
  await writeFile(index, JSON.stringify({ ...saved, workspaceKey: stale(saved.workspaceKey!) }));
  const restarted = await start();
  // The folder and its session come back; only a truly deleted or replaced
  // directory (different inode/birth time) stays unavailable.
  expect(restarted.bootstrap.workspaces).toEqual([root, outside]);
  expect(restarted.bootstrap.sessions).toMatchObject([{ id: session.id, cwd: outside }]);
  expect((await restarted.post(`sessions/${session.id}/actions`, { action: "resume" })).status).toBe(200);
  await restarted.app.stop();
  await rename(outside, join(base, "replaced outside"));
  await mkdir(outside);
  const replaced = await start();
  expect(replaced.bootstrap.workspaces).toEqual([root]);
  expect((await replaced.post(`sessions/${session.id}/actions`, { action: "resume" })).status).toBe(403);
});

test("legacy Web rows require the original startup root, not approval of a replacement", async () => {
  const { app, base, outside, root, start } = await launch(true);
  await app.stop();
  const seed = async (cwd: string) => {
    const id = crypto.randomUUID();
    await writeFile(join(base, "data", "sessions", `${id}.json`), JSON.stringify({
      id, cwd, name: "Legacy session", updatedAt: 1, archived: false, settled: false,
    }));
    return id;
  };
  const configured = await seed(root);
  const unbound = await seed(outside);
  await rename(outside, join(base, "former unbound workspace"));
  await mkdir(outside);
  const restarted = await start();
  const resume = (id: string) => restarted.post(`sessions/${id}/actions`, { action: "resume" });
  const listedIds = async () => (await (await restarted.get("sessions")).json()).sessions
    .map((row: { id: string }) => row.id);
  const approve = async (path: string) => {
    const prepared = await (await restarted.post("workspaces/prepare", { path })).json();
    expect((await restarted.post("workspaces/confirm", { confirmation: prepared.confirmation, allow: true })).status).toBe(200);
  };
  expect((await resume(configured)).status).toBe(200);
  await approve(outside);
  expect((await resume(unbound)).status).toBe(403);
  expect(restarted.bootstrap.sessions.map((row: { id: string }) => row.id)).toEqual([configured]);
  expect(await listedIds()).toEqual([configured]);
  expect((await restarted.post("sessions", { cwd: outside })).status).toBe(201);

  await rename(root, join(base, "former configured workspace"));
  await mkdir(root);
  await approve(root);
  expect((await resume(configured)).status).toBe(403);
  expect(await listedIds()).not.toContain(configured);
});

test("confirmation cannot grant an expired or replaced directory", async () => {
  const { post, outside, base } = await launch();
  const prior = await (await post("workspaces/prepare", { path: outside })).json();
  const clock = spyOn(Date, "now").mockReturnValue(prior.expiresAt + 1);
  try {
    expect((await post("workspaces/confirm", { confirmation: prior.confirmation, allow: true })).status).toBe(409);
  } finally { clock.mockRestore(); }
  const prepared = await (await post("workspaces/prepare", { path: outside })).json();
  await rename(outside, join(base, "formerly outside"));
  await mkdir(outside);
  expect((await post("workspaces/confirm", { confirmation: prepared.confirmation, allow: true })).status).toBe(409);
  expect((await post("workspaces/browse", { path: outside })).status).toBe(403);
});

test("a reapproved replacement never becomes the cwd of an old Web session", async () => {
  const { base, get, outside, post } = await launch();
  const approve = async () => {
    const prepared = await (await post("workspaces/prepare", { path: outside })).json();
    expect((await post("workspaces/confirm", { confirmation: prepared.confirmation, allow: true })).status).toBe(200);
  };
  await approve();
  const { session } = await (await post("sessions", { cwd: outside })).json();
  await rename(outside, join(base, "renamed workspace"));
  await mkdir(outside);
  expect((await post("workspaces/browse", { path: outside })).status).toBe(403);
  expect((await post("sessions", { cwd: outside })).status).toBe(403);
  await approve();
  expect((await post(`sessions/${session.id}/actions`, { action: "resume" })).status).toBe(403);
  expect((await (await get("bootstrap")).json()).sessions).toEqual([]);
  expect(await (await get("sessions")).json()).toEqual({ sessions: [] });
  expect((await post("sessions", { cwd: outside })).status).toBe(201);
});

test("configured grants also reject a same-path replacement", async () => {
  const { base, child, engineRoot, get, post, root } = await launch(true);
  await rename(root, join(base, "old configured root"));
  await mkdir(child, { recursive: true });
  expect((await post("workspaces/browse", { path: child })).status).toBe(403);
  expect((await post("sessions", { cwd: root })).status).toBe(403);
  expect((await (await get("bootstrap")).json()).workspaces).toEqual([engineRoot]);
});

test("prepare rejects invalid paths before interpreting them with the host filesystem", async () => {
  const { post, root } = await launch();
  const drive = parse(root).root.slice(0, 2);
  const invalid = ["./relative", "~/not-expanded", `${root}\0bad`, `${root}\nbad`, ...(windows
    ? [`${drive}relative`, "\\relative", "\\\\server\\share", `\\\\?\\${root}`, "\\\\.\\NUL",
      `${root}\\stream:alt`, `${root}\\NUL.txt`, `${root}\\COM¹`, `${root}\\LPT1 .txt`, `${root}.`, `${root} `,
      `${root}\\invalid?`, `${root}\\.. \\unreachable`]
    : ["C:\\drive", "relative"])];
  const results = await Promise.all(invalid.map(path => post("workspaces/prepare", { path })));
  expect(results.map(r => r.status)).toEqual(invalid.map(() => 400));
  const input = windows ? root.replace(/\\/g, "/") : `${root}/`;
  expect(await (await post("workspaces/prepare", { path: input })).json()).toMatchObject({ status: "authorized", path: root });
});

test("confirmation and native listings never display direction or control characters", async () => {
  const { base, post, root, child, outside } = await launch();
  const controls = ["\u007f", "\u0085", "\u061c", "\u200b", "\u200f", "\u2028", "\u202e", "\u2066"];
  for (const character of controls) {
    await mkdir(join(outside, `approve${character}directory`));
    await mkdir(join(root, `directory${character}`));
    await writeFile(join(root, `file${character}.txt`), "");
    expect((await post("workspaces/prepare", { path: join(outside, `approve${character}directory`) })).status).toBe(400);
    expect((await post("workspaces/browse", { path: join(root, `directory${character}`) })).status).toBe(400);
  }
  await writeFile(join(root, "正常.txt"), "");
  expect(await (await post("workspaces/browse", { path: root })).json()).toEqual({
    path: root, parent: base, truncated: false, entries: [
      { name: "child space", path: child, kind: "directory" },
      { name: "正常.txt", path: join(root, "正常.txt"), kind: "file" },
    ],
    ...(process.platform === "linux" ? { uploadTarget: expect.stringMatching(/^[a-f0-9]{64}$/u) } : {}),
  });
});

test("workspace paths preserve native casing without widening the canonical root boundary", async () => {
  const { post, root, child } = await launch();
  const alternateRoot = `${root.slice(0, -4)}ROOT`;
  const alternateChild = join(alternateRoot, "CHILD SPACE");
  const prepared = await post("workspaces/prepare", { path: alternateRoot });
  const browsed = await post("workspaces/browse", { path: alternateChild });
  if (windows) {
    expect(await prepared.json()).toMatchObject({ status: "authorized", path: root });
    expect(await browsed.json()).toEqual({ path: child, parent: root, entries: [], truncated: false });
  } else {
    expect([prepared.status, browsed.status]).toEqual([400, 403]);
  }
});

test("the host Bun filesystem provides bigint directory identity fields", async () => {
  const { root } = await launch();
  const { dev, ino, birthtimeNs } = await lstat(root, { bigint: true });
  expect([typeof dev, typeof ino, typeof birthtimeNs]).toEqual(["bigint", "bigint", "bigint"]);
  expect(ino).not.toBe(0n);
});

test("out-of-tree aliases cannot be listed or used to approve a different directory", async () => {
  const { root, outside, post } = await launch();
  const link = join(root, "escape");
  await symlink(outside, link, windows ? "junction" : "dir");
  expect((await post("workspaces/browse", { path: link })).status).toBe(403);
  expect((await post("workspaces/prepare", { path: link })).status).toBe(400);
  expect(await (await post("workspaces/browse", { path: root })).json()).toMatchObject({
    entries: [{ name: "child space", kind: "directory" }],
  });
});

test("browse consent grants the subtree for listing without workspace or native access", async () => {
  const { app, base, get, post, root, outside, start } = await launch();
  const nested = join(outside, "nested");
  const leaf = join(nested, "leaf");
  await mkdir(leaf, { recursive: true });
  await writeFile(join(outside, "outside-notes.txt"), "fixture names only");
  expect((await post("workspaces/prepare", { path: outside, purpose: "launch" })).status).toBe(400);
  const prepared = await (await post("workspaces/prepare", { path: outside, purpose: "browse" })).json();
  expect(prepared).toMatchObject({ status: "confirmation_required", path: outside });
  expect((await post("workspaces/browse", { path: outside })).status).toBe(403);
  const allowed = await (await post("workspaces/confirm", { confirmation: prepared.confirmation, allow: true })).json();
  expect(allowed).toMatchObject({ path: outside, workspaces: [root], purpose: "browse" });
  expect((await (await get("bootstrap")).json()).workspaces).toEqual([root]);
  expect((await post("workspaces/browse", { path: outside })).status).toBe(200);
  expect((await post("workspaces/browse", { path: nested })).status).toBe(200);
  expect((await post("workspaces/browse", { path: leaf })).status).toBe(200);
  expect((await post("workspaces/browse", { path: base })).status).toBe(403);
  expect(await (await post("workspaces/prepare", { path: nested, purpose: "browse" })).json()).toMatchObject({ status: "authorized", path: nested });
  expect((await post("sessions", { cwd: outside })).status).toBe(403);
  expect((await post("sessions", { cwd: nested })).status).toBe(403);
  expect((await get(`cli-history?cwd=${outside}`)).status).toBe(403);
  expect(await (await post("workspaces/prepare", { path: outside })).json()).toMatchObject({ status: "confirmation_required" });
  await app.stop();
  const restarted = await start();
  expect(restarted.bootstrap.workspaces).toEqual([root]);
  expect((await restarted.post("workspaces/browse", { path: outside })).status).toBe(403);
});

test("browse denial leaves no listing and no workspace change", async () => {
  const { get, post, root, outside } = await launch();
  const prepared = await (await post("workspaces/prepare", { path: outside, purpose: "browse" })).json();
  expect(prepared).toMatchObject({ status: "confirmation_required", path: outside });
  expect(await (await post("workspaces/confirm", { confirmation: prepared.confirmation, allow: false })).json()).toEqual({ status: "cancelled" });
  expect((await post("workspaces/confirm", { confirmation: prepared.confirmation, allow: true })).status).toBe(409);
  expect((await post("workspaces/browse", { path: outside })).status).toBe(403);
  expect((await (await get("bootstrap")).json()).workspaces).toEqual([root]);
  expect((await post("sessions", { cwd: outside })).status).toBe(403);
});

test("browse confirmation cannot grant an expired or replaced directory", async () => {
  const { base, post, outside } = await launch();
  const prior = await (await post("workspaces/prepare", { path: outside, purpose: "browse" })).json();
  const clock = spyOn(Date, "now").mockReturnValue(prior.expiresAt + 1);
  try {
    expect((await post("workspaces/confirm", { confirmation: prior.confirmation, allow: true })).status).toBe(409);
  } finally { clock.mockRestore(); }
  const prepared = await (await post("workspaces/prepare", { path: outside, purpose: "browse" })).json();
  await rename(outside, join(base, "formerly browseable"));
  await mkdir(outside);
  expect((await post("workspaces/confirm", { confirmation: prepared.confirmation, allow: true })).status).toBe(409);
  expect((await post("workspaces/browse", { path: outside })).status).toBe(403);
});

test("browse grants support upward navigation with consent at the boundary", async () => {
  const { base, post, outside, root } = await launch();
  const nested = join(outside, "nested");
  await mkdir(nested, { recursive: true });
  const prepared = await (await post("workspaces/prepare", { path: nested, purpose: "browse" })).json();
  expect((await post("workspaces/confirm", { confirmation: prepared.confirmation, allow: true })).status).toBe(200);
  expect(await (await post("workspaces/browse", { path: nested })).json()).toEqual({
    path: nested, parent: outside, entries: [], truncated: false,
  });
  expect((await post("workspaces/browse", { path: outside })).status).toBe(403);
  const parentPrepared = await (await post("workspaces/prepare", { path: outside, purpose: "browse" })).json();
  expect(parentPrepared).toMatchObject({ status: "confirmation_required", path: outside });
  expect((await post("workspaces/confirm", { confirmation: parentPrepared.confirmation, allow: true })).status).toBe(200);
  expect(await (await post("workspaces/browse", { path: outside })).json()).toMatchObject({
    path: outside, parent: base,
  });
  expect((await (await post("workspaces/browse", { path: root })).json()).parent).toBe(base);
  expect((await post("workspaces/browse", { path: base })).status).toBe(403);
});

test("browse inside an authorized workspace subtree needs no consent", async () => {
  const { child, post, root } = await launch();
  expect(await (await post("workspaces/prepare", { path: root, purpose: "browse" })).json()).toMatchObject({ status: "authorized", path: root });
  expect(await (await post("workspaces/prepare", { path: child, purpose: "browse" })).json()).toMatchObject({ status: "authorized", path: child });
});

test("creating a folder needs an authorized listing and one plain name", async () => {
  const { post, root, outside } = await launch();
  const created = await post("workspaces/folder", { path: root, name: "notes" });
  expect(created.status).toBe(201);
  const listing = await created.json();
  expect(listing).toMatchObject({ path: root, created: join(root, "notes") });
  expect(listing.entries.some((entry: { name: string; kind: string }) => entry.name === "notes" && entry.kind === "directory")).toBe(true);

  // One segment only, and nothing the native host would treat as traversal.
  for (const name of ["", "..", ".", "a/b", "a\\b", "two words/../x", "\u0000bad", "x".repeat(256)]) {
    expect((await post("workspaces/folder", { path: root, name })).status).toBe(400);
  }
  expect((await post("workspaces/folder", { path: root, name: "notes" })).status).toBe(409);
  expect((await post("workspaces/folder", { path: outside, name: "escape" })).status).toBe(403);
  expect((await post("workspaces/folder", { path: root, name: "ok", extra: true })).status).toBe(400);
});

test("a session-free folder can be removed without touching its directory", async () => {
  const { post, get, root, outside, child } = await launch();
  const created = await post("workspaces/folder", { path: root, name: "kept" });
  expect(created.status).toBe(201);
  const nested = join(root, "kept");

  // A folder inside the tree is not itself an authorized root.
  expect((await post("workspaces/remove", { path: nested })).status).toBe(403);
  expect((await post("workspaces/remove", { path: outside })).status).toBe(403);
  expect((await post("workspaces/remove", { path: root, extra: 1 })).status).toBe(400);

  const removed = await post("workspaces/remove", { path: root });
  expect(removed.status).toBe(200);
  expect(await removed.json()).toEqual({ path: root, workspaces: [] });
  // The directory keeps its contents; only the authorization is gone.
  expect(await (await post("workspaces/browse", { path: root })).status).toBe(403);
  expect(await (await get("bootstrap")).json()).toMatchObject({ workspaces: [] });
  expect((await post("sessions", { cwd: root })).status).toBe(403);
  await writeFile(join(nested, "still-there.txt"), "content");
  expect(await (await post("workspaces/prepare", { path: root })).json()).toMatchObject({ status: "confirmation_required" });
  expect(child.length).toBeGreaterThan(0);
});

test("a folder with an open session refuses removal", async () => {
  const { post, root } = await launch();
  const opened = await post("sessions", { cwd: root, name: "busy" });
  expect(opened.status).toBe(201);
  const refused = await post("workspaces/remove", { path: root });
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({ code: "workspace_in_use" });
  // The folder stays authorized after the refusal.
  expect(await (await post("workspaces/prepare", { path: root })).json()).toMatchObject({ status: "authorized", path: root });
  expect((await post("workspaces/browse", { path: root })).status).toBe(200);
});

test("removing a closed, unpinned workspace leaves its saved conversation intact", async () => {
  const { app, post, base, root, start } = await launch();
  const opened = await post("sessions", { cwd: root, name: "Keep this conversation" });
  expect(opened.status).toBe(201);
  const { session } = await opened.json();
  const index = join(base, "data", "sessions", `${session.id}.json`);
  const original = await Bun.file(index).text();
  await app.stop();
  const restarted = await start();
  expect((await restarted.post("workbench-state", { type: "migrate", sessions: [session.id], preferences: {} })).status).toBe(200);
  const refused = await restarted.post("workspaces/remove", { path: root });
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({ code: "workspace_in_use" });
  const { revision } = await (await restarted.get("workbench-state")).json();
  expect((await restarted.post("workbench-state", { type: "remove", id: session.id, base: revision })).status).toBe(200);
  expect((await restarted.post("workspaces/remove", { path: root })).status).toBe(200);
  expect(await (await restarted.get("sessions")).json()).toEqual({ sessions: [] });
  expect(await Bun.file(index).text()).toBe(original);
  const { confirmation } = await (await restarted.post("workspaces/prepare", { path: root })).json();
  expect((await restarted.post("workspaces/confirm", { confirmation, allow: true })).status).toBe(200);
  expect(await (await restarted.get("sessions")).json()).toMatchObject({ sessions: [{ id: session.id, active: false }] });
});

test("bootstrap connects with only an alternate workspace restored", async () => {
  const { app, post, root, outside, start } = await launch();
  const { confirmation } = await (await post("workspaces/prepare", { path: outside })).json();
  expect((await post("workspaces/confirm", { confirmation, allow: true })).status).toBe(200);
  expect((await post("workspaces/remove", { path: root })).status).toBe(200);
  await app.stop();
  const restarted = await start();
  expect(restarted.bootstrap.workspaces).toEqual([outside]);
  expect(restarted.prepared).toEqual([root]);
  expect(restarted.bootstrap.engine.online).toBe(true);
  expect((await restarted.post("sessions", { cwd: root })).status).toBe(403);
  expect((await restarted.post("sessions", { cwd: outside })).status).toBe(201);
});

test("bootstrap refuses a same-path replacement of the hidden engine directory", async () => {
  const { app, post, base, root, engineRoot, start } = await launch(true);
  expect((await post("workspaces/remove", { path: engineRoot })).status).toBe(200);
  await app.stop();
  const restarted = await start(async () => {
    await rename(engineRoot, join(base, "original host"));
    await mkdir(engineRoot);
  });
  expect(restarted.bootstrap.workspaces).toEqual([root]);
  expect(restarted.bootstrap.engine.online).toBe(false);
  expect((await restarted.post("sessions", { cwd: root })).status).toBe(403);
});

test("bootstrap connects after removal of the last workspace without restoring access", async () => {
  const { app, post, root, outside, start } = await launch();
  expect((await post("workspaces/remove", { path: root })).status).toBe(200);
  await app.stop();
  const restarted = await start();
  expect(restarted.bootstrap.workspaces).toEqual([]);
  expect(restarted.prepared).toEqual([root]);
  expect(restarted.bootstrap.engine.online).toBe(true);
  expect((await restarted.post("workspaces/browse", { path: root })).status).toBe(403);
  const other = await (await restarted.post("workspaces/prepare", { path: outside })).json();
  expect((await restarted.post("workspaces/confirm", { confirmation: other.confirmation, allow: true })).status).toBe(200);
  expect((await restarted.post("sessions", { cwd: outside })).status).toBe(201);
  expect((await restarted.post("sessions", { cwd: root })).status).toBe(403);
  const { confirmation } = await (await restarted.post("workspaces/prepare", { path: root })).json();
  expect((await restarted.post("workspaces/confirm", { confirmation, allow: true })).status).toBe(200);
  expect((await restarted.post("sessions", { cwd: root })).status).toBe(201);
});
