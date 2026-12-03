import { expect, onTestFinished, test } from "bun:test";
import { appendFile, link, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CLI_HISTORY_LIMITS, sessionDirName } from "../src/cli-history.ts";
import { startApp } from "../src/server.ts";
import { addRpcHostRegistration, terminalFixture } from "./terminal-socket-fixture.ts";

const route = "/api/cli-history/delete";
const engine = fileURLToPath(new URL("./session-handoff-engine-fixture.ts", import.meta.url));
const linux = test.skipIf(process.platform !== "linux");
const line = (value: unknown) => `${JSON.stringify(value)}\n`;

async function fixture(terminal?: Awaited<ReturnType<typeof terminalFixture>>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omo-history-delete-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const profile = terminal?.agentDir ?? join(root, "profile");
  const cwd = terminal?.cwd ?? join(root, "work");
  const other = join(root, "other");
  const bucket = (workspace = cwd) => join(profile, "sessions", sessionDirName(workspace));
  await Promise.all([cwd, other, bucket(), bucket(other)].map(path => mkdir(path, { recursive: true, mode: 0o700 })));
  const dataDir = join(root, "web");
  const app = await startApp({
    dataDir, workspaces: [cwd, other], cliAgentDir: profile, engineCommand: [process.execPath, engine],
    port: 0, terminalObserver: false,
  });
  onTestFinished(() => app.stop());
  const origin = app.url.origin;
  const get = (path: string) => fetch(origin + path);
  const token: string = (await (await get("/api/bootstrap")).json()).token;
  const post = (path: string, body: unknown, override: Readonly<Record<string, string>> = {}) =>
    fetch(origin + path, { method: "POST", headers: {
      "Content-Type": "application/json", Origin: origin, "X-OmO-Token": token, ...override,
    }, body: JSON.stringify(body) });
  const catalog = async (workspace?: string): Promise<ReadonlyArray<{ readonly id: string; readonly name: string }>> => {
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
test.skipIf(process.platform !== "linux" || !chromium || typeof Bun.WebView !== "function")(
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
  expect(await results(await f.post(route, { cwd: f.cwd, confirm: true, ids: [id] }))).toEqual([{ id, status: "unverified" }]);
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

  expect(await results(await f.post(route, { cwd: f.cwd, confirm: true, ids: [id] }))).toEqual([{ id, status: "unverified" }]);
  expect(await readFile(source.path)).toEqual(source.bytes);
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

  expect(await results(await f.post(route, { cwd: f.cwd, confirm: true, ids: [id] }))).toEqual([{ id, status: "unverified" }]);
  expect(await readFile(source.path)).toEqual(source.bytes);
});

linux("protects active Web aliases; removing inactive history retains the bookmark but cannot reopen it", async () => {
  const f = await fixture();
  const source = await f.seed("bookmarked");
  const id = await f.pick("bookmarked");
  const resume = await f.post(`/api/cli-history/${id}/resume`, {});
  expect(resume.status).toBe(200);
  const { session: { id: webId } } = await resume.json();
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
