import { expect, onTestFinished, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { appendFile, link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { CLI_HISTORY_LIMITS, CliHistory, historyQuarantineSupported, quarantineCliHistory, sessionDirName } from "../src/cli-history.ts";
import { historyStoreKey, nodeKey } from "../src/cli-history-identity.ts";
import { startApp } from "../src/server.ts";
import { WorkspaceAccess } from "../src/workspace-access.ts";
import { addRpcHostRegistration, terminalFixture } from "./terminal-socket-fixture.ts";

const route = "/api/cli-history/delete";
const engine = fileURLToPath(new URL("./session-handoff-engine-fixture.ts", import.meta.url));
const linux = test.skipIf(process.platform !== "linux");
const windows = test.skipIf(process.platform !== "win32");
const line = (value: unknown) => `${JSON.stringify(value)}\n`;

// Windows refuses to remove directories the app or engine still holds open;
// stop first, then retry briefly instead of failing the test on EBUSY.
async function removeTree(path: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try { await rm(path, { recursive: true, force: true }); return; }
    catch (error) {
      const code = error instanceof Error && "code" in error ? String(error.code) : "";
      if (attempt >= 20 || !["EBUSY", "EPERM", "ENOTEMPTY"].includes(code)) throw error;
      await Bun.sleep(100);
    }
  }
}

async function fixture(terminal?: Awaited<ReturnType<typeof terminalFixture>>, closeTerminal = false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omo-history-delete-")));
  let app: Awaited<ReturnType<typeof startApp>> | undefined;
  onTestFinished(async () => {
    await app?.stop();
    if (closeTerminal) await terminal?.close();
    await removeTree(root);
  });
  const profile = terminal?.agentDir ?? join(root, "profile");
  const cwd = terminal?.cwd ?? join(root, "work");
  const other = join(root, "other");
  const bucket = (workspace = cwd) => join(profile, "sessions", sessionDirName(workspace));
  await Promise.all([cwd, other, bucket(), bucket(other)].map(path => mkdir(path, { recursive: true, mode: 0o700 })));
  const dataDir = join(root, "web");
  app = await startApp({
    dataDir, workspaces: [cwd, other], cliAgentDir: profile, engineCommand: [process.execPath, engine],
    port: 0, terminalObserver: false,
  });
  const origin = app.url.origin;
  const get = (path: string) => fetch(origin + path);
  const token: string = (await (await get("/api/bootstrap")).json()).token;
  const post = (path: string, body: unknown, override: Readonly<Record<string, string>> = {}) =>
    fetch(origin + path, { method: "POST", headers: {
      "Content-Type": "application/json", Origin: origin, "X-OmO-Token": token, ...override,
    }, body: JSON.stringify(body) });
  const catalog = async (workspace?: string): Promise<ReadonlyArray<{
    readonly id: string; readonly name: string; readonly adopted: boolean; readonly webSessionId?: string;
  }>> => {
    const reply = await get(`/api/cli-history${workspace === undefined ? "" : `?cwd=${encodeURIComponent(workspace)}`}`);
    expect(reply.status).toBe(200);
    return (await reply.json()).sessions;
  };
  async function pick(name: string, workspace: string | undefined = cwd) {
    const row = (await catalog(workspace)).find(row => row.name === name);
    if (!row) throw new Error(`Missing seeded history: ${name}`);
    return row.id;
  }
  async function seed(name: string, workspace = cwd, nativeId: string = crypto.randomUUID()) {
    const path = join(bucket(workspace), `${name}.jsonl`);
    const bytes = Buffer.from(line({ type: "session", version: 3, id: nativeId, cwd: workspace }) +
      line({ type: "session_info", id: "title", name }) +
      line({ type: "message", id: "body", parentId: "title", message: { role: "user", content: "完整 bytes 🐋" } }));
    await writeFile(path, bytes, { mode: 0o600 });
    return { path, bytes, nativeId };
  }
  return { origin, root, profile, dataDir, cwd, other, bucket, get, post, catalog, pick, seed };
}

async function results(reply: Response) {
  expect(reply.status).toBe(200);
  const body = await reply.json();
  return body.results;
}

test("requires explicit confirmation and a bounded, distinct, strict opaque selection", async () => {
  const f = await fixture();
  const journal = await f.seed("selected");
  const id = await f.pick("selected");
  const base = { cwd: f.cwd, ids: [id] };
  for (const body of [base, { ...base, confirm: false }, { ...base, confirm: true, ids: [id, id] },
    { ...base, confirm: true, ids: [] }, { ...base, confirm: true, ids: Array.from({ length: 33 }, (_, i) => i.toString(16).padStart(64, "0")) },
    { ...base, confirm: true, ids: [journal.path] }, { ...base, confirm: true, path: journal.path }]) {
    expect((await f.post(route, body)).status).toBe(400);
  }
  expect((await f.post(route, { ...base, confirm: true, extra: "x".repeat(20_000) })).status).toBe(413);
  expect((await f.post(route, { ...base, confirm: true }, { "X-OmO-Token": "invalid" })).status).toBe(403);
  expect((await f.post(route, { ...base, confirm: true }, { Origin: "http://example.invalid" })).status).toBe(403);
  expect(await readFile(journal.path)).toEqual(journal.bytes);
});

linux("deletes only matching scoped selections, reports partial results, and preserves recovery bytes", async () => {
  const f = await fixture();
  const source = await f.seed("remove");
  const second = await f.seed("remove-too");
  const unrelated = await f.seed("keep");
  const foreign = await f.seed("other-workspace", f.other);
  const legacy = (await f.catalog()).find(row => row.name === "remove")?.id;
  if (!legacy) throw new Error("Missing legacy picker result");
  const [removeId, secondId, foreignId] = await Promise.all([f.pick("remove"), f.pick("remove-too"), f.pick("other-workspace", f.other)]);
  const staleId = "1".repeat(64);
  const reply = await f.post(route, { cwd: f.cwd, confirm: true, ids: [foreignId, removeId, legacy, secondId, staleId] });
  const rows = await results(reply);
  expect(rows).toEqual([
    { id: foreignId, status: "stale" }, { id: removeId, status: "deleted" },
    { id: legacy, status: "stale" }, { id: secondId, status: "deleted" }, { id: staleId, status: "stale" },
  ]);
  expect(JSON.stringify(rows)).not.toContain(f.profile);
  expect(JSON.stringify(rows)).not.toContain(source.nativeId);
  expect(JSON.stringify(rows)).not.toContain(basename(source.path));
  const trash = join(f.bucket(), ".omo-web-trash");
  const recovered = new Map<string, Buffer>();
  for (const receipt of await readdir(trash)) {
    const dir = join(trash, receipt);
    const [name] = await readdir(dir);
    recovered.set(name, await readFile(join(dir, name)));
  }
  expect(recovered).toEqual(new Map([["remove.trash", source.bytes], ["remove-too.trash", second.bytes]]));
  expect(await readFile(unrelated.path)).toEqual(unrelated.bytes);
  expect(await readFile(foreign.path)).toEqual(foreign.bytes);
  expect((await f.catalog(f.cwd)).map(row => row.name)).toEqual(["keep"]);
  expect((await f.get(`/api/cli-history/${removeId}`)).status).toBe(404);
});

const chromium = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");
test.skipIf(!["linux", "win32"].includes(process.platform) || !chromium || typeof Bun.WebView !== "function")(
  "CLI history tree requires an explicit destructive action after rectangle or touch selection", async () => {
    const f = await fixture();
    const [source, busy, other] = await Promise.all([f.seed("First"), f.seed("In use"), f.seed("Keep", f.other)]);
    await Promise.all([utimes(source.path, 10, 12), utimes(busy.path, 10, 11)]);
    const chosen = await f.pick("In use");
    expect((await f.post(`/api/cli-history/${chosen}/resume`, {})).status).toBe(200);
    await using browser = new Bun.WebView({ backend: { type: "chrome", path: chromium ?? undefined, url: false }, width: 1440, height: 900 });
    await browser.navigate("about:blank");
    await browser.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
      if (location.origin !== ${JSON.stringify(f.origin)}) return;
      localStorage.setItem("omo-web-language", "en");
      window.cliManagerPosts = [];
      const fetchOriginal = window.fetch.bind(window);
      window.fetch = (url, init) => {
        if (new URL(url, location.href).pathname === ${JSON.stringify(route)}) {
          window.cliManagerPosts.push(JSON.parse(init.body));
        }
        return fetchOriginal(url, init);
      };
    })()` });
    await browser.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await browser.navigate(f.origin);
    const wait = (condition: string) => browser.evaluate(`new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error(${JSON.stringify(condition)})), 5000);
      function next() {
        if (!(${condition})) return requestAnimationFrame(next);
        clearTimeout(timer); resolve(true);
      }
      next();
    })`);
    const click = async (selector: string) => {
      const node = `document.querySelector(${JSON.stringify(selector)})`;
      await browser.evaluate(`${node}.scrollIntoView({block:"center", behavior:"instant"})`);
      await wait(`(() => {
        const r = ${node}.getBoundingClientRect();
        return !${node}.disabled && ${node}.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      })()`);
      const { x, y } = await browser.evaluate<{ x: number; y: number }>(`(() => {
        const r = ${node}.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      })()`);
      await browser.cdp("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
      await browser.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
    };
    await wait('document.querySelector("#connection").dataset.state === "online"');
    await browser.click("#cli-history-button");
    expect(await browser.evaluate('performance.getEntriesByType("resource").filter(r => new URL(r.name).pathname === "/api/cli-history").length')).toBe(0);
    await browser.click(`#cli-history-tree [data-directory=${JSON.stringify(f.cwd)}]`);
    const list = "#cli-history-list";
    await wait(`document.querySelectorAll("${list} input:enabled").length === 2`);
    const listedIds = await browser.evaluate<string[]>(`[...document.querySelectorAll("${list} .cli-history-row")].map(row => row.dataset.cliHistoryRow)`);
    const points = await browser.evaluate<Array<{ x: number; y: number }>>(`(() => {
      const rows = [...document.querySelectorAll("${list} .cli-history-row")].map(row => row.getBoundingClientRect());
      return [{ x: rows[0].left + 52, y: rows[0].top + 5 }, { x: rows[1].right - 17, y: rows[1].bottom - 5 }];
    })()`);
    const [from, to] = points;
    if (!from || !to) throw new Error("Missing selection bounds");
    await browser.cdp("Input.dispatchMouseEvent", { type: "mousePressed", ...from, button: "left", buttons: 1, clickCount: 1 });
    await browser.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...to, button: "left", buttons: 1 });
    expect(await browser.evaluate('document.querySelector("#cli-history-marquee").checkVisibility()')).toBe(true);
    await browser.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", ...to, button: "left", buttons: 0, clickCount: 1 });
    await wait(`document.querySelectorAll("${list} input:checked").length === 2`);
    expect(await browser.evaluate(`[
      window.cliManagerPosts.length,
      document.querySelector("#cli-history-record").hidden,
      getSelection().toString()
    ]`)).toEqual([0, true, ""]);
    await click("#cli-history-remove");
    expect(await browser.evaluate(`[
      document.querySelector("#cli-history-confirm").matches(":modal"), document.activeElement.id
    ]`)).toEqual([true, "cli-history-confirm-cancel"]);
    await browser.press("Escape");
    expect(await browser.evaluate("window.cliManagerPosts")).toEqual([]);
    await browser.resize(390, 500);
    await browser.cdp("Emulation.setTouchEmulationEnabled", { enabled: true });
    await browser.evaluate(`document.querySelector('#cli-history-dialog').scrollTop = document.querySelector('#cli-history-dialog').scrollHeight`);
    expect(await browser.evaluate(`(() => {
      const close = document.querySelector('#cli-history-title-close');
      const { x, y, width, height } = close.getBoundingClientRect();
      return close.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    })()`)).toBe(true);
    const target = await browser.evaluate<{ x: number; y: number }>(`(() => {
      const label = document.querySelector("${list} label");
      label.scrollIntoView({block:"center", behavior:"instant"});
      const r = label.getBoundingClientRect();
      return {x: r.x + r.width / 2, y: r.y + r.height / 2};
    })()`);
    await browser.cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [target] });
    await browser.cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await wait(`document.querySelectorAll("${list} input:checked").length === 1`);
    await browser.cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [target] });
    await browser.cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await wait(`document.querySelectorAll("${list} input:checked").length === 2`);
    const evidence = process.env.OMO_CLI_MANAGER_EVIDENCE;
    if (evidence) await Bun.write(join(evidence, "cli-manager-mobile.png"), await browser.screenshot());
    await browser.resize(1440, 900);
    await click("#cli-history-remove");
    await click("#cli-history-confirm-remove");
    await wait('document.querySelector("#cli-history-removal-failures li")?.textContent.includes("In use")');
    await wait(`document.querySelectorAll("${list} .cli-history-row").length === 1`);
    if (evidence) await Bun.write(join(evidence, "cli-manager-desktop.png"), await browser.screenshot());
    expect(await browser.evaluate("window.cliManagerPosts")).toEqual([{ cwd: f.cwd, ids: listedIds, confirm: true }]);
    const [receipt] = await readdir(join(f.bucket(), ".omo-web-trash"));
    expect(await readFile(join(f.bucket(), ".omo-web-trash", receipt, "First.trash"))).toEqual(source.bytes);
    expect(await readFile(busy.path)).toEqual(busy.bytes);
    expect(await readFile(other.path)).toEqual(other.bytes);
  }, 30000);

