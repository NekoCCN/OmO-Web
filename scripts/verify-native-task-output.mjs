import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { startApp } from "../src/server.ts";

const nativeBin = process.env.OMO_WEB_REAL_RUNTIME_BIN;
assert(nativeBin, "Set OMO_WEB_REAL_RUNTIME_BIN to the installed OmO launcher");
const root = await realpath(await mkdtemp(join(tmpdir(), "omo-task-output-native-")));
const workspace = join(root, "workspace");
const profile = join(root, "agent");
const dataDir = join(root, "web");
const home = join(root, "home");
const evidence = process.env.OMO_RUNTIME_EVIDENCE && resolve(process.env.OMO_RUNTIME_EVIDENCE);
let app;
try {
  await Promise.all([workspace, profile, home].map(dir => mkdir(dir)));
  await writeFile(join(profile, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "fixture", quietStartup: true }));
  await writeFile(join(profile, "models.json"), JSON.stringify({ providers: { fixture: {
    api: "openai-completions", baseUrl: "http://127.0.0.1:1/v1", apiKey: "fixture-only",
    models: [{ id: "fixture", name: "Offline fixture", contextWindow: 128000, maxTokens: 4096 }],
  } } }));
  app = await startApp({ dataDir, cliAgentDir: profile, workspaces: [workspace], port: 0, engineCommand: [
    "/usr/bin/bwrap", "--unshare-net", "--die-with-parent", "--ro-bind", "/", "/",
    "--dev", "/dev", "--proc", "/proc", "--bind", root, root, "--clearenv",
    "--setenv", "PATH", "/usr/bin:/bin", "--setenv", "HOME", home, "--setenv", "TMPDIR", root,
    ...["CONFIG", "CACHE", "STATE", "DATA"].flatMap(name => ["--setenv", `XDG_${name}_HOME`, join(root, name.toLowerCase())]),
    ...["OMO", "SENPI", "PI"].flatMap(name => ["--setenv", `${name}_CODING_AGENT_DIR`, profile]),
    "--chdir", workspace, process.execPath, "--no-env-file", resolve(nativeBin), "--mode", "rpc", "--multi-session", "--offline",
    "--no-approve", "--session-runtime", "in-process", "--omo-senpi-builtin-mcps-disabled",
  ] });
  const get = path => fetch(new URL(path, app.url));
  const bootstrap = await (await get("/api/bootstrap")).json();
  assert.equal(bootstrap.engine.online, true);
  const post = (path, body) => fetch(new URL(path, app.url), { method: "POST", headers: {
    Origin: app.url.origin, "X-OmO-Token": bootstrap.token, "Content-Type": "application/json",
  }, body: JSON.stringify(body) });
  const create = async name => {
    const response = await post("/api/sessions", { cwd: workspace, name });
    assert.equal(response.status, 201, "Native Web session creation");
    return (await response.json()).session.id;
  };
  const owner = await create("Native inspection owner");
  const other = await create("Native inspection other");
  const index = await Bun.file(join(dataDir, "sessions", `${owner}.json`)).json();
  const parent = index.nativeId ?? JSON.parse((await readFile(join(dataDir, "sessions", `${owner}.jsonl`), "utf8")).split("\n")[0]).id;
  assert.equal(typeof parent, "string");
  const path = id => `/api/sessions/${id}/native-runtime`;
  assert.equal((await (await get(path(owner))).json()).tasks.status, "empty", "Native extension answers before the synthetic record is seeded");

  const hash = createHash("sha256").update(workspace).digest("hex").slice(0, 12);
  const store = join(profile, "projects", `${basename(workspace)}-${hash}`, "senpi-task");
  await Promise.all(["tasks", "logs"].map(dir => mkdir(join(store, dir), { recursive: true })));
  const stamp = new Date().toISOString();
  const id = "st_1234abcd";
  const canary = "PRIVATE_FIXTURE_NATIVE_CANARY";
  await writeFile(join(store, "tasks", `${id}.json`), JSON.stringify({
    task_id: id, parent_session_id: parent, root_session_id: parent, status: "completed", residency_state: "persisted_only",
    depth: 1, execution_mode: "in-process", model: "fixture/requested", created_at: stamp, updated_at: stamp, terminal_at: stamp,
    notify_on_terminal: false, notification: { run_epoch: 1, notified_epoch: 1 }, run_start_epoch: 1,
    task_summary: "Native task output fixture", final_response: "Verified native final answer",
    error_message: canary, effective_model: { provider: "fixture", model_id: "actual", reasoning_effort: "medium",
      source: "set", display: "fixture/actual" },
  }));
  await writeFile(join(store, "logs", `${id}.jsonl`), [
    { type: "assistant_message", payload: { text: "Verified native progress\nSecond assistant line", thinking: canary } },
    { type: "tool_execution", payload: { tool: "read", toolArgs: canary, toolResult: canary } },
    ...Array.from({ length: 8 }, (_, i) => ({ type: "assistant_message", payload: { text: `Native progress record ${i + 1}` } })),
    { type: "child_error", payload: { message: `${canary}\nassistant: ${canary}` } },
  ].map(row => JSON.stringify(row)).join("\n"));
  const { tasks } = await (await get(path(owner))).json();
  assert.equal(tasks.status, "ok", "Installed Native must project the seeded owner record");
  assert.equal(tasks.rows.length, 1);
  assert.equal(tasks.rows[0].effectiveModel.reasoning, "medium");
  const relative = `/task/${tasks.rows[0].key}/output`;
  const child = `${path(owner)}${relative}`;
  const first = await get(child);
  assert.equal(first.status, 200);
  const wire = await first.text();
  const page = JSON.parse(wire);
  assert.deepEqual(page.rows.slice(0, 3), [{ kind: "final", text: "Verified native final answer" },
    { kind: "assistant", text: "Verified native progress\nSecond assistant line" }, { kind: "tool", text: "read" }]);
  assert.equal(page.effectiveModel.reasoning, "medium");
  assert.equal(page.coverage, "full");
  assert(page.next);
  assert(![parent, id, canary].some(value => wire.includes(value)));
  const nextResponse = await get(`${child}?${new URLSearchParams({ cursor: page.next })}`);
  const nextWire = await nextResponse.text();
  const next = JSON.parse(nextWire);
  assert.equal(next.rows.at(-1).text, "Native progress record 8");
  assert(![parent, id, canary].some(value => nextWire.includes(value)));
  assert.deepEqual(await (await get(`${path(other)}${relative}`)).json(), { status: "not_found" });
  const denied = await post(child, {});
  assert.equal(denied.status, 405);
  const result = { installedNative: true, seededTerminalChild: true, networkIsolated: true,
    observedReasoning: page.effectiveModel.reasoning, coverage: page.coverage,
    pageBytes: [Buffer.byteLength(wire), Buffer.byteLength(nextWire)], rowCounts: [page.rows.length, next.rows.length],
    multilineAssistant: true, toolLabelOnly: true, privateCanaryAbsent: true, crossOwnerRefused: true, postStatus: denied.status };
  if (evidence) {
    await mkdir(evidence, { recursive: true });
    await writeFile(join(evidence, "native-task-output.json"), `${JSON.stringify(result, null, 2)}\n`);
  }
  console.log(`NATIVE_TASK_OUTPUT_OK ${JSON.stringify(result)}`);
} finally {
  try { await app?.stop(); } finally { await rm(root, { recursive: true, force: true }); }
}
