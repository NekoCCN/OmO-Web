import { expect, onTestFinished, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { link, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sessionDirName } from "../src/cli-history.ts";
import { startApp } from "../src/server.ts";
import { addRpcHostRegistration } from "./terminal-socket-fixture.ts";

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

test.skipIf(process.platform !== "linux" || !chrome || typeof Bun.WebView !== "function")(
  "overview keeps a parked session red with its reason and removes only the idle row", async () => {
    const f = await fixture();
    const parked = await f.seed(f.workspace, "Parked for restore");
    const idle = await f.seed(f.workspace, "Idle journal");
    const rpc = await addRpcHostRegistration(f.profile);
    await rm(rpc.pointer);
    await rm(rpc.generationDir, { recursive: true });
    const records = join(rpc.registryDir, "handover-parked");
    await mkdir(join(rpc.registryDir, "reservations"), { mode: 0o700 });
    await mkdir(records, { mode: 0o700 });
    const key = createHash("sha256").update(parked.path).digest("hex").slice(0, 16);
    await writeFile(join(records, `${key}.json`), JSON.stringify({ sessionPath: parked.path, retainOnDisconnect: true }), { mode: 0o600 });

    await using browser = new Bun.WebView({ backend: { type: "chrome", path: chrome ?? undefined, url: false }, width: 390, height: 640 });
    await browser.navigate("about:blank");
    await browser.cdp("Page.addScriptToEvaluateOnNewDocument", { source: 'localStorage.setItem("omo-web-language", "en");' });
    await browser.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await browser.navigate(f.origin);
    const wait = (condition: string) => browser.evaluate(`new Promise((ok, fail) => {
      const timeout = setTimeout(() => fail(Error(${JSON.stringify(condition)})), 5000);
      function ready() {
        if (!(${condition})) return requestAnimationFrame(ready);
        clearTimeout(timeout); ok(true);
      }
      ready();
    })`);
    await wait('document.querySelector("#connection")?.dataset.state === "online"');
    await browser.click("#open-navigation");
    await browser.click("#session-overview-button");
    await wait('!!document.querySelector(".session-overview-folder")');
    await browser.click(".session-overview-folder");
    await wait('document.querySelectorAll("#session-overview-tree input:enabled").length === 2');
    await browser.click('input[aria-label="Parked for restore"]');
    await browser.click('input[aria-label="Idle journal"]');
    await browser.click("#session-overview-delete");
    await browser.click("#session-overview-apply");

    await wait('!!document.querySelector("#session-overview-tree [data-delete-failed]") && !document.querySelector(\'input[aria-label="Idle journal"]\')');
    const status = `(() => {
      const row = document.querySelector("#session-overview-tree [data-delete-failed]");
      const check = row.querySelector("input");
      return [check.getAttribute("aria-label"), document.getElementById(check.getAttribute("aria-describedby")).textContent];
    })()`;
    expect(await browser.evaluate(status)).toEqual(["Parked for restore", "Native has a pending restore record. Not deleted."]);
    expect(await readFile(parked.path)).toEqual(parked.bytes);
    expect(await Bun.file(idle.path).exists()).toBe(false);
    const evidence = process.env.OMO_OVERVIEW_EVIDENCE;
    if (evidence) await Bun.write(join(evidence, "overview-parked-mobile.png"), await browser.screenshot());
  }, 30_000);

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

linux("paginates the exact profile transcript for an unselected historical cwd and pages big content", async () => {
  const f = await fixture();
  const line = (value: unknown) => JSON.stringify(value);
  async function seedTranscript(cwd: string, name: string, texts: readonly string[]) {
    const dir = f.bucket(cwd);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const durable = crypto.randomUUID();
    const lines = [line({ type: "session", version: 3, id: durable, cwd }), line({ type: "session_info", id: "title", name })];
    let prev = "title";
    texts.forEach((text, i) => {
      const id = `m${i}`;
      lines.push(line({ type: "message", id, parentId: prev, message: { role: i % 2 ? "assistant" : "user", content: text, timestamp: 1_700_000_000_000 + i } }));
      prev = id;
    });
    const path = join(dir, `${name}.jsonl`);
    const bytes = Buffer.from([...lines, ""].join("\n"));
    await writeFile(path, bytes, { mode: 0o600 });
    return { path, durable, bytes };
  }
  const historical = join(f.root, "historical", "not-existing");
  const big = "x".repeat(300_000);
  const small = Array.from({ length: 90 }, (_, i) => `small-${i}`);
  await seedTranscript(historical, "transcript-main", [...small, big]);
  await seedTranscript(join(f.root, "other-historical"), "transcript-other", Array.from({ length: 50 }, (_, i) => `other-${i}`));
  const pick = await f.selections();
  const id = pick("transcript-main");
  const other = pick("transcript-other");
  expect(await Bun.file(historical).exists()).toBe(false);
  expect((await (await f.get("/api/bootstrap")).json()).workspaces).toEqual([f.workspace]);
  const base = `${overview}/sessions/${id}`;
  const firstResponse = await f.get(base);
  expect(firstResponse.status).toBe(200);
  const first: any = await firstResponse.json();
  expect(typeof first.page.id).toBe("string");
  expect(first.page.olderCursor).toMatch(/^[A-Za-z0-9_-]{55}$/u);
  const newest = first.messages.at(-1);
  expect(newest.historyContent.cursor).toMatch(/^[A-Za-z0-9_-]{55}$/u);
  let cursor: string | undefined = newest.historyContent.cursor;
  let text = "";
  let chunks = 0;
  while (cursor) {
    const response = await f.get(`${base}/content?cursor=${encodeURIComponent(cursor)}`);
    expect(response.status).toBe(200);
    const chunk: any = await response.json();
    text += chunk.text;
    cursor = chunk.nextCursor;
    chunks++;
    if (chunks > 100) throw new Error("Content paging did not terminate");
  }
  expect(chunks).toBeGreaterThan(1);
  expect(text).toBe(big);
  const all = [...first.messages];
  let older: string | undefined = first.page.olderCursor;
  let pages = 1;
  while (older) {
    const response = await f.get(`${base}?cursor=${encodeURIComponent(older)}`);
    expect(response.status).toBe(200);
    const page: any = await response.json();
    expect(page.page.id).toBe(first.page.id);
    all.unshift(...page.messages);
    older = page.page.olderCursor;
    pages++;
  }
  expect(pages).toBeGreaterThan(1);
  expect(all).toHaveLength(91);
  expect(all.slice(0, 90).map((m: any) => m.content)).toEqual(small);
  expect(String(all.at(-1).content)).toStartWith("xxxx");
  const goodOlder = first.page.olderCursor as string;
  expect((await f.get(`${base}?cursor=${encodeURIComponent(goodOlder)}&extra=1`)).status).toBe(400);
  expect((await f.get(`${base}?cursor=a&cursor=b`)).status).toBe(400);
  expect((await f.get(`${base}/content`)).status).toBe(400);
  expect((await f.get(`${base}/content?cursor=${encodeURIComponent(newest.historyContent.cursor)}&extra=1`)).status).toBe(400);
  const otherBase = `${overview}/sessions/${other}`;
  const otherFirst: any = await (await f.get(otherBase)).json();
  for (const [path, token] of [[base, otherFirst.page.olderCursor], [base, newest.historyContent.cursor], [`${base}/content`, goodOlder]] as const) {
    const response = await f.get(`${path}?cursor=${encodeURIComponent(token)}`);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: expect.stringMatching(/stale/u) });
  }
});