linux("refuses a replaced inode, an edited journal, a symlink, a hard link, and duplicate native identities", async () => {
  const f = await fixture();
  const records = await Promise.all(["replace", "edit", "symlink", "hard", "duplicate"].map(name => f.seed(name)));
  const options = await f.catalog(f.cwd);
  const ids = records.map(record => options.find(row => row.name === basename(record.path, ".jsonl"))?.id);
  expect(ids.every(Boolean)).toBe(true);
  const [replaced, edited, linked, hard, duplicated] = records;
  await rename(replaced.path, `${replaced.path}.old`);
  await writeFile(replaced.path, replaced.bytes, { mode: 0o600 });
  await appendFile(edited.path, "\n");
  await rename(linked.path, `${linked.path}.old`);
  await symlink(`${linked.path}.old`, linked.path);
  await link(hard.path, `${hard.path}.backup`);
  const duplicate = await f.seed("duplicate-copy", f.cwd, duplicated.nativeId);

  expect(await results(await f.post(route, { cwd: f.cwd, confirm: true, ids }))).toEqual(
    ["stale", "stale", "unsafe", "unsafe", "unsafe"].map((status, index) => ({ id: ids[index], status })),
  );
  for (const file of records.filter(record => record !== edited).concat(duplicate)) {
    expect(await readFile(file.path)).toEqual(file.bytes);
  }
  expect(await readFile(edited.path)).toEqual(Buffer.concat([edited.bytes, Buffer.from("\n")]));
});

