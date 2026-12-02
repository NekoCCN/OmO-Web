import { expect, onTestFinished, test } from "bun:test";
import { link, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sessionDirName } from "../src/cli-history.ts";
import { startApp } from "../src/server.ts";

const overview = "/api/session-overview";
const engine = fileURLToPath(new URL("./session-handoff-engine-fixture.ts", import.meta.url));
const linux = test.skipIf(process.platform !== "linux");
const windows = test.skipIf(process.platform !== "win32");
const opaque = /^[a-f0-9]{64}$/u;
type Group = { readonly id: string; readonly cwd: string; readonly sessionCount: number };
type Row = { readonly id: string; readonly name: string };
type Page = { readonly nextCursor: string | null };

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ov-")));
  let app: Awaited<ReturnType<typeof startApp>> | undefined;
  onTestFinished(async () => {
    try { await app?.stop(); }
    finally { await rm(root, { recursive: true, force: true }); }
  });
  const profile = join(root, "profile");
  const workspace = join(root, "allowed");
  const base = join(profile, "sessions");
  const bucket = (cwd: string) => join(base, sessionDirName(cwd));
  await mkdir(workspace);
  await mkdir(base, { recursive: true, mode: 0o700 });
  app = await startApp({ dataDir: join(root, "web"), workspaces: [workspace], cliAgentDir: profile,
    engineCommand: [process.execPath, engine], port: 0, terminalObserver: false });
  const origin = app.url.origin;
  const get = (path: string) => fetch(origin + path);
  const token: string = (await (await get("/api/bootstrap")).json()).token;
  const post = (path: string, body: unknown, headers: Readonly<Record<string, string>> = {}) =>
    fetch(origin + path, { method: "POST", headers: { Origin: origin, "X-OmO-Token": token,
      "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

  const query = (values: { readonly q?: string; readonly cursor?: string }) =>
    new URLSearchParams(values).toString();
  const groupPage = (values: Parameters<typeof query>[0] = {}) => get(`${overview}/groups?${query(values)}`);
  const sessionPage = (id: string, cursor?: string) => get(`${overview}/groups/${id}/sessions?${query(cursor ? { cursor } : {})}`);
  async function groups(values?: Parameters<typeof query>[0]): Promise<Page & {
    readonly groups: readonly Group[]; readonly available: boolean; readonly removalSupported: boolean; readonly truncated: boolean;
  }> {
    const response = await groupPage(values);
    expect(response.status).toBe(200);
    return response.json();
  }
  async function rows(id: string, cursor?: string): Promise<Page & { readonly sessions: readonly Row[] }> {
    const response = await sessionPage(id, cursor);
    expect(response.status).toBe(200);
    return response.json();
  }
  async function seed(cwd: string, name: string, options: { readonly dir?: string; readonly durable?: string } = {}) {
    const dir = options.dir ?? bucket(cwd);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const durable = options.durable ?? crypto.randomUUID();
    const bytes = Buffer.from([JSON.stringify({ type: "session", version: 3, id: durable, cwd }),
      JSON.stringify({ type: "session_info", id: "title", name }),
      JSON.stringify({ type: "message", id: "body", parentId: "title", message: { role: "user", content: "private 🐋" } }), ""].join("\n"));
    const path = join(dir, `${name}.jsonl`);
    await writeFile(path, bytes, { mode: 0o600 });
    return { path, durable, bytes, name };
  }
  async function selections() {
    const result = new Map<string, string>();
    for (const group of (await groups()).groups) for (const row of (await rows(group.id)).sessions) result.set(row.name, row.id);
    return (name: string) => {
      const id = result.get(name);
      if (id === undefined) throw new Error(`Missing selection: ${name}`);
      return id;
    };
  }
  return { origin, root, workspace, profile, base, bucket, seed, get, post, groupPage, sessionPage, groups, rows, selections };
}

const chrome = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");
test.skipIf(process.platform !== "linux" || !chrome || typeof Bun.WebView !== "function")(
  "the independent overview lazily expands folders and deletes only the cross-folder selection", async () => {
    const f = await fixture();
    const first = await f.seed(f.workspace, "Select in first");
    const second = await f.seed(join(f.root, "outside"), "Select in second");
    const keep = await f.seed(join(f.root, "outside"), "Keep");
    await using browser = new Bun.WebView({ backend: { type: "chrome", path: chrome ?? undefined, url: false }, width: 1440, height: 900 });
    await browser.navigate(f.origin);
    const wait = (condition: string) => browser.evaluate(`new Promise((resolve, reject) => {
      const stop = performance.now() + 6000;
      function tick() {
        if (${condition}) return resolve(true);
        if (performance.now() > stop) return reject(Error(${JSON.stringify(condition)}));
        requestAnimationFrame(tick);
      }
      tick();
    })`);
    const reads = (path: string) => `performance.getEntriesByType("resource").filter(r => new URL(r.name).pathname.includes(${JSON.stringify(path)})).length`;
    await wait('document.querySelector("#connection").dataset.state === "online"');
    expect(await browser.evaluate(reads(overview))).toBe(0);
    await browser.click("#session-overview-button");
    await wait('document.querySelectorAll(".session-overview-folder").length === 2');
    expect(await browser.evaluate(`performance.getEntriesByType("resource").filter(r =>
      /^\\/api\\/session-overview\\/groups\\/[^/]+\\/sessions$/.test(new URL(r.name).pathname)).length`)).toBe(0);
    expect(await browser.evaluate('document.querySelector("#cli-history-dialog").open')).toBe(false);
    await browser.click(".session-overview-folder");
    await browser.click(".session-overview-group:nth-child(2) .session-overview-folder");
    await wait('document.querySelectorAll("#session-overview-tree input").length === 3');
    await browser.click('#session-overview-tree input[aria-label="Select in first"]');
    const bounds = await browser.evaluate<{ x: number; start: number; end: number }>(`(() => {
      const row = document.querySelector('input[aria-label="Select in second"]').closest(".cli-history-row");
      const r = row.getBoundingClientRect();
      return { x: r.left + 72, start: r.top + 7, end: r.bottom - 7 };
    })()`);
    await browser.cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: bounds.x, y: bounds.start, button: "left", buttons: 1, clickCount: 1 });
    await browser.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: bounds.x, y: bounds.end, button: "left", buttons: 1 });
    expect(await browser.evaluate('document.querySelector("#session-overview-marquee").checkVisibility()')).toBe(true);
    await browser.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: bounds.x, y: bounds.end, button: "left", buttons: 0, clickCount: 1 });
    await wait('document.querySelectorAll("#session-overview-tree :checked").length === 2');
    await browser.click("#session-overview-delete");
    await wait('document.activeElement.id === "session-overview-cancel"');
    await browser.press("Escape");
    expect(await readFile(first.path)).toEqual(first.bytes);
    expect(await readFile(second.path)).toEqual(second.bytes);
    await browser.click("#session-overview-delete");
    await browser.click("#session-overview-apply");
    await wait('document.querySelectorAll("#session-overview-tree input").length === 1');
    expect(await Bun.file(first.path).exists()).toBe(false);
    expect(await Bun.file(second.path).exists()).toBe(false);
    expect(await readFile(keep.path)).toEqual(keep.bytes);
    await browser.resize(390, 500);
    const fits = await browser.evaluate(`(() => {
      const r = document.querySelector("#session-overview-dialog").getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
    })()`);
    expect(fits).toBe(true);
    const evidence = process.env.OMO_OVERVIEW_EVIDENCE;
    if (evidence) await Bun.write(join(evidence, "overview-mobile.png"), await browser.screenshot());
  }, 30000);

