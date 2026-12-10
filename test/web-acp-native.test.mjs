import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import activate from "../native/web-acp.mjs";

const fixture = fileURLToPath(new URL("./web-acp-native-fixture.mjs", import.meta.url));
const stdioToken = "abcd1234".repeat(8);
const stdioArgv = ["--mode", "rpc", "--multi-session", "--session-runtime", "in-process"];
const role = "external-fixture";
const requestId = "612b63ea-d1fb-475c-949e-123456789abc";
const agent = { role, requestId, model: "catalogue/v2", prompt: "Review the local fixture." };
const dag = { requestId, name: "Local check", nodes: [
  { id: "read", role, prompt: "Read the fixture.", dependsOn: [] },
  { id: "verify", role, model: agent.model, prompt: "Verify the fixture.", dependsOn: ["read"] },
] };
const good = { ok: true, result: { accepted: true } };
const fail = code => ({ ok: false, code });

function rig({ execute, names = ["task", "workflow"], configured = true, staged = true, loaded = role, categories = ["worker"],
  token, sessionContext = {}, sessionKind = "interactive", mode = "rpc", argv = [] } = {}) {
  const handlers = new Map(), lifecycle = new Map(), calls = [], effects = [];
  const requestContext = { ownerId: "host-owner", disconnectSignal: new AbortController().signal,
    admit(start) { effects.push("admit"); return start(); } };
  const pi = {
    sessionContext, sessionKind,
    on: (event, handler) => lifecycle.set(event, handler),
    rpc: { handle: (name, handler, opts) => handlers.set(name, { handler, opts }) },
    getAllTools: () => names.map(name => name !== "task" ? { name } : {
      name, description: `- subagent_type invokes a loaded agent directly. Available agents: ${loaded}\n- category routes to the category worker. Available categories:\n${categories.map(name => `  - ${name}`).join("\n")}`,
      parameters: { properties: { model: { description: staged ? "using an exact acp:<external-role>/<model-id> ref" : "a native model" } } },
    }),
    executeTool(name, params, options) {
      effects.push([name, params]);
      if (execute) return execute(name, params, options);
      if (name === "task") return { details: { task_id: "st_fixture", status: "running", mode: "spawn", run_in_background: true }, content: [] };
      return { details: { kind: "started", run_id: "dag_fixture" }, content: [] };
    },
  };
  const keys = ["OMO_WEB_ACP_AGENTS_MODULE", "OMO_WEB_ACP_ROUTES_MODULE", "OMO_WEB_ACP_CUSTODY"];
  const before = keys.map(key => process.env[key]);
  const previousArgv = process.argv;
  try {
    [configured ? fixture : undefined, configured ? fixture : undefined, token].forEach((value, i) =>
      value === undefined ? delete process.env[keys[i]] : process.env[keys[i]] = value);
    process.argv = [...previousArgv.slice(0, 2), ...argv];
    activate(pi);
  } finally {
    process.argv = previousArgv;
    keys.forEach((key, i) => before[i] === undefined ? delete process.env[key] : process.env[key] = before[i]);
  }
  const ctx = { cwd: "first", calls, mode, isIdle: () => true,
    modelRegistry: { getAvailable: () => [{ provider: "fixture", id: "native/v2" }] } };
  const start = (next = ctx) => lifecycle.get("session_start")({}, next);
  const close = () => lifecycle.get("session_shutdown")({}, ctx);
  const rpc = (surface, input, owner) => handlers.get("omo.web.acp").handler({ surface, input }, owner);
  return { rpc, start, close, ctx, handlers, calls, effects, requestContext };
}

test("the single RPC is not observable, and follows the current Native lifecycle context", async () => {
  const { rpc, start, close, ctx, handlers } = rig();
  expect([...handlers.keys()]).toEqual(["omo.web.acp"]);
  expect(handlers.get("omo.web.acp").opts).toBeUndefined();
  expect(await rpc("backends", { action: "list" })).toEqual(fail("session_unavailable"));
  start();
  expect(await rpc("backends", { action: "list" })).toMatchObject({ ok: true, result: { agents: [{ boundRoles: ["first"] }] } });
  start({ ...ctx, cwd: "second" });
  expect(await rpc("backends", { action: "list" })).toMatchObject({ ok: true, result: { agents: [{ boundRoles: ["second"] }] } });
  close();
  expect(await rpc("backends", { action: "list" })).toEqual(fail("session_unavailable"));
});