linux("refuses an unsafe quarantine directory without moving the source or touching its target", async () => {
  const f = await fixture();
  const source = await f.seed("protected");
  const outside = join(f.root, "outside");
  await mkdir(outside);
  await symlink(outside, join(f.bucket(), ".omo-web-trash"));
  const id = await f.pick("protected");
  expect(await results(await f.post(route, { cwd: f.cwd, confirm: true, ids: [id] }))).toEqual([{ id, status: "unsafe" }]);
  expect(await readFile(source.path)).toEqual(source.bytes);
  expect(await readdir(outside)).toEqual([]);
});

linux("rejects a reused bucket path and a reused workspace path even when the original journal is present", async () => {
  const f = await fixture();
  const source = await f.seed("bucket-replaced");
  const id = await f.pick("bucket-replaced");
  const oldBucket = `${f.bucket()}.old`;
  await rename(f.bucket(), oldBucket);
  await mkdir(f.bucket(), { mode: 0o700 });
  await rename(join(oldBucket, basename(source.path)), source.path);
  const remove = (selection: string) => f.post(route, { cwd: f.cwd, confirm: true, ids: [selection] });
  expect(await results(await remove(id))).toEqual([{ id, status: "stale" }]);

  const nextId = await f.pick("bucket-replaced");
  await rename(f.cwd, `${f.cwd}.old`);
  await mkdir(f.cwd);
  expect((await remove(nextId)).status).toBe(403);
  expect(await readFile(source.path)).toEqual(source.bytes);
});