linux("invalidates overview transcript cursors when the journal is replaced or deleted", async () => {
  const f = await fixture();
  const line = (value: unknown) => JSON.stringify(value);
  async function seedTranscript(cwd: string, name: string, count: number) {
    const dir = f.bucket(cwd);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const durable = crypto.randomUUID();
    const lines = [line({ type: "session", version: 3, id: durable, cwd }), line({ type: "session_info", id: "title", name })];
    let prev = "title";
    for (let i = 0; i < count; i++) {
      lines.push(line({ type: "message", id: `m${i}`, parentId: prev, message: { role: "user", content: `row-${name}-${i}`, timestamp: 1_700_000_000_000 + i } }));
      prev = `m${i}`;
    }
    const path = join(dir, `${name}.jsonl`);
    const bytes = Buffer.from([...lines, ""].join("\n"));
    await writeFile(path, bytes, { mode: 0o600 });
    return { path, durable, bytes };
  }
  const replaced = await seedTranscript(join(f.root, "replaced-historical"), "replace-me", 50);
  const pick = await f.selections();
  const replacedBase = `${overview}/sessions/${pick("replace-me")}`;
  const first: any = await (await f.get(replacedBase)).json();
  const older = first.page.olderCursor as string;
  await writeFile(replaced.path, Buffer.concat([replaced.bytes, Buffer.from(`${line({ type: "session_info", id: "late", parentId: "m49", name: "replaced" })}\n`)]));
  expect((await f.get(`${replacedBase}?cursor=${encodeURIComponent(older)}`)).status).toBe(409);
  expect((await f.get(replacedBase)).status).toBe(409);
  const deleted = await seedTranscript(join(f.root, "deleted-historical"), "delete-me", 50);
  const pick2 = await f.selections();
  const deletedBase = `${overview}/sessions/${pick2("delete-me")}`;
  const deletedFirst: any = await (await f.get(deletedBase)).json();
  const deletedOlder = deletedFirst.page.olderCursor as string;
  await rm(deleted.path);
  expect((await f.get(`${deletedBase}?cursor=${encodeURIComponent(deletedOlder)}`)).status).toBe(409);
  expect((await f.get(deletedBase)).status).toBe(409);
});

