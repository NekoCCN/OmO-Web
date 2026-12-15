import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sessionKey } from "../src/protocol.ts";
import { LinkService, linkRegistrationSchema } from "../src/send-link.ts";
import { startApp } from "../src/server.ts";

const fixture = fileURLToPath(new URL("./send-link-fixture.ts", import.meta.url));
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type WsRecord = {
  cookie: string | null;
  origin: string | null;
  protocols: string | null;
  dropped: boolean;
  messages: (string | Uint8Array)[];
  close?: { code: number; reason: string };
};
type SseRecord = {
  path: string;
  cookie: string | null;
  lastEventId: string | null;
  accept: string | null;
  cacheControl: string | null;
  acceptEncoding: string | null;
  dropped: boolean;
  canceled: boolean;
  aborted: boolean;
  send?: (text: string) => void;
};
type SiteState = { ws: WsRecord[]; sse: SseRecord[] };

function siteServer() {
  const state: SiteState = { ws: [], sse: [] };
  const encoder = new TextEncoder();
  const sockets = new Map<number, WsRecord>();
  let connections = 0;
  const server = Bun.serve<{ connection: number; record: WsRecord; burst: boolean }>({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, srv) {
      const url = new URL(request.url);
      if (url.pathname === "/ws") {
        const requested = (request.headers.get("sec-websocket-protocol") ?? "").split(",").map(v => v.trim()).filter(Boolean);
        const selected = requested.includes("vite-hmr") ? "vite-hmr" : requested[0] ?? "";
        const dropped = ["authorization", "x-omo-token", "x-forwarded-for", "proxy-authorization"]
          .some(name => request.headers.has(name));
        const record: WsRecord = {
          cookie: request.headers.get("cookie"), origin: request.headers.get("origin"),
          protocols: request.headers.get("sec-websocket-protocol"), dropped, messages: [],
        };
        const headers: Record<string, string> = {};
        if (selected) headers["sec-websocket-protocol"] = selected;
        if (srv.upgrade(request, { headers, data: { connection: ++connections, record, burst: url.searchParams.has("burst") } })) return;
        return new Response("upgrade failed", { status: 400 });
      }
      if (url.pathname === "/app") {
        return new Response("<html><body>app</body></html>", { headers: {
          "content-type": "text/html; charset=utf-8", "set-cookie": "sid=abc; Path=/; HttpOnly",
        } });
      }
      if (url.pathname === "/redirect") {
        return new Response(null, { status: 302, headers: { location: "/events?mode=stream&redirected=1" } });
      }
      if (url.pathname === "/events") {
        const record: SseRecord = {
          path: `${url.pathname}${url.search}`, cookie: request.headers.get("cookie"),
          lastEventId: request.headers.get("last-event-id"), accept: request.headers.get("accept"),
          cacheControl: request.headers.get("cache-control"), acceptEncoding: request.headers.get("accept-encoding"),
          dropped: ["authorization", "x-omo-token", "x-forwarded-for"].some(name => request.headers.has(name)),
          canceled: false, aborted: false,
        };
        state.sse.push(record);
        const mode = url.searchParams.get("mode") ?? "stream";
        if (mode === "json") return Response.json({ ok: true });
        if (mode === "204") return new Response(null, { status: 204 });
        const headers = new Headers({ "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" });
        if (url.searchParams.has("set-cookie")) headers.append("set-cookie", "sse=two; Path=/; HttpOnly");
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            record.send = text => { try { controller.enqueue(encoder.encode(text)); } catch {} };
            if (mode === "stream") {
              controller.enqueue(encoder.encode("retry: 25\nid: 10\nevent: update\ndata: hel"));
              setTimeout(() => { try { controller.enqueue(encoder.encode("lo\n\n")); } catch {} }, 15);
              setTimeout(() => { try { controller.enqueue(encoder.encode(": comment\nid: 11\ndata: second\n\n")); } catch {} }, 30);
              if (url.searchParams.has("end")) setTimeout(() => { try { controller.close(); } catch {} }, 45);
            } else if (mode === "echo") {
              record.send(`data: resumed-${request.headers.get("last-event-id") ?? "none"}\n\n`);
              controller.close();
            } else if (mode === "burst") {
              for (let i = 0; i < 700; i++) controller.enqueue(encoder.encode(`data: ${"x".repeat(2000)}\n\n`));
            } else if (mode === "big") {
              controller.enqueue(encoder.encode(`data: ${"y".repeat(300 * 1024)}\n\n`));
            } else if (mode === "hold") {
              controller.enqueue(encoder.encode(": hold\n\n"));
            }
          },
          cancel() { record.canceled = true; },
        });
        request.signal.addEventListener("abort", () => {
          record.aborted = true;
          try { record.send?.(""); } catch {}
        });
        return new Response(stream, { headers });
      }
      return new Response("not found", { status: 404 });
    },
    websocket: {
      open(ws) {
        const data = ws.data;
        sockets.set(data.connection, data.record);
        state.ws.push(data.record);
        if (data.burst) for (let i = 0; i < 700; i++) ws.send("x".repeat(2000));
      },
      message(ws, message) {
        const record = sockets.get(ws.data.connection);
        if (typeof message === "string") {
          record?.messages.push(message);
          if (message === "ping") ws.send("pong");
          else if (message === "bye") ws.close(4001, "done");
          else if (message === "big") ws.send("y".repeat(300 * 1024));
          else ws.send(`echo:${message}`);
        } else {
          const bytes = new Uint8Array(message);
          record?.messages.push(bytes);
          ws.send(bytes);
        }
      },
      close(ws, code, reason) {
        const record = sockets.get(ws.data.connection);
        if (record) record.close = { code, reason };
      },
    },
  });
  cleanups.push(() => server.stop(true));
  const site = { server, origin: `http://127.0.0.1:${server.port}`, state };
  return Object.assign(site, { stop: () => server.stop(true) });
}

