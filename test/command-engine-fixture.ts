import { createInterface } from "node:readline";

// Standalone shim for command-contract tests. Mirrors the shared app fixture's
// RPC framing but emulates native command behavior: a fixed get_commands
// registry, strict unknown-command rejection, and a hanging command for busy
// coverage. Do not reuse the shared app fixture here; this file owns its log.
type SessionState = { messages: unknown[]; name?: string };

const sessions = new Map<string, SessionState>();
const hanging = new Map<string, boolean>();
const held = new Map<string, () => void>();
let sequence = 0;
let runs = 0;
const lines = createInterface({ input: process.stdin });
const send = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);
const model = { id: "fixture", provider: "local", name: "Fixture model", baseUrl: "https://credential.invalid" };
const packageRepo = "git:github.com/NekoCCN/extra-omo-extension";
const packageSource = `${packageRepo}@0c56eacd31ed30ab27e0840b49e2ef54687a67db`;
const installed = process.argv.includes("--machine-catalog");

const registry = [
  { name: "echo", description: "Echo command", source: "extension",
    sourceInfo: { path: "/tmp/echo.ts", source: "local", scope: "project", origin: "top-level" } },
  { name: "fix-tests", description: "Fix failing tests", source: "prompt" },
  { name: "skill:pdf-tools", description: "PDF tools", source: "skill" },
  { name: "hang-start", description: "Hanging command for busy tests", source: "extension" },
  ...(installed ? [
    ...["acp-model", "actions", "agent-detail", "auto-compact", "background", "mode", "prompts", "subagent-model"].map(name => ({
      name, description: "Machine command", source: "extension",
      sourceInfo: { origin: "package", source: name === "prompts" ? packageRepo : name === "mode" ? `${packageRepo}@release/v1.2` : packageSource,
        path: "/fixture/extension.ts" },
    })),
    { name: "lookalike", source: "extension", sourceInfo: { origin: "package", source: `${packageRepo}.fork@main` } },
    { name: "bad-ref", source: "extension", sourceInfo: { origin: "package", source: `${packageRepo}@evil ref` } },
    { name: "duplicate-row", source: "extension", sourceInfo: { origin: "package", source: packageRepo } },
    { name: "duplicate-row", source: "prompt" },
    { name: "top-level", source: "extension", sourceInfo: { origin: "top-level", source: packageSource } },
    { name: "template", source: "prompt", sourceInfo: { origin: "package", source: packageSource } },
  ] : []),
  ...(process.argv.includes("--restricted-catalog")
    ? ["reasoning", "efforts", "todo", "tasks", "dag", "task-kill", "compact", "settings", "reload",
      "rules", "history", "files", "remote", "tui", "recompile", "account"].map(name => ({
    name, description: "Native command not routed from this workbench", source: "extension",
  })) : []),
  { name: "secret", description: "Must never surface", source: "internal",
    sourceInfo: { path: "/etc/secret", source: "local", scope: "user", origin: "top-level" } },
];

const COMMAND_TOKEN = /^\/([A-Za-z0-9_-]+|skill:[A-Za-z0-9-]+)$|^\$[A-Za-z0-9-]+$/;

function canonicalFor(first: string): string | undefined {
  for (const cmd of registry) {
    if (cmd.source === "skill") {
      const short = cmd.name.slice("skill:".length);
      if (first === `$${short}` || first === `/${cmd.name}`) return `$${short}`;
    } else if (cmd.source === "extension" || cmd.source === "prompt") {
      if (first === `/${cmd.name}`) return `/${cmd.name}`;
    }
  }
  return undefined;
}