linux("serves a transcript for a journal larger than the legacy 8 MiB read cap", async () => {
  const f = await fixture();
  const line = (value: unknown) => JSON.stringify(value);
  async function seedTranscript(cwd: string, name: string, texts: readonly string[]) {
    const dir = f.bucket(cwd);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const durable = crypto.randomUUID();
    const lines = [line({ type: "session", version: 3, id: durable, cwd }), line({ type: "session_info", id: "title", name })];
    let prev = "title";
    texts.forEach((text, i) => {
      lines.push(line({ type: "message", id: `m${i}`, parentId: prev, message: { role: "user", content: text, timestamp: 1_700_000_000_000 + i } }));
      prev = `m${i}`;
    });
    const path = join(dir, `${name}.jsonl`);
    const bytes = Buffer.from([...lines, ""].join("\n"));
    await writeFile(path, bytes, { mode: 0o600 });
    return { path, bytes };
  }
  const cwd = join(f.root, "large-historical");
  const texts = Array.from({ length: 120 }, (_, i) => `row-${i}-` + "y".repeat(100_000));
  const seeded = await seedTranscript(cwd, "large", texts);
  expect(seeded.bytes.length).toBeGreaterThan(8 * 1024 * 1024);
  const pick = await f.selections();
  const base = `${overview}/sessions/${pick("large")}`;
  const first: any = await (await f.get(base)).json();
  expect(first.transcript).toBeUndefined();
  expect(first.messages.length).toBeGreaterThan(0);
  const all = [...first.messages];
  let older: string | undefined = first.page.olderCursor;
  while (older) {
    const page: any = await (await f.get(`${base}?cursor=${encodeURIComponent(older)}`)).json();
    all.unshift(...page.messages);
    older = page.page.olderCursor;
  }
  expect(all).toHaveLength(120);
  expect(all.map((m: any) => String(m.content).slice(0, 7))).toEqual(texts.map(t => t.slice(0, 7)));
});

linux("pages past the old capture row budget to the first row", async () => {
  const f = await fixture();
  const line = (value: unknown) => JSON.stringify(value);
  const cwd = join(f.root, "many-historical");
  const dir = f.bucket(cwd);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const durable = crypto.randomUUID();
  const lines = [line({ type: "session", version: 3, id: durable, cwd }), line({ type: "session_info", id: "title", name: "many" })];
  let prev = "title";
  for (let i = 0; i < 9000; i++) {
    lines.push(line({ type: "message", id: `m${i}`, parentId: prev, message: { role: "user", content: `row-${i}`, timestamp: 1_700_000_000_000 + i } }));
    prev = `m${i}`;
  }
  await writeFile(join(dir, "many.jsonl"), Buffer.from([...lines, ""].join("\n")), { mode: 0o600 });
  const pick = await f.selections();
  const base = `${overview}/sessions/${pick("many")}`;
  const firstResponse = await f.get(base);
  expect(firstResponse.status).toBe(200);
  const firstText = await firstResponse.text();
  // The serialized page respects the 256 KiB budget even at 40 rows.
  expect(firstText.length).toBeLessThanOrEqual(256 * 1024);
  const first: any = JSON.parse(firstText);
  expect(first.transcript).toBeUndefined();
  expect(first.messages).toHaveLength(40);
  expect(String(first.messages.at(-1).content)).toBe("row-8999");
  const all = [...first.messages];
  let older: string | undefined = first.page.olderCursor;
  let pages = 1;
  while (older) {
    const response = await f.get(`${base}?cursor=${encodeURIComponent(older)}`);
    expect(response.status).toBe(200);
    const page: any = await response.json();
    expect(page.page.id).toBe(first.page.id);
    expect(page.transcript).toBeUndefined();
    all.unshift(...page.messages);
    older = page.page.olderCursor;
    pages++;
    if (pages > 300) throw new Error("Paging did not terminate");
  }
  expect(pages).toBe(225);
  expect(all).toHaveLength(9000);
  expect(all.map((m: any) => String(m.content))).toEqual(Array.from({ length: 9000 }, (_, i) => `row-${i}`));
});

