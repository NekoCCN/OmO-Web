// Real installed OmO + Chrome, with a disposable HOME, profile and loopback model.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { startApp } from "../src/server.ts";
import { openedSessionsOnFirstLoad } from "./opened-session-fixture.ts";

const root = await mkdtemp(join(tmpdir(), "omo-web-command-parity-"));
const cwd = join(root, "workspace");
const profile = join(root, "profile");
const storageRoot = join(root, "browser");
const marker = "# Command parity fixture\n\nRead this literal <b>text</b>.\n";
const template = "Registered prompt template expanded by Native.";
const templateCommand = "/web-parity-receipt";
const native = process.env.OMO_WEB_BIN || "omo";
const env = {
  PATH: process.env.PATH || "/usr/bin:/bin", HOME: root, TMPDIR: root,
  XDG_CONFIG_HOME: join(root, "config"), XDG_DATA_HOME: join(root, "xdg-data"),
  XDG_STATE_HOME: join(root, "state"), XDG_CACHE_HOME: join(root, "cache"),
  OMO_CODING_AGENT_DIR: profile, SENPI_CODING_AGENT_DIR: profile, PI_CODING_AGENT_DIR: profile,
};
const nativeArgs = ["--mode", "rpc", "--multi-session", "--offline", "--no-approve", "--session-runtime", "in-process"];
const terminal = ["history", "files", "remote", "tui", "recompile", "task-kill", "account"];
let app, browser, model;

async function probeNative() {
  const version = spawnSync(native, ["--version"], { cwd, env, encoding: "utf8", timeout: 15_000 }).stdout?.trim();
  assert.equal(version, "omo 5.1.164 (engine: senpi 2026.12.19-12)");
  const child = spawn(native, nativeArgs, { cwd, env, stdio: ["pipe", "pipe", "ignore"] });
  const lines = createInterface({ input: child.stdout });
  const iterator = lines[Symbol.asyncIterator]();
  let sequence = 0;
  const timeout = setTimeout(() => child.kill(), 45_000);
  const call = async (type, fields = {}) => {
    const id = `probe-${++sequence}`;
    child.stdin.write(`${JSON.stringify({ id, type, ...fields })}\n`);
    for (;;) {
      const line = await iterator.next();
      assert(!line.done, `Native stopped before ${type} replied`);
      if (!line.value.startsWith("{")) continue;
      const result = JSON.parse(line.value);
      if (result.type === "response" && result.id === id) return result;
    }
  };
  try {
    const info = await call("get_protocol_info");
    assert.equal(info.success, true);
    assert.equal(info.data.protocolVersion, 1);
    const session = await call("open_session", { sessionPath: join(root, "probe.jsonl"), cwd, permissionPreset: "ask" });
    assert.equal(session.success, true);
    const sessionId = session.data.sessionId;
    const registry = await call("get_commands", { sessionId });
    assert.equal(registry.success, true);
    const sources = Object.groupBy(registry.data.commands, row => row.source);
    const extensions = sources.extension.map(row => row.name).sort();
    for (const name of [...terminal, "rules", "help", "tasks", "dag"]) assert(extensions.includes(name), name);
    for (const name of ["login", "reload", "export", "compact"]) assert(!extensions.includes(name), name);
    assert(sources.prompt.some(row => `/${row.name}` === templateCommand));
    const methods = ["execute_command", "run_command", "run_slash_command"];
    const generic = [];
    for (const type of methods) {
      const result = await call(type, { sessionId });
      assert.equal(result.success, false);
      assert.equal(result.error, `Unknown command: ${type}`);
      assert(!Object.hasOwn(info.data.method_classes.classes, type));
      generic.push(result.error);
    }
    const read = await call("read_project_file", { sessionId, path: "AGENTS.md" });
    assert.equal(read.success, true);
    assert.equal(read.data.cwd, cwd);
    assert.equal(read.data.path, "AGENTS.md");
    assert.equal(read.data.content, marker);
    const stats = await call("get_session_stats", { sessionId });
    assert.equal(stats.success, true);
    assert.equal(stats.data.totalMessages, 0);
    const last = await call("get_last_assistant_text", { sessionId });
    assert.equal(last.success, true);
    console.log("NATIVE", JSON.stringify({
      version, mode: info.data.mode, protocol: info.data.protocolVersion, engine: info.data.engineVersion,
      capabilities: info.data.capabilities,
      sources: Object.fromEntries(Object.entries(sources).map(([source, rows]) => [source, rows.length])),
      extensions, ruleDescription: sources.extension.find(row => row.name === "rules").description,
      template: templateCommand, generic, readProjectFile: "exact fixture bytes", stats: stats.data.totalMessages,
      lastAssistant: "success on empty session",
    }));
  } finally {
    clearTimeout(timeout);
    lines.close();
    child.stdin.end();
    child.kill();
  }
}