linux("refuses deletion when the exact bucket has more journals than the uniqueness budget", async () => {
  const f = await fixture();
  const source = await f.seed("bounded");
  const id = await f.pick("bounded");
  // Entries beyond the catalog cutoff could contain another copy of this
  // durable id; this directory must not be treated as exhaustively scanned.
  for (let i = 0; i < CLI_HISTORY_LIMITS.maxFilesPerDir; i++) {
    await writeFile(join(f.bucket(), `z-extra-${i}.jsonl`), "");
  }
  expect(await results(await f.post(route, { cwd: f.cwd, confirm: true, ids: [id] }))).toEqual([{ id, status: "unverified", reason: "scan-budget" }]);
  expect(await readFile(source.path)).toEqual(source.bytes);
});

linux("denies Native leases and observed terminal writers even if the Web has not attached", async () => {
  const terminal = await terminalFixture();
  onTestFinished(() => terminal.close());
  const f = await fixture(terminal);
  const registered = await f.seed("registered", f.cwd, terminal.state.durable);
  const held = await f.seed("leased");
  const leaseDir = join(f.bucket(), "session-holders", encodeURIComponent(held.nativeId));
  const lease = join(leaseDir, `${process.pid}.json`);
  await mkdir(leaseDir, { recursive: true, mode: 0o700 });
  await writeFile(lease, line({ pid: process.pid, processStartedAtMs: Date.now(), cwd: f.cwd }));
  const [registeredId, heldId] = await Promise.all([f.pick("registered"), f.pick("leased")]);

  expect(await results(await f.post(route, { cwd: f.cwd, confirm: true, ids: [registeredId, heldId] }))).toEqual(
    [registeredId, heldId].map(id => ({ id, status: "in_use" })),
  );
  expect(await readFile(registered.path)).toEqual(registered.bytes);
  expect(await readFile(held.path)).toEqual(held.bytes);
  expect(await readdir(leaseDir)).toEqual([`${process.pid}.json`]);
});

linux("leaves the journal alone if a registry writer cannot be verified", async () => {
  const terminal = await terminalFixture();
  onTestFinished(() => terminal.close());
  const f = await fixture(terminal);
  const source = await f.seed("unknown-owner");
  const id = await f.pick("unknown-owner");
  terminal.state.wrongInstance = true;

  expect(await results(await f.post(route, { cwd: f.cwd, confirm: true, ids: [id] }))).toEqual([{ id, status: "unverified", reason: "terminal-mismatch" }]);
  expect(await readFile(source.path)).toEqual(source.bytes);
});