test("paginates exact profile groups and lazily pages their session summaries without adding workspaces", async () => {
  const f = await fixture();
  const directories = Array.from({ length: 35 }, (_, i) => join(f.root, `proj-${String(i).padStart(2, "0")}`));
  for (const cwd of directories) await f.seed(cwd, "start");
  const many = directories[0];
  const names = ["start", ...Array.from({ length: 39 }, (_, i) => `item-${i}`)];
  for (const name of names.slice(1)) await f.seed(many, name);
  const collision = join(f.root, "proj", "00");
  await f.seed(collision, "colliding-but-scoped");
  await f.seed(join(f.root, "foreign"), "wrong-bucket", { dir: f.bucket(many) });
  await f.seed(many, "not-at-native-level", { dir: join(f.bucket(many), "nested") });

  const first = await f.groups({ q: "PROJ" });
  expect(first).toMatchObject({ available: true, truncated: false });
  expect(first.nextCursor).toMatch(opaque);
  expect(JSON.stringify(first)).not.toContain("colliding-but-scoped");
  const groups = [...first.groups];
  for (let cursor = first.nextCursor; cursor;) {
    const page = await f.groups({ q: "PROJ", cursor });
    groups.push(...page.groups);
    cursor = page.nextCursor;
  }
  expect(groups.map(group => group.cwd).sort()).toEqual([...directories, collision].sort());
  expect(new Set(groups.map(group => group.id)).size).toBe(36);
  const selected = groups.find(group => group.cwd === many);
  const sibling = groups.find(group => group.cwd === collision);
  if (!selected || !sibling || !first.nextCursor) throw new Error("Missing paged groups");
  expect(selected.sessionCount).toBe(40);
  const firstRows = await f.rows(selected.id);
  expect(firstRows.nextCursor).toMatch(opaque);
  const namesSeen = firstRows.sessions.map(row => row.name);
  for (let cursor = firstRows.nextCursor; cursor;) {
    const page = await f.rows(selected.id, cursor);
    namesSeen.push(...page.sessions.map(row => row.name));
    cursor = page.nextCursor;
  }
  expect(namesSeen.sort()).toEqual(names.sort());
  expect((await f.rows(sibling.id)).sessions.map(row => row.name)).toEqual(["colliding-but-scoped"]);
  for (const response of [
    await f.groupPage({ q: "different", cursor: first.nextCursor }),
    await f.groupPage({ q: "PROJ", cursor: selected.id }),
    await f.sessionPage(sibling.id, firstRows.nextCursor ?? ""),
    await f.sessionPage(selected.id, first.nextCursor),
  ]) {
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "history_catalog_stale" });
  }
  const picked = firstRows.sessions[0]?.id;
  expect(picked).toMatch(opaque);
  expect((await f.post(`/api/cli-history/${picked}/resume`, {})).status).toBe(404);
  expect((await f.post("/api/sessions", { cwd: many, name: "Not authorized by discovery" })).status).toBe(403);
  expect((await (await f.get("/api/bootstrap")).json()).workspaces).toEqual([f.workspace]);
});

