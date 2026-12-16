import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startApp } from "../src/server.ts";

const fixture = fileURLToPath(new URL("./send-link-fixture.ts", import.meta.url));
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function upstream(handler: (request: Request) => Response | Promise<Response>) {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handler });
  cleanups.push(() => server.stop(true));
  return { server, origin: `http://127.0.0.1:${server.port}`, port: server.port };
}

async function tempRoot(prefix: string) {
  const root = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  return root;
}

function authHeader(password: string) {
  return `Basic ${Buffer.from(`omo:${password}`).toString("base64")}`;
}

async function launch(root: string, workspace: string, passwordFile: string, env: NodeJS.ProcessEnv) {
  const app = await startApp({
    dataDir: join(root, "data"), workspaces: [workspace], port: 0,
    engineCommand: [process.execPath, fixture], webEnv: env,
  });
  cleanups.push(() => app.stop());
  return app;
}

async function login(app: Awaited<ReturnType<typeof startApp>>, password: string) {
  const response = await fetch(new URL("/auth/login", app.url), {
    method: "POST", redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ password, remember: "1" }).toString(),
  });
  expect(response.status).toBe(303);
  const cookie = response.headers.get("set-cookie");
  if (!cookie) throw new Error("Missing login cookie");
  return cookie.split(";")[0];
}

async function tokenFor(app: Awaited<ReturnType<typeof startApp>>, authorization: string) {
  const response = await fetch(new URL("/api/bootstrap", app.url), { headers: { Authorization: authorization } });
  expect(response.status).toBe(200);
  return (await response.json()).token as string;
}

function requestHeaders(authorization: string, token?: string) {
  return { Authorization: authorization, ...(token === undefined ? {} : { "X-OmO-Token": token, Origin: "http://placeholder.invalid", "Content-Type": "application/json" }) };
}

async function createSession(app: Awaited<ReturnType<typeof startApp>>, authorization: string, token: string, workspace: string) {
  const response = await fetch(new URL("/api/sessions", app.url), {
    method: "POST",
    headers: { Authorization: authorization, Origin: app.url.origin, "X-OmO-Token": token, "Content-Type": "application/json" },
    body: JSON.stringify({ cwd: workspace, name: "Link fixture" }),
  });
  expect(response.status, await response.clone().text()).toBe(201);
  return (await response.json()).session.id as string;
}

async function registerLink(app: Awaited<ReturnType<typeof startApp>>, authorization: string, token: string,
  sessionId: string, payload: Record<string, unknown>) {
  const prompt = await fetch(new URL(`/api/sessions/${sessionId}/actions`, app.url), {
    method: "POST",
    headers: { Authorization: authorization, Origin: app.url.origin, "X-OmO-Token": token, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "prompt", message: `LINK_REGISTER ${JSON.stringify(payload)}` }),
  });
  expect(prompt.status, await prompt.clone().text()).toBe(200);
  const snapshot = await (await fetch(new URL(`/api/sessions/${sessionId}`, app.url), { headers: { Authorization: authorization } })).json();
  const result = snapshot.messages.filter((message: { role: string; toolName?: string }) =>
    message.role === "toolResult" && message.toolName === "send_link").at(-1);
  if (!result) throw new Error(`No send_link result: ${JSON.stringify(snapshot)}`);
  return { snapshot, isError: result.isError === true, body: JSON.parse(result.content[0].text) };
}

test("link feature stays disabled without a Web password even when origins and allow-unauthenticated are set", async () => {
  const root = await tempRoot("omo-send-link-noauth-");
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  const site = await upstream(() => new Response("ok"));
  const app = await launch(root, workspace, "", { OMO_WEB_LINK_ORIGINS: site.origin, OMO_WEB_ALLOW_UNAUTHENTICATED: "1" });
  const bootstrap = await (await fetch(new URL("/api/bootstrap", app.url))).json();
  expect(bootstrap.unprotected).toBe(false);
  const create = await fetch(new URL("/api/sessions", app.url), {
    method: "POST", headers: { Origin: app.url.origin, "X-OmO-Token": bootstrap.token, "Content-Type": "application/json" },
    body: JSON.stringify({ cwd: workspace }),
  });
  expect(create.status).toBe(201);
  const sessionId = (await create.json()).session.id;
  const snapshot = await registerLink(app, "", bootstrap.token, sessionId, { url: `${site.origin}/app` });
  expect(snapshot.isError).toBe(true);
  expect(snapshot.body).toMatchObject({ error: "bridge unavailable" });
  expect((await fetch(new URL("/link-viewer", app.url))).status).toBe(404);
  expect((await fetch(new URL(`/api/sessions/${sessionId}/links/${crypto.randomUUID()}`, app.url))).status).toBe(404);
});

