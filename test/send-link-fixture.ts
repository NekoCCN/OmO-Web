import { createInterface } from "node:readline";

const sessions = new Map<string, { durable: string; cwd: string; sessionFile: string; messages: unknown[] }>();
let sequence = 0;
let calls = 0;
const lines = createInterface({ input: process.stdin });
const send = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);
const model = { id: "fixture", provider: "local", name: "Fixture model", input: ["text"] };

async function register(session: { durable: string; cwd: string; sessionFile: string }, payload: Record<string, unknown>) {
  const bridge = process.env.OMO_WEB_LINK_BRIDGE;
  const secret = process.env.OMO_WEB_LINK_SECRET;
  if (!bridge || !secret) return { ok: false, status: 0, body: { error: "bridge unavailable" } };
  const response = await fetch(bridge, {
    method: "POST", redirect: "error",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}` },
    body: JSON.stringify({ sessionId: session.durable, sessionFile: session.sessionFile, cwd: session.cwd, ...payload }),
  });
  const text = await response.text();
  let body: unknown = text;
  try { body = JSON.parse(text); } catch {}
  return { ok: response.ok, status: response.status, body };
}

for await (const line of lines) {
  const request = JSON.parse(line);
  const route = String(request.sessionId);
  const session = sessions.get(route);
  let data: unknown;
  switch (request.type) {
    case "get_protocol_info":
      data = { protocolVersion: 1, mode: "multi", serverVersion: "fixture", capabilities: ["multi_session"] };
      break;
    case "set_client_info":
      break;
    case "open_session": {
      const sessionId = `rpc-${++sequence}`;
      const durable = `durable-${sequence}`;
      sessions.set(sessionId, { durable, cwd: request.cwd, sessionFile: request.sessionPath, messages: [] });
      data = { sessionId, permissionPreset: "ask",
        state: { sessionId: durable, cwd: request.cwd, sessionFile: request.sessionPath, archived: false } };
      break;
    }
    case "close_session":
      sessions.delete(route);
      break;
    case "set_session_name":
      break;
    case "get_state":
      data = { model, sessionId: session?.durable, cwd: session?.cwd, sessionFile: session?.sessionFile,
        sessionName: undefined, isStreaming: false, isCompacting: false, isBashRunning: false, runPaused: false,
        thinkingLevel: "off", permissionPreset: "ask", pendingDialogs: [], pendingQuestions: [], pendingMessageCount: 0 };
      break;
    case "get_available_models":
      data = { models: [model] };
      break;
    case "get_available_thinking_levels":
      data = { levels: ["off"] };
      break;
    case "get_commands":
      data = { commands: [] };
      break;
    case "get_session_stats":
      data = { totalMessages: session?.messages.length ?? 0, cost: 0 };
      break;
    case "get_pending_inputs":
      data = { inputs: [], outcomes: [] };
      break;
    case "get_tree":
      data = { tree: [], leafId: null };
      break;
    case "set_session_archived":
    case "set_session_settled":
      break;
    case "get_messages":
      data = { messages: session?.messages ?? [] };
      break;
    case "prompt":
    case "steer":
    case "follow_up": {
      if (!session) {
        send({ id: request.id, type: "response", command: request.type, success: false, error: "missing session" });
        continue;
      }
      const prefix = "LINK_REGISTER ";
      let result: { ok: boolean; status: number; body: unknown };
      if (typeof request.message === "string" && request.message.startsWith(prefix)) {
        let payload: Record<string, unknown>;
        try { payload = JSON.parse(request.message.slice(prefix.length)); }
        catch { payload = { url: "" }; }
        result = await register(session, payload);
      } else {
        result = { ok: true, status: 200, body: { echo: request.message } };
      }
      const toolCallId = `call-${++calls}`;
      session.messages.push({ role: "user", timestamp: Date.now(), content: [{ type: "text", text: request.message }] });
      session.messages.push({ role: "toolResult", toolName: "send_link", toolCallId, isError: !result.ok,
        timestamp: Date.now(), content: [{ type: "text", text: JSON.stringify(result.body) }] });
      data = { disposition: "started", turnId: `turn-${calls}` };
      send({ id: request.id, type: "response", command: request.type, success: true, data });
      send({ type: "agent_settled", sessionId: route });
      continue;
    }
    default:
      send({ id: request.id, type: "response", command: request.type, success: false, error: "unsupported fixture method" });
      continue;
  }
  send({ id: request.id, type: "response", command: request.type, success: true, data });
}