linux("returns ordered cross-group receipts and moves only unchanged, unheld, single-link journals", async () => {
  const f = await fixture();
  const unchosen = join(f.root, "not-workspace");
  const [a, b, active, replaced, alias, hard] = await Promise.all([
    f.seed(f.workspace, "a"), f.seed(unchosen, "b"), f.seed(unchosen, "active"),
    f.seed(unchosen, "replaced"), f.seed(f.workspace, "alias"), f.seed(f.workspace, "hard"),
  ]);
  const pick = await f.selections();
  const lease = join(f.bucket(unchosen), "session-holders", encodeURIComponent(active.durable));
  await mkdir(lease, { recursive: true, mode: 0o700 });
  await writeFile(join(lease, `${process.pid}.json`), JSON.stringify({ pid: process.pid, cwd: unchosen }));
  await rename(replaced.path, `${replaced.path}.old`);
  await writeFile(replaced.path, replaced.bytes, { mode: 0o600 });
  await rename(alias.path, `${alias.path}.old`);
  await symlink(`${alias.path}.old`, alias.path);
  await link(hard.path, `${hard.path}.copy`);
  const foreign = "0".repeat(64);
  const ids = [pick(a.name), pick(active.name), foreign, pick(replaced.name), pick(alias.name), pick(b.name), pick(hard.name)];
  const response = await f.post(`${overview}/delete`, { confirm: true, ids });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ results:
    ["deleted", "in_use", "stale", "stale", "unsafe", "deleted", "unsafe"].map((status, i) => ({ id: ids[i], status })) });
  for (const file of [active, replaced, alias, hard]) expect(await readFile(file.path)).toEqual(file.bytes);
  for (const file of [a, b]) {
    expect(await Bun.file(file.path).exists()).toBe(false);
    const trash = join(file.path, "..", ".omo-web-trash");
    const recovered = [];
    for (const slot of await readdir(trash)) {
      for (const name of await readdir(join(trash, slot))) recovered.push([name, await readFile(join(trash, slot, name))]);
    }
    expect(recovered).toEqual([[`${file.name}.trash`, file.bytes]]);
  }
});

test("enforces same-origin token and strict bounded confirmation on overview deletion", async () => {
  const f = await fixture();
  const item = await f.seed(f.workspace, "untouched");
  const id = (await f.selections())(item.name);
  const route = `${overview}/delete`;
  const body = { confirm: true, ids: [id] };
  expect((await f.post(route, body, { Origin: "https://outside.invalid" })).status).toBe(403);
  expect((await f.post(route, body, { "X-OmO-Token": "" })).status).toBe(403);
  for (const invalid of [{ ids: [id] }, { ...body, confirm: false }, { ...body, ids: [id, id] },
    { ...body, ids: [item.path] }, { ...body, cwd: f.workspace },
    { ...body, ids: Array.from({ length: 33 }, (_, i) => i.toString(16).padStart(64, "0")) }]) {
    expect((await f.post(route, invalid)).status).toBe(400);
  }
  expect((await f.post(route, { ...body, extra: "X".repeat(17000) })).status).toBe(413);
  expect(await readFile(item.path)).toEqual(item.bytes);
});

