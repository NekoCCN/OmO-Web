import { afterEach, expect, test } from "bun:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const extensionFile = fileURLToPath(new URL("../native/web-send-file.mjs", import.meta.url));
const keys = ["OMO_WEB_SEND_FILE_BRIDGE", "OMO_WEB_SEND_FILE_SECRET", "OMO_WEB_LINK_BRIDGE", "OMO_WEB_LINK_SECRET"] as const;
const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const key of keys) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
});

function clearEnv() {
  for (const key of keys) delete process.env[key];
}

async function toolsFromEnv() {
  const module = await import(`${pathToFileURL(extensionFile).href}?case=${crypto.randomUUID()}`);
  const tools = new Map<string, { name: string; execute: (...args: unknown[]) => Promise<unknown> }>();
  module.default({ registerTool: (tool: { name: string; execute: (...args: unknown[]) => Promise<unknown> }) => tools.set(tool.name, tool) });
  return tools;
}

const context = {
  cwd: "/workspace",
  sessionManager: { getSessionId: () => "durable-session", getSessionFile: () => "/profiles/session.jsonl" },
};

test("native extension registers send_link only with link env and preserves legacy send_file", async () => {
  clearEnv();
  expect([...(await toolsFromEnv()).keys()]).toEqual(["send_file"]);

  process.env.OMO_WEB_SEND_FILE_BRIDGE = "http://127.0.0.1:1/register";
  process.env.OMO_WEB_SEND_FILE_SECRET = "file-secret";
  expect([...(await toolsFromEnv()).keys()]).toEqual(["send_file"]);

  process.env.OMO_WEB_LINK_BRIDGE = "http://127.0.0.1:1/link";
  process.env.OMO_WEB_LINK_SECRET = "link-secret";
  expect([...(await toolsFromEnv()).keys()].sort()).toEqual(["send_file", "send_link"]);

  clearEnv();
  process.env.OMO_WEB_LINK_BRIDGE = "http://127.0.0.1:1/link";
  process.env.OMO_WEB_LINK_SECRET = "link-secret";
  expect([...(await toolsFromEnv()).keys()]).toEqual(["send_link"]);
});

test("send_link posts the session-bound request and returns only id and title", async () => {
  let mode: "ok" | "limit" | "refuse" = "ok";
  let captured: { headers: Headers; body: Record<string, unknown> } | undefined;
  const bridge = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      captured = { headers: request.headers, body: await request.json() };
      if (mode === "limit") return Response.json({ code: "link_limit_reached" }, { status: 429 });
      if (mode === "refuse") return Response.json({ error: "refused" }, { status: 403 });
      return Response.json({ id: "11111111-1111-4111-8111-111111111111", title: "My App", origin: "http://127.0.0.1:5173", secret: "hidden" });
    },
  });
  cleanups.push(() => bridge.stop(true));
  clearEnv();
  process.env.OMO_WEB_LINK_BRIDGE = new URL("/link", bridge.url).href;
  process.env.OMO_WEB_LINK_SECRET = "link-secret";
  const tools = await toolsFromEnv();
  const sendLink = tools.get("send_link");
  if (!sendLink) throw new Error("send_link was not registered");
  const output = await sendLink.execute("call", { url: "http://127.0.0.1:5173/app", title: "My App" }, new AbortController().signal, {}, context) as {
    content: { type: string; text: string }[]; details: Record<string, unknown>;
  };
  expect(JSON.parse(output.content[0].text)).toEqual({ id: "11111111-1111-4111-8111-111111111111", title: "My App" });
  expect(output.content[0].text).not.toContain("http://");
  expect(output.content[0].text).not.toContain("secret");
  expect(output.details).toEqual({});
  expect(captured?.headers.get("authorization")).toBe("Bearer link-secret");
  expect(captured?.headers.get("content-type")).toBe("application/json");
  expect(captured?.body).toEqual({ sessionId: "durable-session", sessionFile: "/profiles/session.jsonl", cwd: "/workspace",
    url: "http://127.0.0.1:5173/app", title: "My App" });

  await sendLink.execute("call", { url: "http://127.0.0.1:5173/no-title" }, new AbortController().signal, {}, context);
  expect(captured?.body).toEqual({ sessionId: "durable-session", sessionFile: "/profiles/session.jsonl", cwd: "/workspace",
    url: "http://127.0.0.1:5173/no-title" });
  mode = "limit";
  await expect(sendLink.execute("call", { url: "http://127.0.0.1:5173/app" }, new AbortController().signal, {}, context))
    .rejects.toThrow("limit for active links");
  mode = "refuse";
  await expect(sendLink.execute("call", { url: "http://127.0.0.1:5173/app" }, new AbortController().signal, {}, context))
    .rejects.toThrow("could not be shared");
});
