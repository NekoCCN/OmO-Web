import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { startApp } from "../src/server.ts";
import { projectOutcome } from "../src/native-background.ts";
import { backgroundAge, monitorEnded, monitorState, shellSnapshot } from "../src/protocol.ts";

const keys = z.object({ session: z.object({ id: z.string() }) });
const taskRow = z.object({
  key: z.string(), status: z.string(), createdAt: z.number(), updatedAt: z.number(),
}).loose();
const backgroundView = z.object({
  tasks: z.discriminatedUnion("status", [
    z.object({ status: z.literal("ok"), rows: z.array(taskRow), omittedCount: z.number() }),
    z.object({ status: z.literal("empty") }),
    z.object({ status: z.literal("unavailable"), reason: z.string() }),
    z.object({ status: z.literal("ownership_changed") }),
    z.object({ status: z.literal("malformed") }),
  ]),
  monitors: z.union([
    z.object({ status: z.literal("unavailable"), reason: z.literal("no_snapshot") }),
    z.object({ status: z.literal("ok"), activeCount: z.number(), truncated: z.boolean(),
      monitors: z.array(z.object({ id: z.string(), description: z.string(), paused: z.boolean(),
        startedAtMs: z.number() })) }),
  ]),
  ended: z.union([
    z.object({ status: z.literal("unavailable"), reason: z.literal("no_snapshot") }),
    z.object({ status: z.literal("ok"), ended: z.array(z.object({
      id: z.string(), description: z.string(), startedAtMs: z.number(), endedAtMs: z.number(),
      reason: z.string(), exitCode: z.number().nullable(), fireCount: z.number() })) }),
  ]),
  shell: z.union([
    z.object({ status: z.literal("unavailable"), reason: z.literal("no_snapshot") }),
    z.object({ status: z.literal("ok"), activeCount: z.number(), truncated: z.boolean(),
      sessions: z.array(z.object({ id: z.string(), startedAtMs: z.number() }).loose()),
      age: z.array(z.object({
        kind: z.string(), id: z.string(), startedAtMs: z.number(), ageMinutes: z.number(),
        autoReapMinutes: z.number().nullable(), stopBashId: z.string() }).loose()) }),
  ]),
});

async function usingApp(mode: string, run: (fixture: {
  readonly app: Awaited<ReturnType<typeof startApp>>;
  readonly cwd: string;
  readonly log: string;
}) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "omo-web-background-"));
  let app: Awaited<ReturnType<typeof startApp>> | undefined;
  try {
    const cwd = join(root, "workspace");
    const log = join(root, "fixture-requests.jsonl");
    await mkdir(cwd);
    app = await startApp({ dataDir: join(root, "web"), workspaces: [cwd], port: 0,
      engineCommand: [process.execPath, fileURLToPath(new URL("./native-runtime-engine-fixture.ts", import.meta.url)), mode, log] });
    await run({ app, cwd, log });
  } finally {
    try { await app?.stop(); } finally { await rm(root, { recursive: true, force: true }); }
  }
}

async function createSession(app: Awaited<ReturnType<typeof startApp>>, cwd: string) {
  const bootstrap = await fetch(new URL("/api/bootstrap", app.url));
  const { token } = z.object({ token: z.string() }).parse(await bootstrap.json());
  const response = await fetch(new URL("/api/sessions", app.url), {
    method: "POST", headers: { Origin: app.url.origin, "X-OmO-Token": token, "Content-Type": "application/json" },
    body: JSON.stringify({ cwd, name: "Synthetic session" }),
  });
  expect(response.status).toBe(201);
  const { session } = keys.parse(await response.json());
  return { token, base: new URL(`/api/sessions/${session.id}/background`, app.url) };
}

async function keysOf(app: Awaited<ReturnType<typeof startApp>>, base: URL): Promise<string[]> {
  const view = backgroundView.parse(await (await fetch(base)).json());
  const tasks = view.tasks;
  if (tasks.status !== "ok") return [];
  return tasks.rows.flatMap(row => row.key === undefined ? [] : [row.key]);
}

const actions = (base: URL) => new URL(`${base.href}/actions`);

