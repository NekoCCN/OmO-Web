// Opt-in installed-runtime check. Run with paths to the Native package and Extra checkout.
import assert from "node:assert/strict";
import { watch } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Engine } from "../src/engine.ts";
import { SocketPeer } from "../src/engine-socket.ts";

const [native, extra, transport = "socket", scenario = "mixed", baselineOverlay] = process.argv.slice(2);
assert(native && extra && isAbsolute(native) && isAbsolute(extra),
  "Usage: bun test/web-acp-native-live.mjs /path/to/omo-ai /path/to/extra-omo-extension [socket|stdio] [mixed|ordinary] [/path/to/staged-overlay]");
assert(["socket", "stdio"].includes(transport));
assert(["mixed", "ordinary"].includes(scenario));
assert(!baselineOverlay || isAbsolute(baselineOverlay));
const { version } = JSON.parse(await readFile(join(native, "package.json"), "utf8"));
assert.equal(version, "5.1.164");
const extension = fileURLToPath(new URL("../native/web-acp.mjs", import.meta.url));
const localModel = fileURLToPath(new URL("./web-acp-native-local-model.mjs", import.meta.url));
const { stageOverlay } = await import(pathToFileURL(join(extra, "extensions/external-subagents/stage.js")).href);
const cache = join(homedir(), ".cache");
await mkdir(cache, { recursive: true });
const root = await mkdtemp(join(cache, "ow-acp-native-"));
const home = join(root, "home"), profile = join(root, "profile"), workspace = join(root, "workspace");
const manifest = join(root, "manifest.json"), peer = join(root, "peer.mjs"), overlay = join(root, "overlay");
const evidence = join(root, "result.log"), socketPath = join(root, "engine.sock");
const role = "external-fixture", manifestOnly = "external-manifest-only", boundRole = "fixture-agent", boundCategory = "fixture-category";
const localRole = "fixture-native-agent", localCategory = "fixture-native-category";
const defaultModel = "fixture/default-v1", model = "fixture/exact-v2";
let connection;

async function localInvocations(expected) {
  let notify;
  const watcher = watch(root, (_event, name) => { if (name === "result.log") notify?.(); });
  const timeout = AbortSignal.timeout(10_000);
  try {
    for (;;) {
      const changed = new Promise(resolve => { notify = resolve; });
      const log = await readFile(evidence, "utf8").catch(error => error.code === "ENOENT" ? "" : Promise.reject(error));
      const complete = log.split("\n").slice(0, -1).map(line => JSON.parse(line));
      if (complete.length >= expected) return complete;
      timeout.throwIfAborted();
      const abort = () => notify?.();
      timeout.addEventListener("abort", abort, { once: true });
      try { await changed; } finally { timeout.removeEventListener("abort", abort); }
    }
  } finally {
    watcher.close();
  }
}