linux("ignores abandoned terminal records without bypassing a live holder or unknown registration", async () => {
  const terminal = await terminalFixture();
  const f = await fixture(terminal, true);
  const instance = randomUUID();
  const digest = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 16);
  const socket = join(dirname(terminal.socket), `t-${digest(instance)}.sock`);
  const shard = join(terminal.registry, digest(socket));
  const generation = join(shard, "generations", instance, "host.pid");
  const pointer = join(shard, "host.pid");
  await mkdir(dirname(generation), { recursive: true, mode: 0o700 });
  const socketWriter = Bun.spawn([process.execPath, "-e", `
    const {createServer} = require('node:net'), {chmodSync} = require('node:fs');
    createServer().listen(${JSON.stringify(socket)}, () => {
      chmodSync(${JSON.stringify(socket)}, 0o600);
      process.kill(process.pid, 'SIGKILL');
    });
  `]);
  await socketWriter.exited;
  expect((await lstat(socket)).isSocket()).toBe(true);
  const startTime = "2026-11-25T10:00:00.000Z";
  const register = (pid: number) => {
    const writer = { pid, startTime };
    return Promise.all([
      writeFile(pointer, line({ layout: 2, instance_id: instance, generation_dir: `generations/${instance}`, writer }), { mode: 0o600 }),
      writeFile(generation, line({ instance_id: instance, generation: 0, launchProfileId: "tui",
        pid, processStartTime: startTime, socket, writer }), { mode: 0o600 }),
    ]);
  };
  await register(socketWriter.pid);
  const empty = join(terminal.registry, digest("empty retired shard"));
  await mkdir(empty, { mode: 0o700 });
  const rpc = await addRpcHostRegistration(f.profile);
  await rm(rpc.pointer);
  await rm(rpc.generationDir, { recursive: true });
  await mkdir(join(rpc.registryDir, "reservations"), { mode: 0o700 });

  const alive = await f.seed("live-writer", f.cwd, terminal.state.durable);
  const expired = await f.seed("old-writer");
  const [aliveId, expiredId] = await Promise.all([f.pick("live-writer"), f.pick("old-writer")]);
  const remove = async (...ids: string[]) => results(await f.post(route, { cwd: f.cwd, confirm: true, ids }));
  await register(process.pid);
  expect(await remove(expiredId)).toEqual([{ id: expiredId, status: "unverified", reason: "registration-unverified" }]);
  expect(await readFile(expired.path)).toEqual(expired.bytes);
  await register(socketWriter.pid);
  const parked = join(shard, "handover-parked");
  await mkdir(parked, { mode: 0o700 });
  await writeFile(join(parked, "held"), "unfinished handover", { mode: 0o600 });
  expect(await remove(expiredId)).toEqual([{ id: expiredId, status: "unverified", reason: "registration-unverified" }]);
  expect(await readFile(expired.path)).toEqual(expired.bytes);
  await rm(join(parked, "held"));
  const unknown = join(empty, "unexpected");
  await writeFile(unknown, "not a recognized tombstone");
  expect(await remove(expiredId)).toEqual([{ id: expiredId, status: "unverified", reason: "registration-unverified" }]);
  await rm(unknown);
  expect(await remove(aliveId, expiredId)).toEqual([{ id: aliveId, status: "in_use" }, { id: expiredId, status: "deleted" }]);
  expect(await readFile(alive.path)).toEqual(alive.bytes);
  expect(await Bun.file(expired.path).exists()).toBe(false);
  const trash = join(f.bucket(), ".omo-web-trash");
  const [receipt] = await readdir(trash);
  expect(await readFile(join(trash, receipt, "old-writer.trash"))).toEqual(expired.bytes);
  expect((await lstat(socket)).isSocket()).toBe(true);
});

linux("deletes unrelated history while a stopped RPC shard retains a parked session", async () => {
  const f = await fixture();
  const parked = await f.seed("parked-owner");
  const idle = await f.seed("idle-next-to-parked");
  const rpc = await addRpcHostRegistration(f.profile);
  await rm(rpc.pointer);
  await rm(rpc.generationDir, { recursive: true });
  const records = join(rpc.registryDir, "handover-parked");
  await mkdir(join(rpc.registryDir, "reservations"), { mode: 0o700 });
  await mkdir(records, { mode: 0o700 });
  const key = createHash("sha256").update(parked.path).digest("hex").slice(0, 16);
  await writeFile(join(records, `${key}.json`), line({ sessionPath: parked.path, durableSessionId: parked.nativeId,
    cwd: f.cwd, retainOnDisconnect: true, listing: { archived: false, settled: false } }), { mode: 0o600 });

  const [parkedId, idleId] = await Promise.all([f.pick("parked-owner"), f.pick("idle-next-to-parked")]);
  expect(await results(await f.post(route, { cwd: f.cwd, confirm: true, ids: [parkedId, idleId] }))).toEqual([
    { id: parkedId, status: "in_use", reason: "rpc-parked" }, { id: idleId, status: "deleted" },
  ]);
  expect(await readFile(parked.path)).toEqual(parked.bytes);
  expect(await Bun.file(idle.path).exists()).toBe(false);
});

linux("does not infer ownership from an unbound parked RPC record", async () => {
  const f = await fixture();
  const idle = await f.seed("idle-next-to-invalid-record");
  const id = await f.pick("idle-next-to-invalid-record");
  const rpc = await addRpcHostRegistration(f.profile);
  await rm(rpc.pointer);
  await rm(rpc.generationDir, { recursive: true });
  const records = join(rpc.registryDir, "handover-parked");
  await mkdir(join(rpc.registryDir, "reservations"), { mode: 0o700 });
  await mkdir(records, { mode: 0o700 });
  await writeFile(join(records, "0000000000000000.json"), line({ sessionPath: idle.path, retainOnDisconnect: true }), { mode: 0o600 });

  expect(await results(await f.post(route, { cwd: f.cwd, confirm: true, ids: [id] }))).toEqual([
    { id, status: "unverified", reason: "registration-unverified" },
  ]);
  expect(await readFile(idle.path)).toEqual(idle.bytes);
});

