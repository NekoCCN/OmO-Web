// Network and journals are isolated by web-context-native-live.mjs.
import { createServer } from "node:http";

export default function contextFixture(pi) {
  if (pi.sessionKind !== "interactive") return;
  let server, pending, arrived, notify, session;
  let events = [];
  let summaryRoles;
  const nextArrival = () => new Promise(resolve => { notify = resolve; });
  let arrival = nextArrival();
  const getEvents = () => [...events];
  pi.on("context", event => {
    events.push(`${event.type}:${event.source}`);
    if (event.source === "agent") {
      summaryRoles = ["保留 branch", "压缩 compact"].map(summary => event.messages.find(message =>
        Array.isArray(message.content) && message.content.some(block => block.type === "text" && block.text.includes(summary)))?.role);
    }
  }, { mutatesMessages: false });
  pi.on("context_with_system", event => { events.push(event.type); }, { mutatesMessages: false });
  pi.on("before_provider_request", event => { events.push(event.type); });
  pi.on("after_provider_response", event => { events.push(event.type); });
  pi.on("session_start", async (_event, ctx) => {
    session = ctx;
    if (pi.sessionContext?.context_fixture !== "local") return;
    server = createServer(async (request, response) => {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const text = JSON.stringify(body.messages);
      const wantsTool = !body.messages.some(message => message.role === "tool");
      const expectedText = ["系统 fixture", "保留 branch", "压缩 compact", "当前 active"];
      const tools = body.tools?.some(tool => tool.function?.name === "context_fixture_tool") === true;
      const hasExpected = expectedText.every(value => text.includes(value));
      const excludesOffBranch = !text.includes("OFF_BRANCH_CONTEXT") && !text.includes("BEFORE_COMPACTION_CONTEXT");
      const matchesToolResult = wantsTool || text.includes("结果 fixture");
      arrived = { wantsTool, tools, hasExpected, excludesOffBranch, matchesToolResult, events: getEvents(), summaryRoles };
      events = [];
      pending = () => {
        const delta = wantsTool ? { role: "assistant", content: "调用 fixture", tool_calls: [{ index: 0, id: "fixture_call",
          type: "function", function: { name: "context_fixture_tool", arguments: "{}" } }] }
          : { role: "assistant", content: "Fixture finished" };
        const frame = (update, finish_reason) => ({ id: "context_fixture", object: "chat.completion.chunk", created: 1,
          model: "local/fixture", choices: [{ index: 0, delta: update, finish_reason }] });
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(`data: ${JSON.stringify(frame(delta, null))}\n\ndata: ${JSON.stringify(frame({}, wantsTool ? "tool_calls" : "stop"))}\n\ndata: [DONE]\n\n`);
      };
      notify(arrived);
    });
    await new Promise((resolve, reject) => server.once("error", reject).listen(25817, "127.0.0.1", resolve));
  });
  pi.on("session_shutdown", () => { server?.close(); server?.closeAllConnections(); });
  pi.registerTool({ name: "context_fixture_tool", label: "Fixture tool", description: "Synthetic context fixture",
    parameters: { type: "object", properties: {} },
    async execute() { return { content: [{ type: "text", text: "结果 fixture" }] }; } });
  pi.rpc.handle("fixture.context.arrival", () => arrived ?? arrival);
  pi.rpc.handle("fixture.context.release", () => {
    const send = pending;
    arrived = undefined;
    pending = undefined;
    arrival = nextArrival();
    send?.();
    return { released: !!send };
  });
  pi.rpc.handle("fixture.context.project", async () => {
    const projected = await session.prepareProviderRequest([{ role: "user", content: "Not an agent-context capture", timestamp: 0 }]);
    return { events: getEvents(), hasMessage: projected.messages.some(message => message.role === "user") };
  });
}
