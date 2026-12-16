import { afterEach, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import { sessionKey } from "../src/protocol.ts";
import { LinkService, LINK_ABSOLUTE_MS, LINK_IDLE_MS, linkRegistrationSchema, parseLinkOrigins } from "../src/send-link.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const newSession = () => sessionKey.parse(crypto.randomUUID());
const binding = (id: ReturnType<typeof newSession>) => ({ id, verify: async () => {} });
const registerInput = (url: string, extra: Record<string, unknown> = {}) =>
  linkRegistrationSchema.parse({ sessionId: "native", sessionFile: "/fixture", cwd: "/workspace", url, ...extra });

async function upstream(handler: (request: Request) => Response | Promise<Response>) {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handler });
  cleanups.push(() => server.stop(true));
  return { server, origin: `http://127.0.0.1:${server.port}`, port: server.port };
}

function service(origins: readonly string[], options: ConstructorParameters<typeof LinkService>[1] = {}) {
  const instance = new LinkService(origins, options);
  cleanups.push(() => instance.stop());
  return instance;
}

function expectWebError(fn: () => unknown, match: Record<string, unknown>) {
  try { fn(); }
  catch (error) { expect(error).toMatchObject(match); return; }
  throw new Error("Expected a WebError");
}

test("large Vite JavaScript dependencies get a bounded allowance without increasing ordinary response limits", async () => {
  const large = " ".repeat(3 * 1024 * 1024);
  const site = await upstream(request => {
    const path = new URL(request.url).pathname;
    return new Response(path === "/huge.js" ? large + large : large, { headers: {
      "Content-Type": path.endsWith(".js") ? "text/javascript; charset=utf-8" : "text/plain",
    } });
  });
  const links = service([site.origin]);
  const session = newSession();
  const { id } = await links.register(registerInput(site.origin), binding(session));
  const load = (path: string) => links.request(session, id, { method: "GET", path }, { loginKey: "browser" });
  expect((await load("/react-dom.js?v=1")).bodyBytes).toBe(large.length);
  for (const path of ["/other", "/huge.js"]) await expect(load(path)).rejects.toMatchObject({ code: "link_response_too_large" });
});

test("ambiguous entry paths do not consume a lease", async () => {
  const origin = "http://127.0.0.1:5173";
  const links = service([origin]);
  await expect(links.register(registerInput(`${origin}//app`), binding(newSession()))).rejects.toMatchObject({ status: 403 });
});

test("valid Max-Age takes precedence in either order and logout discards the jar", async () => {
  const site = await upstream(request => {
    const headers = new Headers();
    const past = "Expires=Thu, 01 Jan 1970 00:00:00 GMT";
    headers.append("Set-Cookie", `valid=yes; ${past}; Max-Age=60`);
    headers.append("Set-Cookie", `stale=yes; Max-Age=99999999999999999999; ${past}`);
    return new Response(request.headers.get("cookie") ?? "", { headers });
  });
  const links = service([site.origin]);
  const session = newSession();
  const { id } = await links.register(registerInput(site.origin), binding(session));
  const echo = async () => Buffer.from((await links.request(session, id, { method: "GET" }, { loginKey: "a" })).bodyBase64, "base64").toString();
  expect(await echo()).toBe("");
  expect(await echo()).toBe("valid=yes");
  links.revokeLogin("a");
  expect(await echo()).toBe("");
});

test("link origins accept only canonical IPv4 loopback/private HTTP origins", () => {
  expect(parseLinkOrigins(undefined)).toEqual([]);
  expect(parseLinkOrigins("http://127.0.0.1:5173, http://10.0.0.5:8080,http://172.16.0.1:9000,http://192.168.1.2:81,http://127.0.0.1:5173"))
    .toEqual(["http://127.0.0.1:5173", "http://10.0.0.5:8080", "http://172.16.0.1:9000", "http://192.168.1.2:81"]);
  for (const invalid of [
    "http://127.0.0.1:5173/", "https://127.0.0.1:5173", "http://localhost:5173", "http://8.8.8.8:8080",
    "http://169.254.169.254:8080", "http://[::1]:5173", "http://user:pass@127.0.0.1:5173", "http://127.0.0.1:0",
    "http://127.0.0.1:5173/path", "http://127.0.0.1:5173?x=1", "http://127.0.0.1:5173#x", "http://127.0.0.1:5173, ",
  ]) {
    expect(() => parseLinkOrigins(invalid)).toThrow();
  }
});