test("typed directory responses retain UI fields but never expose implementation paths", async () => {
  const { rpc, start } = rig();
  start();
  expect(await rpc("backends", { action: "list" })).toEqual({ ok: true, result: {
    manifestConfigured: true, agents: [{ role, backend: "fixture", registered: true, enabled: true, managed: true,
      managedModel: null, boundRoles: ["first"], boundCategories: [] }],
  } });
  const response = await rpc("routes", { action: "list" });
  expect(response).toMatchObject({ ok: true, result: { routes: [
    { kind: "native", name: "worker", section: "agents" }, { kind: "external", name: role, enabled: true },
  ] } });
  expect(JSON.stringify(response)).not.toContain("/private/");
  expect(await rpc("routes", { action: "list", kind: "native" })).toMatchObject({ ok: true, result: { routes: [{ name: "worker" }] } });
});

test("an enabled manifest role must occur in the loaded staged Task registry to run", async () => {
  for (const options of [{ loaded: `${role}-other` }, { loaded: role, staged: false }]) {
    const { rpc, start, requestContext, effects } = rig(options);
    start();
    const roster = await rpc("backends", { action: "list" });
    expect(roster.result.agents[0]).toMatchObject({ role, enabled: true, registered: false });
    const { model, ...useDefault } = agent;
    expect(await rpc("agent", useDefault, requestContext)).toEqual(fail(options.staged === false ? "unsupported" : "unknown_role"));
    expect(effects).toEqual([]);
  }
});

test("adding a role to the manifest cannot make an existing session dispatch it", async () => {
  const { rpc, start, ctx, requestContext, effects } = rig();
  ctx.agents = [];
  await start();
  ctx.agents = [{ role, enabled: true, registered: true }];
  const roster = await rpc("backends", { action: "list" });
  expect(roster.result.agents[0]).toMatchObject({ role, enabled: true, registered: false });
  expect(await rpc("agent", agent, requestContext)).toEqual(fail("unknown_role"));
  expect(effects).toEqual([]);
});

test("a failed Native doctor report does not disable an already loaded external role", async () => {
  const { rpc, start, ctx, requestContext } = rig();
  ctx.agents = [{ role, enabled: true, boundRoles: ["worker"] }];
  ctx.routeError = Object.assign(new Error("Doctor unavailable"), { code: "native_routes_unavailable" });
  await start();
  expect((await rpc("backends", { action: "list" })).result.agents[0].registered).toBe(true);
  expect(await rpc("agent", agent, requestContext)).toEqual(good);
});

test("strict inputs reject effect smuggling, loose confirmation and unknown route fields", async () => {
  const { rpc, start, calls, effects, requestContext, handlers } = rig();
  await start();
  calls.length = 0;
  expect(await handlers.get("omo.web.acp").handler({ surface: "agent", input: agent, tool: "task" }, requestContext))
    .toEqual(fail("invalid_arguments"));
  expect(await rpc("agent", { ...agent, tool: "task", cwd: "/private" }, requestContext)).toEqual(fail("invalid_arguments"));
  expect(await rpc("backends", { action: "health", role, verify: true }, requestContext)).toEqual(fail("confirmation_required"));
  expect(await rpc("routes", { action: "set", kind: "native", section: "agents", name: "worker", field: "command",
    value: "not a route field", confirm: true }, requestContext)).toEqual(fail("invalid_arguments"));
  expect(await rpc("dag", { ...dag, nodes: [{ ...dag.nodes[0], dependsOn: ["verify"] }, dag.nodes[1]] }, requestContext))
    .toEqual(fail("invalid_arguments"));
  expect(calls).toEqual([]);
  expect(effects).toEqual([]);
});

test("native route creation and field edits require confirmation and preserve the actual Extra receipts", async () => {
  const { rpc, start, effects, requestContext } = rig();
  await start();
  const target = { section: "categories", name: "local-category" };
  const create = { action: "create", ...target, description: "Offline category", model: "native/default" };
  expect(await rpc("routes", create, requestContext)).toEqual(fail("confirmation_required"));
  expect(await rpc("routes", { ...create, confirm: true })).toEqual(fail("effects_not_admitted"));
  expect(await rpc("routes", { ...create, confirm: true }, requestContext)).toEqual({ ok: true, result: {
    kind: "native", ...target, changed: true, scope: "user_config", restartRequired: true,
  } });
  for (const [field, value] of [["description", null], ["model", "native/precise"], ["reasoning", "high"]]) {
    const edit = { action: "set", ...target, field, value };
    expect(await rpc("routes", edit, requestContext)).toEqual(fail("confirmation_required"));
    expect(await rpc("routes", { ...edit, confirm: true }, requestContext)).toEqual({ ok: true, result: {
      kind: "native", ...target, field, value, changed: true, scope: "user_config",
    } });
  }
  expect(effects).toEqual(["admit", "admit", "admit", "admit"]);
});