function post(app: Awaited<ReturnType<typeof startApp>>, url: URL, token: string, body: unknown) {
  return fetch(url, { method: "POST", headers: { Origin: app.url.origin, "X-OmO-Token": token,
    "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

test("background list is bounded, opaque and keeps monitors distinct from empty", async () => {
  await usingApp("select-output", async ({ app, cwd, log }) => {
    const { base } = await createSession(app, cwd);
    const response = await fetch(base);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const text = await response.text();
    expect(text).not.toMatch(/st_1234567|PRIVATE-DO-NOT-RETURN|native-private-durable/);
    const view = backgroundView.parse(JSON.parse(text));
    expect(view.monitors).toEqual({ status: "unavailable", reason: "no_snapshot" });
    const tasks = view.tasks;
    expect(tasks.status).toBe("ok");
    if (tasks.status !== "ok") return;
    expect(tasks.rows.length).toBeGreaterThan(0);
    expect(tasks.rows.length).toBeLessThanOrEqual(256);
    for (const row of tasks.rows) expect(row.key).toMatch(/^[a-f0-9]{64}$/);
    const logText = await readFile(log, "utf8");
    expect(logText).not.toContain("omo.monitor");
    expect(logText).not.toContain("omo.task.send");
    expect(logText).not.toContain("omo.task.cancel");
  });
});

test("legal send and cancel dispatch exact Native shapes under the verified binding", async () => {
  await usingApp("select-output", async ({ app, cwd, log }) => {
    const { token, base } = await createSession(app, cwd);
    const [key] = await keysOf(app, base);
    expect(key).toBeDefined();
    const send = await post(app, actions(base), token,
      { action: "send", key, message: "Please focus on the failing test." });
    expect(send.status).toBe(200);
    expect(await send.json()).toEqual({ status: "ok", key, action: "send", kind: "queued" });
    const cancel = await post(app, actions(base), token,
      { action: "cancel", key, reason: "No longer needed." });
    expect(cancel.status).toBe(200);
    expect(await cancel.json()).toEqual({ status: "ok", key, action: "cancel", kind: "cancelled" });
    const cancelNoReason = await post(app, actions(base), token, { action: "cancel", key });
    expect(cancelNoReason.status).toBe(200);

    const requests = (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line));
    const writes = requests.filter((line: { name?: string }) =>
      line.name === "omo.task.send" || line.name === "omo.task.cancel");
    expect(writes).toEqual([
      { type: "extension_request", id: expect.any(String), sessionId: "rpc-private-route",
        name: "omo.task.send", data: { to: "st_12345678", message: "Please focus on the failing test." } },
      { type: "extension_request", id: expect.any(String), sessionId: "rpc-private-route",
        name: "omo.task.cancel", data: { task_id: "st_12345678", reason: "No longer needed." } },
      { type: "extension_request", id: expect.any(String), sessionId: "rpc-private-route",
        name: "omo.task.cancel", data: { task_id: "st_12345678" } },
    ]);
    const getStates = requests.filter((line: { type?: string }) => line.type === "get_state");
    expect(getStates.length).toBeGreaterThanOrEqual(writes.length * 2);
    for (const probe of getStates) expect(probe.sessionId).toBe("rpc-private-route");
  });
});

test("unknown keys are indistinguishable from foreign keys and never dispatch", async () => {
  await usingApp("select-output", async ({ app, cwd, log }) => {
    const { token, base } = await createSession(app, cwd);
    const[, foreign] = await keysOf(app, base);
    const before = await readFile(log, "utf8").catch(() => "");
    const unknown = await post(app, actions(base), token,
      { action: "send", key: "9".repeat(64), message: "hello" });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ code: "task_not_found", error: expect.any(String) });
    const absent = await post(app, actions(base), token,
      { action: "cancel", key: "9".repeat(64) });
    expect(absent.status).toBe(404);
    expect(foreign).toMatch(/^[a-f0-9]{64}$/);
    const after = await readFile(log, "utf8").catch(() => "");
    expect(after.slice(before.length)).not.toContain("omo.task.send");
    expect(after.slice(before.length)).not.toContain("omo.task.cancel");
  });
});

test("empty roster stays distinct from unavailable and rejects actions without dispatch", async () => {
  await usingApp("empty", async ({ app, cwd, log }) => {
    const { token, base } = await createSession(app, cwd);
    const view = backgroundView.parse(await (await fetch(base)).json());
    expect(view.tasks).toEqual({ status: "empty" });
    expect(view.monitors).toEqual({ status: "unavailable", reason: "no_snapshot" });
    const response = await post(app, actions(base), token,
      { action: "send", key: "9".repeat(64), message: "hello" });
    expect(response.status).toBe(404);
    expect(await readFile(log, "utf8")).not.toContain("omo.task.send");
  });
});

test("unavailable and unsupported Native states fail closed for reads and writes", async () => {
  await usingApp("select-task-unavailable", async ({ app, cwd, log }) => {
    const { token, base } = await createSession(app, cwd);
    expect(backgroundView.parse(await (await fetch(base)).json()).tasks)
      .toEqual({ status: "unavailable", reason: "native_unavailable" });
    const response = await post(app, actions(base), token,
      { action: "send", key: "9".repeat(64), message: "hello" });
    expect(response.status).not.toBe(200);
    expect(await readFile(log, "utf8")).not.toContain("omo.task.send");
  });
  await usingApp("legacy-no-plugin", async ({ app, cwd }) => {
    const { token, base } = await createSession(app, cwd);
    expect(backgroundView.parse(await (await fetch(base)).json()).tasks)
      .toEqual({ status: "unavailable", reason: "unsupported" });
    const response = await post(app, actions(base), token,
      { action: "cancel", key: "9".repeat(64) });
    expect(response.status).toBe(409);
  });
});

test("owner/binding mismatch fails closed without dispatch", async () => {
  await usingApp("foreign-task", async ({ app, cwd, log }) => {
    const { token, base } = await createSession(app, cwd);
    const view = backgroundView.parse(await (await fetch(base)).json());
    expect(view.tasks).toEqual({ status: "ownership_changed" });
    expect(view.monitors).toEqual({ status: "unavailable", reason: "no_snapshot" });
    const response = await post(app, actions(base), token,
      { action: "send", key: "9".repeat(64), message: "hello" });
    expect(response.status).toBe(409);
    expect(await readFile(log, "utf8")).not.toContain("omo.task.send");
  });
  await usingApp("before-change", async ({ app, cwd, log }) => {
    const { token, base } = await createSession(app, cwd);
    expect((await (await fetch(base)).json()).tasks).toEqual({ status: "ownership_changed" });
    await post(app, actions(base), token, { action: "cancel", key: "9".repeat(64) });
    expect(await readFile(log, "utf8")).not.toMatch(/extension_request/);
  });
});

test("truncated rosters stay bounded with the omitted count", async () => {
  await usingApp("select-task-truncated", async ({ app, cwd }) => {
    const { base } = await createSession(app, cwd);
    const view = backgroundView.parse(await (await fetch(base)).json());
    const tasks = view.tasks;
    expect(tasks.status).toBe("ok");
    if (tasks.status !== "ok") return;
    expect(tasks.rows.length).toBe(256);
    expect(tasks.omittedCount).toBe(4);
    const text = JSON.stringify(view);
    expect(text).not.toMatch(/PRIVATE-DO-NOT-RETURN|st_1234567/);
  });
});

test("unknown requests are rejected before touching Native", async () => {
  await usingApp("select-output", async ({ app, cwd, log }) => {
    const { token, base } = await createSession(app, cwd);
    const before = await readFile(log, "utf8").catch(() => "");
    const badAction = await post(app, actions(base), token,
      { action: "restart", key: "9".repeat(64) });
    expect(badAction.status).toBe(400);
    const extraField = await post(app, actions(base), token,
      { action: "send", key: "9".repeat(64), message: "hi", tool: "bash" });
    expect(extraField.status).toBe(400);
    const rawId = await post(app, actions(base), token,
      { action: "send", key: "st_12345678", message: "hi" });
    expect(rawId.status).toBe(400);
    const emptyMessage = await post(app, actions(base), token,
      { action: "send", key: "9".repeat(64), message: "" });
    expect(emptyMessage.status).toBe(400);
    const oversizeMessage = await post(app, actions(base), token,
      { action: "send", key: "9".repeat(64), message: "x".repeat(32_001) });
    expect(oversizeMessage.status).toBe(400);
    const getActions = await fetch(actions(base));
    expect(getActions.status).toBe(405);
    const postList = await post(app, base, token, {});
    expect(postList.status).toBe(405);
    const queried = new URL(base);
    queried.search = "?limit=1";
    expect((await fetch(queried)).status).toBe(400);
    const after = await readFile(log, "utf8").catch(() => "");
    expect(after.slice(before.length)).not.toMatch(/extension_request/);
  });
});

test("monitor snapshot is served from the session event with the documented wire shape", async () => {
  await usingApp("select-monitor", async ({ app, cwd }) => {
    const { base } = await createSession(app, cwd);
    const response = await fetch(base);
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toMatch(/npm run dev|BUILD/);
    const view = backgroundView.parse(JSON.parse(text));
    expect(view.monitors).toEqual({
      status: "ok", activeCount: 2, truncated: false,
      monitors: [
        { id: "bash_1", description: "watch checks", paused: false, startedAtMs: 1_710_000_000_000 },
        { id: "mon_2", description: "file watch", paused: true, startedAtMs: 1_710_000_001_000 },
      ],
    });
    // The event payload must not leak into the session transcript either.
    const snapshot = await (await fetch(new URL(base.pathname.replace(/\/background$/u, ""), app.url))).text();
    expect(snapshot).not.toMatch(/terminal_monitor_state|watch checks/);
  });
});

test("confirmed empty roster is distinct from no snapshot", async () => {
  await usingApp("select-monitor-empty", async ({ app, cwd }) => {
    const { base } = await createSession(app, cwd);
    const view = backgroundView.parse(await (await fetch(base)).json());
    expect(view.monitors).toEqual({ status: "ok", activeCount: 0, truncated: false, monitors: [] });
    expect(view.monitors).not.toEqual({ status: "unavailable", reason: "no_snapshot" });
  });
});

test("oversize monitor snapshots are capped and stripped of raw command and filter", async () => {
  await usingApp("select-monitor-leak", async ({ app, cwd }) => {
    const { base } = await createSession(app, cwd);
    const text = await (await fetch(base)).text();
    expect(text).not.toMatch(/PRIVATE-DO-NOT-RETURN|rm -rf/);
    const view = backgroundView.parse(JSON.parse(text));
    const monitors = view.monitors;
    expect(monitors.status).toBe("ok");
    if (monitors.status !== "ok") return;
    expect(monitors.activeCount).toBe(300);
    expect(monitors.monitors.length).toBe(256);
    expect(monitors.truncated).toBe(true);
  });
});

test("snapshot does not survive a session replacement", async () => {
  await usingApp("select-monitor-replace", async ({ app, cwd }) => {
    const { base } = await createSession(app, cwd);
    const first = backgroundView.parse(await (await fetch(base)).json());
    expect(first.monitors).toEqual({
      status: "ok", activeCount: 1, truncated: false,
      monitors: [{ id: "bash_1", description: "watch checks", paused: false, startedAtMs: 1_710_000_000_000 }],
    });
    const second = backgroundView.parse(await (await fetch(base)).json());
    expect(second.monitors).toEqual({ status: "unavailable", reason: "no_snapshot" });
  });
});

test("failed binding never carries a monitor roster", async () => {
  await usingApp("select-monitor-foreign", async ({ app, cwd }) => {
    const { base } = await createSession(app, cwd);
    const text = await (await fetch(base)).text();
    const view = backgroundView.parse(JSON.parse(text));
    expect(view.tasks).toEqual({ status: "ownership_changed" });
    expect(view.monitors).toEqual({ status: "unavailable", reason: "no_snapshot" });
    expect(text).not.toContain("watch checks");
  });
});

test("a malformed subagent roster does not hide a verified Shell roster", async () => {
  await usingApp("select-shell-malformed-tasks", async ({ app, cwd }) => {
    const { base } = await createSession(app, cwd);
    const view = backgroundView.parse(await (await fetch(base)).json());
    expect(view.tasks).toEqual({ status: "malformed" });
    expect(view.shell.status).toBe("ok");
  });
});

test("recovers the session Shell roster from Native replay without an observer snapshot", async () => {
  await usingApp("select-shell-native-replay", async ({ app, cwd }) => {
    const { base } = await createSession(app, cwd);
    const body = await (await fetch(base)).text();
    expect(backgroundView.parse(JSON.parse(body)).shell).toEqual({
      status: "ok", activeCount: 1, truncated: false, age: [],
      sessions: [{ id: "bash_7", description: "Recovered Shell", startedAtMs: 1_710_000_000_000 }],
    });
    expect(body).not.toContain("PRIVATE-WAKE-SOURCE");
    expect(body).not.toContain("command");
  });
});

test("invalid and duplicate monitor rows are rejected atomically, never as empty", async () => {
  await usingApp("select-monitor-invalid", async ({ app, cwd }) => {
    const { base } = await createSession(app, cwd);
    const view = backgroundView.parse(await (await fetch(base)).json());
    expect(view.monitors).toEqual({ status: "unavailable", reason: "no_snapshot" });
  });
  await usingApp("select-monitor-duplicate", async ({ app, cwd }) => {
    const { base } = await createSession(app, cwd);
    const view = backgroundView.parse(await (await fetch(base)).json());
    expect(view.monitors).toEqual({ status: "unavailable", reason: "no_snapshot" });
  });
});

test("send denial and unconfirmed delivery return distinct 409 codes", async () => {
  await usingApp("select-send-denied", async ({ app, cwd }) => {
    const { token, base } = await createSession(app, cwd);
    const [key] = await keysOf(app, base);
    const response = await post(app, actions(base), token,
      { action: "send", key, message: "hello" });
    expect(response.status).toBe(409);
    const body = await response.json() as { code?: string };
    expect(body.code).toBe("background_unavailable");
    expect(JSON.stringify(body)).not.toContain("PRIVATE-DO-NOT-RETURN");
  });
  await usingApp("select-send-uncertain", async ({ app, cwd }) => {
    const { token, base } = await createSession(app, cwd);
    const [key] = await keysOf(app, base);
    const response = await post(app, actions(base), token,
      { action: "send", key, message: "hello" });
    expect(response.status).toBe(409);
    expect((await response.json() as { code?: string }).code).toBe("background_delivery_uncertain");
  });
});

test("unexpected and cross-action outcomes are malformed", async () => {
  await usingApp("select-send-unexpected", async ({ app, cwd }) => {
    const { token, base } = await createSession(app, cwd);
    const [key] = await keysOf(app, base);
    const response = await post(app, actions(base), token,
      { action: "send", key, message: "hello" });
    expect(response.status).toBe(502);
    expect((await response.json() as { code?: string }).code).toBe("background_reply_invalid");
  });
  await usingApp("select-send-cross", async ({ app, cwd }) => {
    const { token, base } = await createSession(app, cwd);
    const [key] = await keysOf(app, base);
    const response = await post(app, actions(base), token,
      { action: "send", key, message: "hello" });
    expect(response.status).toBe(502);
    expect((await response.json() as { code?: string }).code).toBe("background_reply_invalid");
  });
  await usingApp("select-cancel-cross", async ({ app, cwd }) => {
    const { token, base } = await createSession(app, cwd);
    const [key] = await keysOf(app, base);
    const response = await post(app, actions(base), token, { action: "cancel", key });
    expect(response.status).toBe(502);
    expect((await response.json() as { code?: string }).code).toBe("background_reply_invalid");
  });
});

test("projectOutcome accepts only per-action successes", () => {
  for (const kind of ["steered", "queued", "held", "revived"]) {
    expect(projectOutcome({ kind }, "send")).toEqual({ kind });
  }
  for (const kind of ["cancelled", "cancel_pending", "released", "noop"]) {
    expect(projectOutcome({ kind }, "cancel")).toEqual({ kind });
  }
  for (const kind of ["not_continuable", "one_shot_agent", "scope_denied", "admission_refused",
    "cwd_unavailable", "config_generation_mismatch", "failed", "unresponsive", "capacity_deferred"]) {
    expect(projectOutcome({ kind }, "send"))
      .toEqual({ status: "unavailable", reason: "native_unavailable" });
  }
  for (const kind of ["uncertain", "delivery_uncertain"]) {
    expect(projectOutcome({ kind }, "send")).toEqual({ status: "delivery_uncertain" });
  }
  expect(projectOutcome({ kind: "not_found" }, "send")).toEqual({ status: "not_found" });
  expect(projectOutcome({ kind: "not_found" }, "cancel")).toEqual({ status: "not_found" });
  expect(projectOutcome({ kind: "unavailable" }, "send"))
    .toEqual({ status: "unavailable", reason: "native_unavailable" });
  expect(projectOutcome({ kind: "unavailable" }, "cancel"))
    .toEqual({ status: "unavailable", reason: "native_unavailable" });
  for (const kind of ["cancelled", "cancel_pending", "released", "noop", "mystery_kind",
    "Queued", "delivered", "invalid_arguments", "team_message"]) {
    expect(projectOutcome({ kind }, "send")).toEqual({ status: "malformed" });
  }
  for (const kind of ["steered", "queued", "held", "revived", "not_continuable",
    "delivery_uncertain", "invalid_arguments", "mystery_kind"]) {
    expect(projectOutcome({ kind }, "cancel")).toEqual({ status: "malformed" });
  }
  expect(projectOutcome({}, "send")).toEqual({ status: "malformed" });
  expect(projectOutcome({ kind: 42 }, "cancel")).toEqual({ status: "malformed" });
  // Raw Native details never cross: only the kind receipt survives.
  expect(projectOutcome({ kind: "queued", reason: "SECRET", task_id: "st_12345678" }, "send"))
    .toEqual({ kind: "queued" });
});

test("monitorState validates atomically and bounds output", () => {
  expect(monitorState({ activeCount: 1, monitors: [
    { id: "bash_1", description: "watch", paused: false, startedAtMs: 1_710_000_000_000,
      command: "SECRET", filter: "SECRET" }] }))
    .toEqual({ activeCount: 1, truncated: false,
      monitors: [{ id: "bash_1", description: "watch", paused: false, startedAtMs: 1_710_000_000_000 }] });
  expect(monitorState({ activeCount: 0, monitors: [] }))
    .toEqual({ activeCount: 0, truncated: false, monitors: [] });
  expect(monitorState({ activeCount: 1, monitors: [
    { id: "bad id!", description: "x", paused: false, startedAtMs: 1 }] })).toBeUndefined();
  expect(monitorState({ activeCount: 1, monitors: [
    { id: "bash_1", description: "x", paused: false, startedAtMs: -1 }] })).toBeUndefined();
  expect(monitorState({ activeCount: 2, monitors: [
    { id: "bash_1", description: "a", paused: false, startedAtMs: 1 },
    { id: "bash_1", description: "b", paused: false, startedAtMs: 2 }] })).toBeUndefined();
  expect(monitorState({ activeCount: 2, monitors: [
    { id: "bash_1", description: "a", paused: false, startedAtMs: 1 }] })).toBeUndefined();
  const large = Array.from({ length: 300 }, (_, i) =>
    ({ id: `bash_${i}`, description: `watch ${i}`, paused: false, startedAtMs: 1_710_000_000_000 + i }));
  const capped = monitorState({ activeCount: 300, monitors: large });
  expect(capped?.monitors.length).toBe(256);
  expect(capped?.truncated).toBe(true);
  expect(capped?.activeCount).toBe(300);
});

test("monitor snapshot cannot depend on the subagent roster", async () => {
  await usingApp("select-task-unavailable-monitor", async ({ app, cwd, log }) => {
    const { base } = await createSession(app, cwd);
    const text = await (await fetch(base)).text();
    const view = backgroundView.parse(JSON.parse(text));
    expect(view.tasks).toEqual({ status: "unavailable", reason: "native_unavailable" });
    expect(view.monitors).toEqual({
      status: "ok", activeCount: 1, truncated: false,
      monitors: [{ id: "bash_1", description: "watch checks", paused: false, startedAtMs: 1_710_000_000_000 }],
    });
    expect(view.ended).toEqual({ status: "unavailable", reason: "no_snapshot" });
    expect(view.shell).toEqual({ status: "unavailable", reason: "no_snapshot" });
    expect(text).not.toContain("watch checksPRIVATE");
    const logText = await readFile(log, "utf8");
    expect(logText).toContain("omo.terminal.background.get");
    expect(logText).not.toContain("terminal.list");
  });
});

test("ended log is served from the session event without leaking command or filter", async () => {
  await usingApp("select-monitor-ended", async ({ app, cwd }) => {
    const { base } = await createSession(app, cwd);
    const text = await (await fetch(base)).text();
    expect(text).not.toMatch(/PRIVATE-DO-NOT-RETURN/);
    const view = backgroundView.parse(JSON.parse(text));
    expect(view.ended).toEqual({
      status: "ok",
      ended: [{ id: "bash_1", description: "watch checks", startedAtMs: 1_710_000_000_000,
        endedAtMs: 1_710_000_060_000, reason: "exit", exitCode: 0, fireCount: 3 }],
    });
    // Absence of a roster snapshot stays no_snapshot, never an empty log.
    expect(view.monitors).toEqual({ status: "unavailable", reason: "no_snapshot" });
    expect(view.shell).toEqual({ status: "unavailable", reason: "no_snapshot" });
  });
});

test("disposed ended rows are dropped, never shown as a user-visible end", async () => {
  await usingApp("select-monitor-ended-disposed", async ({ app, cwd }) => {
    const { base } = await createSession(app, cwd);
    const view = backgroundView.parse(await (await fetch(base)).json());
    expect(view.ended).toEqual({ status: "unavailable", reason: "no_snapshot" });
  });
});

test("age reminders are served as Shell observations without the raw command", async () => {
  await usingApp("select-background-age", async ({ app, cwd }) => {
    const { base } = await createSession(app, cwd);
    const text = await (await fetch(base)).text();
    expect(text).not.toMatch(/PRIVATE-DO-NOT-RETURN/);
    const view = backgroundView.parse(JSON.parse(text));
    expect(view.shell).toEqual({
      status: "ok", activeCount: 2, truncated: false,
      sessions: [
        { id: "bash_7", description: "sleep 60", startedAtMs: 1_710_000_000_000 },
        { id: "bash_9", description: "probe sleep", startedAtMs: 1_710_000_001_000 }],
      age: [{ kind: "running", id: "bash_7", description: "sleep 60", startedAtMs: 1_710_000_000_000,
        ageMinutes: 10, autoReapMinutes: null, stopBashId: "bash_7" }],
    });
    expect(view.monitors).toEqual({ status: "unavailable", reason: "no_snapshot" });
    expect(view.ended).toEqual({ status: "unavailable", reason: "no_snapshot" });
  });
});

test("age reminders with a mismatched stop id are dropped atomically", async () => {
  await usingApp("select-background-age-invalid", async ({ app, cwd }) => {
    const { base } = await createSession(app, cwd);
    const view = backgroundView.parse(await (await fetch(base)).json());
    expect(view.shell).toEqual({ status: "unavailable", reason: "no_snapshot" });
  });
});

test("terminal caches do not survive a session replacement", async () => {
  await usingApp("select-terminal-replace", async ({ app, cwd }) => {
    const { base } = await createSession(app, cwd);
    const first = backgroundView.parse(await (await fetch(base)).json());
    expect(first.monitors.status).toBe("ok");
    expect(first.ended.status).toBe("ok");
    expect(first.shell.status).toBe("ok");
    const second = backgroundView.parse(await (await fetch(base)).json());
    expect(second.monitors).toEqual({ status: "unavailable", reason: "no_snapshot" });
    expect(second.ended).toEqual({ status: "unavailable", reason: "no_snapshot" });
    expect(second.shell).toEqual({ status: "unavailable", reason: "no_snapshot" });
  });
});

test("monitorEnded validates strictly and strips unknown fields", () => {
  expect(monitorEnded({ id: "bash_1", description: "watch", startedAtMs: 1,
    endedAtMs: 2, reason: "killed", exitCode: null, fireCount: 0, command: "SECRET", filter: "SECRET" }))
    .toEqual({ id: "bash_1", description: "watch", startedAtMs: 1, endedAtMs: 2,
      reason: "killed", exitCode: null, fireCount: 0 });
  expect(monitorEnded({ id: "bash_1", description: "watch", startedAtMs: 1,
    endedAtMs: 2, reason: "disposed", exitCode: null, fireCount: 0 })).toBeUndefined();
  expect(monitorEnded({ id: "bash_1", description: "watch", startedAtMs: 1,
    endedAtMs: 2, reason: "mystery", exitCode: null, fireCount: 0 })).toBeUndefined();
  expect(monitorEnded({ id: "bad id!", description: "watch", startedAtMs: 1,
    endedAtMs: 2, reason: "exit", exitCode: 0, fireCount: 0 })).toBeUndefined();
  expect(monitorEnded({ id: "bash_1", description: "watch", startedAtMs: 1,
    endedAtMs: -1, reason: "exit", exitCode: 0, fireCount: 0 })).toBeUndefined();
  expect(monitorEnded({ id: "bash_1", description: "watch", startedAtMs: 1,
    endedAtMs: 2, reason: "exit", exitCode: "0", fireCount: 0 })).toBeUndefined();
});

test("backgroundAge validates strictly and reduces the stop hint to the bash id", () => {
  const valid = { kind: "running", id: "bash_7", description: "sleep 60", command: "SECRET",
    startedAtMs: 1, ageMs: 600_000, ageMinutes: 10, autoReapMinutes: 30,
    stop: { tool: "kill_bash", args: { bash_id: "bash_7" } } };
  expect(backgroundAge(valid)).toEqual({ kind: "running", id: "bash_7", description: "sleep 60",
    startedAtMs: 1, ageMinutes: 10, autoReapMinutes: 30, stopBashId: "bash_7" });
  expect(backgroundAge({ ...valid, stop: { tool: "kill_bash", args: { bash_id: "bash_9" } } }))
    .toBeUndefined();
  expect(backgroundAge({ ...valid, stop: { tool: "bash", args: { bash_id: "bash_7" } } }))
    .toBeUndefined();
  expect(backgroundAge({ ...valid, id: "mon_2", stop: { tool: "kill_bash", args: { bash_id: "mon_2" } } }))
    .toBeUndefined();
  expect(backgroundAge({ ...valid, kind: "mystery" })).toBeUndefined();
  expect(backgroundAge({ ...valid, ageMinutes: -1 })).toBeUndefined();
});

test("Shell roster is served immediate from the fixed observer read without the raw command", async () => {
  await usingApp("select-shell-roster", async ({ app, cwd }) => {
    const { base } = await createSession(app, cwd);
    const text = await (await fetch(base)).text();
    expect(text).not.toMatch(/PRIVATE-DO-NOT-RETURN/);
    const view = backgroundView.parse(JSON.parse(text));
    expect(view.shell).toEqual({
      status: "ok", activeCount: 2, truncated: false,
      sessions: [
        { id: "bash_7", description: "sleep 60", startedAtMs: 1_710_000_000_000 },
        { id: "bash_9", description: "probe sleep", startedAtMs: 1_710_000_001_000 }],
      age: [],
    });
  });
});

test("confirmed empty Shell roster is distinct from no snapshot", async () => {
  await usingApp("select-shell-empty", async ({ app, cwd }) => {
    const { base } = await createSession(app, cwd);
    const view = backgroundView.parse(await (await fetch(base)).json());
    expect(view.shell).toEqual({ status: "ok", activeCount: 0, truncated: false, sessions: [], age: [] });
    expect(view.shell).not.toEqual({ status: "unavailable", reason: "no_snapshot" });
  });
});

test("invalid Shell roster rows are rejected atomically, never as empty or partial", async () => {
  await usingApp("select-shell-invalid", async ({ app, cwd }) => {
    const { base } = await createSession(app, cwd);
    const text = await (await fetch(base)).text();
    expect(text).not.toMatch(/PRIVATE-DO-NOT-RETURN/);
    const view = backgroundView.parse(JSON.parse(text));
    expect(view.shell).toEqual({ status: "unavailable", reason: "no_snapshot" });
  });
});

test("oversize Shell rosters are capped and stripped of the raw command", async () => {
  await usingApp("select-shell-capped", async ({ app, cwd }) => {
    const { base } = await createSession(app, cwd);
    const text = await (await fetch(base)).text();
    expect(text).not.toMatch(/PRIVATE-DO-NOT-RETURN/);
    const view = backgroundView.parse(JSON.parse(text));
    expect(view.shell.status).toBe("ok");
    if (view.shell.status !== "ok") return;
    expect(view.shell.activeCount).toBe(300);
    expect(view.shell.sessions.length).toBe(256);
    expect(view.shell.truncated).toBe(true);
  });
});

test("shellSnapshot validates atomically and bounds output", () => {
  expect(shellSnapshot({ activeCount: 1,
    items: [{ id: "bash_7", description: "sleep", startedAtMs: 1, command: "SECRET" }] }))
    .toEqual({ activeCount: 1, truncated: false,
      sessions: [{ id: "bash_7", description: "sleep", startedAtMs: 1 }] });
  expect(shellSnapshot({ activeCount: 0, items: [] }))
    .toEqual({ activeCount: 0, truncated: false, sessions: [] });
  expect(shellSnapshot({ activeCount: 1, items: [{ id: "mon_2", startedAtMs: 1 }] })).toBeUndefined();
  expect(shellSnapshot({ activeCount: 1, items: [{ id: "bash_7", startedAtMs: -1 }] })).toBeUndefined();
  expect(shellSnapshot({ activeCount: 2,
    items: [{ id: "bash_7", startedAtMs: 1 }, { id: "bash_7", startedAtMs: 2 }] })).toBeUndefined();
  expect(shellSnapshot({ activeCount: 2, items: [{ id: "bash_7", startedAtMs: 1 }] })).toBeUndefined();
  const large = Array.from({ length: 300 }, (_, i) =>
    ({ id: `bash_${i}`, description: `job ${i}`, startedAtMs: 1_710_000_000_000 + i }));
  const capped = shellSnapshot({ activeCount: 300, items: large });
  expect(capped?.sessions.length).toBe(256);
  expect(capped?.truncated).toBe(true);
  expect(capped?.activeCount).toBe(300);
});

test("Shell roster cannot depend on the subagent roster", async () => {
  await usingApp("select-task-unavailable-monitor", async ({ app, cwd }) => {
    const { base } = await createSession(app, cwd);
    const text = await (await fetch(base)).text();
    const view = backgroundView.parse(JSON.parse(text));
    expect(view.tasks).toEqual({ status: "unavailable", reason: "native_unavailable" });
    // The observer read still ran under its own binding check.
    expect(view.shell).toEqual({ status: "unavailable", reason: "no_snapshot" });
  });
});
