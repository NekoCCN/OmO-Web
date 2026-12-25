// No live state. --wire uses a loopback fixture inside the isolated network only.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Engine } from "../src/engine.ts";
import { SocketPeer } from "../src/engine-socket.ts";

const [native, extra, scenario = "ordinary", transport = "stdio"] = process.argv.slice(2);
const wire = process.argv.includes("--wire");
if (wire) assert(scenario === "overlay" && transport === "stdio");
const model = wire ? "nekoccapi/gpt-6.3-astra" : "fixture";
assert(isAbsolute(native ?? "") && isAbsolute(extra ?? "") &&
  ["ordinary", "legacy", "duplicate", "pinned", "overlay", "overlay-no-shim", "project", "project-duplicate"].includes(scenario) &&
  ["stdio", "socket"].includes(transport),
  "Usage: bun ./test/web-extra-management-live.mjs /path/to/omo-ai /path/to/extra-omo-extension [ordinary|legacy|duplicate|pinned|overlay|overlay-no-shim|project|project-duplicate] [stdio|socket]");
const project = scenario === "project" || scenario === "project-duplicate";
const configuredPackage = scenario === "overlay" || scenario === "overlay-no-shim";
const useOverlay = scenario === "overlay" || project;
const duplicate = scenario === "duplicate" || scenario === "project-duplicate" || scenario === "overlay-no-shim";
const { version } = JSON.parse(await readFile(join(native, "package.json"), "utf8"));
assert.equal(version, "5.1.164");
const management = fileURLToPath(new URL("../native/web-extra-management.mjs", import.meta.url));
const overlay = fileURLToPath(new URL("../native/extra-planning-overlay/extensions/planning-guide/index.js", import.meta.url));
const fixture = fileURLToPath(new URL("./web-extra-management-policy-fixture.mjs", import.meta.url));
const planning = join(extra, "extensions/planning-guide/index.js");
const pin = "0c56eacd31ed30ab27e0840b49e2ef54687a67db";
const extraSource = `git:github.com/NekoCCN/extra-omo-extension@${pin}`;
const modeOnly = { mode: "omo", previous: "omo", changed: false };
const custody = "0a11ced0".repeat(8);
const cache = join(homedir(), ".cache");
await mkdir(cache, { recursive: true });
const root = await mkdtemp(join(cache, "ow-extra-"));
const home = join(root, "home"), profile = join(root, "profile"), workspace = join(root, "work");
const journal = join(root, "journal.jsonl"), settings = join(profile, "settings.jsonc");
const prompts = join(profile, "prompts.json");
const cachedExtra = join(profile, "git/github.com/NekoCCN/extra-omo-extension");
const parentEvents = [];
let engine;

