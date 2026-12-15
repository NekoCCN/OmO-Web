import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebError } from "../src/protocol.ts";
import { startSendFile } from "../src/send-file.ts";

test("private bridge exposes a bounded authenticated link endpoint without changing file registration", async () => {
  const root = await mkdtemp(join(tmpdir(), "omo-send-link-bridge-"));
  const received: unknown[] = [];
  const bridge = await startSendFile(join(root, "data"), async () => { throw new Error("file binding must not run for links"); }, undefined, {
    secret: "link-secret",
    register: async (input, signal) => {
      expect(signal).toBeInstanceOf(AbortSignal);
      received.push(input);
      if ((input as { url?: string }).url === "limit") throw new WebError(429, "link_limit_reached", "limit");
      return { id: "11111111-1111-4111-8111-111111111111", title: "Fixture" };
    },
  });
  try {
    const linkBridge = bridge.link;
    if (!linkBridge) throw new Error("Missing link bridge");
    expect(bridge.url).not.toBe(linkBridge.url);
    expect(String(bridge.url)).toEndWith("/register");
    expect(String(linkBridge.url)).toEndWith("/link");
    expect(linkBridge.secret).toBe("link-secret");
    expect(linkBridge.secret).not.toBe(bridge.secret);

    const headers = { "Content-Type": "application/json", Authorization: "Bearer link-secret" };
    const send = (payload: string, extra: Record<string, string> = {}, url = linkBridge.url, method = "POST") =>
      fetch(url, { method, headers: { ...headers, ...extra }, body: method === "GET" ? undefined : payload });
    const payload = JSON.stringify({ sessionId: "native", sessionFile: "/fixture", cwd: "/workspace", url: "http://127.0.0.1:5173/app" });
    expect((await send(payload, { Origin: "http://127.0.0.1" })).status).toBe(403);
    expect((await send(payload, { "Sec-Fetch-Site": "same-origin" })).status).toBe(403);
    expect((await send(payload, { Authorization: "Bearer wrong" })).status).toBe(403);
    expect((await send(payload, { Authorization: `Bearer ${bridge.secret}` })).status).toBe(403);
    expect((await send(payload, { "Content-Type": "text/plain" })).status).toBe(403);
    expect((await send("", {}, linkBridge.url, "GET")).status).toBe(403);
    expect((await send(payload, {}, bridge.url)).status).toBe(403);
    expect((await send("x".repeat(16 * 1024 + 1))).status).toBe(403);

    const accepted = await send(payload);
    expect(accepted.status).toBe(200);
    expect(accepted.headers.get("cache-control")).toBe("no-store");
    expect(await accepted.json()).toEqual({ id: "11111111-1111-4111-8111-111111111111", title: "Fixture" });
    expect(received).toEqual([JSON.parse(payload)]);

    const limited = await send(JSON.stringify({ url: "limit" }));
    expect(limited.status).toBe(429);
    const limitedText = await limited.text();
    expect(JSON.parse(limitedText)).toMatchObject({ code: "link_limit_reached" });
    expect(limitedText).not.toContain("http://");
  } finally {
    await bridge.stop();
    await rm(root, { recursive: true, force: true });
  }
});
