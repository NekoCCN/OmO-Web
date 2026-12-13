import { expect, onTestFinished, setSystemTime, spyOn, test } from "bun:test";
import { randomBytes, X509Certificate } from "node:crypto";
import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { request as httpsRequest } from "node:https";
import type { IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { createWindowsPasswordFile } from "../packaging/npm/windows-password.js";
import { startApp } from "../src/server.ts";
import { loadWebAccess, WebAccessConfigError } from "../src/web-access.ts";

async function fixture() {
  const temporary = await mkdtemp(join(tmpdir(), "omo-web-access-"));
  const listeners: { stop(): Promise<void> }[] = [];
  onTestFinished(async () => {
    try { await Promise.all(listeners.map(listener => listener.stop())); }
    finally { await rm(temporary, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }); }
  });
  // The Windows runner's TEMP can use a short-name alias. Submit the same
  // canonical working directory that Web bootstrap advertises.
  const root = await realpath(temporary);
  const password = randomBytes(24).toString("base64url");
  const passwordFile = join(root, "password");
  if (process.platform === "win32") await createWindowsPasswordFile(passwordFile, password);
  else await writeFile(passwordFile, `${password}\r\n`, { mode: 0o600 });
  const settings = {
    dataDir: join(root, "data"),
    workspaces: [root],
    engineCommand: [process.execPath, fileURLToPath(new URL("./engine-fixture.ts", import.meta.url))] as const,
    port: 0,
  };
  return { root, settings, password, passwordFile, authorization: `Basic ${Buffer.from(`omo:${password}`).toString("base64")}`,
    track: (listener: { stop(): Promise<void> }) => { listeners.push(listener); } };
}

test("password-protected loopback serves a sign-in page without challenging for Basic", async () => {
  const { settings, passwordFile, password, track } = await fixture();
  const app = await startApp({ ...settings, webEnv: { OMO_WEB_PASSWORD_FILE: passwordFile } });
  track(app);
  const login = await fetch(app.url);
  expect(login.status).toBe(200);
  expect(await login.text()).toContain('autocomplete="current-password"');
  expect(login.headers.get("www-authenticate")).toBeNull();
  for (const [path, authorization, method] of [
    ["/styles.css", "Basic @@@", "GET"],
    ["/icons.svg", "", "GET"],
    ["/tool-ledger.css", "", "GET"],
    ["/dag-graph.css", "", "GET"],
    ["/agent-journal.css", "", "GET"],
    ["/api/bootstrap", `Basic ${Buffer.from(`other:${password}`).toString("base64")}`, "GET"],
    ["/api/events", `Basic ${Buffer.from(`omo:${"x".repeat(password.length)}`).toString("base64")}`, "GET"],
    ["/api/sessions", "", "POST"],
    ["/unknown", `Basic ${"A".repeat(1024)}`, "GET"],
  ]) {
    const response = await fetch(new URL(path, app.url), { method, headers: authorization ? { Authorization: authorization } : {},
      signal: AbortSignal.timeout(2000) });
    // Cancel an unexpected stream as well as ordinary response bodies.
    await response.body?.cancel();
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("no-store");
  }
});

test("authenticated loopback retains root, bootstrap, same-origin POST and the SSE ready frame", async () => {
  const { root, settings, passwordFile, authorization, track } = await fixture();
  const app = await startApp({ ...settings, webEnv: { OMO_WEB_PASSWORD_FILE: passwordFile } });
  track(app);
  expect(app.unprotected).toBe(false);
  const request = (path: string, init?: RequestInit) => fetch(new URL(path, app.url), {
    ...init, headers: { Authorization: authorization, ...init?.headers }, signal: AbortSignal.timeout(3000),
  });
  const page = await request("/");
  expect(page.status).toBe(200);
  expect(await page.text()).toContain("<!doctype html>");
  const icons = await request("/icons.svg");
  expect(icons.status).toBe(200);
  expect(icons.headers.get("content-type")).toMatch(/^image\/svg\+xml/);
  await icons.body?.cancel();
  for (const path of ["/tool-ledger.css", "/dag-graph.css", "/agent-journal.css"]) {
    const styles = await request(path);
    expect(styles.status).toBe(200);
    expect(styles.headers.get("content-type")).toMatch(/^text\/css/);
    await styles.body?.cancel();
  }
  const bootstrap = await request("/api/bootstrap");
  const { token, workspaces } = z.object({ token: z.string(), workspaces: z.array(z.string()).length(1), unprotected: z.literal(false),
    engine: z.object({ online: z.literal(true) }) }).parse(await bootstrap.json());
  const post = (headers: Record<string, string>) => request("/api/sessions", {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ cwd: workspaces[0] }),
  });
  const refusedHeaders: readonly Record<string, string>[] = [
    { Origin: app.url.origin },
    { Origin: "https://foreign.invalid", "X-OmO-Token": "wrong" },
  ];
  for (const headers of refusedHeaders) {
    const refused = await post(headers);
    expect(refused.status).toBe(403);
    await refused.body?.cancel();
  }
  const created = await post({ "X-OmO-Token": token });
  expect(created.status, await created.clone().text()).toBe(201);
  await created.body?.cancel();
  const events = await request("/api/events");
  expect(events.status).toBe(200);
  expect(events.headers.get("content-type")).toMatch(/^text\/event-stream/);
  const reader = events.body?.pipeThrough(new TextDecoderStream()).getReader();
  if (!reader) throw new TypeError("Missing SSE stream");
  try { expect((await reader.read()).value).toContain('"type":"ready"'); }
  finally { await reader.cancel(); }
});