test("without a configured list, web targets work across hosts and ports but self and non-web URLs do not", async () => {
  const links = service([], { selfOrigins: ["http://127.0.0.1:4317"] });
  const session = newSession();
  for (const origin of ["http://localhost:5173", "http://192.168.0.8:3000", "https://example.org:8443", "http://[::1]:8080"]) {
    const receipt = await links.register(registerInput(`${origin}/demo`), binding(session));
    expect(links.metadata(session, receipt.id).origin).toBe(origin);
  }
  for (const url of ["file:///tmp/app", "http://localhost:4317", "http://127.0.0.1:4317", "https://user:pass@example.org"]) {
    await expect(links.register(registerInput(url), binding(session))).rejects.toMatchObject({ code: "link_origin_refused" });
  }
});

test("registration returns a minimal receipt and blocks untrusted or self origins", async () => {
  const site = await upstream(() => new Response("ok"));
  let now = 1_000_000;
  const links = service([site.origin], { now: () => now, selfOrigins: ["http://127.0.0.1:9"] });
  const session = newSession();
  const receipt = await links.register(registerInput(`${site.origin}/app?tab=1#/route`), binding(session));
  expect(Object.keys(receipt).sort()).toEqual(["id", "title"]);
  expect(receipt.id).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u);
  expect(receipt.title).toBe(`127.0.0.1:${site.port}`);
  expect(JSON.stringify(receipt)).not.toContain("http://");
  expect(JSON.stringify(receipt)).not.toContain("/app");
  expect(links.metadata(session, receipt.id)).toEqual({
    id: receipt.id, title: receipt.title, status: "pending", createdAt: now, lastActivityAt: now,
    idleExpiresAt: now + LINK_IDLE_MS, expiresAt: now + LINK_ABSOLUTE_MS,
    origin: site.origin, entryPath: "/app?tab=1", entryHash: "#/route",
  });
  const titled = await links.register(registerInput(site.origin, { title: "  My App  " }), binding(session));
  expect(titled.title).toBe("My App");
  await expect(links.register(registerInput("http://127.0.0.1:1"), binding(session))).rejects.toMatchObject({ status: 403, code: "link_origin_refused" });
  await expect(links.register({ sessionId: "native", sessionFile: "/fixture", cwd: "/workspace", url: site.origin, title: "bad\nname" },
    binding(session))).rejects.toBeDefined();
  const selfService = service([site.origin], { selfOrigins: [site.origin] });
  await expect(selfService.register(registerInput(site.origin), binding(session))).rejects.toMatchObject({ code: "link_origin_refused" });
  await expect(links.request(session, receipt.id, { method: "GET" }, { loginKey: "login", workbenchOrigin: site.origin }))
    .rejects.toMatchObject({ code: "link_origin_refused" });
  now += 100;
  expect(links.metadata(session, receipt.id).lastActivityAt).toBe(1_000_000);
});

test("lease limits, wrong session, close, expiry, revoke and stop are bounded and non-recreating", async () => {
  const site = await upstream(() => new Response("ok"));
  let now = 5_000_000;
  const links = service([site.origin], { now: () => now });
  const first = newSession();
  const ids: string[] = [];
  for (let index = 0; index < 5; index++) {
    ids.push((await links.register(registerInput(`${site.origin}/${index}`), binding(first))).id);
  }
  await expect(links.register(registerInput(site.origin), binding(first))).rejects.toMatchObject({ status: 429, code: "link_limit_reached" });
  await links.close(first, ids[0]);
  const replacement = await links.register(registerInput(site.origin), binding(first));
  expect(replacement.id).not.toBe(ids[0]);
  expectWebError(() => links.metadata(first, ids[0]), { status: 404, code: "link_not_found" });
  expectWebError(() => links.close(first, ids[0]), { status: 404, code: "link_not_found" });
  const second = newSession();
  expectWebError(() => links.metadata(second, replacement.id), { status: 404, code: "link_not_found" });
  expectWebError(() => links.close(second, replacement.id), { status: 404, code: "link_not_found" });
  expect((links.metadata(first, replacement.id)).id).toBe(replacement.id);

  const sessions = [newSession(), newSession(), newSession()];
  for (let index = 0; index < 15; index++) {
    await links.register(registerInput(site.origin), binding(sessions[index % sessions.length]));
  }
  await expect(links.register(registerInput(site.origin), binding(newSession()))).rejects.toMatchObject({ status: 429, code: "link_limit_reached" });
  now += LINK_IDLE_MS;
  expectWebError(() => links.metadata(first, replacement.id), { status: 404, code: "link_not_found" });
  const afterExpiry = await links.register(registerInput(site.origin), binding(newSession()));
  expect(afterExpiry.id).toBeString();
  const revoked = await links.register(registerInput(site.origin), binding(sessions[0]));
  expect(links.revokeSession(sessions[0])).toBeGreaterThan(0);
  expectWebError(() => links.metadata(sessions[0], revoked.id), { status: 404 });
  links.stop();
  await expect(links.register(registerInput(site.origin), binding(newSession()))).rejects.toMatchObject({ status: 503, code: "link_service_stopped" });
});

