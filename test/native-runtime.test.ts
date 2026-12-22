import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { projectTasks } from "../src/native-runtime-projection.ts";
import { projectTaskOutput, rememberTaskOutput, taskOutputPage, TASK_OUTPUT_PAGE_BYTES } from "../src/native-runtime-task-output.ts";
import { startApp } from "../src/server.ts";

test("task projection shows the aesthetic reviewer without exposing unknown agent names", () => {
  const at = "2026-12-13T00:00:00.000Z";
  const known = ["image-aesthetic-reviewer", "model-worker", "plan-consultant", "plan-reviewer",
    "omo-native-code-reviewer", "omo-native-gate-reviewer", "omo-native-qa-executor", "delivery-worker"] as const;
  const tasks = [...known, "private-fixture"].map(agent_type => ({
    agent_type, status: "completed", created_at: at, updated_at: at,
  }));
  const view = projectTasks({ parent_session_id: "parent", tasks }, { sessionId: "parent", taskKey: id => id });
  expect(view.status === "ok" && view.rows.map(row => row.agent)).toEqual([...known, undefined]);
});

test("task projection keeps the merged deep category and historical split routes", () => {
  const at = "2026-12-12T00:00:00.000Z";
  const known = ["deep", "deep-low", "deep-high", "design-3d", "memory-recall", "memory-reflection"] as const;
  const tasks = [...known, "private-category"].map(category => ({
    category, status: "completed", created_at: at, updated_at: at,
  }));
  const view = projectTasks({ parent_session_id: "parent", tasks }, { sessionId: "parent", taskKey: id => id });
  expect(view.status === "ok" && view.rows.map(row => row.category)).toEqual([...known, undefined]);
});

const owned = { status: "ownership_changed" };
const unavailable = (reason: string) => ({ status: "unavailable", reason });
const all = (section: object) => ({ tasks: section, dag: section, memory: section });
const time = Date.parse("2026-11-25T12:34:56.000Z");
const keys = z.object({ session: z.object({ id: z.string() }) });
const activeStatuses = ["pending", "running", "paused"];
const closedStatuses = ["completed", "failed", "cancelled"];
const unknownWindow = unavailable("native_window_unverified");

async function usingApp(mode: string, run: (fixture: {
  readonly app: Awaited<ReturnType<typeof startApp>>;
  readonly cwd: string;
  readonly log: string;
}) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "omo-web-native-runtime-"));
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

async function create(app: Awaited<ReturnType<typeof startApp>>, cwd: string) {
  const bootstrap = await fetch(new URL("/api/bootstrap", app.url));
  const { token } = z.object({ token: z.string() }).parse(await bootstrap.json());
  const response = await fetch(new URL("/api/sessions", app.url), {
    method: "POST", headers: { Origin: app.url.origin, "X-OmO-Token": token, "Content-Type": "application/json" },
    body: JSON.stringify({ cwd, name: "Synthetic session" }),
  });
  expect(response.status).toBe(201);
  const { session } = keys.parse(await response.json());
  return new URL(`/api/sessions/${session.id}/native-runtime`, app.url);
}

const taskOutput = z.object({ status: z.literal("ok"), taskStatus: z.literal("completed"),
  hostTruncated: z.literal(true), filtered: z.literal(true), coverage: z.literal("full"),
  effectiveModel: z.object({ provider: z.string(), modelId: z.string(), reasoning: z.string() }).optional(),
  rows: z.array(z.object({ kind: z.enum(["assistant", "tool", "final"]), text: z.string() })),
  previous: z.string().optional(), next: z.string().optional() });

async function childUrl(app: Awaited<ReturnType<typeof startApp>>, cwd: string) {
  const summary = await create(app, cwd);
  const { tasks: { rows: [first] } } = z.object({ tasks: z.object({ rows: z.array(z.object({ key: z.string() })) }) })
    .parse(await (await fetch(summary)).json());
  if (!first) throw new Error("fixture did not return a selectable child");
  return new URL(`${summary.pathname}/task/${first.key}/output`, app.url);
}

test("task output is opt-in, bounded, fixed-mode and projects no Native metadata or ambiguous error continuation", async () => {
  await usingApp("select-output", async ({ app, cwd, log }) => {
    const url = await childUrl(app, cwd);
    expect(await readFile(log, "utf8")).not.toContain("omo.task.output");
    const bad = new URL(url);
    bad.search = "?mode=full";
    expect((await fetch(bad)).status).toBe(400);
    const unauthorizedKey = new URL(url.href.replace(/[a-f0-9]{64}(?=\/output$)/u, "9".repeat(64)));
    expect(await (await fetch(unauthorizedKey)).json()).toEqual({ status: "not_found" });
    const { token } = z.object({ token: z.string() }).parse(await (await fetch(new URL("/api/bootstrap", app.url))).json());
    expect((await fetch(url, { method: "POST", headers: { Origin: app.url.origin, "X-OmO-Token": token } })).status).toBe(405);
    expect(await readFile(log, "utf8")).not.toContain("omo.task.output");
    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const text = await response.text();
    expect(Buffer.byteLength(text)).toBeLessThan(8192);
    expect(text).not.toMatch(/PRIVATE-DO-NOT-RETURN|native-private|st_12345678|requested_model|error_message/);
    const page = taskOutput.parse(JSON.parse(text));
    expect(page.effectiveModel).toEqual({ provider: "fixture", modelId: "observed", reasoning: "medium" });
    expect(page.rows.slice(0, 3)).toEqual([{ kind: "final", text: "Final fixture" },
      { kind: "assistant", text: "First progress\nSecond progress line" }, { kind: "tool", text: "read" }]);
    expect(page.next).toBeDefined();
    const second = new URL(url);
    second.searchParams.set("cursor", page.next ?? "");
    const next = taskOutput.parse(await (await fetch(second)).json());
    expect(next.previous).toBeDefined();
    const back = new URL(url);
    back.searchParams.set("cursor", next.previous ?? "");
    expect(taskOutput.parse(await (await fetch(back)).json())).toEqual(page);
    expect(next.rows).not.toEqual(page.rows);
    expect((await readFile(log, "utf8")).split("\n").filter(line => line.includes("omo.task.output")).map(line => {
      const { sessionId, data } = JSON.parse(line);
      return { sessionId, data };
    })).toEqual([{ sessionId: "rpc-private-route", data: { task_id: "st_12345678", mode: "full" } }]);
  });
});

test.each(["select-output-foreign", "select-output-other-task", "select-output-release", "select-output-missing"])(
  "task output %s discards content rather than trusting the receipt", async mode => {
    await usingApp(mode, async ({ app, cwd }) => {
      expect(await (await fetch(await childUrl(app, cwd))).json()).toEqual(owned);
    });
  });

test.each([
  ["select-output-duplicate", { status: "malformed" }],
  ["select-output-other-list", owned],
] as const)("task output %s refuses an unverifiable roster before asking for output", async (mode, result) => {
  await usingApp(mode, async ({ app, cwd, log }) => {
    expect(await (await fetch(await childUrl(app, cwd))).json()).toEqual(result);
    expect(await readFile(log, "utf8")).not.toContain("omo.task.output");
  });
});