linux("deletes the batch after the terminal registry settles during the owner probe", async () => {
  const terminal = await terminalFixture();
  onTestFinished(() => terminal.close());
  const f = await fixture(terminal);
  // Transient registry after startup: an rpc_host registration lands while
  // the owner probe is running. The batch must settle on the stable
  // registry instead of reporting every row unverified; live-owner
  // (in_use) treatment is unchanged (see the lease test above).
  let added = false;
  terminal.state.beforeListSessions = async () => {
    if (added) return;
    added = true;
    await addRpcHostRegistration(terminal.agentDir);
  };
  const first = await f.seed("settled-one");
  const second = await f.seed("settled-two");
  const [firstId, secondId] = await Promise.all([f.pick("settled-one"), f.pick("settled-two")]);
  expect(await results(await f.post(route, { cwd: f.cwd, confirm: true, ids: [firstId, secondId] }))).toEqual([
    { id: firstId, status: "deleted" }, { id: secondId, status: "deleted" },
  ]);
  expect(added).toBe(true);
  const trash = join(f.bucket(), ".omo-web-trash");
  const recovered = new Set<string>();
  for (const receipt of await readdir(trash)) {
    for (const name of await readdir(join(trash, receipt))) {
      recovered.add(await readFile(join(trash, receipt, name), "utf8"));
    }
  }
  expect(recovered.has(first.bytes.toString())).toBe(true);
  expect(recovered.has(second.bytes.toString())).toBe(true);
});
linux("does not treat an endpoint-shaped symlink in the Native registry as proof of no writer", async () => {
  const terminal = await terminalFixture();
  onTestFinished(() => terminal.close());
  const f = await fixture(terminal);
  const source = await f.seed("linked-registry");
  const id = await f.pick("linked-registry");
  const aside = `${terminal.endpoint}.old`;
  await rename(terminal.endpoint, aside);
  await symlink(aside, terminal.endpoint);

  expect(await results(await f.post(route, { cwd: f.cwd, confirm: true, ids: [id] }))).toEqual([{ id, status: "unverified", reason: "registry-unverified" }]);
  expect(await readFile(source.path)).toEqual(source.bytes);
});

linux("protects active Web aliases; removing inactive history retains the bookmark but cannot reopen it", async () => {
  const f = await fixture();
  const source = await f.seed("bookmarked");
  const id = await f.pick("bookmarked");
  const resume = await f.post(`/api/cli-history/${id}/resume`, {});
  expect(resume.status).toBe(200);
  const { session: { id: webId } } = await resume.json();
  expect((await f.catalog(f.cwd)).find(row => row.id === id)).toMatchObject({ name: "bookmarked", adopted: true, webSessionId: webId });
  expect((await f.catalog()).find(row => row.id === id)).not.toHaveProperty("webSessionId");
  const actions = `/api/sessions/${webId}/actions`;
  const remove = async (selection: string) => results(await f.post(route, { cwd: f.cwd, confirm: true, ids: [selection] }));
  expect(await remove(id)).toEqual([{ id, status: "in_use" }]);
  expect(await readFile(source.path)).toEqual(source.bytes);
  expect((await f.post(`/api/sessions/${webId}/handoff`, {})).status).toBe(200);

  expect(await remove(id)).toEqual([{ id, status: "stale" }]); // Native handoff writes a release record.
  const fresh = await f.pick("bookmarked");
  expect(await remove(fresh)).toEqual([{ id: fresh, status: "deleted" }]);
  const indexPath = join(f.dataDir, "sessions", `${webId}.json`);
  const indexBefore = await readFile(indexPath);
  expect(await (await f.get("/api/sessions")).json()).toMatchObject({ sessions: [{ id: webId, active: false }] });
  const reopened = await f.post(actions, { action: "resume" });
  expect(await reopened.json()).toMatchObject({ code: "resume_source_changed" });
  expect(await readFile(indexPath)).toEqual(indexBefore);
  expect(await (await f.catalog(f.cwd))).toEqual([]);
});

linux("simultaneous Web resume and deletion cannot both succeed on the same source", async () => {
  const f = await fixture();
  const source = await f.seed("race");
  const id = await f.pick("race");
  const [resume, removal] = await Promise.all([
    f.post(`/api/cli-history/${id}/resume`, {}),
    f.post(route, { cwd: f.cwd, confirm: true, ids: [id] }),
  ]);
  const rows = await results(removal);
  if (resume.ok) {
    expect(rows).toEqual([{ id, status: "in_use" }]);
    expect(await readFile(source.path)).toEqual(source.bytes);
  } else {
    expect([404, 409]).toContain(resume.status);
    expect(rows).toEqual([{ id, status: "deleted" }]);
    expect(await Bun.file(source.path).exists()).toBe(false);
  }
});