test("anonymous loopback is not flagged as unprotected public access", async () => {
  const { settings, track } = await fixture();
  const app = await startApp({ ...settings, webEnv: { OMO_WEB_ALLOW_UNAUTHENTICATED: "1" } });
  track(app);
  expect(app.unprotected).toBe(false);
  const response = await fetch(new URL("/api/bootstrap", app.url), { signal: AbortSignal.timeout(3000) });
  expect(response.status).toBe(200);
  expect(await response.json()).toHaveProperty("unprotected", false);
  expect((await fetch(new URL("/auth/login", app.url))).status).toBe(404);
  expect((await fetch(new URL("/login.css", app.url))).status).toBe(404);
});

test("wildcard listener can serve plain HTTP when HTTPS is off", async () => {
  const { settings, track } = await fixture();
  const app = await startApp({ ...settings, webEnv: { OMO_WEB_HOST: "0.0.0.0", OMO_WEB_ALLOW_UNAUTHENTICATED: "1" } });
  track(app);
  expect(app.remotePlaintext).toBe(true);
  const response = await fetch(`http://127.0.0.1:${app.url.port}/api/bootstrap`, { redirect: "manual" });
  expect(response.status).toBe(200);
  expect(await response.json()).toHaveProperty("unprotected", true);
});

test("configured HTTPS proxy preserves the browser origin without trusting forwarded authority", async () => {
  const { settings, passwordFile, authorization, track } = await fixture();
  const external = new URL("https://workbench.example.test");
  const app = await startApp({ ...settings, webEnv: { OMO_WEB_PASSWORD_FILE: passwordFile, OMO_WEB_PROXY_ORIGIN: external.origin } });
  track(app);
  const request = (path: string, headers: Record<string, string> = {}, body?: string) =>
    fetch(new URL(path, app.url), { method: body === undefined ? "GET" : "POST", body,
      headers: { Host: external.host, Authorization: authorization, ...headers }, signal: AbortSignal.timeout(3000) });
  expect((await request("/api/bootstrap", { Authorization: "" })).status).toBe(401);
  expect((await request("/", { Host: "other.example.test", "X-Forwarded-Host": external.host,
    "X-Forwarded-Proto": "https", Forwarded: `host=${external.host};proto=https` })).status).toBe(403);
  const bootstrap = await request("/api/bootstrap");
  expect(bootstrap.status).toBe(200);
  const { token, workspaces } = z.object({ token: z.string(), workspaces: z.array(z.string()).length(1) }).parse(await bootstrap.json());
  const body = JSON.stringify({ cwd: workspaces[0] });
  const post = (headers: Record<string, string>) => request("/api/sessions",
    { "Content-Type": "application/json", "X-OmO-Token": token, ...headers }, body);
  expect((await post({ Origin: external.origin, "X-OmO-Token": "wrong" })).status).toBe(403);
  expect((await post({ Origin: external.origin, "Sec-Fetch-Site": "cross-site" })).status).toBe(201);
  expect((await request("/", { Host: app.url.host })).status).toBe(200);
});

test("a one-character private password still authenticates explicit Basic clients", async () => {
  const { root, settings, track } = await fixture();
  const path = join(root, "short password");
  if (process.platform === "win32") await createWindowsPasswordFile(path, "7");
  else await writeFile(path, "7\n", { mode: 0o600 });
  const app = await startApp({ ...settings, webEnv: { OMO_WEB_PASSWORD_FILE: path } });
  track(app);
  const get = (password: string) => fetch(new URL("/api/bootstrap", app.url), {
    headers: { Authorization: `Basic ${Buffer.from(`omo:${password}`).toString("base64")}` },
    signal: AbortSignal.timeout(2000),
  });
  expect((await get("6")).status).toBe(401);
  expect((await get("7")).status).toBe(200);
  expect(app.weakPassword).toBe(true);
});