test("password alone enables the native link bridge without an origin list", async () => {
  const root = await tempRoot("omo-send-link-default-");
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  const password = "send-link-fixture-password-123";
  const passwordFile = join(root, "password");
  await writeFile(passwordFile, `${password}\n`, { mode: 0o600 });
  const app = await launch(root, workspace, passwordFile, { OMO_WEB_PASSWORD_FILE: passwordFile });
  const basic = authHeader(password);
  const token = await tokenFor(app, basic);
  const session = await createSession(app, basic, token, workspace);
  const result = await registerLink(app, basic, token, session, { url: "https://example.org/demo" });
  expect(result.isError).toBe(false);
  expect(result.body.title).toBe("example.org");
});

test("authenticated links proxy bounded JSON, isolate per-login cookies, track genuine activity and revoke explicitly", async () => {
  const root = await tempRoot("omo-send-link-http-");
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  const password = "send-link-fixture-password-123";
  const passwordFile = join(root, "password");
  await writeFile(passwordFile, `${password}\n`, { mode: 0o600 });
  const seen: Headers[] = [];
  let upstreamHits = 0;
  const site = await upstream(async request => {
    upstreamHits++;
    seen.push(request.headers);
    const path = new URL(request.url).pathname;
    if (path === "/app") {
      const headers = new Headers({ "content-type": "text/html; charset=utf-8", "x-upstream": "yes" });
      headers.append("set-cookie", "app=one; Path=/; HttpOnly");
      return new Response("<html><body><script>window.appStarted = true</script></body></html>", { headers });
    }
    if (path === "/api/echo") {
      return Response.json({ method: request.method, cookie: request.headers.get("cookie"),
        authorization: request.headers.get("authorization"), token: request.headers.get("x-omo-token"),
        origin: request.headers.get("origin"), acceptEncoding: request.headers.get("accept-encoding") });
    }
    return new Response("not found", { status: 404, headers: { "content-type": "text/plain" } });
  });
  const env = { OMO_WEB_PASSWORD_FILE: passwordFile, OMO_WEB_LINK_ORIGINS: site.origin };
  let app = await launch(root, workspace, passwordFile, env);
  const basic = authHeader(password);
  const token = await tokenFor(app, basic);
  const loginA = await login(app, password);
  const loginB = await login(app, password);
  expect(loginA).not.toBe(loginB);
  const sessionId = await createSession(app, basic, token, workspace);
  const wrongSessionId = await createSession(app, basic, token, workspace);
  const registered = await registerLink(app, basic, token, sessionId, { url: `${site.origin}/app?tab=1#route` });
  expect(registered.isError).toBe(false);
  expect(Object.keys(registered.body).sort()).toEqual(["id", "title"]);
  expect(registered.body.title).toBe(`127.0.0.1:${site.port}`);
  expect(JSON.stringify(registered.body)).not.toContain("http://");
  expect(JSON.stringify(registered.body)).not.toContain("secret");
  expect(JSON.stringify(registered.body)).not.toContain(workspace);
  const linkId = registered.body.id as string;

  const metadataUrl = new URL(`/api/sessions/${sessionId}/links/${linkId}`, app.url);
  expect((await fetch(metadataUrl)).status).toBe(401);
  expect((await fetch(new URL("/link-viewer", app.url))).status).toBe(401);
  expect((await fetch(new URL("/api/sessions", app.url))).status).toBe(401);
  const metadata = await fetch(metadataUrl, { headers: { Cookie: loginA } });
  expect(metadata.status).toBe(200);
  expect(metadata.headers.get("cache-control")).toBe("no-store");
  expect(metadata.headers.get("x-content-type-options")).toBe("nosniff");
  expect(metadata.headers.get("content-type")).toContain("application/json");
  const meta = await metadata.json();
  expect(meta).toMatchObject({ id: linkId, title: registered.body.title, status: "pending", origin: site.origin,
    entryPath: "/app?tab=1", entryHash: "#route" });
  expect(meta.expiresAt - meta.createdAt).toBe(8 * 60 * 60 * 1000);
  expect(meta.idleExpiresAt - meta.createdAt).toBe(30 * 60 * 1000);

  const viewer = await fetch(new URL("/link-viewer", app.url), { headers: { Cookie: loginA } });
  expect(viewer.status).toBe(200);
  expect(viewer.headers.get("content-type")).toContain("text/html");
  expect(viewer.headers.get("x-frame-options")).toBe("SAMEORIGIN");
  const viewerCsp = viewer.headers.get("content-security-policy") ?? "";
  expect(viewerCsp).toContain("default-src 'none'");
  expect(viewerCsp).toContain("connect-src 'none'");
  expect(viewerCsp).toContain("frame-ancestors 'self'");
  const viewerHtml = await viewer.text();
  expect(viewerHtml).toContain("link-viewer");
  expect(viewerHtml).not.toContain("window.appStarted");

  const requestUrl = new URL(`/api/sessions/${sessionId}/links/${linkId}/request`, app.url);
  const missingToken = await fetch(requestUrl, { method: "POST", headers: { Cookie: loginA, "Content-Type": "application/json" }, body: "{}" });
  expect(missingToken.status).toBe(403);
  expect((await fetch(metadataUrl, { method: "POST", headers: { Cookie: loginA, "X-OmO-Token": token,
    "Content-Type": "application/json" }, body: "{}" })).status).toBe(405);
  expect((await fetch(new URL(`${metadataUrl.pathname}?x=1`, app.url), { headers: { Cookie: loginA } })).status).toBe(400);
  expect((await fetch(requestUrl, { method: "POST", headers: { Cookie: loginA, "X-OmO-Token": token },
    body: "{}" })).status).toBe(415);

  const firstRequest = await fetch(requestUrl, {
    method: "POST",
    headers: { Cookie: loginA, Authorization: basic, "X-OmO-Token": token, Origin: app.url.origin, "Content-Type": "application/json" },
    body: JSON.stringify({ method: "GET" }),
  });
  expect(firstRequest.status).toBe(200);
  expect(firstRequest.headers.get("content-type")).toContain("application/json");
  expect(firstRequest.headers.get("cache-control")).toBe("no-store");
  expect(firstRequest.headers.get("x-content-type-options")).toBe("nosniff");
  const firstText = await firstRequest.text();
  const first = JSON.parse(firstText);
  expect(first).toMatchObject({ status: 200, contentType: "text/html; charset=utf-8", path: "/app?tab=1" });
  expect(first.headers["x-upstream"]).toBe("yes");
  expect(first.headers["set-cookie"]).toBeUndefined();
  expect(firstText).not.toContain("<script>");
  expect(firstText).not.toContain("app=one");
  expect(Buffer.from(first.bodyBase64, "base64").toString()).toBe("<html><body><script>window.appStarted = true</script></body></html>");
  expect(first.headers.host).toBeUndefined();
  const firstUpstream = seen.at(-1);
  expect(firstUpstream?.get("host")).toBe(`127.0.0.1:${site.port}`);
  expect(firstUpstream?.get("authorization")).toBeNull();
  expect(firstUpstream?.get("x-omo-token")).toBeNull();
  expect(firstUpstream?.get("cookie")).toBeNull();
  expect(firstUpstream?.get("accept-encoding")).toBe("identity");

  const afterFirst = await (await fetch(metadataUrl, { headers: { Cookie: loginA } })).json();
  expect(afterFirst.status).toBe("active");
  const idleAfterFirst = afterFirst.idleExpiresAt;
  await Bun.sleep(2);
  const secondRequest = await fetch(requestUrl, {
    method: "POST", headers: { Cookie: loginA, "X-OmO-Token": token, "Content-Type": "application/json" },
    body: JSON.stringify({ path: "/api/echo" }),
  });
  expect(secondRequest.status).toBe(200);
  const second = await secondRequest.json();
  expect(JSON.parse(Buffer.from(second.bodyBase64, "base64").toString())).toMatchObject({
    cookie: "app=one", authorization: null, token: null, origin: null, acceptEncoding: "identity",
  });
  const secondHeader = seen.at(-1);
  expect(secondHeader?.get("authorization")).toBeNull();
  expect(secondHeader?.get("x-omo-token")).toBeNull();
  const afterSecond = await (await fetch(metadataUrl, { headers: { Cookie: loginA } })).json();
  expect(afterSecond.idleExpiresAt).toBe(idleAfterFirst);
  expect(afterSecond.lastActivityAt).toBeGreaterThanOrEqual(afterFirst.lastActivityAt);

  const otherLoginRequest = await fetch(requestUrl, {
    method: "POST", headers: { Cookie: loginB, "X-OmO-Token": token, "Content-Type": "application/json" },
    body: JSON.stringify({ path: "/api/echo" }),
  });
  expect(otherLoginRequest.status).toBe(200);
  const other = await otherLoginRequest.json();
  expect(JSON.parse(Buffer.from(other.bodyBase64, "base64").toString())).toMatchObject({ cookie: null });

  const activityUrl = new URL(`/api/sessions/${sessionId}/links/${linkId}/activity`, app.url);
  const activity = await (await fetch(activityUrl, { headers: { Cookie: loginA } })).json();
  expect(activity).toMatchObject({ id: linkId, status: "active", inFlight: 0, requests: 3, failures: 0, lastUpstreamStatus: 200 });
  expect((await fetch(new URL(`/api/sessions/${wrongSessionId}/links/${linkId}`, app.url), { headers: { Cookie: loginA } })).status).toBe(404);
  const wrongClose = await fetch(new URL(`/api/sessions/${wrongSessionId}/links/${linkId}/close`, app.url), {
    method: "POST", headers: { Cookie: loginA, "X-OmO-Token": token, "Content-Type": "application/json" }, body: "{}",
  });
  expect(wrongClose.status).toBe(404);
  expect((await fetch(metadataUrl, { headers: { Cookie: loginA } })).status).toBe(200);

  const beforeExtend = await (await fetch(metadataUrl, { headers: { Cookie: loginA } })).json();
  const extended = await fetch(new URL(`/api/sessions/${sessionId}/links/${linkId}/extend`, app.url), {
    method: "POST", headers: { Cookie: loginA, "X-OmO-Token": token, "Content-Type": "application/json" }, body: "{}",
  });
  expect(extended.status).toBe(200);
  const extendedMeta = await extended.json();
  expect(extendedMeta.expiresAt).toBe(beforeExtend.expiresAt);
  expect(extendedMeta.lastActivityAt).toBe(beforeExtend.lastActivityAt);
  expect(extendedMeta.idleExpiresAt).toBeGreaterThanOrEqual(beforeExtend.idleExpiresAt);

  const revoke = await fetch(new URL(`/api/sessions/${sessionId}/links/${linkId}/close`, app.url), {
    method: "POST", headers: { Cookie: loginA, "X-OmO-Token": token, "Content-Type": "application/json" }, body: "{}",
  });
  expect(revoke.status).toBe(200);
  expect(await revoke.json()).toEqual({ id: linkId, closed: true });
  expect((await fetch(metadataUrl, { headers: { Cookie: loginA } })).status).toBe(404);
  expect((await fetch(new URL(`/api/sessions/${sessionId}/links/${linkId}/close`, app.url), {
    method: "POST", headers: { Cookie: loginA, "X-OmO-Token": token, "Content-Type": "application/json" }, body: "{}",
  })).status).toBe(404);
  expect(upstreamHits).toBe(3);
});