async function tempRoot(prefix: string) {
  const root = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  return root;
}

const authHeader = (password: string) => `Basic ${Buffer.from(`omo:${password}`).toString("base64")}`;

async function login(app: Awaited<ReturnType<typeof startApp>>, password: string) {
  const response = await fetch(new URL("/auth/login", app.url), {
    method: "POST", redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ password }).toString(),
  });
  expect(response.status).toBe(303);
  const cookie = response.headers.get("set-cookie");
  if (!cookie) throw new Error("Missing login cookie");
  return cookie.split(";")[0]!;
}

async function tokenFor(app: Awaited<ReturnType<typeof startApp>>, authorization: string) {
  const response = await fetch(new URL("/api/bootstrap", app.url), { headers: { Authorization: authorization } });
  expect(response.status).toBe(200);
  return (await response.json()).token as string;
}

async function setupApp(prefix: string, origins: string) {
  const root = await tempRoot(prefix);
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  const password = `${prefix}password-123`;
  const passwordFile = join(root, "password");
  await writeFile(passwordFile, `${password}\n`, { mode: 0o600 });
  const app = await startApp({
    dataDir: join(root, "data"), workspaces: [workspace], port: 0,
    engineCommand: [process.execPath, fixture],
    webEnv: { OMO_WEB_PASSWORD_FILE: passwordFile, OMO_WEB_LINK_ORIGINS: origins },
  });
  cleanups.push(() => app.stop());
  const basic = authHeader(password);
  const token = await tokenFor(app, basic);
  const create = await fetch(new URL("/api/sessions", app.url), {
    method: "POST", headers: { Authorization: basic, Origin: app.url.origin, "X-OmO-Token": token, "Content-Type": "application/json" },
    body: JSON.stringify({ cwd: workspace, name: "Stream fixture" }),
  });
  expect(create.status, await create.clone().text()).toBe(201);
  const sessionId = (await create.json()).session.id as string;
  const cookie = await login(app, password);
  const secondCookie = await login(app, password);
  return { app, root, workspace, password, passwordFile, basic, token, sessionId, cookie, secondCookie };
}

type Ctx = Awaited<ReturnType<typeof setupApp>> & { origin: string };

async function registerLink(ctx: Ctx, payload: Record<string, unknown>) {
  const prompt = await fetch(new URL(`/api/sessions/${ctx.sessionId}/actions`, ctx.app.url), {
    method: "POST", headers: { Authorization: ctx.basic, Origin: ctx.app.url.origin, "X-OmO-Token": ctx.token, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "prompt", message: `LINK_REGISTER ${JSON.stringify(payload)}` }),
  });
  expect(prompt.status, await prompt.clone().text()).toBe(200);
  const snapshot = await (await fetch(new URL(`/api/sessions/${ctx.sessionId}`, ctx.app.url), {
    headers: { Authorization: ctx.basic },
  })).json();
  const result = snapshot.messages.filter((message: { role: string; toolName?: string }) =>
    message.role === "toolResult" && message.toolName === "send_link").at(-1);
  const body = JSON.parse(result.content[0].text);
  if (result.isError === true) throw new Error(`register failed: ${JSON.stringify(body)}`);
  const lease = `/api/sessions/${ctx.sessionId}/links/${body.id}`;
  return { id: body.id as string, lease };
}