linux("pages past the old 60 MiB capture budget to the first row", async () => {
  const f = await fixture();
  const line = (value: unknown) => JSON.stringify(value);
  const cwd = join(f.root, "huge-historical");
  const dir = f.bucket(cwd);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const durable = crypto.randomUUID();
  const lines = [line({ type: "session", version: 3, id: durable, cwd }), line({ type: "session_info", id: "title", name: "huge" })];
  let prev = "title";
  for (let i = 0; i < 680; i++) {
    lines.push(line({ type: "message", id: `m${i}`, parentId: prev, message: { role: "user", content: `row-${i}-` + "y".repeat(100_000), timestamp: 1_700_000_000_000 + i } }));
    prev = `m${i}`;
  }
  await writeFile(join(dir, "huge.jsonl"), Buffer.from([...lines, ""].join("\n")), { mode: 0o600 });
  // The journal itself is larger than the old 60 MiB budget; indexed paging
  // still reaches the first row without a truncated marker.
  const pick = await f.selections();
  const base = `${overview}/sessions/${pick("huge")}`;
  const firstResponse = await f.get(base);
  expect(firstResponse.status).toBe(200);
  const firstText = await firstResponse.text();
  expect(firstText.length).toBeLessThanOrEqual(256 * 1024);
  const first: any = JSON.parse(firstText);
  expect(first.transcript).toBeUndefined();
  const all = [...first.messages];
  let older: string | undefined = first.page.olderCursor;
  let pages = 1;
  while (older) {
    const response = await f.get(`${base}?cursor=${encodeURIComponent(older)}`);
    expect(response.status).toBe(200);
    const page: any = await response.json();
    expect(page.page.id).toBe(first.page.id);
    all.unshift(...page.messages);
    older = page.page.olderCursor;
    pages++;
    if (pages > 1200) throw new Error("Paging did not terminate");
  }
  expect(all).toHaveLength(680);
  expect(all.map((m: any, i: number) => String(m.content).slice(0, `row-${i}-`.length))).toEqual(Array.from({ length: 680 }, (_, i) => `row-${i}-`));
});

linux("pages the full text of oversized tool results without sending it inline", async () => {
  const f = await fixture();
  const line = (value: unknown) => JSON.stringify(value);
  const cwd = join(f.root, "tool-historical");
  const dir = f.bucket(cwd);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const durable = crypto.randomUUID();
  const huge = "q".repeat(300_000);
  const lines = [line({ type: "session", version: 3, id: durable, cwd }), line({ type: "session_info", id: "title", name: "tool" })];
  let prev = "title";
  for (let i = 0; i < 45; i++) {
    lines.push(line({ type: "message", id: `m${i}`, parentId: prev, message: { role: "user", content: `row-${i}`, timestamp: 1_700_000_000_000 + i } }));
    prev = `m${i}`;
  }
  lines.push(line({ type: "message", id: "m45", parentId: prev, message: { role: "toolResult", toolName: "read", toolCallId: "call-1",
    content: [{ type: "text", text: huge }], timestamp: 1_700_000_000_045 } }));
  await writeFile(join(dir, "tool.jsonl"), Buffer.from([...lines, ""].join("\n")), { mode: 0o600 });
  const pick = await f.selections();
  const base = `${overview}/sessions/${pick("tool")}`;
  const first: any = await (await f.get(base)).json();
  expect(first.transcript).toBeUndefined();
  const tool = first.messages.at(-1);
  expect(tool.role).toBe("toolResult");
  expect(tool.truncated).toBe(true);
  expect(tool.historyContent.cursor).toMatch(/^[A-Za-z0-9_-]{55}$/u);
  expect(JSON.stringify(tool.content).length).toBeLessThan(4096);
  let cursor: string | undefined = tool.historyContent.cursor;
  let output = "";
  for (let i = 0; cursor && i < 64; i++) {
    const response = await f.get(`${base}/content?cursor=${encodeURIComponent(cursor)}`);
    expect(response.status).toBe(200);
    const bytes = await response.text();
    expect(Buffer.byteLength(bytes)).toBeLessThanOrEqual(64 * 1024);
    const chunk = JSON.parse(bytes) as { text: string; nextCursor?: string };
    output += chunk.text;
    cursor = chunk.nextCursor;
  }
  expect(cursor).toBeUndefined();
  expect(output).toBe(huge);
  const older: any = await (await f.get(`${base}?cursor=${encodeURIComponent(first.page.olderCursor)}`)).json();
  expect(String(older.messages[0].content)).toBe("row-0");
  expect(older.transcript).toBeUndefined();
});