test("restart with the same data dir drops an opened active link without sending upstream again", async () => {
  const root = await tempRoot("omo-send-link-restart-");
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  const password = "send-link-restart-password-123";
  const passwordFile = join(root, "password");
  await writeFile(passwordFile, `${password}\n`, { mode: 0o600 });
  let hits = 0;
  const site = await upstream(() => { hits++; return Response.json({ ok: true }); });
  const env = { OMO_WEB_PASSWORD_FILE: passwordFile, OMO_WEB_LINK_ORIGINS: site.origin };
  const app = await launch(root, workspace, passwordFile, env);
  const basic = authHeader(password);
  const token = await tokenFor(app, basic);
  const sessionId = await createSession(app, basic, token, workspace);
  const registered = await registerLink(app, basic, token, sessionId, { url: site.origin, title: "Active across open" });
  expect(registered.isError).toBe(false);
  const linkId = registered.body.id as string;
  const requestLink = (base: URL, id: string, auth: string, writeToken: string) => fetch(new URL(`/api/sessions/${sessionId}/links/${id}/request`, base), {
    method: "POST", headers: { Authorization: auth, Origin: base.origin, "X-OmO-Token": writeToken, "Content-Type": "application/json" },
    body: JSON.stringify({ method: "GET" }),
  });
  const opened = await requestLink(app.url, linkId, basic, token);
  expect(opened.status).toBe(200);
  expect((await opened.json()).status).toBe(200);
  expect(hits).toBe(1);
  const before = await fetch(new URL(`/api/sessions/${sessionId}/links/${linkId}`, app.url), { headers: { Authorization: basic } });
  expect(before.status).toBe(200);
  expect((await before.json()).status).toBe("active");
  await app.stop();

  const restarted = await launch(root, workspace, passwordFile, env);
  const restartedBasic = authHeader(password);
  const restartedToken = await tokenFor(restarted, restartedBasic);
  const sessions = await fetch(new URL("/api/sessions", restarted.url), { headers: { Authorization: restartedBasic } });
  expect(sessions.status).toBe(200);
  expect((await sessions.json()).sessions.some((session: { id: string }) => session.id === sessionId)).toBe(true);
  const metadata = await fetch(new URL(`/api/sessions/${sessionId}/links/${linkId}`, restarted.url), { headers: { Authorization: restartedBasic } });
  expect(metadata.status).toBe(404);
  expect(await metadata.json()).toMatchObject({ code: "link_not_found" });
  const after = await requestLink(restarted.url, linkId, restartedBasic, restartedToken);
  expect(after.status).toBe(404);
  expect(await after.json()).toMatchObject({ code: "link_not_found" });
  expect(hits).toBe(1);
});