test("invalid listen config fails before inspecting workspaces", async () => {
  const { root, settings, passwordFile } = await fixture();
  const wildcard = { OMO_WEB_HOST: "0.0.0.0", OMO_WEB_ORIGIN: "https://localhost:4431",
    OMO_WEB_PASSWORD_FILE: passwordFile, OMO_WEB_TLS_CERT: passwordFile, OMO_WEB_TLS_KEY: passwordFile };
  const cases: { env: NodeJS.ProcessEnv; key: string; port?: number }[] = [
    { env: { OMO_WEB_HOST: "localhost" }, key: "OMO_WEB_HOST" },
    { env: { OMO_WEB_PROXY_ORIGIN: "https://workbench.example.test" }, key: "OMO_WEB_PASSWORD_FILE" },
    ...["http://workbench.example.test", "https://workbench.example.test/", "https://u@workbench.example.test",
      "https://workbench.example.test/path", "*", "null"].map(value => ({
      env: { OMO_WEB_PROXY_ORIGIN: value, OMO_WEB_PASSWORD_FILE: passwordFile }, key: "OMO_WEB_PROXY_ORIGIN",
    })),
    { env: { ...wildcard, OMO_WEB_PASSWORD_FILE: undefined }, key: "OMO_WEB_PASSWORD_FILE" },
    ...["", "0", "true", " 1", "1 "].map(value => ({
      env: { ...wildcard, OMO_WEB_PASSWORD_FILE: undefined, OMO_WEB_ALLOW_UNAUTHENTICATED: value }, key: "OMO_WEB_PASSWORD_FILE",
    })),
    { env: { OMO_WEB_PASSWORD_FILE: join(root, "absent-password"), OMO_WEB_ALLOW_UNAUTHENTICATED: "1" }, key: "OMO_WEB_PASSWORD_FILE" },
    { env: { OMO_WEB_HOST: "0.0.0.0", OMO_WEB_ALLOW_UNAUTHENTICATED: "1", OMO_WEB_ORIGIN: wildcard.OMO_WEB_ORIGIN },
      key: "OMO_WEB_TLS_CERT" },
    { env: { ...wildcard, OMO_WEB_ORIGIN: undefined }, key: "OMO_WEB_ORIGIN" },
    { env: { ...wildcard, OMO_WEB_TLS_CERT: undefined }, key: "OMO_WEB_TLS_CERT" },
    { env: { ...wildcard, OMO_WEB_TLS_KEY: undefined }, key: "OMO_WEB_TLS_KEY" },
    { env: { ...wildcard, OMO_WEB_ORIGIN: "http://localhost:4431" }, key: "OMO_WEB_ORIGIN" },
    { env: { ...wildcard, OMO_WEB_ORIGIN: "https://localhost:4431/" }, key: "OMO_WEB_ORIGIN" },
    { env: { ...wildcard, OMO_WEB_ORIGIN: "https://localhost:4432" }, key: "OMO_WEB_ORIGIN" },
    { env: wildcard, port: 0, key: "OMO_WEB_PORT" },
    { env: wildcard, key: "OMO_WEB_TLS" },
  ];
  for (const { env, port = 4431, key } of cases) {
    const input = { ...settings, workspaces: [join(root, "missing")], port, webEnv: env };
    const error = await startApp(input).then(async app => app.stop(), (error: unknown) => error);
    expect(error).toBeInstanceOf(WebAccessConfigError);
    expect(error).toHaveProperty("message", expect.stringContaining(key));
  }
});

test.if(process.platform !== "win32")("POSIX password files fail closed unless private and 1–128 printable ASCII bytes with at most one line ending", async () => {
  const { root, settings, password } = await fixture();
  const cases = [
    { content: password, mode: 0o644 },
    { content: "\n", mode: 0o600 },
    { content: "a".repeat(129), mode: 0o600 },
    { content: `${password}\n\n`, mode: 0o600 },
    { content: `${password}\u00a0`, mode: 0o600 },
  ];
  for (const [index, { content, mode }] of cases.entries()) {
    const path = join(root, `invalid-password-${index}`);
    await writeFile(path, content, { mode: 0o600 });
    // Creation modes are masked by the runner's umask; exercise the exact mode.
    await chmod(path, mode);
    const input = { ...settings, webEnv: { OMO_WEB_PASSWORD_FILE: path } };
    await expect(startApp(input).then(async app => app.stop())).rejects.toThrow("OMO_WEB_PASSWORD_FILE");
  }
});

// Opt in: OpenSSL creates short-lived test keys in each fixture's
// temp directory. The clients verify TLS and speak only to loopback.
const tlsTest = test.if(process.env.OMO_WEB_TEST_TLS === "1");