function apiHeaders(ctx: Ctx, cookie: string | undefined, token = ctx.token) {
  const headers: Record<string, string> = { "Content-Type": "application/json", "X-OmO-Token": token, Origin: ctx.origin };
  if (cookie) headers.Cookie = cookie;
  return headers;
}

async function callStream(ctx: Ctx, lease: string, cookie: string | undefined, body: unknown, signal?: AbortSignal) {
  return await fetch(new URL(`${lease}/stream`, ctx.app.url), {
    method: "POST", headers: apiHeaders(ctx, cookie), body: JSON.stringify(body), signal,
  });
}

async function streamOk(ctx: Ctx, lease: string, cookie: string | undefined, body: unknown) {
  const response = await callStream(ctx, lease, cookie, body);
  const text = await response.text();
  if (!response.ok) throw new Error(`stream ${JSON.stringify(body)}: ${response.status} ${text}`);
  return JSON.parse(text);
}

async function pollOnce(ctx: Ctx, lease: string, cookie: string | undefined, id: string, timeoutMs = 1500) {
  const response = await callStream(ctx, lease, cookie, { action: "poll", id, timeoutMs });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) as { events?: Record<string, unknown>[]; code?: string } : {} };
}

async function collect(ctx: Ctx, lease: string, cookie: string | undefined, id: string,
  done: (events: Record<string, unknown>[]) => boolean, timeoutMs = 1500) {
  const events: Record<string, unknown>[] = [];
  for (let attempt = 0; attempt < 8; attempt++) {
    const result = await pollOnce(ctx, lease, cookie, id, timeoutMs);
    if (result.status !== 200) return { status: result.status, events, body: result.body };
    events.push(...(result.body.events ?? []));
    if (done(events)) return { status: 200, events };
  }
  throw new Error(`Events not reached: ${JSON.stringify(events)}`);
}