test("workspace invalidation denies session link access and revokes its leases", async () => {
  const root = await tempRoot("omo-send-link-workspace-");
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  const password = "send-link-workspace-password-123";
  const passwordFile = join(root, "password");
  await writeFile(passwordFile, `${password}\n`, { mode: 0o600 });
  const site = await upstream(() => new Response("ok"));
  const app = await launch(root, workspace, passwordFile, { OMO_WEB_PASSWORD_FILE: passwordFile, OMO_WEB_LINK_ORIGINS: site.origin });
  const basic = authHeader(password);
  const token = await tokenFor(app, basic);
  const sessionId = await createSession(app, basic, token, workspace);
  const registered = await registerLink(app, basic, token, sessionId, { url: site.origin });
  expect(registered.isError).toBe(false);
  const linkId = registered.body.id as string;
  expect((await fetch(new URL(`/api/sessions/${sessionId}/links/${linkId}`, app.url), { headers: { Authorization: basic } })).status).toBe(200);
  await rename(workspace, `${workspace}-moved`);
  const stale = await fetch(new URL(`/api/sessions/${sessionId}/links/${linkId}`, app.url), { headers: { Authorization: basic } });
  expect(stale.status).toBe(404);
  expect(await stale.json()).toMatchObject({ code: "session_not_found" });
});