async function tlsFixture(san = "DNS:localhost,IP:127.0.0.1") {
  const base = await fixture();
  const certPath = join(base.root, "cert.pem");
  const keyPath = join(base.root, "key.pem");
  const openssl = Bun.spawn(["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
    "-nodes", "-days", "1", "-subj", "/CN=localhost", "-addext", `subjectAltName=${san}`, "-out", certPath, "-keyout", keyPath],
    { stdout: "ignore", stderr: "pipe" });
  const [exit, stderr] = await Promise.all([openssl.exited, new Response(openssl.stderr).text()]);
  if (exit !== 0) throw new Error(`OpenSSL failed (${exit}): ${stderr}`);
  const cert = await readFile(certPath);
  const reservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = reservation.port;
  await reservation.stop(true);
  if (!port) throw new RangeError("Missing test listener port");
  const origin = `https://localhost:${port}`;
  const webEnv = { OMO_WEB_HOST: "0.0.0.0", OMO_WEB_ORIGIN: origin,
    OMO_WEB_TLS_CERT: certPath, OMO_WEB_TLS_KEY: keyPath };
  const request = (path: string, options: { headers?: Record<string, string>; localAddress?: string; body?: string;
    trustCert?: boolean } = {}) => new Promise<{ status: number | undefined; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const { body, headers, localAddress, trustCert = true } = options;
    const client = httpsRequest({
      hostname: "127.0.0.1", servername: "localhost", port, path, localAddress, agent: false,
      ca: trustCert ? cert : undefined, rejectUnauthorized: true,
      method: body === undefined ? "GET" : "POST",
      headers: { Host: new URL(origin).host, ...(body === undefined ? {} : { "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body) }), ...headers },
      signal: AbortSignal.timeout(3000),
    }, response => {
      response.setEncoding("utf8");
      let text = "";
      response.on("data", chunk => { text += chunk; });
      response.on("error", reject);
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body: text }));
    });
    client.on("error", reject);
    client.end(body);
  });
  return { ...base, settings: { ...base.settings, port }, origin, webEnv, request, cert };
}

tlsTest("direct HTTPS starts without claiming an old HTTP redirect port", async () => {
  const { settings, webEnv, track, request } = await tlsFixture();
  const reservation = Bun.serve({ hostname: "0.0.0.0", port: 0, fetch: () => new Response("other service") });
  track({ stop: () => reservation.stop(true) });
  track(await startApp({ ...settings, webEnv: { ...webEnv, OMO_WEB_ALLOW_UNAUTHENTICATED: "1",
    OMO_WEB_HTTP_REDIRECT_PORT: String(reservation.port) } }));
  expect((await request("/")).status).toBe(200);
});

tlsTest("protected wildcard serves verified TLS and rejects untrusted TLS, plaintext and forwarded authority", async () => {
  const { settings, passwordFile, authorization, origin, webEnv, request, track } = await tlsFixture();
  const app = await startApp({ ...settings, webEnv: { ...webEnv, OMO_WEB_PASSWORD_FILE: passwordFile,
    OMO_WEB_ALLOW_UNAUTHENTICATED: "1" } });
  track(app);
  expect(app.url.origin).toBe(origin);
  expect(app.unprotected).toBe(false);
  const anonymous = await request("/api/bootstrap");
  expect(anonymous.status).toBe(401);
  expect(anonymous.headers["www-authenticate"]).toBeUndefined();
  const bootstrap = await request("/api/bootstrap", { headers: { Authorization: authorization,
    "X-Forwarded-Host": "unrelated.invalid", "X-Forwarded-Proto": "http" } });
  expect(bootstrap.status).toBe(200);
  expect(JSON.parse(bootstrap.body)).toHaveProperty("unprotected", false);
  const alias = await request("/api/bootstrap", { headers: { Authorization: authorization,
    Host: `127.0.0.1:${settings.port}`, "X-Forwarded-Host": `localhost:${settings.port}`, "X-Forwarded-Proto": "https" } });
  expect(alias.status).toBe(403);
  const foreign = await request("/api/bootstrap", { headers: { Authorization: authorization, Origin: "https://foreign.invalid" } });
  expect(foreign.status).toBe(200);
  expect(foreign.headers["access-control-allow-origin"]).toBeUndefined();
  await expect(request("/api/bootstrap", { trustCert: false })).rejects.toBeInstanceOf(Error);
  await expect(fetch(`http://127.0.0.1:${settings.port}`, { signal: AbortSignal.timeout(2000) })).rejects.toBeInstanceOf(Error);
});

tlsTest("unprotected wildcard over TLS still requires the write token", async () => {
  const { root, settings, origin, webEnv, request, track } = await tlsFixture();
  const confirmed = { ...webEnv, OMO_WEB_ALLOW_UNAUTHENTICATED: "1" };
  for (const passwordFile of ["", join(root, "absent")]) {
    await expect(startApp({ ...settings, webEnv: { ...confirmed, OMO_WEB_PASSWORD_FILE: passwordFile } })
      .then(async app => app.stop())).rejects.toThrow("OMO_WEB_PASSWORD_FILE");
  }
  const app = await startApp({ ...settings, webEnv: confirmed });
  track(app);
  expect(app.unprotected).toBe(true);
  const bootstrap = await request("/api/bootstrap");
  expect(bootstrap.status).toBe(200);
  const { token, workspaces } = z.object({ token: z.string(), workspaces: z.array(z.string()).length(1),
    unprotected: z.literal(true) }).parse(JSON.parse(bootstrap.body));
  for (let i = 0; i < 7; i++) {
    const response = await request("/api/sessions", { headers: { Authorization: "Basic b21vOndyb25n" } });
    expect(response.status).toBe(200);
    expect(response.headers["retry-after"]).toBeUndefined();
  }
  const post = (headers: Record<string, string>) =>
    request("/api/sessions", { headers, body: JSON.stringify({ cwd: workspaces[0] }) });
  expect((await post({ Origin: origin })).status).toBe(403);
  const created = await post({ Origin: "https://foreign.invalid", "X-OmO-Token": token, "Sec-Fetch-Site": "cross-site" });
  expect(created.status, created.body).toBe(201);
  await expect(fetch(`http://127.0.0.1:${settings.port}`, { signal: AbortSignal.timeout(2000) })).rejects.toBeInstanceOf(Error);
});