test("a confirmed management effect requires host admission and returns only its scoped receipt", async () => {
  const { rpc, start, effects, ctx, requestContext } = rig();
  const input = { action: "set", role, model: "catalogue/v2", confirm: true };
  start();
  expect(await rpc("backends", input)).toEqual(fail("effects_not_admitted"));
  expect(await rpc("backends", input, requestContext)).toEqual({ ok: true, result: { role, enabled: true, managed: true,
    managedModel: "catalogue/v2", changed: true, restartRequired: true } });
  expect(effects).toEqual(["admit"]);
  ctx.error = Object.assign(new Error("PRIVATE exception"), { code: "config_changed" });
  expect(await rpc("backends", input, requestContext)).toEqual(fail("config_changed"));
});

test("fixed tools dispatch exact selected model IDs and the same workflow request key", async () => {
  const { rpc, start, effects, requestContext } = rig();
  start();
  expect(await rpc("agent", agent, requestContext)).toEqual(good);
  const workflow = { action: "start", definition: { key: requestId, name: "Local check", nodes: [
    { id: "read", subagent_type: role, prompt: "Read the fixture.", dependsOn: [] },
    { id: "verify", subagent_type: role, model: "acp:external-fixture/catalogue/v2", prompt: "Verify the fixture.", dependsOn: ["read"] },
  ] } };
  expect(await rpc("dag", dag, requestContext)).toEqual(good);
  expect(await rpc("dag", dag, requestContext)).toEqual(good);
  expect(effects).toEqual(["admit", ["task", { subagent_type: role, model: "acp:external-fixture/catalogue/v2", prompt: agent.prompt,
    run_in_background: true }], "admit", ["workflow", workflow], "admit", ["workflow", workflow]]);
});

test("stock Native runs inherited categories and exact custom agent models without a manifest", async () => {
  const { rpc, start, ctx, effects, requestContext } = rig({ staged: false, loaded: "worker, explore", categories: ["regular"] });
  ctx.noManifest = true;
  ctx.agents = [];
  ctx.routes = [
    { kind: "native", section: "agents", name: "worker", status: "resolved", primary: "fixture/default" },
    { kind: "native", section: "agents", name: "explore", status: "resolved", primary: "fixture/default" },
    // Restrictions that only apply to ACP must not prevent an ordinary category.
    { kind: "native", section: "categories", name: "regular", status: "resolved", primary: "fixture/default", acpIncompatibility: "Tools" },
  ];
  await start();
  expect(await rpc("routes", { action: "list", kind: "native" })).toMatchObject({ ok: true, result: { routes: [
    { name: "worker", primary: "fixture/default", dag: { source: "native", model: "native" } },
    { name: "explore", dag: { source: "native", model: "route" } },
    { name: "regular", dag: { source: "native", model: "route" } },
  ] } });
  const graph = { ...dag, nodes: [
    { ...dag.nodes[0], role: "regular", kind: "category", source: "native" },
    { ...dag.nodes[1], role: "worker", model: "fixture/native/v2", source: "native" },
  ] };
  expect(await rpc("dag", graph, requestContext)).toEqual(good);
  expect(effects).toEqual(["admit", ["workflow", { action: "start", definition: { key: requestId, name: graph.name, nodes: [
    { id: "read", category: "regular", prompt: dag.nodes[0].prompt, dependsOn: [] },
    { id: "verify", subagent_type: "worker", model: "fixture/native/v2", prompt: dag.nodes[1].prompt, dependsOn: ["read"] },
  ] } }]]);
  effects.length = 0;
  const [category, worker] = graph.nodes;
  for (const [nodes, code] of [
    [[{ ...category, model: worker.model }, worker], "model_override_unsupported"],
    [[category, { ...worker, role: "explore" }], "model_override_unsupported"],
    [[category, { ...worker, model: "fixture/not-present" }], "model_unavailable"],
    [[{ ...category, role: "unknown" }, worker], "unknown_route"],
    [[category, { ...worker, source: "automatic" }], "invalid_arguments"],
    [[category, { ...worker, source: "acp" }], "manifest_unavailable"],
  ]) expect(await rpc("dag", { ...graph, nodes }, requestContext)).toEqual(fail(code));
  expect(effects).toEqual([]);
});

