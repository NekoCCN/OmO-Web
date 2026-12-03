import { expect, onTestFinished, setSystemTime, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWindowsPasswordFile } from "../packaging/npm/windows-password.js";
import { loadWebAccess } from "../src/web-access.ts";

async function fixture() {
  const temporary = await mkdtemp(join(tmpdir(), "omo-web-auth-"));
  const accesses: { close(): void }[] = [];
  onTestFinished(async () => {
    try { for (const access of accesses) access.close(); }
    finally { await rm(temporary, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }); }
  });
  const password = randomBytes(24).toString("base64url");
  const passwordFile = join(temporary, "password");
  if (process.platform === "win32") await createWindowsPasswordFile(passwordFile, password);
  else await writeFile(passwordFile, `${password}\n`, { mode: 0o600 });
  const reservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = reservation.port;
  await reservation.stop(true);
  if (!port) throw new RangeError("Missing test listener port");
  const dataDir = join(temporary, "data");
  const env = { OMO_WEB_PASSWORD_FILE: passwordFile };
  const track = <A extends { close(): void }>(access: A): A => { accesses.push(access); return access; };
  return { temporary, password, passwordFile, port, dataDir, env, track };
}

const tokenBytes = Buffer.from("test-token-material-0123456789abcdef");

function loginRequest(url: URL, password: string, remember: boolean, cookie?: string): Request {
  const body = new URLSearchParams({ password, ...(remember ? { remember: "1" } : {}) }).toString();
  return new Request(new URL("/auth/login", url), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...(cookie ? { Cookie: cookie } : {}) },
    body,
  });
}

function authorize(access: Awaited<ReturnType<typeof loadWebAccess>>, url: URL, cookie?: string) {
  const request = new Request(new URL("/api/bootstrap", url), {
    headers: { Host: url.host, ...(cookie ? { Cookie: cookie } : {}) },
  });
  return access.authorize(request, url, tokenBytes, "127.0.0.1");
}

function sessionOf(result: ReturnType<typeof authorize>) {
  if (result instanceof Response) throw new Error(`Expected session, got ${result.status}`);
  if (!result) throw new Error("Expected session, got none");
  return result;
}

function tokenFromCookie(cookie: string): string {
  const match = /^omo_web_session=([A-Za-z0-9_-]{43})/.exec(cookie);
  if (!match) throw new Error(`Unexpected cookie: ${cookie}`);
  return match[1];
}

test("remembered sign-in survives same-port restart with no raw token at rest", async () => {
  const { password, port, dataDir, env, track } = await fixture();
  const url = new URL(`http://127.0.0.1:${port}/`);
  let access = track(await loadWebAccess(env, port, dataDir));
  const login = await access.login(loginRequest(url, password, true), url, "127.0.0.1");
  if (login.status !== 303) throw new Error(`Login failed: ${login.status}`);
  expect(login.cookie).toContain("HttpOnly");
  expect(login.cookie).toContain("SameSite=Strict");
  expect(login.cookie).toContain("Max-Age=604800");
  expect(login.cookie).not.toContain("Secure");
  const token = tokenFromCookie(login.cookie);
  const cookie = `omo_web_session=${token}`;
  sessionOf(authorize(access, url, cookie));
  access.close();

  const dbPath = join(dataDir, "web-auth.sqlite");
  const before = await readFile(dbPath);
  const beforeText = before.toString("latin1");
  expect(beforeText).not.toContain(token);
  expect(beforeText).not.toContain(password);
  const digest = createHash("sha256").update(Buffer.from(`omo:${password}`).toString("base64")).digest("hex");
  expect(beforeText).not.toContain(digest);
  expect(beforeText).not.toContain(Buffer.from(`omo:${password}`).toString("base64"));

  access = track(await loadWebAccess(env, port, dataDir));
  sessionOf(authorize(access, url, cookie));
  access.close();
  access.close();

  const other = track(await loadWebAccess(env, port + 1, dataDir));
  const otherUrl = new URL(`http://127.0.0.1:${port + 1}/`);
  const refused = authorize(other, otherUrl, cookie);
  if (!(refused instanceof Response)) throw new Error("Different origin should be refused");
  expect(refused.status).toBe(401);
});

test("logout revokes the persisted sign-in and its streams across restart", async () => {
  const { password, port, dataDir, env, track } = await fixture();
  const url = new URL(`http://127.0.0.1:${port}/`);
  let access = track(await loadWebAccess(env, port, dataDir));
  const login = await access.login(loginRequest(url, password, true), url, "127.0.0.1");
  if (login.status !== 303) throw new Error("Login failed");
  const cookie = `omo_web_session=${tokenFromCookie(login.cookie)}`;
  const session = sessionOf(authorize(access, url, cookie));
  let disconnected = 0;
  session.disconnects.add(() => { disconnected += 1; });
  const logoutRequest = new Request(new URL("/auth/logout", url), {
    method: "POST",
    headers: { Host: url.host, Cookie: cookie, "X-OmO-Token": tokenBytes.toString() },
  });
  const cleared = access.logout(logoutRequest, url, tokenBytes);
  expect(cleared).toContain("Max-Age=0");
  expect(disconnected).toBe(1);
  const refused = authorize(access, url, cookie);
  if (!(refused instanceof Response)) throw new Error("Logged-out cookie still authorized");
  expect(refused.status).toBe(401);
  access.close();

  access = track(await loadWebAccess(env, port, dataDir));
  const stillRefused = authorize(access, url, cookie);
  if (!(stillRefused instanceof Response)) throw new Error("Logged-out cookie revived after restart");
  expect(stillRefused.status).toBe(401);
});