for await (const line of lines) {
  const request = JSON.parse(line);
  const route = String(request.sessionId);
  const session = sessions.get(route);
  const reply = (data: unknown) =>
    send({ id: request.id, type: "response", command: request.type, success: true, data });
  const refuse = (error: string) =>
    send({ id: request.id, type: "response", command: request.type, success: false, error, errorCode: "unknown_command" });
  switch (request.type) {
    case "get_protocol_info":
      reply({ protocolVersion: 1, mode: "multi", serverVersion: "fixture", capabilities: ["multi_session", "session_model_scope"] });
      break;
    case "set_client_info":
      reply({});
      break;
    case "open_session": {
      const sessionId = `rpc-${++sequence}`;
      sessions.set(sessionId, { messages: [] });
      reply({ sessionId, permissionPreset: "ask", permissionPresetStatus: "applied" });
      break;
    }
    case "close_session":
      sessions.delete(route);
      hanging.delete(route);
      reply({});
      break;
    case "set_session_name":
      if (session) session.name = request.name;
      reply({});
      break;
    case "get_state":
      reply({ model, sessionName: session?.name, isStreaming: hanging.get(route) === true,
        thinkingLevel: "off", permissionPreset: "ask", sessionId: `durable-${route}` });
      break;
    case "get_available_models":
      reply({ models: [model] });
      break;
    case "get_available_thinking_levels":
      reply({ levels: ["off", "low", "high"] });
      break;
    case "get_commands":
      reply({ commands: registry });
      break;
    case "get_session_stats":
      held.get(route)?.();
      held.delete(route);
      reply({ totalMessages: session?.messages.length ?? 0, cost: 0 });
      break;
    case "get_pending_inputs":
      reply({ inputs: [], outcomes: [] });
      break;
    case "get_tree":
      reply({ tree: [], leafId: null });
      break;
    case "set_session_archived":
    case "set_session_settled":
      reply({});
      break;
    case "get_messages":
      reply({ messages: session?.messages ?? [] });
      break;
    case "abort":
      hanging.set(route, false);
      send({ type: "agent_settled", sessionId: route });
      reply({});
      break;
    case "prompt": {
      const text = String(request.message ?? "");
      const keys = Object.keys(request)
        .filter(key => key !== "id" && key !== "type" && key !== "sessionId").sort();
      const first = text.trim().split(/\s+/)[0] ?? "";
      const turnId = `turn-${runs + 1}`;
      const echoId = typeof request.clientMessageId === "string" ? { clientMessageId: request.clientMessageId } : {};
      if (installed && text === "/fixture-stop") process.exit(0);
      if (installed && first === "/prompts") {
        const notify = (message: string, sessionId = route) => ({
          type: "extension_ui_request", method: "notify", notifyType: "info", id: `notice-${++runs}`, message, sessionId,
        });
        const data = { disposition: "handled", ...echoId };
        const receipt = (fields: object) => `OMO_EXT_V1 ${JSON.stringify({ version: 1, command: "prompts", ...fields })}`;
        if (!text.startsWith("/prompts --json ")) {
          if (text === "/prompts hold") {
            held.set(route, () => reply(data));
            send(notify("fixture:raw-running"));
          } else {
            send(notify("fixture:ordinary-notice"));
            reply(data);
          }
          break;
        }
        const input = JSON.parse(text.slice("/prompts --json ".length));
        if (request.expandPromptTemplates === false) {
          // Pinned Native disables extension routing as well as templates.
          session?.messages.push({ role: "user", content: [{ type: "text", text }], timestamp: 8 });
          reply({ ...data, disposition: "started" });
          break;
        }
        if (request.unknownCommandAsText !== false) {
          send(notify(receipt({ ok: true, result: { raw: "raw-receipt-must-not-broadcast" } })));
          reply(data);
          break;
        }
        if (input.scenario === "rpc-error") {
          refuse("Native diagnostic: /home/local/private/secret and --token=secret-witness");
          break;
        }
        const result = input.scenario === "large" ? { value: "中".repeat(22_000) }
          : input.scenario === "boundary" ? { value: "x".repeat(65_536 - Buffer.byteLength(receipt({ ok: true, result: { value: "" } }).slice("OMO_EXT_V1 ".length))) }
            : { prompt: { name: "fixture", text: input.text?.length > 1000 ? "" : input.text ?? "" }, bytes: Buffer.byteLength(JSON.stringify(input)),
              sessionFile: "/home/local/private/session.jsonl", manifest: "/home/local/manifest.json",
              nested: { profile: "default", module: "/home/local/adapter.mjs", configPath: "local-config.json",
                argv: ["--token", "argv-witness"], apiToken: "token-witness",
                credentials: { header: "secret-witness" }, reason: "Could not read (/home/local/config.json)" } };
        const frame = notify(input.scenario === "bad-json" ? "OMO_EXT_V1 {\"version\":1,\"command\":\"prompts\""
          : input.scenario === "failed" ? receipt({ ok: false, error: { code: "confirmation_required",
            message: "Set confirm to true. File: /home/local/private/secret; token=secret-witness" } })
            : receipt({ ok: true, result }));
        if (input.scenario === "late") {
          // One write ensures a only-awaiting implementation would see this event before its promise resumes.
          process.stdout.write(`${JSON.stringify({ id: request.id, type: "response", command: "prompt", success: true, data })}\n${JSON.stringify(frame)}\n`);
          break;
        }
        if (input.scenario === "hold") {
          held.set(route, () => { send(frame); reply(data); });
          send(notify("fixture:machine-running"));
          break;
        }
        if (input.scenario === "other-session") send({ ...frame, sessionId: [...sessions.keys()].find(key => key !== route) });
        else if (input.scenario === "wrong-command") send(notify(frame.message.replace('"command":"prompts"', '"command":"mode"')));
        else if (input.scenario === "replaced") {
          send({ type: "session_replaced", sessionId: route });
          send(frame);
        } else if (input.scenario !== "missing" && input.scenario !== "handler-error") send(frame);
        if (input.scenario === "duplicate") send(frame);
        if (input.scenario === "handler-error") {
          send(notify("Hot-reloading: /home/local/profile-settings.json"));
          send(notify("Hot-reloaded: /home/local/profile-settings.json"));
          send({ type: "extension_error", sessionId: route, extensionPath: "command:prompts", event: "command",
            error: "stale extension generation after reload in /home/local/private/adapter.mjs" });
          reply(data);
          break;
        }
        if (input.scenario === "not-handled") reply({ ...data, disposition: "started" });
        else if (input.scenario === "duplicate-prompt") reply({ ...data, duplicate: true });
        else if (input.scenario === "wrong-message-id") reply({ ...data, clientMessageId: "irrelevant" });
        else reply(data);
        break;
      }
      if (text === text.trimStart() && COMMAND_TOKEN.test(first)) {
        const canonical = canonicalFor(first);
        if (!canonical) {
          refuse(`unknown command: ${first}`);
          break;
        }
        const rest = text.trim().slice(first.length).trim();
        if (canonical === "/hang-start") {
          hanging.set(route, true);
          send({ type: "agent_start", sessionId: route });
          reply({ disposition: "started", turnId, ...echoId });
          break;
        }
        runs += 1;
        const composed = rest ? `${canonical} ${rest}` : canonical;
        const user = { role: "user", content: [{ type: "text", text }], timestamp: 8 };
        const message = { role: "assistant", content: [{ type: "text", text: `Ran #${runs}: ${composed}` }], timestamp: 10 };
        session?.messages.push(user, message);
        send({ type: "agent_start", sessionId: route });
        send({ type: "message_end", sessionId: route, message: user });
        send({ type: "message_end", sessionId: route, message });
        send({ type: "agent_settled", sessionId: route });
        reply({ disposition: "handled", turnId, ...echoId });
        break;
      }
      const user = { role: "user", content: [{ type: "text", text }], timestamp: 8 };
      const message = { role: "assistant",
        content: [{ type: "text", text: `Echo: ${text} [keys:${keys.join(",")}]` }], timestamp: 10 };
      session?.messages.push(user, message);
      send({ type: "agent_start", sessionId: route });
      send({ type: "message_end", sessionId: route, message: user });
      send({ type: "message_end", sessionId: route, message });
      send({ type: "agent_settled", sessionId: route });
      reply({ disposition: "started", turnId, ...echoId });
      break;
    }
    default:
      if (request.type === "compact" && process.argv.includes("--mode-history")) {
        if (request.customInstructions) {
          reply({ success: request.customInstructions !== "fail", aborted: request.customInstructions === "abort", summary: "private summary" });
          break;
        }
        send({ type: "compaction_end", sessionId: route, success: true });
        reply({ success: true });
        break;
      }
      send({ id: request.id, type: "response", command: request.type, success: false, error: "unsupported fixture method" });
      break;
  }
}