test("cached child pages are refused after the workspace identity changes", async () => {
  await usingApp("select-output", async ({ app, cwd, log }) => {
    const url = await childUrl(app, cwd);
    const page = taskOutput.parse(await (await fetch(url)).json());
    expect(page.next).toBeDefined();
    url.searchParams.set("cursor", page.next ?? "");
    const calls = await readFile(log, "utf8");
    await rename(cwd, `${cwd}-original`);
    await mkdir(cwd);
    expect((await fetch(url)).status).toBe(403);
    expect(await readFile(log, "utf8")).toBe(calls);
  });
});

test("a child page cursor cannot mix revisions", async () => {
  await usingApp("select-output-changing", async ({ app, cwd }) => {
    const url = await childUrl(app, cwd);
    const page = taskOutput.parse(await (await fetch(url)).json());
    const updated = taskOutput.parse(await (await fetch(url)).json());
    expect(updated.rows[0]?.text).toBe("Final fixture 2");
    url.searchParams.set("cursor", page.next ?? "");
    expect(await (await fetch(url)).json()).toEqual({ status: "stale" });
  });
});

test("a running child explicitly refreshes the bounded recent Native window", async () => {
  await usingApp("select-output-running", async ({ app, cwd, log }) => {
    const url = await childUrl(app, cwd);
    for (const i of [1, 2]) {
      expect(await (await fetch(url)).json()).toEqual({ status: "ok", taskStatus: "running", coverage: "recent",
        hostTruncated: true, filtered: false,
        rows: [{ kind: "assistant", text: `Recently checked item ${i}\nProgress: verification underway` },
          { kind: "tool", text: "read" }],
      });
    }
    expect((await readFile(log, "utf8")).split("\n").filter(line => line.includes("omo.task.output"))
      .map(line => JSON.parse(line).data)).toEqual(Array(2).fill({ task_id: "st_12345678", mode: "tail", tail_lines: 12 }));
  });
});

test("native runtime GET projects nonempty data with fixed RPCs and no native strings", async () => {
  await usingApp("current", async ({ app, cwd, log }) => {
    const url = await create(app, cwd);
    url.search = "?name=omo.memory.facts.apply&sessionId=foreign&parent_session_id=foreign&limit=9999";
    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      tasks: { status: "ok", rows: [{ status: "error", createdAt: time, updatedAt: time }], omittedCount: 0 },
      dag: { status: "ok", rows: [{ status: "running", createdAt: time, updatedAt: time, nodeCount: 3 }],
        limitReached: false, coverage: "native_window" },
      memory: { status: "ok", totalSteps: 8, reflectedSteps: 5 },
    });
    const calls = (await readFile(log, "utf8")).trim().split("\n").map(line =>
      z.object({ type: z.string(), sessionId: z.string().optional(), name: z.string().optional(), data: z.unknown().optional() })
        .parse(JSON.parse(line)));
    expect(calls.filter(call => call.type === "extension_request")).toEqual([
      { type: "extension_request", sessionId: "rpc-private-route", name: "omo.task.list", data: { parent_session_id: "native-private-durable" } },
      { type: "extension_request", sessionId: "rpc-private-route", name: "omo.dag.list", data: { limit: 256, statuses: activeStatuses } },
      { type: "extension_request", sessionId: "rpc-private-route", name: "omo.memory.status", data: {} },
    ]);
  });
});

test.each([
  ["invalid", "tasks", { status: "malformed" }],
  ["oversize", "tasks", { status: "malformed" }],
  ["invalid-dag", "dag", { status: "malformed" }],
  ["invalid-memory", "memory", { status: "malformed" }],
  ["configured-unavailable", "tasks", unavailable("native_unavailable")],
  ["dag-unavailable", "dag", unavailable("native_unavailable")],
  ["memory-unavailable", "memory", unavailable("native_unavailable")],
  ["foreign-task", "tasks", owned],
  ["foreign-dag", "dag", owned],
  ["foreign-memory", "memory", owned],
  ["future-memory", "memory", unavailable("unsupported")],
] as const)("native runtime %s does not erase independent proven sections", async (mode, section, outcome) => {
  await usingApp(mode, async ({ app, cwd }) => {
    const response = await fetch(await create(app, cwd));
    expect(response.status).toBe(200);
    const fields = z.object({ tasks: z.object({ status: z.string() }).passthrough(),
      dag: z.object({ status: z.string() }).passthrough(), memory: z.object({ status: z.string() }).passthrough() })
      .parse(await response.json());
    expect(fields[section]).toEqual(outcome);
    for (const name of ["tasks", "dag", "memory"] as const) {
      if (name !== section) expect(fields[name].status).toBe("ok");
    }
    expect(JSON.stringify(fields)).not.toContain("PRIVATE-DO-NOT-RETURN");
  });
});

test.each([
  ["route-change", owned], ["identity-change", owned], ["path-change", owned], ["before-change", owned], ["stale-route", owned],
  ["legacy-route", unavailable("binding_unverified")], ["legacy-no-plugin", unavailable("unsupported")],
] as const)("native runtime %s fails closed across all sections", async (mode, outcome) => {
  await usingApp(mode, async ({ app, cwd, log }) => {
    const response = await fetch(await create(app, cwd));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(all(outcome));
    if (mode === "before-change" || mode === "legacy-route" || mode === "stale-route") {
      expect(await readFile(log, "utf8")).not.toContain("extension_request");
    }
  });
});