test("first open refreshes idle once, polling never extends, extend renews idle but not absolute", async () => {
  const site = await upstream(() => new Response("ok"));
  let now = 10_000_000;
  const links = service([site.origin], { now: () => now });
  const session = newSession();
  const { id } = await links.register(registerInput(`${site.origin}/index`), binding(session));
  now += 10 * 60_000;
  await links.request(session, id, { method: "GET" }, { loginKey: "login" });
  let metadata = links.metadata(session, id);
  expect(metadata.status).toBe("active");
  expect(metadata.idleExpiresAt).toBe(now + LINK_IDLE_MS);
  expect(metadata.expiresAt).toBe(10_000_000 + LINK_ABSOLUTE_MS);
  const firstIdle = metadata.idleExpiresAt;

  now += 10 * 60_000;
  await links.request(session, id, { method: "GET" }, { loginKey: "login" });
  metadata = links.metadata(session, id);
  expect(metadata.idleExpiresAt).toBe(firstIdle);
  expect(links.activity(session, id)).toMatchObject({ status: "active", requests: 2, failures: 0, inFlight: 0, lastUpstreamStatus: 200 });
  const lastActivity = metadata.lastActivityAt;
  expect(lastActivity).toBe(now);
  now += 60_000;
  expect(links.metadata(session, id).idleExpiresAt).toBe(firstIdle);
  expect(links.activity(session, id).idleExpiresAt).toBe(firstIdle);
  const extendedIdle = links.extend(session, id).idleExpiresAt;
  expect(extendedIdle).toBe(now + LINK_IDLE_MS);
  expect(links.metadata(session, id).lastActivityAt).toBe(lastActivity);
  expect(links.metadata(session, id).expiresAt).toBe(10_000_000 + LINK_ABSOLUTE_MS);
  now = extendedIdle - 1_000;
  await links.request(session, id, { method: "GET" }, { loginKey: "login" });
  expect(links.metadata(session, id).idleExpiresAt).toBe(extendedIdle);
  now = extendedIdle;
  expectWebError(() => links.metadata(session, id), { status: 404, code: "link_not_found" });

  let cappedNow = 20_000_000;
  const capped = service([site.origin], { now: () => cappedNow, idleMs: 30_000, absoluteMs: 60_000 });
  const cappedSession = newSession();
  const cappedReceipt = await capped.register(registerInput(site.origin), binding(cappedSession));
  cappedNow += 1_000;
  await capped.request(cappedSession, cappedReceipt.id, { method: "GET" }, { loginKey: "login" });
  cappedNow = 20_030_999;
  expect(capped.extend(cappedSession, cappedReceipt.id).idleExpiresAt).toBe(20_060_000);
  cappedNow = 20_060_000;
  expectWebError(() => capped.metadata(cappedSession, cappedReceipt.id), { status: 404 });
});