tlsTest("wildcard rejects certificates outside their validity interval and names absent from the SAN", async () => {
  const { root, settings, webEnv, cert } = await tlsFixture("IP:127.0.0.1");
  const unopened = { ...settings, workspaces: [join(root, "missing")] };
  const confirmed = { ...webEnv, OMO_WEB_ALLOW_UNAUTHENTICATED: "1" };
  const rejects = (env: NodeJS.ProcessEnv) =>
    expect(startApp({ ...unopened, webEnv: env }).then(async app => app.stop())).rejects.toThrow("OMO_WEB_TLS_CERT");
  await rejects(confirmed); // A localhost common name without a DNS SAN is not browser-trusted.
  await rejects({ ...confirmed, OMO_WEB_ORIGIN: `https://127.0.0.2:${settings.port}` });
  const dnsOnly = await tlsFixture("DNS:127.0.0.1");
  await rejects({ ...confirmed, OMO_WEB_ORIGIN: `https://127.0.0.1:${settings.port}`,
    OMO_WEB_TLS_CERT: dnsOnly.webEnv.OMO_WEB_TLS_CERT, OMO_WEB_TLS_KEY: dnsOnly.webEnv.OMO_WEB_TLS_KEY });

  const ipOrigin = { ...confirmed, OMO_WEB_ORIGIN: `https://127.0.0.1:${settings.port}` };
  const app = await startApp({ ...settings, webEnv: ipOrigin });
  await app.stop();
  const leaf = new X509Certificate(cert);
  try {
    setSystemTime(new Date(Date.parse(leaf.validFrom) - 1000));
    await rejects(ipOrigin);
    setSystemTime(new Date(Date.parse(leaf.validTo) + 1000));
    await rejects(ipOrigin);
  } finally {
    setSystemTime();
  }
});

tlsTest("a full authentication tracker preserves active cooldowns and reuses expired slots", async () => {
  const { settings, passwordFile, origin, webEnv } = await tlsFixture();
  const access = await loadWebAccess({ ...webEnv, OMO_WEB_PASSWORD_FILE: passwordFile }, settings.port);
  const url = new URL(origin);
  const wrong = new Request(url, { headers: { Host: url.host, Authorization: "Basic b21vOndyb25n" } });
  const token = Buffer.alloc(64);
  const address = (i: number) => `192.0.${Math.floor(i / 256)}.${i % 256}`;
  const attempt = (i: number) => {
    const result = access.authorize(wrong, url, token, address(i));
    if (!(result instanceof Response)) throw new Error("Wrong credentials unexpectedly authenticated");
    return result;
  };
  let now = 0.001;
  const clock = spyOn(performance, "now").mockImplementation(() => now);
  try {
    expect(attempt(0)?.status).toBe(401);
    now += 10_000;
    for (let i = 1; i < 1024; i++) expect(attempt(i)?.status).toBe(401);
    for (let i = 0; i < 4; i++) expect(attempt(0)?.status).toBe(401);
    expect(attempt(1024)?.status).toBe(429);
    expect(attempt(1024)?.headers.get("Retry-After")).toBe("30");
    expect(attempt(0)?.status).toBe(429);
    now += 29_000;
    expect(attempt(0)?.headers.get("Retry-After")).toBe("1");
    now += 1000;
    expect(attempt(1024)?.status).toBe(401);
    expect(attempt(0)?.status).toBe(401);
  } finally {
    clock.mockRestore();
  }
});

const loginBody = (password: string, remember = false) =>
  new URLSearchParams({ password, ...(remember ? { remember: "1" } : {}) }).toString();

function formHeaders(origin: string) {
  return { Origin: origin, "Content-Type": "application/x-www-form-urlencoded" };
}