async function verify() {
  await Promise.all([home, profile, workspace].map(path => mkdir(path)));
  await mkdir(join(workspace, ".omo"));
  await writeFile(join(workspace, ".omo", "omo.json"), JSON.stringify({ agents: {
    [role]: { description: "Offline fixture", prompt: "Offline fixture persona", execution_mode: "in-process" },
    [boundRole]: { description: "Bound Native fixture", prompt: "Bound Native persona", execution_mode: "in-process" },
    [localRole]: { description: "Ordinary Native fixture", prompt: "Ordinary persona", execution_mode: "in-process", model: "fixture/native-one" },
    explore: { model: "fixture/native-one", execution_mode: "in-process" },
  }, categories: {
    [boundCategory]: { description: "Bound category fixture", prompt_append: "Bound category persona", execution_mode: "in-process" },
    [localCategory]: { description: "Ordinary Native category", model: "fixture/native-one", execution_mode: "in-process" },
  } }));
  // Keep one staged generation throughout this proof. The separate Native
  // config watcher can retire an RPC generation between rapid config edits.
  await writeFile(join(profile, "settings.json"), JSON.stringify({ quietStartup: true, configReload: { enabled: false } }));
  await writeFile(join(profile, "models.json"), JSON.stringify({ providers: { fixture: {
    api: "openai-completions", baseUrl: "http://127.0.0.1:25740/v1", apiKey: "isolated-test",
    models: ["native-one", "native-two"].map(id => ({ id, name: id, contextWindow: 128000, maxTokens: 4096, reasoning: true })),
  } } }));
  await writeFile(manifest, JSON.stringify({ version: 1, roles: { [role]: peer, [manifestOnly]: peer }, managedModels: { [role]: null },
    roleBindings: { [boundRole]: { backend: role, model: defaultModel } },
    categoryBindings: { [boundCategory]: { backend: role, model: defaultModel } },
  }));
  await writeFile(peer, `import { appendFile } from "node:fs/promises";
export const adapterVersion = 2;
export const supportsModelOverride = true;
export function probe({ verify, modelOverride }) {
  if (verify) throw Error("Live check must never perform paid verification");
  const selected = modelOverride ?? ${JSON.stringify(defaultModel)};
  return { status: "ready", model: { selected, match: "advertised",
    choices: ${JSON.stringify([defaultModel, model])}.map(id => ({ id, label: id })) } };
}
export async function open({ modelOverride }) {
  return { effectiveModel: () => ({ provider: "offline-fixture", id: modelOverride }), async run({ prompt }) {
    await appendFile(${JSON.stringify(evidence)}, JSON.stringify({ model: modelOverride, prompt }) + String.fromCharCode(10));
    return "Offline fixture complete";
  } };
}`);
  if (scenario === "mixed" && !baselineOverlay) await stageOverlay(native, overlay);
  const entry = join(scenario === "mixed" ? baselineOverlay ?? overlay : native, "bin/omo.js");
  const custody = transport === "stdio" ? "1234abcd".repeat(8) : undefined;
  const isolatedEnv = { PATH: "/usr/bin:/bin", HOME: home, TMPDIR: root, OMO_PROFILE: "acp", SENPI_RPC_REQUIRE_TOKEN: "1",
    ...(scenario === "mixed" && { OMO_EXTERNAL_SUBAGENTS_MANIFEST: manifest }),
    OMO_EXT_OMO: entry,
    OMO_WEB_DAG_TEST_LOG: evidence,
    OMO_WEB_ACP_AGENTS_MODULE: join(extra, "extensions/acpagent/agents.js"),
    OMO_WEB_ACP_ROUTES_MODULE: join(extra, "extensions/subagent-model/management.js"),
    ...(custody && { OMO_WEB_ACP_CUSTODY: custody }),
    ...Object.fromEntries(["OMO", "SENPI", "PI"].map(prefix => [`${prefix}_CODING_AGENT_DIR`, profile])),
    ...Object.fromEntries(["CONFIG", "CACHE", "STATE", "DATA"].map(key => [`XDG_${key}_HOME`, join(root, key.toLowerCase())])),
  };
  const command = ["/usr/bin/bwrap", "--unshare-net", "--die-with-parent", "--ro-bind", "/", "/", "--dev", "/dev",
    "--proc", "/proc", "--bind", root, root, "--clearenv",
    ...Object.entries(isolatedEnv).flatMap(([key, value]) => ["--setenv", key, value]), "--chdir", workspace,
    process.execPath, "--no-env-file", entry, "--mode", "rpc", "--multi-session", "--offline",
    "--no-approve", "--session-runtime", "in-process", "--omo-senpi-builtin-mcps-disabled", "-e", extension, "-e", localModel];
  const parentInputs = [];
  const onEvent = event => { if (["input", "agent_start"].includes(event.type)) parentInputs.push(event.type); };
  const env = { PATH: "/usr/bin:/bin" };
  connection = transport === "stdio" ? new Engine(command, workspace, onEvent, () => {}, undefined, { privateHost: true, env })
    : await SocketPeer.launch({ command: [...command, "--listen", `unix://${socketPath}`], cwd: workspace,
      socketPath, keyRoot: profile, env }, { onEvent });
  const request = (type, data) => connection.request(type, data, 15_000);
  if (custody) {
    const unmarked = await request("open_session", { cwd: workspace, kind: "interactive", sessionPath: join(root, "unmarked.jsonl") });
    const agent = { role, model, prompt: "Unmarked stdio must not execute", requestId: crypto.randomUUID() };
    const refused = await request("extension_request", { name: "omo.web.acp", sessionId: unmarked.sessionId,
      data: { surface: "agent", input: agent } });
    assert.deepEqual(refused, { ok: false, code: "effects_not_admitted" });
    await request("close_session", { sessionId: unmarked.sessionId });
  }
  const open = sessionFile => request("open_session", { cwd: workspace, kind: "interactive", auto_title: false,
    ...(custody && { context: { omo_web_acp: custody } }), sessionPath: join(root, sessionFile) });
  let session = await open("settings.jsonl");
  const invoke = (name, data) => request("extension_request", { name, sessionId: session.sessionId, data }).catch(error => {
    const input = data.input ?? {};
    throw new Error(`Extension request failed: ${name} ${data.surface ?? ""} ${input.action ?? input.role ?? ""} ${input.field ?? ""}`, { cause: error });
  });
  const read = (surface, input) => invoke("omo.web.acp", { surface, input });
  async function assertCompleted(runId, count) {
    const deadline = Date.now() + 5_000;
    for (;;) {
      const snapshot = await invoke("omo.dag.snapshot", { runId });
      const { status, nodes } = snapshot.value ?? {};
      if (status === "completed") {
        assert.deepEqual(nodes.map(node => node.state), Array(count).fill("completed"));
        return;
      }
      assert(status && !["failed", "cancelled"].includes(status) && Date.now() < deadline, JSON.stringify(snapshot));
      await Bun.sleep(50);
    }
  }
  const backends = await read("backends", { action: "list" });
  const dir = await read("routes", { action: "list", kind: "native" });
  for (const [name, model] of [[localRole, "native"], [localCategory, "route"], ["explore", "route"]]) {
    const row = dir.result?.routes?.find(row => row.name === name);
    assert.deepEqual(row?.dag, { source: "native", model }, JSON.stringify(row ?? dir));
    if (name !== "explore") assert.equal(row?.primary, "fixture/native-one", JSON.stringify(row));
  }
  if (scenario === "ordinary") {
    assert.deepEqual(backends, { ok: true, result: { manifestConfigured: false, agents: [] } });
    const graph = { requestId: crypto.randomUUID(), name: "Ordinary DAG", nodes: [
      { id: "category", kind: "category", source: "native", role: localCategory, prompt: "Ordinary DAG category", dependsOn: [] },
      { id: "verify", kind: "agent", source: "native", role: localRole, model: "fixture/native-two", prompt: "Ordinary DAG custom override", dependsOn: ["category"] },
    ] };
    for (const node of [{ ...graph.nodes[0], model: "fixture/native-two" }, { ...graph.nodes[1], role: "explore", dependsOn: [] }]) {
      assert.deepEqual(await read("dag", { ...graph, nodes: [node] }), { ok: false, code: "model_override_unsupported" });
    }
    assert.deepEqual(await read("dag", graph), { ok: true, result: { accepted: true } });
    const { value } = await invoke("omo.dag.list", { limit: 4 });
    assert.equal(value?.runs?.length, 1, JSON.stringify(value));
    const ran = await localInvocations(2);
    assert.deepEqual(ran.map(row => row.model), ["native-one", "native-two"]);
    assert(ran[0].prompt.includes("Ordinary DAG category") && ran[1].prompt.includes("Ordinary DAG custom override"));
    await assertCompleted(value.runs[0].runId, 2);
    await request("close_session", { sessionId: session.sessionId });
    assert.deepEqual(parentInputs, []);
    console.log(`Native ${version} ${transport} stock/no-manifest: ordinary category inherited fixture/native-one; custom agent executed exact fixture/native-two; category and builtin pin refused.`);
    return;
  }
  assert.deepEqual(backends.result?.agents?.map(row => [row.role, row.enabled, row.registered]),
    [[role, true, true], [manifestOnly, true, false]], JSON.stringify(backends));
  const routes = await read("routes", { action: "list" });
  assert(routes.result?.routes?.some(row => row.kind === "external" && row.name === role), JSON.stringify(routes));
  for (const [section, name] of [["agents", boundRole], ["categories", boundCategory]]) {
    const result = routes.result?.routes?.find(row => row.section === section && row.name === name);
    assert.deepEqual(result?.acpBinding, { backend: role, model: defaultModel }, JSON.stringify(routes));
    assert.equal(result?.missing, undefined, JSON.stringify(result));
  }
  const models = await read("backends", { action: "models", role });
  assert.deepEqual(models.result?.models?.map(row => row.id), [defaultModel, model], JSON.stringify(models));
  const created = { section: "categories", name: "fixture-created" };
  const createRoute = { action: "create", ...created, description: "Initial fixture category", model: "fixture/native-one" };
  assert.deepEqual(await read("routes", createRoute), { ok: false, code: "confirmation_required" });
  assert.deepEqual(await read("routes", { ...createRoute, confirm: true }), { ok: true, result: {
    kind: "native", ...created, changed: true, scope: "user_config", restartRequired: true,
  } });
  assert.deepEqual(await read("routes", { ...createRoute, confirm: true }), { ok: false, code: "route_exists" });
  for (const [field, value] of [["model", "fixture/native-two"], ["reasoning", "high"], ["description", "Edited fixture category"]]) {
    assert.deepEqual(await read("routes", { action: "set", ...created, field, value, confirm: true }), { ok: true, result: {
      kind: "native", ...created, field, value, changed: true, scope: "user_config",
    } });
  }
  const saved = await read("routes", { action: "show", ...created });
  assert.equal(saved.result?.primary, "fixture/native-two", JSON.stringify(saved));
  assert.equal(saved.result?.reasoning, "high", JSON.stringify(saved));
  assert.equal(saved.result?.description, "Edited fixture category", JSON.stringify(saved));
  const bind = { action: "set", ...created, field: "acpBinding", value: { backend: role, model: defaultModel }, confirm: true };
  assert.deepEqual(await read("routes", bind), { ok: true, result: {
    kind: "native", ...created, acpBinding: bind.value, changed: true, scope: "next_staged_runtime",
  } });
  assert.deepEqual(await read("agent", { kind: "category", role: created.name, model, prompt: "Pending route must not execute", requestId: crypto.randomUUID() }),
    { ok: false, code: "route_pending_restart" });
  assert.deepEqual(await read("routes", { ...bind, value: null }), { ok: true, result: {
    kind: "native", ...created, acpBinding: null, changed: true, scope: "next_staged_runtime",
  } });
  const mixed = { requestId: crypto.randomUUID(), name: "Mixed source DAG", nodes: [
    { id: "native-category", kind: "category", source: "native", role: localCategory, prompt: "Mixed ordinary category", dependsOn: [] },
    { id: "acp-category", kind: "category", source: "acp", role: boundCategory, model, prompt: "Mixed ACP category", dependsOn: ["native-category"] },
    { id: "verify", kind: "agent", source: "native", role: localRole, model: "fixture/native-two", prompt: "Mixed native verification", dependsOn: ["acp-category"] },
  ] };
  assert.deepEqual(await read("dag", mixed), { ok: true, result: { accepted: true } });
  const mixedRuns = await invoke("omo.dag.list", { limit: 4 });
  assert.equal(mixedRuns.value?.runs?.length, 1, JSON.stringify(mixedRuns));
  const mixedLog = await localInvocations(3).catch(async error => {
    console.error(JSON.stringify(await invoke("omo.dag.snapshot", { runId: mixedRuns.value.runs[0].runId })));
    throw error;
  });
  assert.deepEqual(mixedLog.map(row => row.model), ["native-one", model, "native-two"]);
  ["Mixed ordinary category", "Mixed ACP category", "Mixed native verification"].forEach((prompt, i) => assert(mixedLog[i].prompt.includes(prompt)));
  await assertCompleted(mixedRuns.value.runs[0].runId, 3);
  // Native can wake the parent on terminal notifications. Prove explicit
  // dispatch without configuring any parent model for this separate session.
  await request("close_session", { sessionId: session.sessionId });
  await rm(evidence);
  await rm(join(profile, "models.json"));
  session = await open("session.jsonl");
  assert.equal((await request("get_state", { sessionId: session.sessionId })).model?.provider, "unknown");
  assert.deepEqual(await read("agent", { role: manifestOnly, prompt: "Must never be dispatched", requestId: crypto.randomUUID() }),
    { ok: false, code: "unknown_role" });
  for (const [target, prompt] of [[{ role }, "Offline external task"], [{ role: boundRole }, "Offline bound agent task"],
    [{ role: boundCategory, kind: "category" }, "Offline bound category task"]]) {
    const task = await read("agent", { ...target, model, prompt, requestId: crypto.randomUUID() });
    assert.deepEqual(task, { ok: true, result: { accepted: true } }, prompt);
  }
  const graph = { requestId: crypto.randomUUID(), name: "Offline DAG", nodes: [
    { id: "read", role: boundCategory, kind: "category", model, prompt: "Offline DAG category", dependsOn: [] },
    { id: "verify", role: boundRole, kind: "agent", model, prompt: "Offline DAG agent", dependsOn: ["read"] },
  ] };
  assert.deepEqual(await read("dag", graph), { ok: true, result: { accepted: true } });
  assert.deepEqual(await read("dag", graph), { ok: true, result: { accepted: true } });
  assert.deepEqual(await read("dag", { ...graph, name: "Changed graph" }), { ok: false, code: "definition_conflict" });
  const dag = await invoke("omo.dag.list", { limit: 4 });
  assert.equal(dag.value?.runs?.length, 1, JSON.stringify(dag));
  const runId = dag.value.runs[0].runId;
  const executed = await localInvocations(5).catch(async error => {
    console.error(JSON.stringify(await invoke("omo.dag.snapshot", { runId })));
    throw error;
  });
  assert.deepEqual(executed.map(row => row.model), [model, model, model, model, model]);
  for (const prompt of ["Offline external task", "Offline bound agent task", "Offline bound category task", "Offline DAG category", "Offline DAG agent"]) {
    assert(executed.some(row => row.prompt.includes(prompt)), JSON.stringify(executed));
  }
  assert(executed.findIndex(row => row.prompt.includes("Offline DAG category")) <
    executed.findIndex(row => row.prompt.includes("Offline DAG agent")));
  await request("close_session", { sessionId: session.sessionId });
  const journal = await readFile(join(root, "session.jsonl"), "utf8");
  const turns = journal.split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row =>
    row.type === "message" && ["user", "assistant"].includes(row.message?.role));
  assert.deepEqual(turns, []);
  assert.deepEqual(parentInputs, []);
  console.log(`Native ${version} ${transport}: mixed ordinary→ACP→ordinary DAG executed fixture/native-one→${model}→fixture/native-two; persisted settings, refused pending routes, and preserved 5 exact ACP-only invocations; no parent turn.`);
}

try {
  await verify();
} finally {
  try { await connection?.stop(); }
  finally { await rm(root, { recursive: true, force: true }); }
}