async function waitFor(check: () => boolean, label: string, timeoutMs = 2000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (check()) return;
    await Bun.sleep(10);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

test("WebSocket streams proxy real upstream text/binary/subprotocol/cookies with lease-origin checks and cleanup", async () => {
  const site = siteServer();
  const base = await setupApp("omo-stream-ws-", site.origin);
  const ctx: Ctx = { ...base, origin: base.app.url.origin };
  const { lease } = await registerLink(ctx, { url: `${site.origin}/app`, title: "WS app" });
  const httpGet = await fetch(new URL(`${lease}/request`, ctx.app.url), {
    method: "POST", headers: apiHeaders(ctx, ctx.cookie), body: JSON.stringify({ method: "GET", path: "/app" }),
  });
  expect(httpGet.status).toBe(200);
  expect((await httpGet.json()).status).toBe(200);

  const unauthenticated = await fetch(new URL(`${lease}/stream`, ctx.app.url), {
    method: "POST", headers: { "Content-Type": "application/json", Origin: ctx.origin }, body: JSON.stringify({ action: "poll", id: crypto.randomUUID() }),
  });
  expect(unauthenticated.status).toBe(401);
  const noToken = await fetch(new URL(`${lease}/stream`, ctx.app.url), {
    method: "POST", headers: { Cookie: ctx.cookie, "Content-Type": "application/json", Origin: ctx.origin }, body: JSON.stringify({ action: "poll", id: crypto.randomUUID() }),
  });
  expect(noToken.status).toBe(403);

  const opened = await streamOk(ctx, lease, ctx.cookie, {
    action: "open", kind: "ws", path: "/ws?x=1", protocols: ["vite-hmr"],
  });
  expect(typeof opened.id).toBe("string");
  const streamId = opened.id as string;
  const openEvents = await collect(ctx, lease, ctx.cookie, streamId, events => events.some(e => e.type === "open"));
  expect(openEvents.events.find(e => e.type === "open")).toEqual({ type: "open", protocol: "vite-hmr" });
  const upstream = site.state.ws.at(-1)!;
  expect(upstream.cookie).toBe("sid=abc");
  expect(upstream.origin).toBe(site.origin);
  expect(upstream.protocols).toContain("vite-hmr");
  expect(upstream.dropped).toBe(false);

  await streamOk(ctx, lease, ctx.cookie, { action: "send", id: streamId, data: "ping", binary: false });
  const pong = await collect(ctx, lease, ctx.cookie, streamId, events => events.some(e => e.type === "message"));
  expect(pong.events.find(e => e.type === "message")).toEqual({ type: "message", data: "pong" });

  const binary = Buffer.from([1, 2, 3]).toString("base64");
  await streamOk(ctx, lease, ctx.cookie, { action: "send", id: streamId, data: binary, binary: true });
  const echoed = await collect(ctx, lease, ctx.cookie, streamId, events => events.some(e => e.type === "message"));
  expect(echoed.events.find(e => e.type === "message")).toEqual({ type: "message", data: binary, binary: true });

  await streamOk(ctx, lease, ctx.cookie, { action: "send", id: streamId, data: "bye", binary: false });
  const closed = await collect(ctx, lease, ctx.cookie, streamId, events => events.some(e => e.type === "close"));
  expect(closed.events.find(e => e.type === "close")).toMatchObject({ type: "close", code: 4001, reason: "done", wasClean: true });
  await waitFor(() => site.state.ws.at(-1)?.close?.code === 4001, "upstream close 4001");
  const afterClose = await pollOnce(ctx, lease, ctx.cookie, streamId, 100);
  expect(afterClose.status).toBe(404);
  expect(afterClose.body.code).toBe("link_stream_not_found");

  const activity = await (await fetch(new URL(`${lease}/activity`, ctx.app.url), { headers: { Cookie: ctx.cookie } })).json();
  expect(activity.inFlight).toBe(0);
  expect(activity.failures).toBe(0);

  const graceful = await streamOk(ctx, lease, ctx.cookie, { action: "open", kind: "ws", path: "/ws" });
  await collect(ctx, lease, ctx.cookie, graceful.id, events => events.some(e => e.type === "open"));
  await streamOk(ctx, lease, ctx.cookie, { action: "close", id: graceful.id, code: 3001, reason: "client" });
  const gracefulClose = await collect(ctx, lease, ctx.cookie, graceful.id, events => events.some(e => e.type === "close"), 500);
  expect(gracefulClose.events.find(e => e.type === "close")).toEqual({ type: "close", code: 3001, reason: "client", wasClean: true });
  await waitFor(() => site.state.ws.at(-1)?.close?.code === 3001, "upstream close 3001");

  const isolated = await streamOk(ctx, lease, ctx.cookie, { action: "open", kind: "ws", path: "/ws" });
  await collect(ctx, lease, ctx.cookie, isolated.id, events => events.some(e => e.type === "open"));
  const wrongLogin = await pollOnce(ctx, lease, ctx.secondCookie, isolated.id, 200);
  expect(wrongLogin.status).toBe(404);
  expect(wrongLogin.body.code).toBe("link_stream_not_found");
  const wrongSend = await callStream(ctx, lease, ctx.secondCookie, { action: "send", id: isolated.id, data: "x", binary: false });
  expect(wrongSend.status).toBe(404);
  await streamOk(ctx, lease, ctx.cookie, { action: "close", id: isolated.id });

  for (const invalid of [
    { action: "open", kind: "ws", path: "http://127.0.0.1:1/ws" },
    { action: "open", kind: "ws", path: "//127.0.0.1:1/ws" },
    { action: "open", kind: "sse", path: "/events", protocols: ["vite-hmr"] },
    { action: "open", kind: "ws", path: "/ws", protocols: ["vite-hmr", "vite-hmr"] },
  ]) {
    const response = await callStream(ctx, lease, ctx.cookie, invalid);
    expect(response.status).toBe(400);
  }
  const wrongKind = await streamOk(ctx, lease, ctx.cookie, { action: "open", kind: "sse", path: "/events?mode=hold" });
  await collect(ctx, lease, ctx.cookie, wrongKind.id, events => events.some(e => e.type === "open"));
  const sendSse = await callStream(ctx, lease, ctx.cookie, { action: "send", id: wrongKind.id, data: "x", binary: false });
  expect(sendSse.status).toBe(400);
  await streamOk(ctx, lease, ctx.cookie, { action: "close", id: wrongKind.id });
  const tooLarge = await streamOk(ctx, lease, ctx.cookie, { action: "open", kind: "ws", path: "/ws" });
  await collect(ctx, lease, ctx.cookie, tooLarge.id, events => events.some(e => e.type === "open"));
  const oversized = await callStream(ctx, lease, ctx.cookie, { action: "send", id: tooLarge.id, data: "x".repeat(300 * 1024), binary: false });
  expect(oversized.status).toBe(400);
  const badBase64 = await callStream(ctx, lease, ctx.cookie, { action: "send", id: tooLarge.id, data: "%%%", binary: true });
  expect(badBase64.status).toBe(400);
  const extraByte = Buffer.alloc(256 * 1024 + 1).toString("base64");
  expect((await callStream(ctx, lease, ctx.cookie, { action: "send", id: tooLarge.id, data: extraByte, binary: true })).status).toBe(400);
  await streamOk(ctx, lease, ctx.cookie, { action: "close", id: tooLarge.id });
}, 10000);

test("EventSource streams parse real SSE, persist cookies, forward Last-Event-ID/retry, redirects and bounds", async () => {
  const site = siteServer();
  const base = await setupApp("omo-stream-sse-", site.origin);
  const ctx: Ctx = { ...base, origin: base.app.url.origin };
  const { lease } = await registerLink(ctx, { url: `${site.origin}/app`, title: "SSE app" });
  const page = await fetch(new URL(`${lease}/request`, ctx.app.url), {
    method: "POST", headers: apiHeaders(ctx, ctx.cookie), body: JSON.stringify({ method: "GET", path: "/app" }),
  });
  expect(page.status).toBe(200);

  const opened = await streamOk(ctx, lease, ctx.cookie, {
    action: "open", kind: "sse", path: "/events?mode=stream&set-cookie=1&end=1",
  });
  const id = opened.id as string;
  const first = await collect(ctx, lease, ctx.cookie, id, events =>
    events.some(e => e.type === "message" && e.data === "second") && events.some(e => e.type === "error"));
  expect(first.events).toContainEqual({ type: "open" });
  expect(first.events).toContainEqual({ type: "message", data: "hello", event: "update", lastEventId: "10" });
  expect(first.events).toContainEqual({ type: "message", data: "second", lastEventId: "11" });
  expect(first.events.at(-1)).toEqual({ type: "error", retry: 25, lastEventId: "11" });
  const upstream = site.state.sse.at(-1)!;
  expect(upstream.cookie).toBe("sid=abc");
  expect(upstream.accept).toBe("text/event-stream");
  expect(upstream.cacheControl).toBe("no-cache");
  expect(upstream.acceptEncoding).toBe("identity");
  expect(upstream.dropped).toBe(false);
  const gone = await pollOnce(ctx, lease, ctx.cookie, id, 100);
  expect(gone.status).toBe(404);

  const resumed = await streamOk(ctx, lease, ctx.cookie, {
    action: "open", kind: "sse", path: "/events?mode=echo", lastEventId: "11",
  });
  const resumedEvents = await collect(ctx, lease, ctx.cookie, resumed.id, events =>
    events.some(e => e.type === "message" && e.data === "resumed-11"));
  expect(resumedEvents.events).toContainEqual({ type: "open" });
  expect(resumedEvents.events).toContainEqual({ type: "message", data: "resumed-11", lastEventId: "11" });
  const resumedUpstream = site.state.sse.at(-1)!;
  expect(resumedUpstream.lastEventId).toBe("11");
  expect(resumedUpstream.cookie).toContain("sid=abc");
  expect(resumedUpstream.cookie).toContain("sse=two");

  const redirected = await streamOk(ctx, lease, ctx.cookie, { action: "open", kind: "sse", path: "/redirect" });
  const redirectedEvents = await collect(ctx, lease, ctx.cookie, redirected.id, events =>
    events.some(e => e.type === "message" && e.data === "hello"));
  expect(redirectedEvents.events).toContainEqual({ type: "open" });
  const redirectedUpstream = site.state.sse.at(-1)!;
  expect(redirectedUpstream.path).toContain("/events?mode=stream&redirected=1");
  expect(redirectedUpstream.cookie).toContain("sid=abc");
  expect(redirectedUpstream.cookie).toContain("sse=two");
  await streamOk(ctx, lease, ctx.cookie, { action: "close", id: redirected.id });
  await waitFor(() => redirectedUpstream.canceled || redirectedUpstream.aborted, "redirect upstream aborted");

  for (const mode of ["json", "204"]) {
    const fatal = await streamOk(ctx, lease, ctx.cookie, { action: "open", kind: "sse", path: `/events?mode=${mode}` });
    const result = await collect(ctx, lease, ctx.cookie, fatal.id, events => events.some(e => e.type === "close"));
    expect(result.events.some(e => e.type === "open")).toBe(false);
    expect(result.events.find(e => e.type === "error")).toMatchObject({
      fatal: true, code: "link_upstream_response", status: mode === "json" ? 200 : 204,
    });
    expect(result.events.at(-1)).toMatchObject({ type: "close", code: 1006, reason: "response", wasClean: false });
    expect((await pollOnce(ctx, lease, ctx.cookie, fatal.id, 100)).status).toBe(404);
  }

  const big = await streamOk(ctx, lease, ctx.cookie, { action: "open", kind: "sse", path: "/events?mode=big" });
  const bigResult = await collect(ctx, lease, ctx.cookie, big.id, events => events.some(e => e.type === "close"));
  expect(bigResult.events.find(e => e.type === "error")).toMatchObject({ fatal: true, code: "link_stream_message_too_large" });
  const bigUpstream = site.state.sse.at(-1)!;
  await waitFor(() => bigUpstream.canceled || bigUpstream.aborted, "big upstream aborted");
}, 10000);

test("closing the link itself disconnects both upstream protocols and rejects future stream traffic", async () => {
  const site = siteServer();
  const base = await setupApp("omo-stream-revoke-", site.origin);
  const ctx: Ctx = { ...base, origin: base.app.url.origin };
  const { lease } = await registerLink(ctx, { url: site.origin });
  for (const [kind, path] of [["ws", "/ws"], ["sse", "/events?mode=hold"]]) {
    const stream = await streamOk(ctx, lease, ctx.cookie, { action: "open", kind, path });
    const opened = await pollOnce(ctx, lease, ctx.cookie, stream.id);
    expect(opened.body.events?.[0]?.type).toBe("open");
  }
  const close = await fetch(new URL(`${lease}/close`, ctx.app.url), {
    method: "POST", headers: apiHeaders(ctx, ctx.cookie), body: "{}",
  });
  expect(close.status).toBe(200);
  await waitFor(() => site.state.ws[0].close !== undefined && (site.state.sse[0].aborted || site.state.sse[0].canceled), "both protocols disconnected");
  const stale = await callStream(ctx, lease, ctx.cookie, { action: "open", kind: "ws", path: "/ws" });
  expect(stale.status).toBe(404);
  expect(site.state.ws).toHaveLength(1);
});

test("stream cleanup covers logout isolation, abortable polls, server stop and queue overflow", async () => {
  const site = siteServer();
  const base = await setupApp("omo-stream-cleanup-", site.origin);
  const ctx: Ctx = { ...base, origin: base.app.url.origin };
  const { lease } = await registerLink(ctx, { url: `${site.origin}/app`, title: "Cleanup app" });
  const page = await fetch(new URL(`${lease}/request`, ctx.app.url), {
    method: "POST", headers: apiHeaders(ctx, ctx.cookie), body: JSON.stringify({ method: "GET", path: "/app" }),
  });
  expect(page.status).toBe(200);

  const a = await streamOk(ctx, lease, ctx.cookie, { action: "open", kind: "ws", path: "/ws" });
  await collect(ctx, lease, ctx.cookie, a.id, events => events.some(e => e.type === "open"));
  const b = await streamOk(ctx, lease, ctx.secondCookie, { action: "open", kind: "ws", path: "/ws" });
  await collect(ctx, lease, ctx.secondCookie, b.id, events => events.some(e => e.type === "open"));
  expect(site.state.ws.at(-2)!.cookie).toBe("sid=abc");
  expect(site.state.ws.at(-1)!.cookie).toBeNull();

  const pendingLogoutPoll = callStream(ctx, lease, ctx.cookie, { action: "poll", id: a.id, timeoutMs: 2000 });
  await Bun.sleep(30);
  const logout = await fetch(new URL("/auth/logout", ctx.app.url), {
    method: "POST", headers: { Cookie: ctx.cookie, "X-OmO-Token": ctx.token, Origin: ctx.origin, "Content-Type": "application/json" }, body: "{}",
  });
  expect(logout.status).toBe(200);
  const loggedOutResponse = await pendingLogoutPoll;
  expect(loggedOutResponse.status).toBe(200);
  const loggedOut = await loggedOutResponse.json() as { events: Record<string, unknown>[] };
  expect(loggedOut.events.find(e => e.type === "error")).toMatchObject({ fatal: true, code: "link_closed" });
  expect(loggedOut.events.at(-1)).toMatchObject({ type: "close", code: 1001, wasClean: false });
  await waitFor(() => site.state.ws.at(-2)!.close !== undefined, "logged out upstream ws closed");
  expect((await pollOnce(ctx, lease, ctx.cookie, a.id, 100)).status).toBe(401);

  await streamOk(ctx, lease, ctx.secondCookie, { action: "send", id: b.id, data: "ping", binary: false });
  const stillOpen = await collect(ctx, lease, ctx.secondCookie, b.id, events => events.some(e => e.type === "message"));
  expect(stillOpen.events.find(e => e.type === "message")).toEqual({ type: "message", data: "pong" });
  await streamOk(ctx, lease, ctx.secondCookie, { action: "close", id: b.id });

  const sse = await streamOk(ctx, lease, ctx.secondCookie, { action: "open", kind: "sse", path: "/events?mode=hold" });
  await collect(ctx, lease, ctx.secondCookie, sse.id, events => events.some(e => e.type === "open"));
  const abort = new AbortController();
  const pendingPoll = fetch(new URL(`${lease}/stream`, ctx.app.url), {
    method: "POST", headers: apiHeaders(ctx, ctx.secondCookie), body: JSON.stringify({ action: "poll", id: sse.id, timeoutMs: 5000 }), signal: abort.signal,
  });
  await Bun.sleep(40);
  abort.abort();
  await expect(pendingPoll).rejects.toBeDefined();
  const holdRecord = site.state.sse.at(-1)!;
  expect(holdRecord.canceled || holdRecord.aborted).toBe(false);
  await streamOk(ctx, lease, ctx.secondCookie, { action: "close", id: sse.id });
  await waitFor(() => holdRecord.canceled || holdRecord.aborted, "sse aborted on close action");

  const overflow = await streamOk(ctx, lease, ctx.secondCookie, { action: "open", kind: "ws", path: "/ws?burst=1" });
  await Bun.sleep(150);
  const overflowEvents = await collect(ctx, lease, ctx.secondCookie, overflow.id, events => events.some(e => e.type === "close"));
  expect(overflowEvents.events.find(e => e.type === "error")).toMatchObject({ fatal: true, code: "link_stream_overflow" });
  expect(overflowEvents.events.at(-1)).toMatchObject({ type: "close", code: 1009, wasClean: false });
  await waitFor(() => site.state.ws.at(-1)!.close !== undefined, "overflow upstream ws closed");

  const stopped = await streamOk(ctx, lease, ctx.secondCookie, { action: "open", kind: "ws", path: "/ws" });
  await collect(ctx, lease, ctx.secondCookie, stopped.id, events => events.some(e => e.type === "open"));
  const started = Date.now();
  await ctx.app.stop();
  expect(Date.now() - started).toBeLessThan(2000);
  await waitFor(() => site.state.ws.at(-1)!.close !== undefined, "server stop closed upstream ws");
}, 10000);

test("LinkService expiry, poll-idle reaping, stop, stream limits and oversized messages are bounded", async () => {
  const site = siteServer();
  const session = sessionKey.parse(crypto.randomUUID());
  const register = (url: string) => linkRegistrationSchema.parse({ sessionId: "native", sessionFile: "/fixture", cwd: "/workspace", url });
  const links = new LinkService([site.origin], { idleMs: 200, absoluteMs: 5000, streamPollWaitMs: 250, streamPollIdleMs: 80 });
  cleanups.push(() => links.stop());
  const { id } = await links.register(register(`${site.origin}/app`), { id: session, verify: async () => {} });
  const loginKey = "login-a";
  const open = (kind: "ws" | "sse", path: string) => links.openStream(session, id, {
    action: "open", kind, path,
  }, { loginKey });

  const expiryStream = open("sse", "/events?mode=hold");
  const firstPoll = await links.pollStream(session, id, { action: "poll", id: expiryStream.id, timeoutMs: 500 }, { loginKey });
  expect(firstPoll.events).toContainEqual({ type: "open" });
  const expiryRecord = site.state.sse.at(-1)!;
  const waiting = links.pollStream(session, id, { action: "poll", id: expiryStream.id, timeoutMs: 2000 }, { loginKey });
  await expect(links.pollStream(session, id, { action: "poll", id: expiryStream.id, timeoutMs: 0 }, { loginKey }))
    .rejects.toMatchObject({ status: 429, code: "link_busy" });
  await Bun.sleep(260);
  const expiryResult = await waiting;
  expect(expiryResult.events.find(e => e.type === "error")).toMatchObject({ fatal: true, code: "link_closed" });
  expect(expiryResult.events.at(-1)).toMatchObject({ type: "close", wasClean: false });
  await waitFor(() => expiryRecord.canceled || expiryRecord.aborted, "expiry aborted sse");
  expect(() => links.metadata(session, id)).toThrow();

  const site2 = siteServer();
  const idleLinks = new LinkService([site2.origin], { idleMs: 5000, absoluteMs: 10000, streamPollWaitMs: 200, streamPollIdleMs: 70 });
  cleanups.push(() => idleLinks.stop());
  const idleLease = await idleLinks.register(register(`${site2.origin}/app`), { id: session, verify: async () => {} });
  const idleStream = idleLinks.openStream(session, idleLease.id, { action: "open", kind: "sse", path: "/events?mode=hold" }, { loginKey });
  await idleLinks.pollStream(session, idleLease.id, { action: "poll", id: idleStream.id, timeoutMs: 300 }, { loginKey });
  const idleRecord = site2.state.sse.at(-1)!;
  await waitFor(() => idleRecord.canceled || idleRecord.aborted, "poll idle reaped sse");
  const afterIdle = idleLinks.pollStream(session, idleLease.id, { action: "poll", id: idleStream.id, timeoutMs: 50 }, { loginKey });
  await expect(afterIdle).rejects.toMatchObject({ status: 404, code: "link_stream_not_found" });

  const limitLease = await idleLinks.register(register(`${site2.origin}/app`), { id: session, verify: async () => {} });
  const held: string[] = [];
  for (let i = 0; i < 8; i++) held.push(idleLinks.openStream(session, limitLease.id, { action: "open", kind: "sse", path: "/events?mode=hold" }, { loginKey }).id);
  const busy = Promise.resolve().then(() =>
    idleLinks.openStream(session, limitLease.id, { action: "open", kind: "ws", path: "/ws" }, { loginKey }));
  await expect(busy).rejects.toMatchObject({ status: 429, code: "link_busy" });
  for (const streamId of held) idleLinks.closeStream(session, limitLease.id, { action: "close", id: streamId }, { loginKey });
  const afterHeld = idleLinks.openStream(session, limitLease.id, { action: "open", kind: "ws", path: "/ws" }, { loginKey });
  await idleLinks.pollStream(session, limitLease.id, { action: "poll", id: afterHeld.id, timeoutMs: 500 }, { loginKey });
  await idleLinks.sendStream(session, limitLease.id, { action: "send", id: afterHeld.id, data: "big", binary: false }, { loginKey });
  const bigResult = await idleLinks.pollStream(session, limitLease.id, { action: "poll", id: afterHeld.id, timeoutMs: 1000 }, { loginKey });
  expect(bigResult.events.find(e => e.type === "error")).toMatchObject({ fatal: true, code: "link_stream_message_too_large" });
  await waitFor(() => site2.state.ws.at(-1)!.close !== undefined, "oversized upstream message closed");
  const noStream = Promise.resolve().then(() =>
    idleLinks.pollStream(session, limitLease.id, { action: "poll", id: crypto.randomUUID(), timeoutMs: 10 }, { loginKey }));
  await expect(noStream).rejects.toMatchObject({ status: 404, code: "link_stream_not_found" });

  const stopStream = idleLinks.openStream(session, limitLease.id, { action: "open", kind: "ws", path: "/ws" }, { loginKey });
  const stopId = stopStream.id;
  await idleLinks.pollStream(session, limitLease.id, { action: "poll", id: stopId, timeoutMs: 500 }, { loginKey });
  const stopPoll = idleLinks.pollStream(session, limitLease.id, { action: "poll", id: stopId, timeoutMs: 2000 }, { loginKey });
  idleLinks.stop();
  const stopResult = await stopPoll;
  expect(stopResult.events.find(e => e.type === "error")).toMatchObject({ fatal: true, code: "link_closed" });
  await waitFor(() => site2.state.ws.at(-1)!.close !== undefined, "stop closed upstream ws");
  const stopped = Promise.resolve().then(() => idleLinks.metadata(session, limitLease.id));
  await expect(stopped).rejects.toMatchObject({ status: 503, code: "link_service_stopped" });
}, 10000);