test("a mixed graph cannot switch a native or ACP node across saved or startup bindings", async () => {
  const { rpc, start, ctx, effects, requestContext } = rig({ loaded: `${role}, worker` });
  const ordinary = { kind: "native", section: "agents", name: "worker", status: "resolved" };
  const bound = { ...ordinary, acpBinding: { backend: role, model: null }, acpBackendEnabled: true };
  ctx.routes = [ordinary];
  ctx.agents = [{ role, enabled: true }];
  await start();
  const graph = { ...dag, nodes: [{ ...dag.nodes[0], role: "worker", source: "native" }, { ...dag.nodes[1], source: "acp" }] };
  expect(await rpc("dag", graph, requestContext)).toEqual(good);
  effects.length = 0;
  ctx.routes = [bound];
  ctx.agents = [{ role, enabled: true, boundRoles: ["worker"] }];
  expect(await rpc("dag", graph, requestContext)).toEqual(fail("route_pending_restart"));
  const acpGraph = { ...graph, nodes: [{ ...graph.nodes[0], source: "acp" }, graph.nodes[1]] };
  expect(await rpc("dag", acpGraph, requestContext)).toEqual(fail("route_pending_restart"));
  await start();
  expect(await rpc("dag", graph, requestContext)).toEqual(fail("incompatible_route"));
  ctx.routes = [ordinary];
  ctx.agents = [{ role, enabled: true }];
  expect(await rpc("dag", graph, requestContext)).toEqual(fail("route_pending_restart"));
  expect(await rpc("dag", acpGraph, requestContext)).toEqual(fail("route_pending_restart"));
  expect(effects).toEqual([]);
});

test("bound agent and category dispatch use the exact backend model and reject pending bindings", async () => {
  const { rpc, start, ctx, effects, requestContext } = rig({ loaded: `${role}, worker` });
  const bound = section => ({ kind: "native", section, name: "worker", status: "ready", acpBackendEnabled: true,
    acpBinding: { backend: role, model: null } });
  ctx.agents = [{ role, enabled: true, boundRoles: ["worker"], boundCategories: ["worker"] }];
  ctx.routes = [bound("agents"), bound("categories")];
  await start();
  const input = { ...agent, role: "worker" };
  const ref = "acp:external-fixture/catalogue/v2";
  expect(await rpc("agent", { ...input, model: ref }, requestContext)).toEqual(fail("invalid_arguments"));
  expect(await rpc("agent", input)).toEqual(fail("effects_not_admitted"));
  expect(await rpc("agent", input, requestContext)).toEqual(good);
  expect(await rpc("agent", { ...input, kind: "category" }, requestContext)).toEqual(good);
  const graph = { ...dag, nodes: [
    { ...dag.nodes[0], role: "worker", kind: "category", model: agent.model },
    { ...dag.nodes[1], role: "worker", kind: "agent" },
  ] };
  expect(await rpc("dag", graph, requestContext)).toEqual(good);
  expect(effects).toEqual([
    "admit", ["task", { subagent_type: "worker", model: ref, prompt: agent.prompt, run_in_background: true }],
    "admit", ["task", { category: "worker", model: ref, prompt: agent.prompt, run_in_background: true }],
    "admit", ["workflow", { action: "start", definition: { key: requestId, name: dag.name, nodes: [
      { id: "read", category: "worker", model: ref, prompt: dag.nodes[0].prompt, dependsOn: [] },
      { id: "verify", subagent_type: "worker", model: ref, prompt: dag.nodes[1].prompt, dependsOn: ["read"] },
    ] } }],
  ]);
  effects.length = 0;
  expect(await rpc("agent", { ...input, kind: "category", model: "not-declared" }, requestContext)).toEqual(fail("model_unavailable"));
  ctx.routes[1] = { ...ctx.routes[1], acpBackendEnabled: false };
  expect(await rpc("dag", graph, requestContext)).toEqual(fail("backend_disabled"));
  ctx.routes[1] = { ...bound("categories"), acpBinding: { backend: role, model: "catalogue/v2" } };
  expect(await rpc("dag", graph, requestContext)).toEqual(fail("route_pending_restart"));
  expect(effects).toEqual([]);
});