test("scoped listing binds delete rows to verified profile identity without breaking Linux workspace pinning", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omo-history-profile-key-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const profile = join(root, "profile");
  const base = join(profile, "sessions");
  const cwd = join(root, "work");
  const bucket = join(base, sessionDirName(cwd));
  await Promise.all([cwd, bucket].map(path => mkdir(path, { recursive: true, mode: 0o700 })));
  const nativeId = crypto.randomUUID();
  const journalPath = join(bucket, "scoped.jsonl");
  const bytes = Buffer.from(line({ type: "session", version: 3, id: nativeId, cwd }) +
    line({ type: "session_info", id: "title", name: "scoped" }) +
    line({ type: "message", id: "body", parentId: "title", message: { role: "user", content: "hello" } }));
  await writeFile(journalPath, bytes, { mode: 0o600 });

  const workspaces = await WorkspaceAccess.fromConfig([cwd]);
  const workspaceKey = await workspaces.exact(cwd);
  expect(workspaceKey).toBeDefined();
  const history = new CliHistory(profile, workspaces);

  const unscoped = await history.listWithIds();
  expect(unscoped.available).toBe(true);
  expect(unscoped.sessions).toHaveLength(1);
  expect(unscoped.sessions[0]?.journal).toBeUndefined();

  const scoped = await history.listWithIds({ root: cwd, workspaceKey });
  expect(scoped.available).toBe(true);
  expect(scoped.sessions).toHaveLength(1);
  const row = scoped.sessions[0]!;
  const expectedProfileKey = historyStoreKey(await lstat(profile, { bigint: true }), await lstat(base, { bigint: true }));
  expect(expectedProfileKey).toBeDefined();
  expect(row.workspaceKey).toBe(workspaceKey);
  expect(row.journal?.profileKey).toBe(expectedProfileKey);

  if (historyQuarantineSupported()) {
    const inventory = await history.deletionInventory(cwd);
    expect(typeof inventory).toBe("object");
    if (typeof inventory !== "object") throw new Error("Expected deletion inventory");
    expect(row.journal?.profileKey).toBe(inventory.profileKey);
    expect(row.journal?.bucketKey).toBe(nodeKey(inventory.identity));

    if (process.platform === "linux") {
      await rename(cwd, `${cwd}.old`);
      await mkdir(cwd, { mode: 0o700 });
      expect(quarantineCliHistory(row, inventory)).toBe("stale");
      expect(await readFile(journalPath)).toEqual(bytes);
    }
  }

  // Negative: a symlinked sessions store must never yield a fabricated profileKey or deletable journal binding.
  const linkedProfile = join(root, "linked-profile");
  const realSessions = join(root, "real-sessions");
  const linkedCwd = join(root, "linked-work");
  const linkedBucket = join(realSessions, sessionDirName(linkedCwd));
  await Promise.all([linkedProfile, linkedCwd, linkedBucket].map(path => mkdir(path, { recursive: true, mode: 0o700 })));
  await symlink(realSessions, join(linkedProfile, "sessions"), process.platform === "win32" ? "junction" : "dir");
  const linkedNativeId = crypto.randomUUID();
  await writeFile(join(linkedBucket, "linked.jsonl"),
    line({ type: "session", version: 3, id: linkedNativeId, cwd: linkedCwd }) +
    line({ type: "session_info", id: "title", name: "linked" }), { mode: 0o600 });
  const linkedWorkspaces = await WorkspaceAccess.fromConfig([linkedCwd]);
  const linkedKey = await linkedWorkspaces.exact(linkedCwd);
  const linkedScoped = await new CliHistory(linkedProfile, linkedWorkspaces).listWithIds({ root: linkedCwd, workspaceKey: linkedKey });
  expect(linkedScoped.sessions.every(item => item.journal === undefined)).toBe(true);
});

linux("invalidates a scoped delete selection when the profile store is replaced around the same bucket", async () => {
  const f = await fixture();
  const source = await f.seed("profile-replaced");
  const staleId = await f.pick("profile-replaced");
  const base = join(f.profile, "sessions");
  const oldBase = `${base}.old`;
  await rename(base, oldBase);
  await mkdir(base, { mode: 0o700 });
  await rename(join(oldBase, basename(f.bucket())), f.bucket());

  expect(await results(await f.post(route, { cwd: f.cwd, confirm: true, ids: [staleId] }))).toEqual([
    { id: staleId, status: "stale" },
  ]);
  expect(await readFile(source.path)).toEqual(source.bytes);

  const freshId = await f.pick("profile-replaced");
  expect(freshId).not.toBe(staleId);
  expect(await results(await f.post(route, { cwd: f.cwd, confirm: true, ids: [freshId] }))).toEqual([
    { id: freshId, status: "deleted" },
  ]);
  expect(await Bun.file(source.path).exists()).toBe(false);
});

