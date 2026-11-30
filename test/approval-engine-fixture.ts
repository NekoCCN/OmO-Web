import { createInterface } from "node:readline";

/**
 * Native-questions fixture: mirrors installed Native, which opens sessions
 * with no Web-sent permissionPreset and omits approval receipts. The Web
 * must open sessions without sending permissionPreset or calling
 * set_permission_preset, and must still surface Native structured questions
 * while filtering secret/private ones (protocol.state -> dialog).
 */
let sequence = 0;
const lines = createInterface({ input: process.stdin });
const send = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);
const ok = (id: unknown, data: unknown, command: string) =>
  send({ id, type: "response", command, success: true, data });
const refused = (id: unknown, command: string, errorCode: string, error: string) =>
  send({ id, type: "response", command, success: false, error, errorCode });

const structured = {
  id: "q-structured", method: "question", title: "结构化问题", message: "请选择一项",
  questions: [{ id: "qq1", header: "选项", question: "选一个", options: [{ label: "A" }, { label: "B" }] }],
};
const secret = {
  id: "q-secret", method: "question", title: "私密问题", secret: true,
  questions: [{ id: "qq9", header: "私密", options: [{ label: "S" }] }],
};

for await (const line of lines) {
  const request = JSON.parse(line);
  const route = String(request.sessionId ?? "");
  switch (request.type) {
    case "get_protocol_info":
      ok(request.id, { protocolVersion: 1, mode: "multi", serverVersion: "native-questions-fixture",
        capabilities: ["multi_session", "session_model_scope"] }, request.type);
      break;
    case "set_client_info":
      ok(request.id, {}, request.type);
      break;
    case "open_session": {
      if (Object.hasOwn(request, "permissionPreset")) {
        refused(request.id, request.type, "invalid_launch_profile", "fixture forbids Web permissionPreset on open");
        break;
      }
      const sessionId = `rpc-${++sequence}`;
      ok(request.id, { sessionId }, request.type);
      break;
    }
    case "set_permission_preset":
      refused(request.id, request.type, "unsupported", "fixture forbids Web set_permission_preset");
      break;
    case "get_state":
      ok(request.id, { sessionId: route, isStreaming: false,
        pendingQuestions: [structured, secret], pendingDialogs: [] }, request.type);
      break;
    case "extension_ui_response":
    case "set_session_name":
    case "set_session_archived":
    case "set_session_settled":
      ok(request.id, {}, request.type);
      break;
    case "get_messages":
      ok(request.id, { messages: [] }, request.type);
      break;
    case "get_available_models":
      ok(request.id, { models: [] }, request.type);
      break;
    case "get_available_thinking_levels":
      ok(request.id, { levels: ["off"] }, request.type);
      break;
    case "get_commands":
      ok(request.id, { commands: [] }, request.type);
      break;
    case "get_session_stats":
      ok(request.id, { totalMessages: 0, cost: 0 }, request.type);
      break;
    case "get_pending_inputs":
      ok(request.id, { inputs: [], outcomes: [] }, request.type);
      break;
    case "get_tree":
      ok(request.id, { tree: [], leafId: null }, request.type);
      break;
    case "close_session":
      ok(request.id, {}, request.type);
      break;
    default:
      refused(request.id, request.type, "unsupported", "unsupported fixture method");
      break;
  }
}