test("no dispatch after rejection, unavailable model, or inherited session retirement", async () => {
  const { rpc, start, close, ctx, effects, requestContext } = rig({ execute() {
    return { details: { kind: "error", error: { code: "PRIVATE", message: "/private/build" } } };
  } });
  start();
  expect(await rpc("dag", dag, requestContext)).toEqual(fail("dispatch_rejected"));
  expect(effects.map(value => Array.isArray(value) ? value[0] : value)).toEqual(["admit", "workflow"]);
  effects.length = 0;
  expect(await rpc("agent", { ...agent, model: "not-declared" }, requestContext)).toEqual(fail("model_unavailable"));
  expect(await rpc("agent", { ...agent, role: "technical-lead" }, requestContext)).toEqual(fail("unknown_role"));
  ctx.duringModels = close;
  expect(await rpc("agent", agent, requestContext)).toEqual(fail("session_unavailable"));
  expect(effects).toEqual([]);
});

test("absent modules and unregistered fixed tools fail without effects", async () => {
  const absent = rig({ configured: false });
  absent.start();
  expect(await absent.rpc("backends", { action: "list" })).toEqual(fail("unsupported"));
  const stock = rig({ names: ["eval"] });
  stock.start();
  expect(await stock.rpc("dag", dag, stock.requestContext)).toEqual(fail("unsupported"));
  expect(stock.effects).toEqual([]);
});

test("directory still returns a bounded prefix when otherwise valid rows exceed the RPC limit", async () => {
  const { rpc, start, ctx } = rig();
  ctx.agents = Array.from({ length: 64 }, (_, i) => ({ registered: true, role: `external-fixture-${i}`, enabled: true,
    managed: false, managedModel: null, boundCategories: [],
    boundRoles: Array.from({ length: 32 }, (_, j) => `role-${j}-${"t".repeat(65)}`) }));
  start();
  const reply = await rpc("backends", { action: "list" });
  expect(reply.ok).toBe(true);
  expect(reply.result.manifestConfigured).toBe(true);
  expect(reply.result.truncated).toBe(true);
  const roles = reply.result.agents.map(row => row.role);
  expect(roles[0]).toBe("external-fixture-0");
  expect(roles).not.toContain("external-fixture-63");
  expect(Buffer.byteLength(JSON.stringify(reply))).toBeLessThan(64 * 1024);
});

test("an omitted model is left to Native, and transport retirement refuses instead of dispatching", async () => {
  const { rpc, start, effects, calls, requestContext } = rig();
  const { model, ...input } = agent;
  await start();
  calls.length = 0;
  expect(await rpc("agent", input, { ...requestContext, admit() { throw new DOMException("Owner retired", "AbortError"); } }))
    .toEqual(fail("effects_not_admitted"));
  expect(effects).toEqual([]);
  expect(await rpc("agent", input, requestContext)).toEqual(good);
  expect(calls).toEqual(["list", "list"]);
  expect(effects).toEqual(["admit", ["task", { subagent_type: role, prompt: input.prompt, run_in_background: true }]]);
});

test("only the marked Web-owned interactive stdio session admits ownerless effects", async () => {
  const sessionContext = { omo_web_acp: stdioToken };
  const enabled = { token: stdioToken, sessionContext, argv: stdioArgv };
  for (const options of [{ token: undefined }, { sessionContext: {} }, { sessionContext: { omo_web_acp: "foreign" } },
    { mode: "tui" }, { sessionKind: "worker" }, { argv: [...stdioArgv, "--listen", "unix:///tmp/socket"] },
    { argv: [...stdioArgv, "--session-runtime", "child"] }]) {
    const { rpc, start, effects } = rig({ ...enabled, ...options });
    await start();
    expect(await rpc("agent", agent)).toEqual(fail("effects_not_admitted"));
    expect(effects).toEqual([]);
  }
  const { rpc, start, close, effects, ctx, requestContext } = rig(enabled);
  await start();
  expect(await rpc("agent", agent, {})).toEqual(fail("effects_not_admitted"));
  expect(await rpc("agent", agent, { ...requestContext, admit() { throw Error("Retired"); } }))
    .toEqual(fail("effects_not_admitted"));
  expect(await rpc("agent", agent, null)).toEqual(fail("effects_not_admitted"));
  ctx.isIdle = () => false;
  expect(await rpc("agent", agent)).toEqual(fail("session_busy"));
  expect(effects).toEqual([]);
  ctx.isIdle = () => true;
  expect(await rpc("agent", agent)).toEqual(good);
  expect(effects.map(value => value[0])).toEqual(["task"]);
  close();
  expect(await rpc("agent", agent)).toEqual(fail("session_unavailable"));
});
