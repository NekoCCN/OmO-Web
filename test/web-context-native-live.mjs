// Installed-runtime proof (no paid provider, no real profile): bun test/web-context-native-live.mjs /path/to/omo-ai
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Engine } from "../src/engine.ts";
import { projectWebExtraReply, webExtraRequest } from "../src/web-extra-management.ts";

const [native] = process.argv.slice(2);
assert(isAbsolute(native ?? ""), "Pass the installed omo-ai package directory");
const { version } = JSON.parse(await readFile(join(native, "package.json"), "utf8"));
assert.equal(version, "5.1.164");
const cache = join(homedir(), ".cache");
await mkdir(cache, { recursive: true });
const root = await mkdtemp(join(cache, "ow-context-"));
const home = join(root, "home"), profile = join(root, "profile"), workspace = join(root, "work");
const journal = join(root, "active.jsonl");
const system = "系统 fixture", branch = "保留 branch", compact = "压缩 compact", user = "当前 active";
const timestamp = "2026-12-10T10:00:00.000Z";
const neverObserved = { ok: true, result: { snapshot: null } };
const contextRequest = { surface: "context", input: { action: "show" } };
let engine, settle;
const settled = new Promise(resolve => { settle = resolve; });

try {
  await Promise.all([home, profile, workspace].map(path => mkdir(path)));
  await writeFile(join(profile, "settings.json"), JSON.stringify({ quietStartup: true, defaultProvider: "fixture",
    defaultModel: "local/fixture", compaction: { enabled: false }, configReload: { enabled: false } }));
  await writeFile(join(profile, "models.json"), JSON.stringify({ providers: { fixture: {
    api: "openai-completions", baseUrl: "http://127.0.0.1:25817/v1", apiKey: "only-a-fixture",
    models: [{ id: "local/fixture", name: "Fixture", contextWindow: 128000, maxTokens: 4096 }],
  } } }));
  const entry = (type, id, parentId, data) => ({ type, id, parentId, timestamp, ...data });
  const message = (id, parentId, text) => entry("message", id, parentId, { message: {
    role: "user", timestamp: Date.parse(timestamp), content: [{ type: "text", text }],
  } });
  await writeFile(journal, [
    { type: "session", version: 3, id: crypto.randomUUID(), timestamp, cwd: workspace },
    message("aaaaaa01", null, "BEFORE_COMPACTION_CONTEXT"),
    message("aaaaaa02", "aaaaaa01", "OFF_BRANCH_CONTEXT"),
    entry("compaction", "aaaaaa03", "aaaaaa01", { firstKeptEntryId: "aaaaaa03", summary: compact, tokensBefore: 20 }),
    entry("branch_summary", "aaaaaa04", "aaaaaa03", { summary: branch, fromId: "aaaaaa02" }),
  ].map(entry => JSON.stringify(entry)).join("\n") + "\n");
  const env = { PATH: "/usr/bin:/bin", HOME: home, TMPDIR: root,
    ...Object.fromEntries(["OMO", "SENPI", "PI"].map(prefix => [`${prefix}_CODING_AGENT_DIR`, profile])),
    ...Object.fromEntries(["CONFIG", "CACHE", "STATE", "DATA"].map(key => [`XDG_${key}_HOME`, join(root, key.toLowerCase())])),
  };
  const command = ["/usr/bin/bwrap", "--unshare-net", "--die-with-parent", "--ro-bind", "/", "/", "--dev", "/dev",
    "--proc", "/proc", "--bind", root, root, "--clearenv",
    ...Object.entries(env).flatMap(([key, value]) => ["--setenv", key, value]), "--chdir", workspace,
    process.execPath, "--no-env-file", join(native, "bin/omo.js"), "--mode", "rpc", "--multi-session",
    "--offline", "--no-approve", "--session-runtime", "in-process", "--omo-senpi-builtin-mcps-disabled", "--system-prompt", system,
    ...["../native/web-extra-management.mjs", "./web-context-native-fixture.mjs"].flatMap(path =>
      ["--extension", fileURLToPath(new URL(path, import.meta.url))])];
  engine = new Engine(command, workspace, event => { if (event.type === "agent_end") settle(); }, () => {}, undefined,
    { privateHost: true, env: { PATH: "/usr/bin:/bin" } });
  const request = (type, data) => engine.request(type, data, 12_000);
  const open = (sessionPath, main = false) => request("open_session", { cwd: workspace, kind: "interactive",
    auto_title: false, sessionPath, ...(main && { context: { context_fixture: "local" } }) });
  const sessionId = (await open(journal, true)).sessionId;
  const other = (await open(join(root, "other.jsonl"))).sessionId;
  const invoke = (id, name, data = {}) => request("extension_request", { sessionId: id, name, data });
  const read = id => invoke(id, "omo.web.extra", contextRequest);
  assert.deepEqual(await read(sessionId), neverObserved);
  const requestShape = webExtraRequest.parse(contextRequest);
  const project = raw => projectWebExtraReply(raw, requestShape);
  const observe = () => invoke(sessionId, "fixture.context.arrival");
  const release = async () => assert.deepEqual(await invoke(sessionId, "fixture.context.release"), { released: true });
  const started = Date.now();
  await request("prompt", { sessionId, message: user });
  const firstArrival = await observe();
  assert.deepEqual(firstArrival, { wantsTool: true, tools: true, hasExpected: true, excludesOffBranch: true,
    matchesToolResult: true, summaryRoles: ["user", "user"], events: ["context:agent", "context_with_system", "before_provider_request"] });
  const firstReply = await read(sessionId);
  assert.deepEqual(project(firstReply), firstReply);
  const first = firstReply.result.snapshot;
  assert(first, "Native did not capture the first live context event");
  assert(first.capturedAt >= started && first.capturedAt <= Date.now());
  assert.deepEqual(first.model, { provider: "fixture", id: "local/fixture" });
  assert.equal(first.source, "context");
  assert(first.systemPrompt.textBytes >= Buffer.byteLength(system));
  const count = value => ({ entries: 1, textBytes: Buffer.byteLength(value) });
  assert.equal(first.messages.branchSummary, null);
  assert.equal(first.messages.compactionSummary, null);
  assert(first.messages.user.entries >= 3 && first.messages.user.textBytes >= Buffer.byteLength(branch + compact + user));
  assert.deepEqual(first.messages.toolResult, { entries: 0, textBytes: 0 });
  assert(first.activeTools >= 1);
  assert.deepEqual(await read(other), neverObserved);
  assert.deepEqual(await invoke(sessionId, "fixture.context.project"), { events: [], hasMessage: true });
  assert.deepEqual(await read(sessionId), firstReply);
  await release();

  const secondArrival = await observe();
  assert.deepEqual(secondArrival, { ...firstArrival, wantsTool: false, events: [
    "after_provider_response", "context:agent", "context_with_system", "before_provider_request"] });
  const secondReply = await read(sessionId);
  assert.deepEqual(project(secondReply), secondReply);
  const second = secondReply.result.snapshot;
  assert(second.capturedAt >= first.capturedAt);
  assert.deepEqual(second.messages.assistant, count("调用 fixture"));
  assert.deepEqual(second.messages.toolResult, count("结果 fixture"));
  const serialized = JSON.stringify(secondReply);
  assert(![root, system, branch, compact, user, "结果 fixture", "调用 fixture", "context_fixture_tool"].some(text => serialized.includes(text)));
  await release();
  await Promise.race([settled, Bun.sleep(12_000).then(() => assert.fail("Native turn did not settle"))]);
  assert.deepEqual(await read(sessionId), secondReply);
  await request("navigate_tree", { sessionId, entryId: "aaaaaa02", intent: "resume" });
  assert.deepEqual(await read(sessionId), neverObserved);
  await request("close_session", { sessionId });
  const reopened = (await open(journal)).sessionId;
  assert.deepEqual(await read(reopened), neverObserved);
  const log = await readFile(journal, "utf8");
  assert(!log.includes('"textBytes"') && !log.includes('"capturedAt"'));
  console.log(`Native ${version}: real agent events, in-flight RPCs, tool result and summaries, inactive context excluded; projection, other session and branch reset proved.`);
} finally {
  try { await engine?.stop(); }
  finally { await rm(root, { recursive: true, force: true }); }
}