test("second sign-in rotates and revokes the previous remembered token", async () => {
  const { password, port, dataDir, env, track } = await fixture();
  const url = new URL(`http://127.0.0.1:${port}/`);
  let access = track(await loadWebAccess(env, port, dataDir));
  const first = await access.login(loginRequest(url, password, true), url, "127.0.0.1");
  if (first.status !== 303) throw new Error("First login failed");
  const firstCookie = `omo_web_session=${tokenFromCookie(first.cookie)}`;
  const second = await access.login(loginRequest(url, password, true, firstCookie), url, "127.0.0.1");
  if (second.status !== 303) throw new Error("Second login failed");
  const secondCookie = `omo_web_session=${tokenFromCookie(second.cookie)}`;
  expect(secondCookie).not.toBe(firstCookie);
  const refusedFirst = authorize(access, url, firstCookie);
  if (!(refusedFirst instanceof Response)) throw new Error("Rotated-out token still authorized");
  expect(refusedFirst.status).toBe(401);
  sessionOf(authorize(access, url, secondCookie));
  access.close();

  access = track(await loadWebAccess(env, port, dataDir));
  const refusedAfterRestart = authorize(access, url, firstCookie);
  if (!(refusedAfterRestart instanceof Response)) throw new Error("Rotated-out token revived after restart");
  expect(refusedAfterRestart.status).toBe(401);
  sessionOf(authorize(access, url, secondCookie));
});

test("non-remembered sign-in stays in memory only", async () => {
  const { password, port, dataDir, env, track } = await fixture();
  const url = new URL(`http://127.0.0.1:${port}/`);
  let access = track(await loadWebAccess(env, port, dataDir));
  const login = await access.login(loginRequest(url, password, false), url, "127.0.0.1");
  if (login.status !== 303) throw new Error("Login failed");
  expect(login.cookie).not.toContain("Max-Age");
  const cookie = `omo_web_session=${tokenFromCookie(login.cookie)}`;
  sessionOf(authorize(access, url, cookie));
  access.close();

  access = track(await loadWebAccess(env, port, dataDir));
  const refused = authorize(access, url, cookie);
  if (!(refused instanceof Response)) throw new Error("Non-remembered cookie persisted across restart");
  expect(refused.status).toBe(401);
});

test("periodic timer expires remembered sign-ins with no requests", async () => {
  const { password, port, dataDir, env, track } = await fixture();
  const url = new URL(`http://127.0.0.1:${port}/`);
  const access = track(await loadWebAccess(env, port, dataDir));
  const started = Date.now();
  const login = await access.login(loginRequest(url, password, true), url, "127.0.0.1");
  if (login.status !== 303) throw new Error("Login failed");
  const cookie = `omo_web_session=${tokenFromCookie(login.cookie)}`;
  sessionOf(authorize(access, url, cookie));
  try {
    setSystemTime(new Date(started + 8 * 24 * 60 * 60 * 1000));
    await Bun.sleep(1400);
    setSystemTime(new Date(started));
  } finally {
    setSystemTime();
  }
  const refused = authorize(access, url, cookie);
  if (!(refused instanceof Response)) throw new Error("Timer did not expire the remembered sign-in");
  expect(refused.status).toBe(401);
});

test("password change invalidates remembered sign-ins", async () => {
  const { temporary, password, passwordFile, port, dataDir, env, track } = await fixture();
  const url = new URL(`http://127.0.0.1:${port}/`);
  let access = track(await loadWebAccess(env, port, dataDir));
  const login = await access.login(loginRequest(url, password, true), url, "127.0.0.1");
  if (login.status !== 303) throw new Error("Login failed");
  const cookie = `omo_web_session=${tokenFromCookie(login.cookie)}`;
  access.close();

  const next = randomBytes(24).toString("base64url");
  if (process.platform === "win32") {
    await rm(passwordFile);
    await createWindowsPasswordFile(passwordFile, next);
  }
  else await writeFile(passwordFile, `${next}\n`, { mode: 0o600 });

  access = track(await loadWebAccess(env, port, dataDir));
  const refused = authorize(access, url, cookie);
  if (!(refused instanceof Response)) throw new Error("Old cookie survived password change");
  expect(refused.status).toBe(401);
  const relogin = await access.login(loginRequest(url, next, true), url, "127.0.0.1");
  if (relogin.status !== 303) throw new Error("New password login failed");
  sessionOf(authorize(access, url, `omo_web_session=${tokenFromCookie(relogin.cookie)}`));
  expect(temporary.length).toBeGreaterThan(0);
});

test("unprotected instance creates no auth database", async () => {
  const { port, dataDir, track } = await fixture();
  const access = track(await loadWebAccess({ OMO_WEB_ALLOW_UNAUTHENTICATED: "1" }, port, dataDir));
  expect(access.protected).toBe(false);
  await expect(stat(join(dataDir, "web-auth.sqlite"))).rejects.toThrow();
});
