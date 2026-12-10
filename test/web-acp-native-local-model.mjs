import { appendFileSync } from "node:fs";
import { createServer } from "node:http";

// Used only inside the real Native test's isolated network namespace.
export default function localFixture(pi) {
  if (pi.sessionKind !== "interactive" || !process.env.OMO_WEB_DAG_TEST_LOG) return;
  let server;
  pi.on("session_start", async () => {
    server = createServer(async (request, response) => {
      if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
        response.writeHead(404).end();
        return;
      }
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const prompt = JSON.stringify(body.messages.filter(message => message.role === "user"));
      appendFileSync(process.env.OMO_WEB_DAG_TEST_LOG, JSON.stringify({ model: body.model, prompt, source: "native" }) + "\n");
      response.writeHead(200, { "content-type": "text/event-stream" });
      const frame = (delta, finish_reason) => ({ id: "fixture", object: "chat.completion.chunk", created: 1, model: body.model,
        choices: [{ index: 0, delta, finish_reason }] });
      response.write(`data: ${JSON.stringify(frame({ role: "assistant", content: "Local model complete" }, null))}\n\n`);
      response.end(`data: ${JSON.stringify(frame({}, "stop"))}\n\ndata: [DONE]\n\n`);
    });
    await new Promise((resolve, reject) => server.once("error", reject).listen(25740, "127.0.0.1", resolve));
  });
  pi.on("session_shutdown", () => {
    server?.close();
    server?.closeAllConnections();
  });
}