try {
  await Promise.all([mkdir(cwd), mkdir(storageRoot), mkdir(join(profile, "prompts"), { recursive: true })]);
  await writeFile(join(cwd, "AGENTS.md"), marker);
  await writeFile(join(profile, "prompts", "web-parity-receipt.md"), template + "\n");
  await probeNative();
  const { OMO_HANDOFF_OMOWRIGHT: loader, OMO_HANDOFF_CHROMIUM: browserPath } = process.env;
  assert(loader && browserPath, "Set OMO_HANDOFF_OMOWRIGHT and OMO_HANDOFF_CHROMIUM");
  const { loadOmowright } = await import(pathToFileURL(resolve(loader)).href);
  const { omowright } = await loadOmowright();
  const modelRequests = [];
  const assistant = "Receipt from isolated Native template.";
  model = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      assert.equal(new URL(request.url).pathname, "/v1/chat/completions");
      const body = await request.json();
      modelRequests.push(JSON.stringify(body.messages.at(-1)));
      const chunk = (delta, finish_reason) => `data: ${JSON.stringify({
        id: "parity", object: "chat.completion.chunk", created: 1795460000, model: "command-replay",
        choices: [{ index: 0, delta, finish_reason }],
      })}\n\n`;
      return new Response(chunk({ role: "assistant", content: assistant }, null) + chunk({}, "stop") + "data: [DONE]\n\n",
        { headers: { "Content-Type": "text/event-stream" } });
    },
  });
  await writeFile(join(profile, "models.json"), JSON.stringify({ providers: { "web-test": {
    baseUrl: `${model.url.origin}/v1`, api: "openai-completions", apiKey: "fixture",
    models: [{ id: "command-replay", name: "Command replay", input: ["text"], contextWindow: 128000, maxTokens: 4000 }],
  } } }));
  await writeFile(join(profile, "settings.json"), JSON.stringify({ defaultProvider: "web-test", defaultModel: "command-replay" }));
  app = await startApp({
    dataDir: join(root, "web"), cliAgentDir: profile, workspaces: [cwd], port: 0,
    engineCommand: ["env", "-i", ...Object.entries(env).map(([key, value]) => `${key}=${value}`), native, ...nativeArgs],
  });
  const get = async path => {
    const response = await fetch(new URL(path, app.url), { signal: AbortSignal.timeout(15_000) });
    assert.equal(response.status, 200, path);
    return response.json();
  };
  const boot = await get("/api/bootstrap");
  assert.equal(boot.engine.online, true);
  const post = (path, body) => fetch(new URL(path, app.url), {
    method: "POST", headers: { Origin: app.url.origin, "X-OmO-Token": boot.token, "Content-Type": "application/json" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(15_000),
  });
  const response = await post("/api/sessions", { cwd, name: "Command parity" });
  assert.equal(response.status, 201);
  const { session: { id } } = await response.json();
  const path = `/api/sessions/${id}`;
  const options = await get(`${path}/options`);
  assert(options.commands.some(row => row.invocation === templateCommand && row.source === "prompt"));
  for (const name of ["rules", ...terminal]) assert(!options.commands.some(row => row.invocation === `/${name}`));
  for (const name of ["rules", ...terminal]) for (const body of [
    { action: "command", invocation: `/${name}` }, { action: "prompt", message: `/${name}` },
  ]) {
    const rejected = await post(`${path}/actions`, body);
    assert.equal(rejected.status, 400, name);
    assert.equal((await rejected.json()).code, "runtime_command_local", name);
  }
  browser = await omowright.connectPipe({
    browserPath, storageRoot, browserArgs: ["--headless", "--no-first-run", `--user-data-dir=${storageRoot}`],
  });
  const page = await browser.newTab("about:blank");
  const sid = await page.resolveSessionId();
  const cdp = (method, params) => page.cdp.send(method, params, sid);
  const requests = [];
  page.cdp.on("Network.requestWillBeSent", ({ request }) => {
    if (!request.url.startsWith(`${app.url.origin}/api/`)) return;
    requests.push({ method: request.method, path: new URL(request.url).pathname,
      ...(request.method === "POST" ? { action: JSON.parse(request.postData ?? "{}").action } : {}) });
  });
  await cdp("Network.enable", {});
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: openedSessionsOnFirstLoad(app.url, [id]) });
  const bundle = await Bun.build({ entrypoints: ["src/web/app.ts"], target: "browser", minify: true });
  assert.equal(bundle.success, true);
  const bundleBody = Buffer.from(await bundle.outputs[0].arrayBuffer()).toString("base64");
  page.cdp.on("Fetch.requestPaused", ({ requestId }) => cdp("Fetch.fulfillRequest", {
    requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "text/javascript" }], body: bundleBody,
  }));
  await cdp("Fetch.enable", { patterns: [{ urlPattern: `${app.url.origin}/app.js` }] });
  await omowright.emulate(page, "desktop-1440");
  await page.goto(app.url.origin);
  await page.locator(`#session-list .session-link[data-session="${id}"]`).click();
  await page.locator("#command-mode:not(:disabled)").waitFor();
  const prompt = page.locator("#prompt");
  const waitText = (selector, text) => page.waitForFunction(
    ({ selector, text }) => document.querySelector(selector)?.textContent.includes(text),
    { selector, text }, { timeout: 12_000 },
  );
  const enter = async text => {
    await prompt.fill(text);
    await page.locator("#send-command:not([hidden]):not(:disabled)").click();
  };
  const ruleReads = () => requests.filter(row => row.path === `${path}/instructions`).map(row => row.method);
  const writes = () => requests.filter(row => row.method !== "GET");
  assert.deepEqual(ruleReads(), [], "Opening a session must not read AGENTS.md");
  await enter("/help");
  await page.locator("#command-search").fill("/history");
  await waitText("#command-list", "搜索跨会话历史");
  assert.equal(await page.evaluate(() => document.querySelectorAll("#command-list button").length), 0);
  await page.locator("#command-search").fill("/rules");
  await page.locator('#command-list button[data-invocation="/rules"]').click();
  assert.equal(await page.evaluate(() => document.querySelector("#prompt").value), "/rules ");
  await prompt.fill("/rul");
  await waitText("#inline-commands:not([hidden])", "/rules");
  await enter("/rules");
  await waitText("#runtime-instructions[open] #runtime-instructions-text:not([hidden])", marker);
  assert.equal(await page.evaluate(() => document.querySelector("#runtime-instructions-text").childElementCount), 0);
  assert.equal(await page.evaluate(() => document.activeElement.parentElement.id), "runtime-instructions");
  assert.deepEqual(ruleReads(), ["GET"]);
  await page.locator("#details-dialog [data-close]").click();
  for (const name of terminal) {
    await enter(`/${name}`);
    await waitText("#compose-error", `“/${name}”仅限本机 OmO 终端`);
    await waitText("#compose-error", "输入未发送");
  }
  await enter("/rules ../AGENTS.md");
  await waitText("#compose-error", "不带参数");
  assert.deepEqual(ruleReads(), ["GET"]);
  assert.deepEqual(writes(), [], "Read-only and unsupported commands must not post browser mutations");
  assert.equal(modelRequests.length, 0);
  assert.equal((await get(`${path}/details`)).stats.totalMessages, 0);
  await enter(templateCommand);
  await waitText("#conversation", assistant);
  assert.deepEqual(writes(), [{ method: "POST", path: `${path}/actions`, action: "command" }]);
  assert.equal(modelRequests.length, 1);
  assert(modelRequests[0].includes(template));
  assert(!modelRequests[0].includes(templateCommand));
  console.log("CHROMIUM", JSON.stringify({
    browser: (await cdp("Browser.getVersion", {})).product, rules: ruleReads(), nativeOnly: terminal,
    rejectedDirectRequests: 2 * (terminal.length + 1), browserWritesBeforeTemplate: 0,
    modelCallsBeforeTemplate: 0, messagesBeforeTemplate: 0, templateBrowserWrites: 1, templateModelCalls: 1,
  }));
} finally {
  await browser?.close();
  await app?.stop();
  model?.stop(true);
  await rm(root, { recursive: true, force: true });
}