test("transport envelopes are bounded JSON, keep cookies per login, and filter credentials", async () => {
  let seen: Headers | undefined;
  let redirectCookie = false;
  const site = await upstream(async request => {
    const path = new URL(request.url).pathname;
    if (path === "/set") {
      const headers = new Headers({ "content-type": "text/html", "x-custom": "yes" });
      headers.append("set-cookie", "a=one; Path=/");
      headers.append("set-cookie", "b=two; Path=/secret");
      return new Response("<html><script>app()</script></html>", { headers });
    }
    if (path === "/echo" || path === "/secret/x" || path === "/post") {
      seen = request.headers;
      const body = path === "/post" ? await request.text() : "ok";
      return Response.json({ method: request.method, body, cookie: request.headers.get("cookie"), origin: request.headers.get("origin"),
        acceptEncoding: request.headers.get("accept-encoding"), custom: request.headers.get("x-custom"), length: request.headers.get("content-length") });
    }
    if (path === "/redirect") {
      redirectCookie = true;
      return new Response(null, { status: 302, headers: { location: "/after", "set-cookie": "redirected=yes; Path=/" } });
    }
    if (path === "/after") return Response.json({ cookie: request.headers.get("cookie") });
    if (path === "/gzip") return new Response(gzipSync(Buffer.from("compressed body")), { headers: { "content-encoding": "gzip", "content-type": "text/plain" } });
    if (path === "/big") return new Response("x".repeat(128), { headers: { "content-type": "text/plain" } });
    if (path === "/slow") {
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 1500);
        request.signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
      });
      return new Response("slow");
    }
    return new Response("<html><script>app()</script></html>", { headers: { "content-type": "text/html", "set-cookie": "html=yes; Path=/" } });
  });
  const links = service([site.origin]);
  const session = newSession();
  const { id } = await links.register(registerInput(`${site.origin}/set`), binding(session));
  const html = await links.request(session, id, { method: "GET" }, { loginKey: "login-a" });
  expect(html.status).toBe(200);
  expect(html.contentType).toBe("text/html");
  expect(Buffer.from(html.bodyBase64, "base64").toString()).toBe("<html><script>app()</script></html>");
  expect(html.headers["set-cookie"]).toBeUndefined();
  expect(html.headers["x-custom"]).toBe("yes");
  expect(JSON.stringify(html)).not.toContain("a=one");
  expect(JSON.stringify(html)).not.toContain("b=two");
  expect(JSON.stringify(html)).not.toContain("<script>");

  const aEcho = await links.request(session, id, { method: "GET", path: "/echo" }, { loginKey: "login-a" });
  expect(JSON.parse(Buffer.from(aEcho.bodyBase64, "base64").toString())).toMatchObject({ cookie: "a=one" });
  const bEcho = await links.request(session, id, { method: "GET", path: "/echo" }, { loginKey: "login-b" });
  expect(JSON.parse(Buffer.from(bEcho.bodyBase64, "base64").toString())).toMatchObject({ cookie: null });
  const secretEcho = await links.request(session, id, { method: "GET", path: "/secret/x" }, { loginKey: "login-a" });
  expect(JSON.parse(Buffer.from(secretEcho.bodyBase64, "base64").toString())).toMatchObject({ cookie: "b=two; a=one" });

  const post = await links.request(session, id, { method: "POST", path: "/post", headers: { "x-custom": "value", "content-type": "text/plain" },
    bodyBase64: Buffer.from("hello").toString("base64") }, { loginKey: "login-a" });
  expect(JSON.parse(Buffer.from(post.bodyBase64, "base64").toString())).toMatchObject({
    method: "POST", body: "hello", cookie: "a=one", origin: site.origin, acceptEncoding: "identity", custom: "value", length: "5",
  });
  expect(seen?.get("authorization")).toBeNull();
  expect(seen?.get("x-omo-token")).toBeNull();
  for (const forbidden of ["cookie", "authorization", "x-omo-token", "host", "origin", "x-forwarded-for", "sec-fetch-site", "proxy-authorization", "accept-encoding"]) {
    await expect(links.request(session, id, { method: "GET", path: "/echo", headers: { [forbidden]: "x" } }, { loginKey: "login-a" }))
      .rejects.toMatchObject({ status: 400, code: "invalid_request" });
  }
  const gzip = await links.request(session, id, { method: "GET", path: "/gzip" }, { loginKey: "login-a" });
  expect(Buffer.from(gzip.bodyBase64, "base64").toString()).toBe("compressed body");
  expect(gzip.headers["content-encoding"]).toBeUndefined();
  expect(gzip.headers["content-length"]).toBeUndefined();

  const redirected = await links.request(session, id, { method: "GET", path: "/redirect" }, { loginKey: "login-a" });
  expect(redirected.status).toBe(200);
  expect(redirected.path).toBe("/after");
  expect(JSON.parse(Buffer.from(redirected.bodyBase64, "base64").toString())).toMatchObject({ cookie: "a=one; redirected=yes" });
  expect(redirectCookie).toBe(true);

  let attacked = 0;
  const attacker = await upstream(() => { attacked++; return new Response("bad"); });
  const escapeSite = await upstream(() => new Response(null, { status: 302, headers: { location: `${attacker.origin}/steal` } }));
  const escapeService = service([escapeSite.origin, attacker.origin]);
  const escapedSession = newSession();
  const escapedLink = await escapeService.register(registerInput(`${escapeSite.origin}/escape`), binding(escapedSession));
  await expect(escapeService.request(escapedSession, escapedLink.id, { method: "GET" }, { loginKey: "login" }))
    .rejects.toMatchObject({ status: 502, code: "link_redirect_refused" });
  expect(attacked).toBe(0);

  let hops = 0;
  const loopSite = await upstream(() => new Response(null, { status: 302, headers: { location: `/hop-${++hops}` } }));
  const loopLinks = service([loopSite.origin], { maxRedirects: 1 });
  const loopSession = newSession();
  const loop = await loopLinks.register(registerInput(`${loopSite.origin}/start`), binding(loopSession));
  await expect(loopLinks.request(loopSession, loop.id, { method: "GET" }, { loginKey: "login" }))
    .rejects.toMatchObject({ status: 502, code: "link_redirect_limit" });

  const tiny = service([site.origin], { maxResponseBytes: 32, maxRequestBytes: 4 });
  const tinySession = newSession();
  const tinyLink = await tiny.register(registerInput(`${site.origin}/big`), binding(tinySession));
  await expect(tiny.request(tinySession, tinyLink.id, { method: "GET", path: "/big" }, { loginKey: "login" }))
    .rejects.toMatchObject({ status: 502, code: "link_response_too_large" });
  await expect(tiny.request(tinySession, tinyLink.id, { method: "POST", path: "/echo", bodyBase64: "aGVsbG8=" }, { loginKey: "login" }))
    .rejects.toMatchObject({ status: 413, code: "request_too_large" });
});