windows("Windows deletes idle scoped CLI history selections and rejects replaced profile stores", async () => {
  const f = await fixture();
  const registry = join(f.profile, "rpc-host-daemon");
  await mkdir(registry);
  await writeFile(join(registry, "layout.json"), JSON.stringify({ layout: 2, dir: "0123456789abcdef" }));
  const healthy = await f.seed("healthy-win");
  const guarded = await f.seed("profile-replaced-win");
  const [healthyId, staleId] = await Promise.all([f.pick("healthy-win"), f.pick("profile-replaced-win")]);

  expect(await results(await f.post(route, { cwd: f.cwd, confirm: true, ids: [healthyId] }))).toEqual([
    { id: healthyId, status: "deleted" },
  ]);
  expect(await Bun.file(healthy.path).exists()).toBe(false);
  const trash = join(f.bucket(), ".omo-web-trash");
  const [receipt] = await readdir(trash);
  expect(await readFile(join(trash, receipt, "healthy-win.trash"))).toEqual(healthy.bytes);

  const registration = join(registry, "0123456789abcdef");
  await mkdir(registration);
  expect(await results(await f.post(route, { cwd: f.cwd, confirm: true, ids: [staleId] }))).toEqual([
    { id: staleId, status: "unverified", reason: "registration-unverified" },
  ]);
  expect(await readFile(guarded.path)).toEqual(guarded.bytes);
  await rm(registration, { recursive: true });

  const base = join(f.profile, "sessions");
  const oldBase = `${base}.old`;
  await rename(base, oldBase);
  await mkdir(base);
  await rename(join(oldBase, basename(f.bucket())), f.bucket());
  expect(await results(await f.post(route, { cwd: f.cwd, confirm: true, ids: [staleId] }))).toEqual([
    { id: staleId, status: "stale" },
  ]);
  expect(await readFile(guarded.path)).toEqual(guarded.bytes);
}, 45_000);

windows("live Windows Named Pipe protects its journal without blocking an unrelated idle journal", async () => {
  const terminal = await terminalFixture();
  const f = await fixture(terminal, true);
  await addRpcHostRegistration(f.profile);
  terminal.state.beforeProtocolReply = () => mkdir(join(dirname(terminal.agentDir), "unrelated-child"), { recursive: true }).then(() => {});
  const retiredSocket = join(f.profile, "rpc", "shards", "p-0123456789abcdef.sock");
  const retiredName = createHash("sha256").update(win32.normalize(retiredSocket).toLowerCase()).digest("hex").slice(0, 16);
  const retired = join(terminal.registry, retiredName);
  await Promise.all([dirname(retiredSocket), ...["generations", "reservations", "handover-parked"]
    .map(part => join(retired, part))].map(path => mkdir(path, { recursive: true })));
  await writeFile(join(retired, "endpoint.json"), JSON.stringify({
    layout: 2, registry_version: 1, endpoint_kind: "rpc_host", socket: retiredSocket, created_at: new Date().toISOString(),
  }));
  const busy = await f.seed("named-pipe-owner", f.cwd, terminal.state.durable);
  const parked = await f.seed("named-pipe-parked");
  const leased = await f.seed("rpc-host-lease");
  const lease = join(f.bucket(), "session-holders", encodeURIComponent(leased.nativeId));
  await mkdir(lease, { recursive: true });
  await writeFile(join(lease, `${process.pid}.json`), line({ pid: process.pid, cwd: f.cwd }));
  const parkedName = createHash("sha256").update(parked.path).digest("hex").slice(0, 16);
  await writeFile(join(retired, "handover-parked", `${parkedName}.json`), line({ sessionPath: parked.path,
    durableSessionId: parked.nativeId, retainOnDisconnect: true }));
  const idle = await f.seed("named-pipe-idle");
  const [busyId, idleId, parkedId, leasedId] = await Promise.all([f.pick("named-pipe-owner"), f.pick("named-pipe-idle"),
    f.pick("named-pipe-parked"), f.pick("rpc-host-lease")]);
  expect(await results(await f.post(route, { cwd: f.cwd, confirm: true, ids: [busyId, idleId, parkedId, leasedId] }))).toEqual([
    { id: busyId, status: "in_use" }, { id: idleId, status: "deleted" }, { id: parkedId, status: "in_use", reason: "rpc-parked" },
    { id: leasedId, status: "in_use" },
  ]);
  expect(await readFile(busy.path)).toEqual(busy.bytes);
  expect(await readFile(parked.path)).toEqual(parked.bytes);
  expect(await readFile(leased.path)).toEqual(leased.bytes);
  expect(await Bun.file(idle.path).exists()).toBe(false);
  expect(terminal.trace.map(row => [row.type, row.observe])).toEqual([
    ["get_protocol_info", true], ["list_sessions", true],
  ]);

  const stillIdle = await f.seed("pipe-identity-mismatch");
  const stillIdleId = await f.pick("pipe-identity-mismatch");
  terminal.state.wrongInstance = true;
  expect(await results(await f.post(route, { cwd: f.cwd, confirm: true, ids: [stillIdleId] }))).toEqual([
    { id: stillIdleId, status: "unverified", reason: "terminal-mismatch" },
  ]);
  expect(await readFile(stillIdle.path)).toEqual(stillIdle.bytes);
}, 45_000);