test("native runtime keeps empty lists distinct from unavailable and refuses unknown or inactive access", async () => {
  await usingApp("empty", async ({ app, cwd, log }) => {
    const unknown = new URL("/api/sessions/11111111-1111-4111-8111-111111111111/native-runtime", app.url);
    expect((await fetch(unknown)).status).toBe(404);
    expect(await Bun.file(log).exists()).toBe(false);
    const url = await create(app, cwd);
    expect(await (await fetch(url)).json()).toEqual({
      tasks: { status: "empty" }, dag: unknownWindow, memory: { status: "ok", totalSteps: 8, reflectedSteps: 5 },
    });
    const { token } = z.object({ token: z.string() }).parse(await (await fetch(new URL("/api/bootstrap", app.url))).json());
    const request = (path: URL, body: unknown) => fetch(path, {
      method: "POST", headers: { Origin: app.url.origin, "X-OmO-Token": token, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    expect((await request(url, { name: "omo.task.cancel" })).status).toBe(404);
    const archived = await request(new URL("actions", url), { action: "archive", enabled: true });
    expect(archived.status).toBe(200);
    const before = await readFile(log, "utf8");
    expect(await (await fetch(url)).json()).toEqual(all(unavailable("inactive")));
    expect(await readFile(log, "utf8")).toBe(before);
  });
});

test.each([
  ["current", { status: "ok", currentTodo: "Review changes", pendingTodo: 1 }],
  ["todo-zero", { status: "empty" }],
  ["empty", { status: "empty" }],
  ["todo-invalid", unavailable("malformed")],
  ["todo-budget", unavailable("incomplete")],
  ["tree-current", { status: "ok", currentTodo: "Paged Todo", pendingTodo: 0 }],
  ["todo-release", unavailable("ownership_changed")],
] as const)("workbench status distinguishes %s Todo without exposing the tree", async (mode, expected) => {
  await usingApp(mode, async ({ app, cwd, log }) => {
    const url = new URL("workbench-status?sessionId=foreign", await create(app, cwd));
    const before = (await readFile(log, "utf8")).length;
    expect((await fetch(url)).status).toBe(400);
    url.search = "";
    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(expected);
    const requests = (await readFile(log, "utf8")).slice(before).trim().split("\n")
      .map(line => z.object({ type: z.string() }).parse(JSON.parse(line)).type);
    expect(requests).toEqual(mode === "todo-release" ? ["get_state", "get_entries"] :
      mode === "tree-current" ? ["get_state", "get_entries", "get_entries", "get_state"] :
        ["get_state", "get_entries", "get_state"]);
  });
});

const treePage = z.object({
  nodes: z.array(z.strictObject({ id: z.string(), parentId: z.string().nullable(), type: z.string(),
    role: z.string().optional(), label: z.string().optional(), summary: z.string().optional() })),
  leafId: z.string().nullable(), nextCursor: z.string().optional(),
});
const older = (tree: URL, cursor: string) => new URL(`?cursor=${encodeURIComponent(cursor)}`, tree);

async function postAction(url: URL, body: unknown) {
  const { token } = z.object({ token: z.string() }).parse(await (await fetch(new URL("/api/bootstrap", url))).json());
  return fetch(new URL("actions", url), { method: "POST", headers: { Origin: url.origin,
    "X-OmO-Token": token, "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

test("details overview retains metrics without requesting history, runtime or queue text", async () => {
  await usingApp("tree-current", async ({ app, cwd, log }) => {
    const url = await create(app, cwd);
    const response = await fetch(new URL("details", url));
    expect(response.status).toBe(200);
    const overview = await response.json();
    expect(overview).not.toHaveProperty("tree");
    expect(overview).not.toHaveProperty("runtime");
    expect(overview).not.toHaveProperty("queue");
    expect(overview).toMatchObject({ stats: { totalMessages: 7, failures: 0 },
      sessionMemory: { status: "unavailable" } });
    expect(await readFile(log, "utf8")).not.toMatch(/"type":"(?:get_tree|get_entries|extension_request|get_pending_inputs)"/);
  });
});

test("tree pages cover append order without exposing message bodies, label metadata, or Native cursors", async () => {
  await usingApp("tree-current", async ({ app, cwd, log }) => {
    const url = new URL("tree", await create(app, cwd));
    const response = await fetch(url);
    expect(response.status).toBe(200);
    const receipt = await response.text();
    const newest = treePage.parse(JSON.parse(receipt));
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(newest.nodes.map(node => node.id)).toEqual(Array.from({ length: 40 }, (_, i) => `entry-${i + 5}`));
    expect(newest.nodes[0]).toMatchObject({ parentId: "entry-4", role: "assistant" });
    expect(newest.leafId).toBe("entry-42");
    expect(receipt).not.toContain("PRIVATE-DO-NOT-RETURN");
    expect(newest.nextCursor).not.toBe("entry-5");
    const cursor = z.string().parse(newest.nextCursor);
    const previous = treePage.parse(await (await fetch(older(url, cursor))).json());
    expect(previous.nodes.map(node => node.id)).toEqual(["entry-0", "entry-1", "entry-2", "entry-3", "entry-4"]);
    expect(previous.nodes[3]).toMatchObject({ parentId: "entry-1", type: "custom" });
    expect(previous.leafId).toBe("entry-42");
    expect(previous.nextCursor).toBeUndefined();
    expect(JSON.stringify(previous)).not.toContain("Paged Todo");
    const calls = (await readFile(log, "utf8")).split("\n").filter(line => line.includes('"type":"get_entries"'))
      .map(line => z.object({ tail: z.number(), maxBytes: z.number(), before: z.string().optional() }).parse(JSON.parse(line)));
    expect(calls).toEqual([{ tail: 40, maxBytes: 262144 }, { tail: 40, maxBytes: 262144, before: "entry-5" }]);
    expect(await readFile(log, "utf8")).not.toContain('"type":"get_tree"');
  });
});

test("tree singleton over the Native soft byte limit remains a bounded preview", async () => {
  await usingApp("tree-giant", async ({ app, cwd }) => {
    const response = await fetch(new URL("tree", await create(app, cwd)));
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body.length).toBeLessThan(512);
    expect(body).not.toContain("PRIVATE-DO-NOT-RETURN");
    expect(treePage.parse(JSON.parse(body)).nodes.map(node => node.id)).toEqual(["entry-44"]);
  });
});

test.each(["tree-bad-id", "tree-bad-next"])("tree rejects malformed Native page %s", async mode => {
  await usingApp(mode, async ({ app, cwd }) => {
    expect((await fetch(new URL("tree", await create(app, cwd)))).status).toBe(502);
  });
});

test.each([
  ["tree-repeat", 502], ["tree-cross-duplicate", 502], ["tree-replaced", 409], ["tree-leaf-changed", 409],
] as const)("tree continuation fails closed on %s", async (mode, status) => {
  await usingApp(mode, async ({ app, cwd }) => {
    const url = new URL("tree", await create(app, cwd));
    const { nextCursor } = treePage.parse(await (await fetch(url)).json());
    const response = await fetch(older(url, z.string().parse(nextCursor)));
    expect(response.status).toBe(status);
    if (status === 409) expect(await response.clone().json()).toMatchObject({ code: "tree_stale" });
    expect(await response.text()).not.toContain("entry-10");
  });
});

test("tree rejects malformed selectors, same-host foreign sessions, foreign hosts and a rebound workspace", async () => {
  await usingApp("tree-current", async ({ app, cwd, log }) => {
    const url = new URL("tree", await create(app, cwd));
    const before = await readFile(log, "utf8");
    for (const query of ["?cursor=", "?cursor=../x", "?cursor=a&cursor=b", "?limit=10", "?cursor=a&sessionId=foreign"]) {
      expect((await fetch(new URL(query, url))).status).toBe(400);
    }
    expect(await readFile(log, "utf8")).toBe(before);
    const cursor = z.string().parse(treePage.parse(await (await fetch(url)).json()).nextCursor);
    await usingApp("tree-current", async other => {
      const foreign = new URL("tree", await create(other.app, other.cwd));
      expect((await fetch(older(foreign, cursor))).status).toBe(409);
    });
    const sibling = new URL("tree", await create(app, cwd));
    expect((await fetch(older(sibling, cursor))).status).toBe(409);
    await rename(cwd, `${cwd}-original`);
    await mkdir(cwd);
    const beforeSwap = await readFile(log, "utf8");
    expect((await fetch(older(url, cursor))).status).toBe(403);
    expect(await readFile(log, "utf8")).toBe(beforeSwap);
  });
});

test("navigate compares expected leaf, invalidates cursors, and reads legacy leaf independently of append order", async () => {
  await usingApp("tree-current", async ({ app, cwd, log }) => {
    const url = new URL("tree", await create(app, cwd));
    const cursor = z.string().parse(treePage.parse(await (await fetch(url)).json()).nextCursor);
    expect((await postAction(url, { action: "navigate", targetId: "entry-1", expectedLeafId: "entry-44" })).status).toBe(409);
    const explicit = await postAction(url, { action: "navigate", targetId: "entry-1", expectedLeafId: "entry-42" });
    expect(explicit.status).toBe(200);
    expect(await explicit.json()).toMatchObject({ result: { leafId: "entry-1" } });
    expect((await fetch(older(url, cursor))).status).toBe(409);
    const legacy = await postAction(url, { action: "navigate", targetId: "entry-42" });
    expect(legacy.status).toBe(200);
    const requests = (await readFile(log, "utf8")).trim().split("\n").map(line => z.object({
      type: z.string(), tail: z.number().optional(), expectedLeafId: z.string().optional(),
    }).parse(JSON.parse(line)));
    expect(requests.filter(call => call.type === "get_entries").map(call => call.tail)).toEqual([40, 1]);
    expect(requests.filter(call => call.type === "navigate_tree").map(call => call.expectedLeafId)).toEqual(["entry-44", "entry-42", "entry-1"]);
    expect(requests.some(call => call.type === "get_tree" || call.type === "prompt")).toBe(false);
    expect((await fetch(older(url, cursor))).status).toBe(409);
  });
});

test("navigate never writes for a pending question or a supplied foreign route", async () => {
  await usingApp("tree-busy", async ({ app, cwd, log }) => {
    const url = await create(app, cwd);
    expect((await postAction(url, { action: "navigate", targetId: "entry-1", expectedLeafId: "entry-42",
      sessionId: "foreign" })).status).toBe(400);
    expect((await postAction(url, { action: "navigate", targetId: "entry-1", expectedLeafId: "entry-42" })).status).toBe(409);
    expect(await readFile(log, "utf8")).not.toContain('"type":"navigate_tree"');
  });
});

test("explicit navigation evicts transcript cursors without rereading the old branch", async () => {
  await usingApp("tree-transcript", async ({ app, cwd, log }) => {
    const session = await create(app, cwd);
    const path = new URL(session.href.replace(/\/native-runtime$/u, ""));
    const initial = await (await fetch(path)).json();
    expect(initial.messages.at(-1).content).toBe("active leaf entry-42");
    expect((await postAction(session, { action: "navigate", targetId: "entry-1", expectedLeafId: "entry-42" })).status).toBe(200);
    const stale = new URL("transcript", session);
    stale.searchParams.set("cursor", initial.page.olderCursor);
    expect((await fetch(stale)).status).toBe(409);
    const current = await (await fetch(path)).json();
    expect(current.messages.at(-1).content).toBe("active leaf entry-1");
    expect(current.page.id).not.toBe(initial.page.id);
    const requests: { type: string }[] = (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line));
    expect(requests.filter(call => call.type === "get_messages")).toHaveLength(2);
    expect(requests.some(call => call.type === "get_tree" || call.type === "get_snapshot")).toBe(false);
  });
});

test("navigate forwards an explicit null expected leaf rather than substituting an appended id", async () => {
  await usingApp("tree-null-leaf", async ({ app, cwd, log }) => {
    const response = await postAction(await create(app, cwd), { action: "navigate", targetId: "entry-1", expectedLeafId: null });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ result: { leafId: "entry-1" } });
    expect(await readFile(log, "utf8")).not.toContain('"type":"get_entries"');
  });
});

test.each([
  ["tree-current", { status: "ok", leafId: "entry-42", todo: { status: "ok", phases: [
    { name: "Checks", tasks: [{ content: "Paged Todo", status: "in_progress" }] },
  ] }, memory: { status: "ok", gate: { status: "skipped", consecutiveFailures: 1, candidateCount: 2 } } }, 2],
  ["tree-null-leaf", { status: "ok", leafId: null, todo: { status: "none" }, memory: { status: "none" } }, 2],
  ["tree-budget", unavailable("incomplete"), 4],
  ["tree-giant", unavailable("incomplete"), 1],
  ["tree-cross-duplicate", unavailable("malformed"), 2],
  ["tree-cycle", unavailable("malformed"), 2],
  ["tree-replaced", unavailable("ownership_changed"), 2],
  ["tree-leaf-changed", unavailable("ownership_changed"), 2],
  ["tree-unsupported", unavailable("unsupported"), 1],
] as const)("branch runtime %s requires complete bounded ancestry and no get_tree fallback", async (mode, expected, count) => {
  await usingApp(mode, async ({ app, cwd, log }) => {
    const url = new URL("branch-runtime", await create(app, cwd));
    expect((await fetch(new URL("?tail=400", url))).status).toBe(400);
    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(expected);
    const trace = await readFile(log, "utf8");
    expect(trace).not.toContain('"type":"get_tree"');
    expect(trace.match(/"type":"get_entries"/g)).toHaveLength(count);
  });
});

async function listedDag(url: URL) {
  const body: unknown = await (await fetch(url)).json();
  const { dag: { rows: [row] } } = z.object({ dag: z.object({
    status: z.literal("ok"), rows: z.tuple([z.object({ key: z.string().regex(/^[a-f0-9]{64}$/u) })]),
  }) }).parse(body);
  return { body, detail: new URL(`${url.pathname}/dag/${row.key}`, url) };
}

const taskKey = z.string().regex(/^[a-f0-9]{64}$/u);
const taskKeys = z.object({ tasks: z.object({
  rows: z.array(z.object({ key: taskKey })),
}) });

test("DAG scopes request independent Native windows and recheck membership", async () => {
  await usingApp("select-split", async ({ app, cwd, log }) => {
    const url = await create(app, cwd);
    const history = new URL(`${url.pathname}/dag-history`, url);
    const { detail } = await listedDag(url);
    const calls = async () => (await readFile(log, "utf8")).trim().split("\n").flatMap(line => {
      const row = z.object({ name: z.string().optional(), data: z.unknown().optional() }).parse(JSON.parse(line));
      return row.name === "omo.dag.list" ? [row.data] : [];
    });
    expect(await calls()).toEqual([{ limit: 256, statuses: activeStatuses }]);
    const closed = z.object({ status: z.literal("ok"), coverage: z.literal("native_window"),
      rows: z.array(z.object({ key: z.string(), status: z.literal("completed") })).length(255),
      limitReached: z.literal(false) }).parse(await (await fetch(history)).json());
    expect(await calls()).toEqual([{ limit: 256, statuses: activeStatuses }, { limit: 256, statuses: closedStatuses }]);
    const terminal = new URL(`${url.pathname}/dag/${closed.rows[0]?.key}`, url);
    expect(await (await fetch(terminal)).json()).toEqual({ status: "not_found" });
    expect(await (await fetch(new URL("?scope=history", detail))).json()).toEqual({ status: "not_found" });
    expect(await readFile(log, "utf8")).not.toContain("omo.dag.snapshot");
    expect(await (await fetch(new URL("?scope=history", terminal))).json()).toMatchObject({
      status: "ok", runStatus: "completed",
    });
  });
});

test("a saturated Native window cannot establish that there is no active DAG", async () => {
  await usingApp("select-saturated", async ({ app, cwd, log }) => {
    const url = await create(app, cwd);
    expect(await (await fetch(url)).json()).toMatchObject({ dag: unknownWindow });
    expect(await readFile(log, "utf8")).not.toContain(`"statuses":${JSON.stringify(closedStatuses)}`);
    const history = await (await fetch(new URL(`${url.pathname}/dag-history`, url))).json();
    expect(history).toMatchObject({ status: "ok", coverage: "native_window", limitReached: true });
    expect(history.rows).toHaveLength(256);
  });
});

test.each([["select-wrong-scope", { status: "malformed" }], ["empty", unknownWindow]])(
  "DAG history distinguishes %s from a verified empty set", async (mode, expected) => {
    await usingApp(mode, async ({ app, cwd }) => {
      const url = await create(app, cwd);
      const history = new URL(`${url.pathname}/dag-history`, url);
      expect(await (await fetch(history)).json()).toEqual(expected);
    });
  });

test("current Todo stops at the newest visible list; history is bounded, deduped and branch-local", async () => {
  await usingApp("tree-todo-snapshots", async ({ app, cwd, log }) => {
    const base = await create(app, cwd);
    const current = new URL("branch-runtime?scope=todo", base);
    const history = new URL("todo-history", base);
    const calls = async () => (await readFile(log, "utf8")).match(/"type":"get_entries"/g)?.length ?? 0;
    expect(await (await fetch(current)).json()).toEqual({
      status: "ok", leafId: "entry-200", todo: { status: "ok", phases: [{ name: "Checks", tasks: [
        { content: "Current item", status: "in_progress" }, { content: "Done item", status: "completed" },
      ] }] },
    });
    expect(await calls()).toBe(1);
    expect(await (await fetch(history)).json()).toEqual({ status: "ok", leafId: "entry-200", limitReached: true, snapshots: [
      { phases: [{ name: "Checks", tasks: [{ content: "Closed item", status: "completed" }] }] },
    ] });
    expect(await calls()).toBe(5);
    expect((await postAction(base, { action: "navigate", targetId: "entry-198", expectedLeafId: "entry-200" })).status).toBe(200);
    expect(await (await fetch(current)).json()).toEqual({ status: "ok", leafId: "entry-198", todo: { status: "none" } });
    expect(await (await fetch(history)).json()).toMatchObject({ leafId: "entry-198", snapshots: [
      { phases: [{ name: "Checks", tasks: [{ content: "Closed item", status: "completed" }] }] },
    ] });
    expect((await postAction(base, { action: "navigate", targetId: "entry-199", expectedLeafId: "entry-198" })).status).toBe(200);
    expect(await (await fetch(current)).json()).toEqual({ status: "ok", leafId: "entry-199", todo: { status: "none" } });
  });
});

test("native runtime DAG choice returns bounded local topology using only fixed read RPCs", async () => {
  await usingApp("select-current", async ({ app, cwd, log }) => {
    const url = await create(app, cwd);
    const before = (await readFile(log, "utf8")).length;
    const { body, detail } = await listedDag(url);
    const { tasks: { rows: [first, second, unobserved] } } = taskKeys.parse(body);
    expect(first?.key).not.toBe(second?.key);
    expect(body).toEqual({
      tasks: { status: "ok", rows: [
        { key: first?.key, status: "error", createdAt: time, updatedAt: time, agent: "explore", executionMode: "in-process",
          title: "Review changes", description: "Inspect changes", configuredModel: "fixture/requested",
          effectiveModel: { provider: "fixture", modelId: "observed", reasoning: "high" } },
        { key: second?.key, status: "error", createdAt: time, updatedAt: time, agent: "explore", executionMode: "in-process",
          title: "Review changes", configuredModel: "fixture/fallback" },
        { key: unobserved?.key, status: "error", createdAt: time, updatedAt: time, agent: "explore",
          executionMode: "in-process", title: "Prepare checks", configuredModel: "fixture/assigned" },
      ], omittedCount: 0 },
      dag: { status: "ok", rows: [{ status: "running", createdAt: time, updatedAt: time,
        name: "Verify build", nodeCount: 3, counts: { running: 1, completed: 2 }, key: detail.pathname.split("/").at(-1) }],
      limitReached: false, coverage: "native_window" },
      memory: { status: "ok", totalSteps: 8, reflectedSteps: 5 },
    });
    detail.search = "?runId=foreign&name=omo.dag.cancel";
    const response = await fetch(detail);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const receipt = await response.text();
    expect(JSON.parse(receipt)).toEqual({ status: "ok", runStatus: "running", name: "Verify build",
      createdAt: time, startedAt: time,
      waves: [{ index: 0, nodes: [0, 1] }, { index: 1, nodes: [2] }],
      nodes: [
        { id: 0, state: "completed", attempt: 1, upstream: [], agent: "explore", label: "Inspect build",
          startedAt: time, completedAt: time, configuredModel: "fixture/node-override", taskKey: first?.key },
        { id: 1, state: "completed", attempt: 2, upstream: [], taskKey: second?.key },
        { id: 2, state: "running", attempt: 1, upstream: [0, 1], category: "quick" },
      ],
    });
    expect(`${JSON.stringify(body)}${receipt}`).not.toMatch(/PRIVATE-DO-NOT-RETURN|\/home\/private|private-(?:build|test|report)-id|st_1234567[0189]|dag_22222222/u);
    const requests = (await readFile(log, "utf8")).slice(before).trim().split("\n").map(line =>
      z.object({ type: z.string(), name: z.string().optional(), data: z.unknown().optional() }).parse(JSON.parse(line)));
    expect(requests).toEqual([
      { type: "get_state" },
      { type: "extension_request", name: "omo.task.list", data: { parent_session_id: "native-private-durable" } },
      { type: "extension_request", name: "omo.dag.list", data: { limit: 256, statuses: activeStatuses } },
      { type: "extension_request", name: "omo.memory.status", data: {} },
      { type: "get_state" }, { type: "get_state" },
      { type: "extension_request", name: "omo.dag.list", data: { limit: 256, statuses: activeStatuses } },
      { type: "get_state" },
      { type: "extension_request", name: "omo.dag.snapshot", data: { runId: "dag_22222222-2222-4222-8222-222222222222" } },
      { type: "extension_request", name: "omo.task.list", data: { parent_session_id: "native-private-durable" } },
      { type: "get_state" },
    ]);
  });
});

test.each([
  ["select-task-unavailable", unavailable("native_unavailable")],
  ["select-task-foreign", owned],
  ["select-task-duplicate", { status: "malformed" }],
  ["select-task-truncated", { status: "ok", omittedCount: 4 }],
] as const)("DAG keeps its topology when task identity is incomplete or unproven (%s)", async (mode, expected) => {
  await usingApp(mode, async ({ app, cwd }) => {
    const { body, detail } = await listedDag(await create(app, cwd));
    expect(body).toMatchObject({ tasks: expected });
    const graph = z.object({ status: z.literal("ok"),
      nodes: z.array(z.object({ id: z.number(), taskKey: taskKey.optional() })),
    }).parse(await (await fetch(detail)).json());
    expect(graph.nodes).toEqual(mode === "select-task-truncated" ?
      [{ id: 0, taskKey: taskKeys.parse(body).tasks.rows[0]?.key }, { id: 1 }, { id: 2 }] :
      [{ id: 0 }, { id: 1 }, { id: 2 }]);
  });
});

test.each([
  ["select-foreign", owned], ["select-release", owned],
  ["select-malformed", { status: "malformed" }], ["select-overbudget", { status: "malformed" }],
  ["select-bytes", { status: "malformed" }], ["select-delisted", { status: "not_found" }],
  ["select-crossed", { status: "not_found" }],
] as const)("native DAG detail fails closed for %s", async (mode, expected) => {
  await usingApp(mode, async ({ app, cwd, log }) => {
    const { detail } = await listedDag(await create(app, cwd));
    expect(await (await fetch(detail)).json()).toEqual(expected);
    if (mode === "select-delisted") expect(await readFile(log, "utf8")).not.toContain("omo.dag.snapshot");
  });
});

test("DAG selectors cannot cross a binding or name a raw run; replaced workspaces cannot be read", async () => {
  await usingApp("select-current", async ({ app, cwd, log }) => {
    const url = await create(app, cwd);
    const { body, detail } = await listedDag(url);
    const firstKeys = taskKeys.parse(body).tasks.rows.map(row => row.key);
    const tampered = new URL(detail);
    tampered.pathname = `${detail.pathname.slice(0, -1)}${detail.pathname.endsWith("0") ? "1" : "0"}`;
    expect(await (await fetch(tampered)).json()).toEqual({ status: "not_found" });
    expect((await fetch(new URL(`${url.pathname}/dag/dag_22222222-2222-4222-8222-222222222222`, url))).status).toBe(404);
    await usingApp("select-current", async other => {
      const otherUrl = await create(other.app, other.cwd);
      const foreign = new URL(`${otherUrl.pathname}/dag/${detail.pathname.split("/").at(-1)}`, otherUrl);
      expect(await (await fetch(foreign)).json()).toEqual({ status: "not_found" });
      expect(await readFile(other.log, "utf8")).not.toContain("omo.dag.snapshot");
      const { body: otherBody, detail: otherDetail } = await listedDag(otherUrl);
      const otherKeys = taskKeys.parse(otherBody).tasks.rows.map(row => row.key);
      expect(otherKeys.every(key => !firstKeys.includes(key))).toBe(true);
      expect(await (await fetch(otherDetail)).json()).toMatchObject({
        nodes: [{ taskKey: otherKeys[0] }, { taskKey: otherKeys[1] }, { id: 2 }],
      });
      const wrongDomain = new URL(`${otherUrl.pathname}/dag/${otherKeys[0]}`, otherUrl);
      expect(await (await fetch(wrongDomain)).json()).toEqual({ status: "not_found" });
    });
    const before = await readFile(log, "utf8");
    expect(before).not.toContain("omo.dag.snapshot");
    await rename(cwd, `${cwd}-original`);
    await mkdir(cwd);
    expect((await fetch(detail)).status).toBe(403);
    expect((await fetch(new URL("workbench-status", url))).status).toBe(403);
    expect(await readFile(log, "utf8")).toBe(before);
  });
});

const nativeOmo = process.env.OMO_WEB_REAL_RUNTIME_BIN;
const realRuntime = nativeOmo ? test : test.skip;

realRuntime("reads two real Web bindings and seeded DAG/task records through isolated private stdio", async () => {
  if (!nativeOmo) throw new Error("Set OMO_WEB_REAL_RUNTIME_BIN to the installed OmO package entry");
  const root = await mkdtemp(join(tmpdir(), "omo-web-native-runtime-real-"));
  const cwd = join(root, "workspace");
  const home = join(root, "home");
  const profile = join(root, "profile");
  const web = join(root, "web");
  const taskState = join(root, "task-state");
  let app: Awaited<ReturnType<typeof startApp>> | undefined;
  try {
    await Promise.all([mkdir(cwd), mkdir(join(home, ".omo"), { recursive: true }), mkdir(profile),
      mkdir(join(taskState, "tasks"), { recursive: true }), mkdir(join(taskState, "dag", "runs"), { recursive: true })]);
    await writeFile(join(home, ".omo", "omo.json"), JSON.stringify({
      task: { state_dir: taskState },
    }));
    await writeFile(join(profile, "settings.json"), JSON.stringify({
      defaultProvider: "fixture", defaultModel: "fixture", quietStartup: true,
    }));
    await writeFile(join(profile, "models.json"), JSON.stringify({ providers: {
      fixture: { api: "openai-completions", baseUrl: "http://127.0.0.1:1/v1", apiKey: "fixture-never-used",
        models: [{ id: "fixture", name: "Only for offline registry", contextWindow: 128000, maxTokens: 4096 }] },
    } }));
    app = await startApp({ dataDir: web, cliAgentDir: profile, workspaces: [cwd], port: 0,
      engineCommand: ["/usr/bin/bwrap", "--unshare-net", "--die-with-parent", "--ro-bind", "/", "/",
        "--dev", "/dev", "--proc", "/proc", "--bind", root, root, "--clearenv",
        "--setenv", "PATH", "/usr/bin:/bin", "--setenv", "HOME", home, "--setenv", "TMPDIR", root,
        "--setenv", "XDG_CONFIG_HOME", join(root, "config"), "--setenv", "XDG_CACHE_HOME", join(root, "cache"),
        "--setenv", "XDG_STATE_HOME", join(root, "state"), "--setenv", "XDG_DATA_HOME", join(root, "data"),
        "--setenv", "OMO_CODING_AGENT_DIR", profile, "--setenv", "SENPI_CODING_AGENT_DIR", profile,
        "--setenv", "PI_CODING_AGENT_DIR", profile, "--chdir", cwd,
        process.execPath, "--no-env-file", nativeOmo, "--mode", "rpc", "--multi-session", "--offline",
        "--no-approve", "--session-runtime", "in-process", "--omo-senpi-builtin-mcps-disabled"],
    });
    const boot = z.object({ engine: z.object({ online: z.boolean(), version: z.string() }) })
      .parse(await (await fetch(new URL("/api/bootstrap", app.url))).json());
    expect(boot.engine).toEqual({ online: true, version: "2026.12.19-12" });
    const a = await create(app, cwd);
    const b = await create(app, cwd);
    expect(a.pathname).not.toBe(b.pathname);
    for (const url of [a, b]) {
      const response = await fetch(url);
      const receipt = await response.text();
      expect(response.status).toBe(200);
      expect(JSON.parse(receipt)).toEqual({
        tasks: { status: "empty" }, dag: unknownWindow, childTranscript: true,
        memory: { status: "ok", totalSteps: 0, reflectedSteps: 0 },
      });
      const snapshotUrl = new URL(url);
      snapshotUrl.pathname = snapshotUrl.pathname.slice(0, -"/native-runtime".length);
      const snapshot = await (await fetch(snapshotUrl)).json();
      expect(snapshot.messages).toEqual([]);
      expect(await (await fetch(new URL("workbench-status", url))).json()).toEqual({ status: "empty" });
    }

    // Storage layout from installed omo-task.js (createTaskRecord / DAG readCheckpoint).
    // Seed terminal records only; no prompt, native run creation, or child is needed.
    const webId = z.uuid().parse(a.pathname.split("/")[3]);
    const { nativeId: owner } = z.object({ nativeId: z.uuid() }).parse(
      JSON.parse(await readFile(join(web, "sessions", `${webId}.json`), "utf8")));
    const taskId = "st_11223344";
    const runId = `dag_${crypto.randomUUID()}`;
    const taskPath = join(taskState, "tasks", `${taskId}.json`);
    const dagPath = join(taskState, "dag", "runs", `${runId}.json`);
    const now = new Date().toISOString();
    const privateText = "PRIVATE-SEED /tmp/not-for-display";
    const nodes = [
      { id: "private-seed-build", label: "Verify build", state: "completed", attempt: 1, dependsOn: [],
        route: { kind: "category", category: "quick" }, taskId, prompt: privateText },
      { id: "private-seed-test", label: "Review test output", state: "completed", attempt: 1, dependsOn: ["private-seed-build"],
        route: { kind: "agent", agent: "explore", model: "fixture/review" }, prompt: privateText },
    ];
    const taskRecord = JSON.stringify({
      task_id: taskId, status: "completed", residency_state: "persisted_only", task_summary: "Run tests",
      parent_session_id: owner, root_session_id: owner, depth: 1, execution_mode: "in-process",
      model: "fixture/fixture", category: "quick", notify_on_terminal: false, created_at: now, updated_at: now,
      effective_model: { provider: "observed-provider", model_id: "observed-model",
        display: "observed-provider/observed-model", reasoning: "high", source: "explicit" },
      notification: { run_epoch: 0, notified_epoch: 0 }, final_response: privateText,
      error_message: privateText, description: "Run the isolated suite",
    });
    const dagRecord = JSON.stringify({
      schemaVersion: 1, checkpointSeq: 0, runId, runKey: "private-seed", name: "Verify build",
      parentSessionId: owner, rootSessionId: owner, status: "completed", generation: 1, createdAt: now, updatedAt: now,
      definitionFingerprint: "fixture", definition: { nodes }, nodes, diagnostics: [],
      edges: [{ from: "private-seed-build", to: "private-seed-test" }],
      waves: [{ index: 0, nodeIds: ["private-seed-build"] }, { index: 1, nodeIds: ["private-seed-test"] }],
      criticalPath: ["private-seed-build", "private-seed-test"], bottlenecks: [],
    });
    await Promise.all([writeFile(taskPath, taskRecord), writeFile(dagPath, dagRecord)]);
    const body = await (await fetch(a)).json();
    expect(body).toMatchObject({ tasks: { status: "ok" } });
    const linkedKey = taskKey.parse(taskKeys.parse(body).tasks.rows[0]?.key);
    expect(body).toMatchObject({
      tasks: { status: "ok", rows: [{ key: linkedKey, category: "quick", executionMode: "in-process",
        title: "Run tests", description: "Run the isolated suite", configuredModel: "fixture/fixture",
        effectiveModel: { provider: "observed-provider", modelId: "observed-model", reasoning: "high" } }] },
      dag: unknownWindow,
    });
    expect(JSON.stringify(body)).not.toContain(privateText);
    const history = await (await fetch(new URL(`${a.pathname}/dag-history`, a))).json();
    expect(history).toMatchObject({ status: "ok", coverage: "native_window",
      rows: [{ name: "Verify build", nodeCount: 2, counts: { completed: 2 } }] });
    const key = z.object({ rows: z.tuple([z.object({ key: z.string() })]) }).parse(history).rows[0].key;
    const detail = new URL(`${a.pathname}/dag/${key}?scope=history`, a);
    const graph = await (await fetch(detail)).text();
    expect(graph).not.toContain(privateText);
    for (const id of [taskId, runId, "private-seed-build", "private-seed-test"]) {
      expect(`${JSON.stringify(body)}${JSON.stringify(history)}${graph}`).not.toContain(id);
    }
    expect(JSON.parse(graph)).toEqual({ status: "ok", runStatus: "completed", name: "Verify build", createdAt: Date.parse(now),
      waves: [{ index: 0, nodes: [0] }, { index: 1, nodes: [1] }],
      nodes: [{ id: 0, state: "completed", attempt: 1, category: "quick", label: "Verify build", taskKey: linkedKey, upstream: [] },
        { id: 1, state: "completed", attempt: 1, agent: "explore", label: "Review test output",
          configuredModel: "fixture/review", upstream: [0] }],
    });
    expect(await (await fetch(b)).json()).toEqual({
      tasks: { status: "empty" }, dag: unknownWindow, memory: { status: "ok", totalSteps: 0, reflectedSteps: 0 }, childTranscript: true,
    });
    const cross = new URL(`${b.pathname}/dag/${key}?scope=history`, b);
    expect(await (await fetch(cross)).json()).toEqual({ status: "not_found" });
    expect(await Promise.all([readFile(taskPath, "utf8"), readFile(dagPath, "utf8")])).toEqual([taskRecord, dagRecord]);
    console.log(`Native runtime HTTP verified: Senpi ${boot.engine.version}, two private stdio bindings, seeded read-only topology`);
  } finally {
    try { await app?.stop(); } finally { await rm(root, { recursive: true, force: true }); }
  }
});

test("task output keeps a genuine allowlisted tool failure marker and nothing else", () => {
  const expected = { parent: "native-private-durable", taskId: "st_12345678", mode: "full" } as const;
  const snapshot = { task_id: "st_12345678", parent_session_id: "native-private-durable", status: "completed" as const,
    final_response: "Done" };
  const projected = projectTaskOutput({ kind: "transcript", mode: "full", source: "event-log", truncated: false,
    snapshot,
    transcript: ["assistant: Working", "tool: read", "tool[error]: bash",
      "tool[error]: exfiltrate", "assistant: After failure"].join("\n") }, expected);
  expect(projected.status).toBe("ok");
  if (projected.status !== "ok") throw new Error("projection must stay ok for a genuine failure marker");
  // Final answer stays first; transcript order is unchanged; the unknown tool is dropped.
  expect(projected.rows).toEqual([{ kind: "final", text: "Done" },
    { kind: "assistant", text: "Working" },
    { kind: "tool", text: "read" },
    { kind: "tool", text: "bash", failed: true },
    { kind: "assistant", text: "After failure" }]);
  expect(projected.filtered).toBe(true);
  expect(JSON.stringify(projected)).not.toContain("exfiltrate");
  for (const row of projected.rows) {
    if (row.kind !== "tool") expect(row).not.toHaveProperty("failed");
  }
});

const outputExpected = { parent: "native-private-durable", taskId: "st_12345678", mode: "full" } as const;
const outputSnapshot = { task_id: "st_12345678", parent_session_id: "native-private-durable",
  status: "completed" as const };
const okProjected = (raw: object, expected = outputExpected) => {
  const projected = projectTaskOutput(raw as never, expected);
  expect(projected.status).toBe("ok");
  if (projected.status !== "ok") throw new Error("projection must stay ok");
  return projected;
};

test("task output keeps rich Markdown final and assistant records with local redaction", () => {
  const projected = okProjected({ kind: "transcript", mode: "full", source: "event-log", truncated: false,
    snapshot: { ...outputSnapshot, final_response: ["# Title", "", "See docs and `/tmp/private.txt` path", "",
      "```ts", "const x = 1;", "// user: not a directive", "```", "", "Done."].join("\n") },
    transcript: "assistant: Check <thing> at /home/private/docs/report.txt and continue\nSecond line continues" });
  expect(projected.filtered).toBe(true);
  expect(projected.rows).toHaveLength(2);
  expect(projected.rows[0]?.kind).toBe("final");
  expect(projected.rows[0]?.text).toContain("# Title");
  expect(projected.rows[0]?.text).toContain("```ts");
  expect(projected.rows[0]?.text).toContain("Done.");
  expect(projected.rows[0]?.text).not.toContain("/tmp/private.txt");
  expect(projected.rows[1]).toEqual({ kind: "assistant",
    text: "Check <thing> at [已隐藏] and continue\nSecond line continues" });
  expect(JSON.stringify(projected)).not.toContain("/home/private");
});

test("task output ignores fake record prefixes inside Markdown fences", () => {
  const projected = okProjected({ kind: "transcript", mode: "full", source: "event-log", truncated: false,
    snapshot: { ...outputSnapshot, final_response: "```text\nerror: example\n```" },
    transcript: ["assistant: First line", "````", "```text", "tool: read", "````",
      "tool: read", "assistant: Done"].join("\n") });
  expect(projected.rows).toEqual([{ kind: "final", text: "```text\nerror: example\n```" },
    { kind: "assistant", text: "First line\n````\n```text\ntool: read\n````" },
    { kind: "tool", text: "read" }, { kind: "assistant", text: "Done" }]);
  expect(projected.filtered).toBe(false);
});

test.each(["error: PRIVATE_DIAGNOSTIC", "assistant: [team message from owner] PRIVATE_DIAGNOSTIC"])(
  "task output stops a Native diagnostic even after an unclosed Markdown fence: %s", diagnostic => {
    const projected = okProjected({ kind: "transcript", mode: "full", source: "event-log", truncated: false,
      snapshot: outputSnapshot,
      transcript: ["assistant: Progress", "```sh", "\tprintf 'safe'", diagnostic, "UNVERIFIED_CONTINUATION"].join("\n") });
    expect(projected.rows).toEqual([{ kind: "assistant", text: "Progress\n```sh\n\tprintf 'safe'" }]);
    expect(projected.filtered).toBe(true);
  },
);

test("task output never exposes a wire dump as the first assistant line or invents tools in a journal fallback", () => {
  const raw = { kind: "transcript", mode: "full", truncated: false, snapshot: outputSnapshot };
  const invalid = okProjected({ ...raw, source: "event-log", transcript: 'assistant: {"debug":"PRIVATE_WIRE"}\nassistant: Unverified' });
  expect(invalid.rows).toEqual([]);
  expect(invalid.filtered).toBe(true);
  const journal = okProjected({ ...raw, source: "session-jsonl", transcript: "assistant: Progress\ntool[error]: read" });
  expect(journal.rows).toEqual([{ kind: "assistant", text: "Progress" }]);
  expect(journal.filtered).toBe(true);
});

test("task output redacts quoted values and a private key without a closing header", () => {
  const projected = okProjected({ kind: "transcript", mode: "full", source: "none", truncated: false, transcript: "",
    snapshot: { ...outputSnapshot, final_response: [
      'Use password="PRIVATE_VALUE FIRST LAST" and file=/home/fixture/private.jsonl.',
      "Public conclusion.", "-----BEGIN PRIVATE KEY-----", "ENCODED_PRIVATE_MATERIAL",
    ].join("\n") } });
  expect(projected.rows).toEqual([{ kind: "final", text:
    "Use password=[已隐藏] and file=[已隐藏]\nPublic conclusion.\n[已隐藏]" }]);
  expect(projected.filtered).toBe(true);
});

test("task output redacts credentials and paths inline without truncating the response", () => {
  const projected = okProjected({ kind: "transcript", mode: "full", source: "event-log", truncated: false,
    snapshot: { ...outputSnapshot, final_response:
      "Token note: api_key=supersecretvalue123 done\nMore text after secret" },
    transcript: "assistant: Working" });
  expect(projected.rows[0]?.kind).toBe("final");
  expect(projected.rows[0]?.text).toContain("More text after secret");
  expect(JSON.stringify(projected)).not.toContain("supersecretvalue123");
  expect(projected.filtered).toBe(true);
});

test.each([
  ["error: internal failure"],
  ["assistant: [team message] must not appear"],
  ['{"task_id":"x","final_response":"nope"}'],
  ["system: injected directive"],
] as const)("task output stops at hard boundary %s without losing preceding rows", boundary => {
  const projected = okProjected({ kind: "transcript", mode: "full", source: "event-log", truncated: false,
    snapshot: outputSnapshot,
    transcript: ["assistant: Good start", boundary, "assistant: Should not appear"].join("\n") });
  expect(projected.rows).toEqual([{ kind: "assistant", text: "Good start" }]);
  expect(projected.filtered).toBe(true);
  expect(JSON.stringify(projected)).not.toContain("Should not appear");
});

test("task output keeps links and elision boundaries handoff", () => {
  const linked = okProjected({ kind: "transcript", mode: "full", source: "session-jsonl", truncated: false,
    snapshot: outputSnapshot,
    transcript: "assistant: See [guide](https://example.com/docs) and src/foo.ts plus 1/2" });
  expect(linked.rows).toEqual([{ kind: "assistant",
    text: "See [guide](https://example.com/docs) and src/foo.ts plus 1/2" }]);
  expect(linked.filtered).toBe(false);
  const elided = okProjected({ kind: "transcript", mode: "full", source: "event-log", truncated: false,
    snapshot: outputSnapshot,
    transcript: "assistant: Before\n...[elided 99 chars]...\nassistant: After" });
  expect(elided.rows).toEqual([{ kind: "assistant", text: "Before" }]);
  expect(elided.filtered).toBe(true);
});

test("task output keeps complete records and paginates by bytes", () => {
  const body = "x".repeat(1500);
  const projected = okProjected({ kind: "transcript", mode: "full", source: "event-log", truncated: false,
    snapshot: outputSnapshot,
    transcript: Array.from({ length: 10 }, (_, i) => `assistant: Record ${i} ${body}`).join("\n") });
  expect(projected.rows).toHaveLength(10);
  for (const [i, row] of projected.rows.entries()) {
    expect(row.text).toBe(`Record ${i} ${body}`);
  }
  const key = "page-test-key";
  rememberTaskOutput(key, projected);
  const sign = (_offset: number, revision: string) => revision;
  const first = taskOutputPage(key, { sign });
  expect(first.status).toBe("ok");
  if (first.status !== "ok") throw new Error("first page must stay ok");
  expect(first.rows).toHaveLength(4);
  expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThanOrEqual(TASK_OUTPUT_PAGE_BYTES);
  expect(first.next).toBeDefined();
  expect(first.previous).toBeUndefined();
  const second = taskOutputPage(key, { cursor: first.next, sign });
  expect(second.status).toBe("ok");
  if (second.status !== "ok") throw new Error("second page must stay ok");
  expect(second.previous).toBeDefined();
  expect(taskOutputPage(key, { cursor: second.previous, sign })).toEqual(first);
  expect(taskOutputPage(key, { cursor: `5.${"0".repeat(64)}`, sign })).toEqual({ status: "stale" });
});

test("task output keeps long fenced code renderable across bounded rows", () => {
  const lines = Array.from({ length: 85 }, (_, i) => `console.log("验证第 ${i + 1} 行 Markdown 输出");`);
  const projected = okProjected({ kind: "transcript", mode: "full", source: "none", truncated: false, transcript: "",
    snapshot: { ...outputSnapshot, final_response: ["```js", ...lines, "```"].join("\n") } });
  const restored = projected.rows.flatMap(row => {
    const parts = row.text.split("\n");
    expect(parts[0]).toBe("```js");
    expect(parts.at(-1)).toBe("```");
    return parts.slice(1, -1);
  });
  expect(restored).toEqual(lines);
  expect(projected.rows.every(row => Buffer.byteLength(row.text) <= 2048)).toBe(true);
});