const chrome = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");
for (const width of [390, 1440]) {
  test.skipIf(!chrome || typeof Bun.WebView !== "function")(`remembered sign-ins coexist across same-host ports at ${width}px`, async () => {
    const apps = [];
    await using browser = new Bun.WebView({ backend: { type: "chrome", path: chrome ?? undefined, url: false }, width, height: 840 });
    for (let index = 0; index < 2; index++) {
      const { settings, passwordFile, password, track } = await fixture();
      const app = await startApp({ ...settings, webEnv: { OMO_WEB_PASSWORD_FILE: passwordFile } });
      track(app);
      apps.push(app);
      await browser.navigate(app.url.href);
      expect(await browser.evaluate(`fetch('/auth/login', {method:'POST', body:new URLSearchParams({password:${JSON.stringify(password)}, remember:'1'})})
        .then(() => fetch('/api/sessions')).then(r => r.status)`)).toBe(200);
    }
    for (const app of apps) {
      await browser.navigate(app.url.href);
      expect(await browser.evaluate(`fetch('/api/sessions').then(r => r.status)`)).toBe(200);
    }
    await browser.evaluate(`fetch('/api/bootstrap').then(r => r.json()).then(({token}) => fetch('/auth/logout', {
      method:'POST', headers:{'X-OmO-Token':token,'Content-Type':'application/json'}, body:'{}'}))`);
    expect(await browser.evaluate(`fetch('/api/sessions').then(r => r.status)`)).toBe(401);
    await browser.navigate(apps[0].url.href);
    expect(await browser.evaluate(`fetch('/api/sessions').then(r => r.status)`)).toBe(200);
  }, 15000);
}