test("timeouts, pre-aborted requests, stop and expiry abort in-flight upstream calls", async () => {
  let hits = 0;
  const site = await upstream(async request => {
    hits++;
    await new Promise<void>(resolve => {
      const timer = setTimeout(resolve, 1000);
      request.signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
    });
    return new Response("slow");
  });
  const timed = service([site.origin], { requestTimeoutMs: 40 });
  const timedSession = newSession();
  const timedLink = await timed.register(registerInput(site.origin), binding(timedSession));
  await expect(timed.request(timedSession, timedLink.id, { method: "GET" }, { loginKey: "login" }))
    .rejects.toMatchObject({ status: 504, code: "link_upstream_timeout" });
  await expect(timed.request(timedSession, timedLink.id, { method: "GET" }, { loginKey: "login", signal: AbortSignal.abort() }))
    .rejects.toMatchObject({ status: 408, code: "request_aborted" });

  const stopped = service([site.origin], { requestTimeoutMs: 5000 });
  const stoppedSession = newSession();
  const stoppedLink = await stopped.register(registerInput(site.origin), binding(stoppedSession));
  const beforeHits = hits;
  const pending = stopped.request(stoppedSession, stoppedLink.id, { method: "GET" }, { loginKey: "login" });
  for (let attempt = 0; attempt < 100 && hits === beforeHits; attempt++) await Bun.sleep(5);
  stopped.stop();
  await expect(pending).rejects.toMatchObject({ status: 503, code: "link_service_stopped" });

  const expiring = service([site.origin], { idleMs: 80, absoluteMs: 5000, requestTimeoutMs: 5000 });
  const expirySession = newSession();
  const expiryLink = await expiring.register(registerInput(site.origin), binding(expirySession));
  const expiryPending = expiring.request(expirySession, expiryLink.id, { method: "GET" }, { loginKey: "login" });
  await expect(expiryPending).rejects.toMatchObject({ status: 404, code: "link_not_found" });
  expectWebError(() => expiring.activity(expirySession, expiryLink.id), { status: 404 });
});
