import { expect, onTestFinished, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startApp } from "../src/server.ts";

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omo-close-http-")));
  const cwd = join(root, "workspace");
  const dataDir = join(root, "web");
  const path = (id: string) => `/api/sessions/${id}`;
  await mkdir(cwd);
  const app = await startApp({ dataDir, workspaces: [cwd], port: 0,
    engineCommand: [process.execPath, fileURLToPath(new URL("./session-close-engine-fixture.ts", import.meta.url)), root] });
  const get = (path: string) => fetch(new URL(path, app.url));
  const { token } = await (await get("/api/bootstrap")).json();
  const post = (path: string, body: unknown, authenticated = true) => fetch(new URL(path, app.url), {
    method: "POST", headers: { Origin: app.url.origin, "Content-Type": "application/json",
      ...(authenticated ? { "X-OmO-Token": token } : {}) }, body: JSON.stringify(body),
  });
  const release = (gate: string) => Bun.write(join(root, gate), "");
  onTestFinished(async () => {
    await Promise.all(["finish-close", "finish-command", "finish-messages", "finish-reopen", "finish-prompt"].map(release));
    await app.stop();
    await rm(root, { recursive: true, force: true });
  });
  return {
    get, post, path, release,
    action: (id: string, body: object) => post(`${path(id)}/actions`, body),
    async create(name: string) {
      const response = await post("/api/sessions", { cwd, name });
      expect(response.status).toBe(201);
      return String((await response.json()).session.id);
    },
    files: (id: string) => Promise.all(["json", "jsonl"].map(ext => Bun.file(join(dataDir, "sessions", `${id}.${ext}`)).text())),
    calls: async () => (await Bun.file(join(root, "rpc")).text()).trim().split("\n"),
    async waitForCall(type: string, occurrence = 1) {
      const trace = Bun.file(join(root, "rpc"));
      for (let i = 0; i < 200; i++) {
        if ((await trace.text()).split("\n").filter(line => line.startsWith(`${type} `)).length >= occurrence) return;
        await Bun.sleep(5);
      }
      throw Error(`No Native request for ${type}`);
    },
  };
}

const close = { action: "close" };
const prompt = { action: "prompt", message: "Start streaming" };
const expectClosed = async (response: Response, id: string) => {
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ result: {}, session: { id, active: false, running: false } });
};

test("busy and queued close clears before abort, proves the turn ended, then closes only the target", async () => {
  const f = await fixture();
  const id = await f.create("target");
  const sibling = await f.create("sibling");
  expect((await f.action(id, prompt)).status).toBe(200);
  expect((await f.action(id, { ...prompt, mode: "follow_up" })).status).toBe(200);
  const files = await f.files(id);
  const before = await f.calls();
  const targetRoute = before[0].split(" ")[1];
  await expectClosed(await f.action(id, close), id);
  expect((await f.calls()).slice(before.length)).toEqual(
    ["get_state", "clear_queue", "abort", "get_state", "close_session"].map(type => `${type} ${targetRoute}`));
  expect((await (await f.get("/api/sessions")).json()).sessions).toEqual(expect.arrayContaining([
    expect.objectContaining({ id, active: false, running: false }),
    expect.objectContaining({ id: sibling, active: true }),
  ]));
  expect(await f.files(id)).toEqual(files);
  const closedCalls = await f.calls();
  await expectClosed(await f.action(id, close), id);
  expect(await f.calls()).toEqual(closedCalls);
  const reopened = await f.action(id, { action: "resume" });
  expect(reopened.status).toBe(200);
  expect((await reopened.json()).session).toMatchObject({ id, active: true });
  expect(await (await f.get(f.path(id))).json()).toMatchObject({
    messages: [{ content: "Original journal" }], state: { pendingMessageCount: 0 },
  });
  expect(await f.files(id)).toEqual(files);
});

test("idle close skips abort, and endpoint requires token, known Web ID and strict body", async () => {
  const f = await fixture();
  const id = await f.create("idle");
  const before = await f.calls();
  expect((await f.post(`${f.path(id)}/actions`, close, false)).status).toBe(403);
  expect((await f.action(id, { ...close, sessionId: "provided-by-browser" })).status).toBe(400);
  expect((await f.action(crypto.randomUUID(), close)).status).toBe(404);
  expect(await f.calls()).toEqual(before);
  const events = (await f.get("/api/events")).body?.getReader();
  if (!events) throw Error("Missing SSE response body");
  const decoder = new TextDecoder();
  try {
    expect(decoder.decode((await events.read()).value)).toContain('"type":"ready"');
    await expectClosed(await f.action(id, close), id);
    expect(decoder.decode((await events.read()).value)).toContain('"type":"sessions"');
  } finally {
    await events.cancel();
  }
  expect((await f.calls()).slice(before.length).map(call => call.split(" ")[0])).toEqual(["get_state", "close_session"]);
});