test("cookie authentication validates login, protects assets and mutations, and revokes every matching SSE stream", async () => {
  const { settings, passwordFile, password, track } = await fixture();
  const app = await startApp({ ...settings, webEnv: { OMO_WEB_PASSWORD_FILE: passwordFile } });
  track(app);
  const send = (path: string, init: RequestInit = {}) => fetch(new URL(path, app.url),
    { ...init, redirect: "manual", signal: AbortSignal.timeout(3000) });
  const login = (body: string, supplied: Record<string, string> = formHeaders(app.url.origin)) =>
    send("/auth/login?lang=en", { method: "POST", headers: supplied, body });
  const stylesheet = await send("/login.css");
  expect(stylesheet.status).toBe(200);
  expect(stylesheet.headers.get("Content-Type")).toMatch(/^text\/css/);
  const wrong = await login(loginBody("wrong"));
  expect(wrong.status).toBe(401);
  expect(wrong.headers.has("WWW-Authenticate")).toBe(false);
  expect(wrong.headers.has("Set-Cookie")).toBe(false);
  expect(await wrong.text()).toContain("Incorrect password");
  const signed = await login(loginBody(password), {
    ...formHeaders("https://foreign.invalid"), "Sec-Fetch-Site": "cross-site",
  });
  expect(signed.status).toBe(303);
  expect(signed.headers.get("Location")).toBe("/");
  const set = signed.headers.get("Set-Cookie") ?? "";
  expect(set).toMatch(new RegExp(`^omo_web_session_${app.url.port}=[A-Za-z0-9_-]{43}; Path=/; HttpOnly; SameSite=Strict$`));
  const Cookie = set.split(";")[0]!;
  const tampered = `${Cookie.slice(0, -2)}${Cookie.endsWith("aa") ? "bb" : "aa"}`;
  for (const cookie of [tampered, `${Cookie}; ${tampered}`]) {
    const refused = await send("/api/bootstrap", { headers: { Cookie: cookie } });
    expect(refused.status).toBe(401);
    expect(await refused.json()).toHaveProperty("code", "authentication_required");
  }
  for (const bad of ["password=" + "x".repeat(1024), `${loginBody(password)}&password=wrong`,
    `${loginBody(password)}&remember=0`, `${loginBody(password)}&unknown=1`]) {
    const response = await login(bad, { ...formHeaders(app.url.origin), Cookie });
    expect(response.status).toBe(400);
    expect(response.headers.has("Set-Cookie")).toBe(false);
  }
  const badPassword = await login(loginBody("still wrong"), { ...formHeaders(app.url.origin), Cookie });
  expect(badPassword.status).toBe(401);
  expect(badPassword.headers.has("Set-Cookie")).toBe(false);
  const workbench = await send("/", { headers: { Cookie } });
  expect(await workbench.text()).not.toContain('autocomplete="current-password"');
  const bootstrap = await send("/api/bootstrap", { headers: { Cookie } });
  const { token, workspaces } = z.object({ token: z.string(), workspaces: z.array(z.string()), cookieSignIn: z.literal(true) }).parse(await bootstrap.json());
  const post = (path: string, supplied: Record<string, string>, body = "{}") =>
    send(path, { method: "POST", body, headers: { Cookie, "Content-Type": "application/json", ...supplied } });
  const csrf = { Origin: app.url.origin, "X-OmO-Token": token };
  for (const path of ["/auth/logout", "/api/sessions"]) {
    const invalidWrites: Record<string, string>[] = [{}, { Origin: csrf.Origin }, { ...csrf, "X-OmO-Token": "wrong" }];
    for (const invalid of invalidWrites) {
      const response = await post(path, invalid);
      expect(response.status).toBe(403);
      expect(response.headers.has("Set-Cookie")).toBe(false);
    }
  }
  expect((await post("/auth/logout", csrf, '{"extra":true}')).status).toBe(400);
  expect((await post("/api/sessions", csrf, JSON.stringify({ cwd: workspaces[0] }))).status).toBe(201);
  const readers = [];
  for (let i = 0; i < 2; i++) {
    const response = await send("/api/events", { headers: { Cookie } });
    expect(response.status).toBe(200);
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    expect((await reader.read()).value).toContain('"type":"ready"');
    readers.push(reader);
  }
  const logout = await post("/auth/logout", csrf);
  expect(logout.status).toBe(200);
  expect(logout.headers.get("Set-Cookie")).toBe(`omo_web_session_${app.url.port}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
  for (const reader of readers) expect((await reader.read()).done).toBe(true);
  for (const path of ["/api/bootstrap", "/api/events", "/app.js"]) {
    expect((await send(path, { headers: { Cookie } })).status).toBe(401);
  }
});

test("loopback form attempts share a transport-IP cooldown without setting a cookie", async () => {
  const { settings, passwordFile, password, track } = await fixture();
  const app = await startApp({ ...settings, webEnv: { OMO_WEB_PASSWORD_FILE: passwordFile } });
  track(app);
  const login = (candidate: string, attempt: number) => fetch(new URL("/auth/login", app.url), { method: "POST",
    redirect: "manual", body: loginBody(candidate), headers: { ...formHeaders(app.url.origin), "X-Forwarded-For": `192.0.2.${attempt}` } });
  for (let i = 0; i < 5; i++) expect((await login("wrong", i)).status).toBe(401);
  const limited = await login(password, 5);
  expect(limited.status).toBe(429);
  expect(limited.headers.get("Retry-After")).toBe("30");
  expect(limited.headers.has("Set-Cookie")).toBe(false);
});

test("remembered cookies expire for HTTP and an already-open stream ends by its own deadline", async () => {
  const { settings, passwordFile, password, track } = await fixture();
  const app = await startApp({ ...settings, webEnv: { OMO_WEB_PASSWORD_FILE: passwordFile } });
  track(app);
  const issued = Date.now();
  let now = issued;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  try {
    const signed = await fetch(new URL("/auth/login", app.url), { method: "POST", redirect: "manual",
      headers: formHeaders(app.url.origin), body: loginBody(password, true) });
    const set = signed.headers.get("Set-Cookie") ?? "";
    expect(set).toEndWith("; Max-Age=604800");
    const Cookie = set.split(";")[0]!;
    now += 604800_000 - 250;
    const response = await fetch(new URL("/api/events", app.url), { headers: { Cookie }, signal: AbortSignal.timeout(3000) });
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    expect((await reader.read()).value).toContain('"type":"ready"');
    expect((await reader.read()).done).toBe(true);
    now = issued + 604800_000;
    expect((await fetch(new URL("/api/bootstrap", app.url), { headers: { Cookie } })).status).toBe(401);
  } finally { clock.mockRestore(); }
});

test("a browser-session cookie stops authenticating after 12 hours without renewal by reads", async () => {
  const { settings, passwordFile, password, track } = await fixture();
  const app = await startApp({ ...settings, webEnv: { OMO_WEB_PASSWORD_FILE: passwordFile } });
  track(app);
  const issued = Date.now();
  let now = issued;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  try {
    const signed = await fetch(new URL("/auth/login", app.url), { method: "POST", redirect: "manual",
      headers: formHeaders(app.url.origin), body: loginBody(password) });
    const set = signed.headers.get("Set-Cookie") ?? "";
    expect(set).not.toContain("Max-Age");
    const Cookie = set.split(";")[0]!;
    const read = () => fetch(new URL("/api/bootstrap", app.url), { headers: { Cookie } });
    now += 12 * 60 * 60_000 - 1;
    expect((await read()).status).toBe(200);
    now++;
    expect((await read()).status).toBe(401);
  } finally { clock.mockRestore(); }
});

test("proxy bootstrap migrates only valid legacy sign-ins without renewing their lifetime", async () => {
  const { settings, passwordFile, password, track } = await fixture();
  const external = new URL("https://workbench.example.test:14315");
  const app = await startApp({ ...settings, webEnv: { OMO_WEB_PASSWORD_FILE: passwordFile, OMO_WEB_PROXY_ORIGIN: external.origin } });
  track(app);
  const Host = external.host;
  const read = (Cookie: string) => fetch(new URL("/api/bootstrap", app.url), { headers: { Host, Cookie } });
  const clock = spyOn(Date, "now");
  try {
    let now = Date.now();
    clock.mockImplementation(() => now);
    for (const remember of [false, true]) {
      const signed = await fetch(new URL("/auth/login", app.url), { method: "POST", redirect: "manual",
        body: loginBody(password, remember), headers: { ...formHeaders(external.origin), Host } });
      const scoped = signed.headers.get("Set-Cookie")!.split(";")[0];
      expect(scoped).toStartWith("__Host-omo_web_session_14315=");
      const old = scoped.replace("_14315=", "=");
      now += 3600_000;
      const migrated = await read(old);
      expect(migrated.status).toBe(200);
      expect(migrated.headers.get("Set-Cookie")).toBe(`${scoped}; Path=/; HttpOnly; SameSite=Strict; Secure${remember ? "; Max-Age=601200" : ""}`);
      expect((await read(`${old}; ${scoped}`)).headers.has("Set-Cookie")).toBe(false);
      expect((await read(`${old}; ${scoped}invalid`)).status).toBe(401);
      expect((await read(`${old}; ${old}`)).status).toBe(401);
    }
  } finally { clock.mockRestore(); }
});

test("configured HTTPS proxy alone selects a Secure host cookie and pins it to its authority", async () => {
  const { settings, passwordFile, password, track } = await fixture();
  const external = new URL("https://workbench.example.test");
  const app = await startApp({ ...settings, webEnv: { OMO_WEB_PASSWORD_FILE: passwordFile, OMO_WEB_PROXY_ORIGIN: external.origin } });
  track(app);
  const login = (headers: Record<string, string>) => fetch(new URL("/auth/login", app.url), { method: "POST",
    redirect: "manual", body: loginBody(password), headers });
  const direct = await login({ ...formHeaders(app.url.origin), "X-Forwarded-Proto": "https" });
  expect(direct.headers.get("Set-Cookie")).not.toContain("Secure");
  const forged = await login({ ...formHeaders(external.origin), "X-Forwarded-Host": external.host, "X-Forwarded-Proto": "https" });
  expect(forged.status).toBe(303);
  expect(forged.headers.get("Set-Cookie")).not.toContain("Secure");
  const proxied = await login({ ...formHeaders(external.origin), Host: external.host, "X-Forwarded-Proto": "http" });
  expect(proxied.status).toBe(303);
  const set = proxied.headers.get("Set-Cookie") ?? "";
  expect(set).toMatch(/^__Host-omo_web_session_443=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict; Secure$/);
  const Cookie = set.split(";")[0]!;
  expect((await fetch(new URL("/api/bootstrap", app.url), { headers: { Cookie } })).status).toBe(401);
  expect((await fetch(new URL("/api/bootstrap", app.url), { headers: { Cookie, Host: external.host } })).status).toBe(200);
});

tlsTest("a verified direct HTTPS listener issues and accepts a Secure host cookie", async () => {
  const { settings, webEnv, passwordFile, password, origin, request, track } = await tlsFixture();
  track(await startApp({ ...settings, webEnv: { ...webEnv, OMO_WEB_PASSWORD_FILE: passwordFile } }));
  const login = await request("/auth/login", { headers: formHeaders(origin), body: loginBody(password, true) });
  expect(login.status).toBe(303);
  const set = login.headers["set-cookie"]?.[0] ?? "";
  expect(set).toMatch(new RegExp(`^__Host-omo_web_session_${new URL(origin).port}=[A-Za-z0-9_-]{43}; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=604800$`));
  expect((await request("/api/bootstrap", { headers: { Cookie: set.split(";")[0]! } })).status).toBe(200);
});

tlsTest("wildcard limits wrong supplied Basic credentials by transport IP, with a nonextending cooldown", async () => {
  const { settings, passwordFile, authorization, webEnv, request, track } = await tlsFixture();
  const app = await startApp({ ...settings, webEnv: { ...webEnv, OMO_WEB_PASSWORD_FILE: passwordFile } });
  track(app);
  const wrong = (forwarded: number, localAddress = "127.0.0.1") => request("/api/sessions", { localAddress,
    headers: { Authorization: "Basic b21vOndyb25n", Forwarded: `for=192.0.2.${forwarded}`,
      "X-Forwarded-For": `192.0.2.${forwarded}`, "X-Real-IP": `192.0.2.${forwarded}` } });
  let now = performance.now();
  const clock = spyOn(performance, "now").mockImplementation(() => now);
  try {
    for (let i = 0; i < 7; i++) {
      const initial = await request("/api/sessions");
      expect(initial.status).toBe(401);
      expect(initial.headers["retry-after"]).toBeUndefined();
    }
    for (let i = 1; i <= 5; i++) expect((await wrong(i)).status).toBe(401);
    const limited = await wrong(6);
    expect(limited.status).toBe(429);
    expect(limited.headers["retry-after"]).toBe("30");
    expect(limited.headers["cache-control"]).toBe("no-store");
    if (process.platform === "linux") expect((await wrong(6, "127.0.0.2")).status).toBe(401);
    const anonymous = await request("/api/sessions");
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers["www-authenticate"]).toBeUndefined();
    expect(anonymous.headers["retry-after"]).toBeUndefined();
    expect((await request("/api/sessions", { headers: { Authorization: authorization } })).status).toBe(429);
    now += 29_001;
    expect((await wrong(7)).headers["retry-after"]).toBe("1");
    now += 999;
    expect((await request("/api/sessions", { headers: { Authorization: authorization } })).status).toBe(200);
    expect((await wrong(8)).status).toBe(401);
  } finally {
    clock.mockRestore();
  }
});
