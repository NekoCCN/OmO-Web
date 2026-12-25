// Loaded only by the isolated Native test. Observe host state, not the RPC's receipt.
export default function policyFixture(pi) {
  pi.rpc.handle("fixture.extra.policy", () => ({
    active: pi.getActiveTools().sort(),
    registered: pi.getAllTools().map(tool => tool.name).sort(),
    modeCommands: pi.getCommands().filter(command => command.source === "extension" && /^mode(?::\d+)?$/u.test(command.name))
      .map(command => command.name),
  }));
  if (pi.sessionContext?.mode_fixture !== "local") return;
  let last;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 18323, async fetch(req) {
    const { tools, messages } = await req.json();
    const names = tools.map(tool => tool.function.name);
    const shell = messages.find(message => message.role === "tool")?.content;
    const prompt = messages.filter(m => ["system", "developer"].includes(m.role)).map(m =>
      typeof m.content === "string" ? m.content : JSON.stringify(m.content)).join("");
    last = { tools: names, prompt, shell, message: JSON.stringify(messages.findLast(m => m.role === "user")) };
    const run = !shell && names.includes("senpi_shell");
    const delta = run ? { role: "assistant", tool_calls: [{ index: 0, id: "call_shell", type: "function",
      function: { name: "senpi_shell", arguments: JSON.stringify({ command: "printf MODE_WIRE_OK" }) } }] }
      : { role: "assistant", content: "OK" };
    const frame = { id: "chatcmpl-01", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: run ? "tool_calls" : "stop" }] };
    return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
  } });
  pi.rpc.handle("fixture.mode.wire", () => last);
  pi.on("session_shutdown", () => server.stop(true));
}