test.each([
  ["queue-refused", "queue_refused", ["get_state", "clear_queue"]],
  ["abort-refused", "abort_refused", ["get_state", "abort"]],
  ["still-running", "session_busy", ["get_state", "abort", "get_state"]],
  ["close-refused", "close_refused", ["get_state", "abort", "get_state", "close_session"]],
] as const)("%s leaves the row open without a confirmed receipt", async (name, code, expected) => {
  const f = await fixture();
  const id = await f.create(name);
  expect((await f.action(id, prompt)).status).toBe(200);
  if (name === "queue-refused") expect((await f.action(id, { ...prompt, mode: "follow_up" })).status).toBe(200);
  const before = await f.calls();
  const response = await f.action(id, close);
  expect(response.status).toBe(409);
  expect((await response.json()).code).toBe(code);
  expect((await f.calls()).slice(before.length).map(call => call.split(" ")[0])).toEqual([...expected]);
  expect((await (await f.get("/api/sessions")).json()).sessions).toMatchObject([{ id, active: true }]);
});

test("Native compaction alone is enough to require abort", async () => {
  const f = await fixture();
  const id = await f.create("compacting");
  expect((await f.action(id, prompt)).status).toBe(200);
  const before = await f.calls();
  await expectClosed(await f.action(id, close), id);
  expect((await f.calls()).slice(before.length).map(call => call.split(" ")[0]))
    .toEqual(["get_state", "abort", "get_state", "close_session"]);
});

test("a transport disconnect during close does not return a confirmed receipt", async () => {
  const f = await fixture();
  const id = await f.create("broken-transport");
  const response = await f.action(id, close);
  expect(response.status).toBe(503);
  expect(await response.json()).not.toHaveProperty("session");
});

test("late close acknowledgement cannot remove a replacement binding", async () => {
  const f = await fixture();
  const id = await f.create("replaced-before-ack");
  const response = await f.action(id, close);
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ code: "session_changed" });
  expect((await (await f.get("/api/sessions")).json()).sessions).toMatchObject([{ id, active: true }]);
});

test("close invalidates only the target transcript content cursor", async () => {
  const f = await fixture();
  const id = await f.create("cursor-target");
  const sibling = await f.create("cursor-sibling");
  const contentPath = async (id: string) => {
    const snapshot = await f.get(f.path(id));
    expect(snapshot.status).toBe(200);
    const cursor = (await snapshot.json()).messages[0]?.historyContent?.cursor;
    expect(typeof cursor).toBe("string");
    return `${f.path(id)}/transcript/content?cursor=${encodeURIComponent(cursor)}`;
  };
  const [targetContent, siblingContent] = await Promise.all([contentPath(id), contentPath(sibling)]);
  expect((await f.get(targetContent)).status).toBe(200);
  await expectClosed(await f.action(id, close), id);
  const stale = await f.get(targetContent);
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ code: "transcript_cursor_stale" });
  expect((await f.get(siblingContent)).status).toBe(200);
});

test("close does not race an opening or an unacknowledged prompt writer", async () => {
  const f = await fixture();
  const id = await f.create("held-prompt");
  const promptReply = f.action(id, prompt);
  await f.waitForCall("prompt");
  expect((await f.action(id, close)).status).toBe(409);
  await f.release("finish-prompt");
  expect((await promptReply).status).toBe(200);
  await expectClosed(await f.action(id, close), id);
  await f.release("hold-reopen");
  const reopen = f.action(id, { action: "resume" });
  await f.waitForCall("open_session", 2);
  expect((await f.action(id, close)).status).toBe(409);
  await f.release("finish-reopen");
  expect((await reopen).status).toBe(200);
});

test("early Native close event cannot allow a reopen, handoff or client write before the receipt", async () => {
  const f = await fixture();
  const id = await f.create("held-command");
  await f.release("hold-messages");
  const snapshot = f.get(f.path(id));
  const command = f.action(id, { action: "command", invocation: "/fixture" });
  await Promise.all([f.waitForCall("get_messages"), f.waitForCall("get_commands")]);
  const closing = f.action(id, close);
  await f.waitForCall("close_session");
  const before = await f.calls();
  expect((await f.action(id, { action: "resume" })).status).toBe(409);
  expect((await f.post(`${f.path(id)}/handoff`, {})).status).toBe(409);
  expect((await f.action(id, prompt)).status).toBe(409);
  await f.release("finish-command");
  expect((await command).status).toBe(409);
  expect(await f.calls()).toEqual(before);
  await f.release("finish-close");
  await expectClosed(await closing, id);
  await f.release("finish-messages");
  expect((await snapshot).status).toBeGreaterThanOrEqual(400);
  expect((await f.action(id, { action: "resume" })).status).toBe(200);
});