linux("invalidates a selection when an ancestor profile store is replaced around the same bucket", async () => {
  const f = await fixture();
  const item = await f.seed(f.workspace, "current");
  const { groups: [group] } = await f.groups();
  if (!group) throw new Error("Missing group for replacement test");
  const { sessions: [selected] } = await f.rows(group.id);
  if (!selected) throw new Error("Missing selection for replacement test");
  await rename(f.base, `${f.base}.old`);
  await mkdir(f.base, { mode: 0o700 });
  const bucket = f.bucket(f.workspace);
  await rename(join(`${f.base}.old`, basename(bucket)), bucket);
  const oldGroup = await f.sessionPage(group.id);
  expect(oldGroup.status).toBe(409);
  const reply = await f.post(`${overview}/delete`, { confirm: true, ids: [selected.id] });
  expect(await reply.json()).toEqual({ results: [{ id: selected.id, status: "stale" }] });
  expect(await readFile(item.path)).toEqual(item.bytes);
});

windows("Windows moves only stable, idle journals across groups and retains original recovery bytes", async () => {
  const f = await fixture();
  const cwd = join(f.root, "ordinary");
  const second = join(f.root, "second-unselected");
  const [healthy, another, hard, writer, leased, replaced] = await Promise.all([
    f.seed(cwd, "healthy"), f.seed(second, "another"), f.seed(cwd, "hard"),
    f.seed(second, "open-writer"), f.seed(second, "native-holder"), f.seed(second, "replaced"),
  ]);
  const other = join(f.root, "via-junction");
  const hidden = await f.seed(other, "hidden", { dir: join(f.root, "outside") });
  await symlink(join(f.root, "outside"), f.bucket(other), "junction");
  expect((await f.groups()).removalSupported).toBe(true);
  expect((await f.groups()).groups.map(group => group.cwd)).toEqual([cwd, second]);
  const pick = await f.selections();
  const leaseDir = join(f.bucket(second), "session-holders", encodeURIComponent(leased.durable));
  await mkdir(leaseDir, { recursive: true });
  const leaseName = `${process.pid}.json`;
  await writeFile(join(leaseDir, leaseName), JSON.stringify({ pid: process.pid, cwd: second }));
  await rename(replaced.path, `${replaced.path}.old`);
  await writeFile(replaced.path, replaced.bytes);
  await link(hard.path, `${hard.path}.copy`);
  const activeWriter = await open(writer.path, "r+");
  try {
    const ids = [healthy, writer, replaced, leased, another, hard].map(item => pick(item.name));
    const reply = await f.post(`${overview}/delete`, { confirm: true, ids });
    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual({ results:
      ["deleted", "in_use", "stale", "in_use", "deleted", "unsafe"].map((status, i) => ({ id: ids[i], status })) });
  } finally {
    await activeWriter.close();
  }
  expect(await readdir(leaseDir)).toEqual([leaseName]);
  for (const file of [hard, writer, leased, replaced, hidden]) expect(await readFile(file.path)).toEqual(file.bytes);
  for (const file of [healthy, another]) {
    expect(await Bun.file(file.path).exists()).toBe(false);
    const trash = join(file.path, "..", ".omo-web-trash");
    const [slot] = await readdir(trash);
    expect(await readFile(join(trash, slot, `${file.name}.trash`))).toEqual(file.bytes);
  }
}, 45_000);

windows("Windows refuses a reparse quarantine target without touching the outside directory", async () => {
  const f = await fixture();
  const item = await f.seed(f.workspace, "protected");
  const pick = await f.selections();
  const outside = join(f.root, "not-trash");
  await mkdir(outside);
  await symlink(outside, join(f.bucket(f.workspace), ".omo-web-trash"), "junction");
  const id = pick(item.name);
  const reply = await f.post(`${overview}/delete`, { confirm: true, ids: [id] });
  expect(await reply.json()).toEqual({ results: [{ id, status: "unsafe" }] });
  expect(await readFile(item.path)).toEqual(item.bytes);
  expect(await readdir(outside)).toEqual([]);
}, 30_000);