try {
  await Promise.all([home, profile, workspace].map(path => mkdir(path)));
  if (configuredPackage) {
    if (useOverlay) {
      // Mirror the default profile's independently discovered physical copy.
      await writeFile(join(profile, "package.json"), JSON.stringify({ name: "omo-native-extensions", type: "module" }));
      await mkdir(join(profile, "extensions"));
      for (const name of ["planning-guide", "shared"]) {
        await cp(join(extra, "extensions", name), join(profile, "extensions", name), { recursive: true });
      }
      await symlink(join(extra, "node_modules"), join(profile, "node_modules"), "dir");
    }
    // No top-level copy in the no-shim control: the second mode must come
    // from the git package via settings.packages, not directory discovery.
    await mkdir(cachedExtra, { recursive: true });
  }
  if (project) {
    const projectConfig = join(workspace, ".omo");
    const projectPackage = join(workspace, "project-extra");
    const manifest = JSON.parse(await readFile(join(extra, "package.json"), "utf8"));
    if (duplicate) manifest.name = "independent-project-planning-extension";
    await Promise.all([mkdir(projectConfig), mkdir(projectPackage)]);
    await cp(join(extra, "extensions"), join(projectPackage, "extensions"), { recursive: true });
    await symlink(join(extra, "node_modules"), join(projectPackage, "node_modules"), "dir");
    await writeFile(join(projectPackage, "package.json"), JSON.stringify(manifest));
    await writeFile(join(projectConfig, "settings.json"), JSON.stringify({ packages: [projectPackage, fixture] }));
  }
  const agent = { quietStartup: true, defaultProvider: "fixture", defaultModel: model,
    ...(scenario === "duplicate" && { extensions: [planning] }),
    // In Native, a configured extensions array replaces directory discovery.
    ...(configuredPackage && { packages: [extraSource, fixture] }) };
  const initialSettings = `// preserve this comment\n${JSON.stringify(agent, null, 2)}\n`;
  await writeFile(settings, initialSettings);
  await writeFile(join(profile, "models.json"), JSON.stringify({ providers: { fixture: {
    api: "openai-completions", baseUrl: `http://127.0.0.1:${wire ? 18323 : 1}/v1`, apiKey: "never-used",
    models: [{ id: model, name: "Offline fixture", contextWindow: 128000, maxTokens: 4096 }],
  } } }));
  const env = { PATH: "/usr/bin:/bin", HOME: home, TMPDIR: root, OMO_WEB_ACP_CUSTODY: custody,
    ...(transport === "socket" && { SENPI_RPC_REQUIRE_TOKEN: "1" }),
    OMO_WEB_EXTRA_PLANNING_MODULE: planning,
    OMO_WEB_EXTRA_PROMPTS_MODULE: join(extra, "extensions/prompts/store.js"),
    OMO_WEB_EXTRA_COMPACT_MODULE: join(extra, "extensions/auto-compact/machine.js"),
    ...(scenario === "pinned" && { OMO_RESTRICTED_SESSION_MODE: "chat" }),
    ...Object.fromEntries(["OMO", "SENPI", "PI"].map(prefix => [`${prefix}_CODING_AGENT_DIR`, profile])),
    ...Object.fromEntries(["CONFIG", "CACHE", "STATE", "DATA"].map(key => [`XDG_${key}_HOME`, join(root, key.toLowerCase())])),
  };
  const modules = configuredPackage
    ? ["acpagent", "agent-detail-style", "auto-compact", "prompts", "sidebar-density", "subagent-model"]
    : ["prompts", "auto-compact"];
  const extensions = [...modules.map(name => join(extra, "extensions", name, "index.js")),
    ...(configuredPackage || project ? [] : [fixture]),
    useOverlay && existsSync(overlay) ? overlay : existsSync(management) ? management : planning];
  const command = ["/usr/bin/bwrap", "--unshare-net", "--die-with-parent", "--ro-bind", "/", "/", "--dev", "/dev",
    "--proc", "/proc", "--bind", root, root, ...(configuredPackage ? ["--ro-bind", extra, cachedExtra] : []),
    "--clearenv", ...Object.entries(env).flatMap(([key, value]) => ["--setenv", key, value]),
    "--chdir", workspace, process.execPath, "--no-env-file", join(native, "bin/omo.js"), "--mode", "rpc", "--multi-session",
    "--offline", project ? "--approve" : "--no-approve", "--session-runtime", "in-process", "--omo-senpi-builtin-mcps-disabled",
    ...extensions.flatMap(path => ["--extension", path])];
  let turn;
  const onEvent = event => {
    if (event.type === "agent_end") turn?.resolve();
    if (["input", "agent_start", "turn_start"].includes(event.type) ||
        (event.type === "extension_ui_request" && typeof event.message === "string" && event.message.startsWith("OMO_EXT_V1 "))) {
      parentEvents.push(event.type);
    }
  };
  const socketPath = join(root, "engine.sock");
  const hostEnv = { PATH: "/usr/bin:/bin" };
  engine = transport === "stdio" ? new Engine(command, workspace, onEvent, () => {}, undefined, { privateHost: true, env: hostEnv }) :
    await SocketPeer.launch({ command: [...command, "--listen", `unix://${socketPath}`], cwd: workspace, socketPath, keyRoot: profile, env: hostEnv }, { onEvent });
  const request = (type, data) => engine.request(type, data, 15_000);
  // Native stdio buffers pre-conversation entries on unbound paths. Use a
  // stable identity per journal as Web does for durable sessions. No turns
  // are sent, so the mode entry itself must survive close and reopen.
  const ids = new Map([[journal, crypto.randomUUID()], [join(root, "other.jsonl"), crypto.randomUUID()]]);
  const open = async (sessionPath, marked = true) => (await request("open_session", { cwd: workspace, kind: "interactive",
    auto_title: false, sessionPath,
    ...(transport === "socket" && sessionPath !== journal && { retain_on_disconnect: true }),
    ...(transport === "stdio" && { durableSessionId: ids.get(sessionPath) }),
    ...(marked && transport === "stdio" && { context: { omo_web_acp: custody, ...(wire && { mode_fixture: "local" }) } }) })).sessionId;
  const invoke = (sessionId, name, data) => request("extension_request", { sessionId, name, data });
  const call = (id, surface, input = {}) => invoke(id, "omo.web.extra", { surface, input });
  const snapshot = id => invoke(id, "fixture.extra.policy", {});
  const ok = result => ({ ok: true, result });
  const fail = code => ({ ok: false, code });
  const session = await open(journal);

  // Before the implementation, the same boot registers exactly the original mode but has no structured endpoint.
  const base = await snapshot(session);
  if (wire) {
    let baseline;
    for (const value of ["omo", "standard", "bot", "senpi", "chat", "omo"]) {
      assert.equal((await call(session, "mode", { value })).result.mode, value);
      turn = Promise.withResolvers();
      await request("prompt", { sessionId: session, message: `Check ${value}` });
      const timeout = setTimeout(() => turn.reject(new Error(`No agent_end for ${value}`)), 15000);
      try { await turn.promise; } finally { clearTimeout(timeout); }
      const { tools, prompt, shell, message } = await invoke(session, "fixture.mode.wire", {});
      assert(message.includes(`Check ${value}`));
      assert(prompt.includes("## Limits"));
      assert.equal(prompt.includes("## OMO planning checkpoint"), value === "omo");
      assert.equal(prompt.includes("## OMO Bot session"), value === "bot");
      assert(!prompt.includes("I read this as"));
      if (value !== "omo") assert(!prompt.includes("## Intent Gate"));
      if (value === "omo" || value === "standard") {
        baseline ??= tools;
        assert.deepEqual(tools, baseline);
        assert(tools.includes("eval") && tools.includes("task"));
      } else {
        assert(!tools.includes("eval"));
        assert(!prompt.includes("tool.grep({ pattern, path }) in eval"));
        assert.equal(tools.includes("task"), value === "bot");
        assert.equal(tools.includes("senpi_shell"), value === "senpi");
        assert.equal(tools.filter(name => ["request_user_input", "ask_user_question"].includes(name)).length, 1);
        if (value === "senpi") assert.equal(shell, "MODE_WIRE_OK");
        if (value === "chat") assert(tools.every(name => ["read", "find", "ls", "grep", "web_search", "webfetch", "request_user_input"].includes(name)));
      }
      console.log(`${value}: ${tools.length} tools / ${prompt.length} system characters`);
    }
  } else if (duplicate) {
    assert.equal(base.modeCommands.length, 2, JSON.stringify(base));
    assert.deepEqual(await call(session, "mode"), fail("unsupported"));
    assert.deepEqual(await call(session, "mode", { value: "bot" }), fail("unsupported"));
    assert.deepEqual(await call(session, "mode", { value: "senpi" }), fail("unsupported"));
    assert.deepEqual((await snapshot(session)).active, base.active);
    assert.deepEqual(await call(session, "prompts"), ok({ prompts: [] }));
  } else if (scenario === "legacy") {
    assert.deepEqual(await call(session, "mode"), ok(modeOnly));
    for (const value of ["standard", "senpi", "chat"]) {
      assert.deepEqual(await call(session, "mode", { value }), fail("unsupported"));
    }
    assert.deepEqual(await call(session, "mode"), ok(modeOnly));
    assert.deepEqual((await snapshot(session)).active, base.active);
  } else if (scenario === "pinned") {
    const pinned = { mode: "chat", previous: "chat", changed: false };
    assert.deepEqual(await call(session, "mode"), ok(pinned));
    assert.deepEqual(await call(session, "mode", { value: "bot" }), ok({ ...pinned,
      restartRequired: true, requestedMode: "bot", sessionFile: journal }));
    assert.deepEqual(await call(session, "mode"), ok(pinned));
    // A delayed MCP discovery can add registered tools without changing policy.
    assert.deepEqual((await snapshot(session)).active, base.active);
  } else {
    assert.deepEqual(base.modeCommands, ["mode"]);
    assert.deepEqual(await call(session, "mode"), ok(modeOnly));
    assert(base.active.includes("edit"), JSON.stringify(base));
    const other = join(root, "other.jsonl");
    const unmarked = await open(other, false);
    const unmarkedBase = await snapshot(unmarked);
    assert.deepEqual(await call(unmarked, "mode"), ok(modeOnly));
    if (transport === "stdio") {
      assert.deepEqual(await call(unmarked, "mode", { value: "bot" }), fail("effects_not_admitted"));
      assert.deepEqual(await call(unmarked, "prompts", { action: "add", name: "Must not save", text: "Unmarked" }), fail("effects_not_admitted"));
      assert.deepEqual(await call(unmarked, "auto-compact", { action: "set", percent: 50, confirm: true }), fail("effects_not_admitted"));
      assert.deepEqual(await call(unmarked, "mode", { value: "senpi" }), fail("effects_not_admitted"));
    } else {
      // Socket open_session attaches the caller. Drop that hold, not the live
      // session: Native must reject the same request before extension dispatch.
      assert.deepEqual(await request("release_attachment", { sessionId: unmarked }), { deferred: false });
      await assert.rejects(call(unmarked, "mode", { value: "senpi" }), { code: "session_not_attached" });
      assert.equal(await open(other, false), unmarked);
      assert.deepEqual(await call(unmarked, "mode"), ok(modeOnly));
      assert.deepEqual((await snapshot(unmarked)).active, unmarkedBase.active);
      assert.deepEqual(await call(unmarked, "mode", { value: "senpi" }), ok({ mode: "senpi", previous: "omo", changed: true }));
      assert.equal((await snapshot(unmarked)).active.includes("task"), false);
      assert.deepEqual((await snapshot(session)).active, base.active);
      assert.deepEqual(await call(unmarked, "mode", { value: "omo" }), ok({ mode: "omo", previous: "senpi", changed: true }));
    }
    assert(!existsSync(prompts));
    assert.equal(await readFile(settings, "utf8"), initialSettings);
    assert.deepEqual((await snapshot(unmarked)).active, unmarkedBase.active);
    for (const data of [{ surface: "commands", input: { name: "mode" } }, { surface: "mode", input: { value: "bot", prompt: "/mode bot" } },
      { surface: "prompts", input: { action: "list" }, sessionId: unmarked }, { surface: "mode", input: { value: { choice: "bot" } } },
      { surface: "prompts", input: { action: "add", name: "Oversize", text: "a".repeat(64 * 1024) } }]) {
      assert.deepEqual(await invoke(session, "omo.web.extra", data), fail("invalid_arguments"));
    }

    assert.deepEqual(await call(session, "mode", { value: "bot" }), ok({ mode: "bot", previous: "omo", changed: true }));
    const bot = await snapshot(session);
    assert(bot.registered.includes("edit") && !bot.active.includes("edit"), JSON.stringify(bot));
    assert(bot.active.includes("read") && bot.active.includes("run_workflow"));
    assert.deepEqual((await snapshot(unmarked)).active, unmarkedBase.active);
    assert.deepEqual(await call(session, "mode", { value: "senpi" }), ok({ mode: "senpi", previous: "bot", changed: true }));
    const senpi = await snapshot(session);
    assert.equal(senpi.active.includes("task"), false, JSON.stringify(senpi));
    assert.equal(senpi.active.includes("memory"), false, JSON.stringify(senpi));
    assert.equal(senpi.active.includes("read"), true, JSON.stringify(senpi));
    assert.equal(senpi.active.includes("edit"), true, JSON.stringify(senpi));
    assert.deepEqual(await call(session, "mode", { value: "chat" }), ok({ mode: "chat", previous: "senpi", changed: true }));
    const chat = await snapshot(session);
    assert.equal(chat.active.includes("edit"), false, JSON.stringify(chat));
    assert.equal(chat.active.includes("bash"), false, JSON.stringify(chat));
    assert.equal(chat.active.includes("read"), true, JSON.stringify(chat));
    assert.deepEqual(await call(session, "mode", { value: "standard" }), ok({ mode: "standard", previous: "chat", changed: true }));
    assert.deepEqual((await snapshot(session)).active, base.active);
    assert.deepEqual(await call(session, "mode", { value: "bot", collaboration: "plan" }), fail("invalid_arguments"));
    assert.deepEqual(await call(session, "mode", { value: "standard", collaboration: "plan" }), fail("invalid_arguments"));
    assert.deepEqual(await call(session, "mode", { value: "standard" }), ok({ mode: "standard", previous: "standard", changed: false }));
    assert.deepEqual(await call(session, "mode", { value: "bot" }), ok({ mode: "bot", previous: "standard", changed: true }));
    await request("close_session", { sessionId: session });
    const resumed = await open(journal);
    assert.deepEqual((await snapshot(resumed)).active, bot.active);
    assert.deepEqual(await call(resumed, "mode"), ok({ mode: "bot", previous: "bot", changed: false }));
    assert.deepEqual(await call(resumed, "mode", { value: "omo" }), ok({ mode: "omo", previous: "bot", changed: true }));
    assert.deepEqual((await snapshot(resumed)).active, base.active);

    assert.deepEqual(await call(resumed, "prompts"), ok({ prompts: [] }));
    assert(!existsSync(prompts));
    const text = "Saved text, not a turn.\n/mode bot";
    const added = { name: "Fixture", text, mode: "start-and-compact", enabled: false };
    assert.deepEqual(await call(resumed, "prompts", { action: "add", name: "Fixture", text }), ok({ prompt: added }));
    assert.deepEqual(await call(resumed, "prompts", { action: "get", name: "Fixture" }), ok({ prompt: added }));
    const updated = { ...added, name: "Renamed", mode: "always", enabled: true };
    assert.deepEqual(await call(resumed, "prompts", { action: "update", name: "Fixture", nextName: "Renamed", mode: "always", enabled: true }),
      ok({ prompt: updated }));
    assert.deepEqual(await call(resumed, "prompts"), ok({ prompts: [{ name: "Renamed", mode: "always", enabled: true }] }));
    assert.deepEqual(JSON.parse(await readFile(prompts, "utf8")), { version: 1, prompts: [updated] });
    assert.deepEqual(await call(resumed, "prompts", { action: "remove", name: "Renamed" }), fail("confirmation_required"));
    assert.deepEqual(await call(resumed, "prompts", { action: "remove", name: "Renamed", confirm: true }), ok({ removed: "Renamed" }));
    assert.deepEqual(JSON.parse(await readFile(prompts, "utf8")), { version: 1, prompts: [] });

    const current = { model: "fixture/fixture", window: 128000, baseline: 60, limit: 111616, trigger: 76800, reserve: 16384, override: null };
    const proposed = { ...current, limit: 64000, trigger: 64000, reserve: 64000, override: 64000 };
    const scope = { scope: "user", file: "settings.jsonc" };
    assert.deepEqual(await call(resumed, "auto-compact"), ok({ ...current, action: "show", ...scope }));
    assert.deepEqual(await call(resumed, "auto-compact", { action: "preview", percent: 50 }), ok({ action: "preview",
      model: current.model, window: current.window, percent: 50, current, proposed, ...scope }));
    assert.equal(await readFile(settings, "utf8"), initialSettings);
    assert.deepEqual(await call(resumed, "auto-compact", { action: "set", percent: 50 }), fail("confirmation_required"));
    assert.deepEqual(await call(resumed, "auto-compact", { action: "set", percent: 50, confirm: true }), ok({ action: "set",
      model: current.model, window: current.window, changed: true, percent: 50, previous: current, current: proposed, ...scope }));
    const saved = await readFile(settings, "utf8");
    assert(saved.startsWith("// preserve this comment\n"));
    assert.equal(JSON.parse(saved.split("\n").slice(1).join("\n")).compaction.modelOverrides[current.model].reserveTokens, 64000);
    assert.deepEqual(await call(resumed, "auto-compact"), ok({ ...proposed, action: "show", ...scope }));
    assert.deepEqual(await call(resumed, "auto-compact", { action: "reset", confirm: true }), ok({ action: "reset",
      model: current.model, window: current.window, changed: true, previous: proposed, current, ...scope }));
    assert.deepEqual(JSON.parse((await readFile(settings, "utf8")).split("\n").slice(1).join("\n")), agent);
    assert(!existsSync(join(profile, "settings.json")));
    await request("close_session", { sessionId: resumed });
    await request("close_session", { sessionId: unmarked });
  }
  const entries = (await readFile(journal, "utf8")).split("\n").filter(Boolean).map(line => JSON.parse(line));
  const modes = entries.filter(row => row.customType === "planning-guide.mode").map(row => row.data.mode);
  if (wire) {
    assert.deepEqual(modes, ["standard", "bot", "senpi", "chat", "omo"]);
  } else {
    assert.deepEqual(modes, ["ordinary", "overlay", "project"].includes(scenario) ? ["bot", "senpi", "chat", "standard", "bot", "omo"] : []);
    assert(!entries.some(row => row.type === "compaction" || row.type === "message"));
    assert.deepEqual(parentEvents, []);
    console.log(`Native ${version} ${transport}/${scenario}: structured Extra parity and live session policy; no model turns, Extra command receipts, or compaction.`);
  }
} finally {
  try { await engine?.stop(); }
  finally { await rm(root, { recursive: true, force: true }); }
}