linux("flags a journal whose middle line exceeds the scan line budget as truncated", async () => {
  const f = await fixture();
  const line = (value: unknown) => JSON.stringify(value);
  const cwd = join(f.root, "overlong-historical");
  const dir = f.bucket(cwd);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const durable = crypto.randomUUID();
  const lines = [line({ type: "session", version: 3, id: durable, cwd }), line({ type: "session_info", id: "title", name: "overlong" }),
    line({ type: "message", id: "m0", parentId: "title", message: { role: "user", content: "row-0", timestamp: 1_700_000_000_000 } }),
    line({ type: "message", id: "m1", parentId: "m0", message: { role: "user", content: "z".repeat(5 * 1024 * 1024), timestamp: 1_700_000_000_001 } }),
    line({ type: "message", id: "m2", parentId: "m1", message: { role: "user", content: "row-2", timestamp: 1_700_000_000_002 } })];
  await writeFile(join(dir, "overlong.jsonl"), Buffer.from([...lines, ""].join("\n")), { mode: 0o600 });
  const pick = await f.selections();
  const first: any = await (await f.get(`${overview}/sessions/${pick("overlong")}`)).json();
  expect(first.transcript).toEqual({ status: "truncated" });
  // The overlong line is skipped and its successor's parent chain is broken,
  // so only the newest message is reachable; the loss is flagged, not hidden.
  expect(first.messages.map((m: any) => String(m.content))).toEqual(["row-2"]);
  expect(first.page.olderCursor).toBeUndefined();
});

linux("applies latest-branch context edits when paging the journal", async () => {
  const f = await fixture();
  const line = (value: unknown) => JSON.stringify(value);
  const cwd = join(f.root, "edited-historical");
  const dir = f.bucket(cwd);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const durable = crypto.randomUUID();
  const lines = [line({ type: "session", version: 3, id: durable, cwd }), line({ type: "session_info", id: "title", name: "edited" }),
    line({ type: "message", id: "m0", parentId: "title", message: { role: "user", content: "old", timestamp: 1_700_000_000_000 } }),
    line({ type: "message", id: "m1", parentId: "m0", message: { role: "user", content: "removed", timestamp: 1_700_000_000_001 } }),
    line({ type: "context_edit", id: "e0", parentId: "m1", targetId: "m0", replacement: "new" }),
    line({ type: "context_edit", id: "e1", parentId: "e0", targetId: "m1", replacement: null }),
    line({ type: "message", id: "m2", parentId: "e1", message: { role: "user", content: "kept", timestamp: 1_700_000_000_002 } })];
  await writeFile(join(dir, "edited.jsonl"), Buffer.from([...lines, ""].join("\n")), { mode: 0o600 });
  const pick = await f.selections();
  const first: any = await (await f.get(`${overview}/sessions/${pick("edited")}`)).json();
  expect(first.messages.map((m: any) => String(m.content))).toEqual(["new", "kept"]);
  expect(first.transcript).toBeUndefined();
});

linux("expires overview transcript cursors after the index lifetime", async () => {
  const f = await fixture();
  const line = (value: unknown) => JSON.stringify(value);
  const cwd = join(f.root, "expiring-historical");
  const dir = f.bucket(cwd);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const durable = crypto.randomUUID();
  const lines = [line({ type: "session", version: 3, id: durable, cwd }), line({ type: "session_info", id: "title", name: "expiring" })];
  let prev = "title";
  for (let i = 0; i < 50; i++) {
    lines.push(line({ type: "message", id: `m${i}`, parentId: prev, message: { role: "user", content: `row-${i}`, timestamp: 1_700_000_000_000 + i } }));
    prev = `m${i}`;
  }
  await writeFile(join(dir, "expiring.jsonl"), Buffer.from([...lines, ""].join("\n")), { mode: 0o600 });
  const pick = await f.selections();
  const base = `${overview}/sessions/${pick("expiring")}`;
  const first: any = await (await f.get(base)).json();
  const older = first.page.olderCursor as string;
  expect((await f.get(`${base}?cursor=${encodeURIComponent(older)}`)).status).toBe(200);
  const clock = spyOn(Date, "now").mockReturnValue(Date.now() + 6 * 60_000);
  try {
    const expired = await f.get(`${base}?cursor=${encodeURIComponent(older)}`);
    expect(expired.status).toBe(409);
    expect(await expired.json()).toMatchObject({ code: expect.stringMatching(/stale/u) });
  } finally {
    clock.mockRestore();
  }
});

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
