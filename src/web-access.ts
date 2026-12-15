import { createHash, randomBytes, timingSafeEqual, X509Certificate } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isIP } from "node:net";
import { createSecureContext } from "node:tls";
import { parseProxyOrigin, passwordPattern, recommendedPasswordLength } from "../packaging/npm/access-policy.js";
import { interfaceAddresses, isRemoteAddress, loopbackAddress, wildcardAddress } from "../packaging/npm/listen-address.js";
import { cliTr } from "../packaging/npm/locale.js";
import { readWindowsPasswordFile } from "../packaging/npm/windows-password.js";
import { WebError } from "./protocol.ts";
import { AuthPersistence, hashSessionToken } from "./auth-persistence.ts";

export const headers = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'sha256-PRkCmUvPlOG4zuGb5RMOg4JNxOnUv7s4ZwOqAp874Fw='; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
} as const;

type FileSetting = "OMO_WEB_PASSWORD_FILE" | "OMO_WEB_TLS_CERT" | "OMO_WEB_TLS_KEY";

export class WebAccessConfigError extends Error {
  readonly name = "WebAccessConfigError";
  constructor(readonly setting: `OMO_WEB_${string}`, reason: string) {
    super(`${setting}: ${reason}`);
  }
}

const MAX_AUTH_FAILURES = 5;
const MAX_TRACKED_ADDRESSES = 1024;
const AUTH_COOLDOWN_MS = 30_000;
const SESSION_SECONDS = 12 * 60 * 60;
const REMEMBER_SECONDS = 7 * 24 * 60 * 60;
const MAX_SESSIONS = 1024;
const MAX_LOGIN_BYTES = 512;
export const AUTH_PRUNE_INTERVAL_MS = 1_000;
type CookieSession = {
  readonly loginKey: string;
  linkRequests?: AbortController;
  readonly remembered: boolean;
  readonly origin: string;
  readonly expires: number;
  readonly disconnects: Set<() => void>;
};

function legacyCookieName(origin: URL): string {
  return origin.protocol === "https:" ? "__Host-omo_web_session" : "omo_web_session";
}

function cookieName(origin: URL): string {
  // Browsers share a cookie jar across ports. Use the public authority, not the proxy's upstream port.
  return `${legacyCookieName(origin)}_${origin.port || (origin.protocol === "https:" ? "443" : "80")}`;
}

function sessionCookie(origin: URL, value: string, maxAge?: number): string {
  return `${cookieName(origin)}=${value}; Path=/; HttpOnly; SameSite=Strict` +
    (origin.protocol === "https:" ? "; Secure" : "") +
    (maxAge === undefined ? "" : `; Max-Age=${maxAge}`);
}

async function loginFields(request: Request) {
  if (request.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/x-www-form-urlencoded") return;
  const reader = request.body?.getReader();
  if (!reader) return;
  const bytes = new Uint8Array(MAX_LOGIN_BYTES);
  let length = 0;
  try {
    if (Number(request.headers.get("Content-Length")) > MAX_LOGIN_BYTES) {
      void reader.cancel().catch(() => {});
      return;
    }
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.length > bytes.length) {
        void reader.cancel().catch(() => {});
        return;
      }
      bytes.set(value, length);
      length += value.length;
    }
  } catch {
    return;
  } finally { reader.releaseLock(); }
  const form = new URLSearchParams(new TextDecoder().decode(bytes.subarray(0, length)));
  const [password, ...duplicates] = form.getAll("password");
  const [remember, ...extra] = form.getAll("remember");
  if (!password || duplicates.length || extra.length || (remember !== undefined && remember !== "1") ||
      form.size !== (remember === undefined ? 1 : 2)) return;
  return { password, remember: remember === "1" };
}

function authFailureLimiter() {
  const attempts = new Map<string, { count: number; until: number }>();
  function check(address: string): number | undefined {
    const now = Math.floor(performance.now());
    // Entries are ordered by expiry. At capacity, don't evict an active
    // cooldown just because a different source is attempting credentials.
    for (const [ip, attempt] of attempts) {
      if (attempt.until > now) break;
      attempts.delete(ip);
    }
    const attempt = attempts.get(address);
    if (attempt && attempt.count >= MAX_AUTH_FAILURES) return Math.ceil((attempt.until - now) / 1000);
    if (!attempt && attempts.size >= MAX_TRACKED_ADDRESSES) {
      const earliest = attempts.values().next().value;
      if (earliest) return Math.ceil((earliest.until - now) / 1000);
    }
  }
  return {
    check,
    record(address: string) {
      const attempt = attempts.get(address);
      if (!attempt) attempts.set(address, { count: 1, until: Math.floor(performance.now()) + AUTH_COOLDOWN_MS });
      else if (++attempt.count === MAX_AUTH_FAILURES) {
        attempt.until = Math.floor(performance.now()) + AUTH_COOLDOWN_MS;
        attempts.delete(address);
        attempts.set(address, attempt);
      }
    },
  };
}

async function fileBytes(path: string, setting: FileSetting): Promise<Buffer> {
  const password = setting === "OMO_WEB_PASSWORD_FILE";
  const limit = password ? 130 : 1024 * 1024;
  const useWindowsACL = password && process.platform === "win32";
  try {
    if (useWindowsACL) return await readWindowsPasswordFile(path);
    // Open the configured target once. A FIFO must not block startup.
    await using file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    const stat = await file.stat();
    if (!stat.isFile() || (password && (stat.mode & 0o077) !== 0)) {
      throw new WebAccessConfigError(setting, password
        ? cliTr("需要仅属主可访问的常规文件（例如 0600）。", "Use a regular file accessible only to its owner (for example, mode 0600).")
        : cliTr("需要常规文件。", "Use a regular file."));
    }
    const tooLarge = cliTr("文件过大。", "File is too large.");
    if (stat.size > limit) throw new WebAccessConfigError(setting, tooLarge);
    const bytes = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) return bytes.subarray(0, length);
      length += bytesRead;
    }
    throw new WebAccessConfigError(setting, tooLarge);
  } catch (error) {
    if (error instanceof WebAccessConfigError || !(error instanceof Error)) throw error;
    throw new WebAccessConfigError(setting, useWindowsACL
      ? cliTr("无法读取密码文件或确认其 Windows ACL 为私有。", "Could not read the password file or verify its private Windows ACL.")
      : cliTr("无法读取配置文件。", "Could not read the configured file."));
  }
}

function validateCertificate(cert: Buffer, key: Buffer, origin: URL): void {
  let leaf: X509Certificate;
  try {
    createSecureContext({ cert, key });
    leaf = new X509Certificate(cert);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    throw new WebAccessConfigError("OMO_WEB_TLS_CERT / OMO_WEB_TLS_KEY", cliTr(
      "需要格式有效、互相匹配的 PEM 证书和未加密私钥。",
      "Use a valid PEM certificate and a matching, unencrypted PEM private key."));
  }
  const now = Date.now();
  if (!(Date.parse(leaf.validFrom) <= now && now <= Date.parse(leaf.validTo))) {
    throw new WebAccessConfigError("OMO_WEB_TLS_CERT", cliTr(
      "证书已过期或尚未生效。", "The certificate is expired or not yet valid."));
  }
  const hostname = origin.hostname.replace(/^\[|\]$/g, "");
  // Browsers require a SAN rather than falling back to the subject Common Name.
  const matches = isIP(hostname) ? leaf.checkIP(hostname)
    : leaf.checkHost(hostname, { subject: "never", partialWildcards: false });
  if (matches === undefined) {
    throw new WebAccessConfigError("OMO_WEB_TLS_CERT", cliTr(
      "证书的主题备用名称必须与 OMO_WEB_ORIGIN 中的主机名或 IP 地址匹配。",
      "A certificate subject alternative name must match the hostname or IP address in OMO_WEB_ORIGIN."));
  }
}

export async function loadWebAccess(env: Readonly<NodeJS.ProcessEnv>, port: number, dataDir?: string) {
  const host = env.OMO_WEB_HOST ?? loopbackAddress;
  if (host !== loopbackAddress && host !== wildcardAddress && !interfaceAddresses().some(entry => entry.address === host)) {
    throw new WebAccessConfigError("OMO_WEB_HOST", cliTr(
      "请选择 127.0.0.1、0.0.0.0 或本机网卡已分配的 IPv4 地址。",
      "Use 127.0.0.1, 0.0.0.0, or an IPv4 address assigned to a local interface."));
  }
  const { OMO_WEB_PASSWORD_FILE: passwordFile, OMO_WEB_ORIGIN: originSetting, OMO_WEB_PROXY_ORIGIN: proxySetting,
    OMO_WEB_TLS_CERT: certFile, OMO_WEB_TLS_KEY: keyFile } = env;
  const publicBinding = isRemoteAddress(host);
  const proxyOrigin = proxySetting === undefined ? undefined : parseProxyOrigin(proxySetting);
  if (proxySetting !== undefined && !proxyOrigin) {
    throw new WebAccessConfigError("OMO_WEB_PROXY_ORIGIN", cliTr(
      "填写代理对外的完整 HTTPS origin，不能含路径、尾部斜杠或凭据。",
      "Use the proxy's canonical HTTPS origin, without a path, trailing slash, or credentials."));
  }
  const exposed = publicBinding || proxyOrigin !== undefined;
  const unprotected = exposed && passwordFile === undefined;
  if (unprotected && env.OMO_WEB_ALLOW_UNAUTHENTICATED !== "1") {
    throw new WebAccessConfigError("OMO_WEB_PASSWORD_FILE", cliTr(
      "非本机监听或代理入口必须配置密码文件，或显式设置 OMO_WEB_ALLOW_UNAUTHENTICATED=1。",
      "Non-loopback listening or a proxy origin requires a password file or explicit OMO_WEB_ALLOW_UNAUTHENTICATED=1."));
  }

  let origin: string | undefined;
  let tls: { readonly cert: Buffer; readonly key: Buffer } | undefined;
  if (originSetting !== undefined || certFile !== undefined || keyFile !== undefined) {
    if (port === 0) throw new WebAccessConfigError("OMO_WEB_PORT", cliTr(
      "HTTPS 监听需要固定的非零端口。", "HTTPS requires a fixed, nonzero port."));
    const url = originSetting === undefined ? null : URL.parse(originSetting);
    if (!url || url.protocol !== "https:" || originSetting !== url.origin || Number(url.port || 443) !== port) {
      throw new WebAccessConfigError("OMO_WEB_ORIGIN", cliTr(
        "需要与监听端口一致的规范 HTTPS origin（无路径、尾部斜杠或凭据）。",
        "Use a canonical HTTPS origin matching the listen port, without a path, trailing slash, or credentials."));
    }
    if (!certFile) throw new WebAccessConfigError("OMO_WEB_TLS_CERT", cliTr(
      "HTTPS 监听需要 PEM 证书。", "HTTPS requires a PEM certificate."));
    if (!keyFile) throw new WebAccessConfigError("OMO_WEB_TLS_KEY", cliTr(
      "HTTPS 监听需要 PEM 私钥。", "HTTPS requires a PEM private key."));
    const [cert, key] = await Promise.all([fileBytes(certFile, "OMO_WEB_TLS_CERT"), fileBytes(keyFile, "OMO_WEB_TLS_KEY")]);
    validateCertificate(cert, key, url);
    tls = { cert, key };
    origin = url.origin;
  }

  let digest: Buffer | undefined;
  let weakPassword = false;
  let passwordForBinding: string | undefined;
  if (passwordFile !== undefined) {
    const bytes = await fileBytes(passwordFile, "OMO_WEB_PASSWORD_FILE");
    const password = bytes.toString("latin1").replace(/(?:\r\n|\n|\r)$/, "");
    passwordForBinding = password;
    if (!passwordPattern.test(password)) {
      throw new WebAccessConfigError("OMO_WEB_PASSWORD_FILE", cliTr(
        "密码必须是 1–128 个可打印 ASCII 字符，只允许单个末尾换行。",
        "The password must be 1–128 printable ASCII characters with at most one trailing line ending."));
    }
    weakPassword = password.length < recommendedPasswordLength;
    const credentials = Buffer.from(`omo:${password}`).toString("base64");
    digest = createHash("sha256").update(credentials).digest();
  }
  const limiter = authFailureLimiter();
  const cookies = new Map<string, CookieSession>();
  let store: AuthPersistence | undefined;
  function revoke(key: string, session: CookieSession): void {
    session.linkRequests?.abort();
    cookies.delete(key);
    store?.remove(key);
    for (const disconnect of session.disconnects) disconnect();
  }
  function pruneExpired(now: number): void {
    for (const [key, session] of cookies) {
      if (session.expires <= now) revoke(key, session);
    }
    store?.pruneExpired(now);
  }
  let pruneTimer: ReturnType<typeof setInterval> | undefined;
  function persist(directory: string): void {
    if (passwordForBinding === undefined) {
      if (!store) AuthPersistence.revokeDisabled(directory);
      return;
    }
    store = new AuthPersistence(directory, passwordForBinding);
    passwordForBinding = undefined;
    try {
      for (const row of store.list()) {
        cookies.set(row.tokenHash, { loginKey: row.tokenHash, origin: row.origin, expires: row.expires, remembered: true, disconnects: new Set() });
      }
    } catch (error) {
      store.close();
      throw error;
    }
    pruneTimer = setInterval(() => {
      try { pruneExpired(Date.now()); } catch (error) { console.error("OmO Web login cleanup failed", error); }
    }, AUTH_PRUNE_INTERVAL_MS);
    pruneTimer.unref();
  }
  if (dataDir !== undefined) persist(dataDir);
  let closed = false;
  function close(): void {
    if (closed) return;
    closed = true;
    if (pruneTimer !== undefined) clearInterval(pruneTimer);
    store?.close();
  }
  function requestAuthority(request: Request, expected: URL): URL {
    const authority = request.headers.get("Host");
    if (authority === expected.host) return expected;
    if (proxyOrigin && authority === proxyOrigin.host) return proxyOrigin;
    // With no configured TLS origin, a LAN client may use an IP or DNS name.
    if (publicBinding && !tls && authority) {
      const target = URL.parse(`http://${authority}`);
      if (target && target.host === authority && target.port === expected.port) return target;
    }
    throw new WebError(403, "origin_refused", "请求的 Host 与监听地址不匹配。");
  }
  function findCookie(request: Request, authority: URL) {
    const parts = (request.headers.get("Cookie") ?? "").split(";").map(part => part.trim());
    const scoped = `${cookieName(authority)}=`;
    const legacy = !parts.some(part => part.startsWith(scoped));
    const prefix = legacy ? `${legacyCookieName(authority)}=` : scoped;
    const [match, duplicate] = parts.filter(part => part.startsWith(prefix));
    if (!match || duplicate) return;
    const token = match.slice(prefix.length);
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return;
    const key = hashSessionToken(token);
    const session = cookies.get(key);
    if (!session || session.origin !== authority.origin) return;
    if (session.expires <= Date.now()) { revoke(key, session); return; }
    return { key, session, legacy, token };
  }
  function checkWrite(request: Request, token: Buffer): void {
    const provided = request.headers.get("X-OmO-Token") ?? "";
    const bytes = provided.length === token.length ? Buffer.from(provided) : undefined;
    if (bytes?.length !== token.length || !timingSafeEqual(bytes, token)) {
      throw new WebError(403, "token_refused", "请刷新页面后重试。");
    }
  }
  function passwordMatches(encoded: string): boolean {
    return digest !== undefined && timingSafeEqual(createHash("sha256").update(encoded).digest(), digest);
  }

  return {
    hostname: host, origin, tls, remotePlaintext: publicBinding && !tls,
    unprotected, weakPassword, proxyOrigin, protected: digest !== undefined,
    requestAuthority, persist, close,
    async login(request: Request, authority: URL, address: string) {
      const form = await loginFields(request);
      const retryAfter = limiter.check(address);
      if (retryAfter !== undefined) return { status: 429, retryAfter } as const;
      if (!form || !passwordPattern.test(form.password)) return { status: 400 } as const;
      if (!passwordMatches(Buffer.from(`omo:${form.password}`).toString("base64"))) {
        limiter.record(address);
        return { status: 401 } as const;
      }
      const now = Date.now();
      for (const [key, session] of cookies) {
        if (session.expires <= now) revoke(key, session);
      }
      const previous = findCookie(request, authority);
      if (previous) revoke(previous.key, previous.session);
      if (cookies.size >= MAX_SESSIONS) return { status: 503 } as const;
      const key = randomBytes(32).toString("base64url");
      const tokenHash = hashSessionToken(key);
      const lifetime = form.remember ? REMEMBER_SECONDS : SESSION_SECONDS;
      const expires = now + lifetime * 1000;
      if (form.remember) store?.insert({ tokenHash, origin: authority.origin, expires });
      cookies.set(tokenHash, { loginKey: tokenHash, origin: authority.origin, expires, remembered: form.remember, disconnects: new Set() });
      return { status: 303, cookie: sessionCookie(authority, key, form.remember ? lifetime : undefined) } as const;
    },
    migrateCookie(request: Request, expected: URL): string | undefined {
      const authority = requestAuthority(request, expected);
      const found = findCookie(request, authority);
      if (!found?.legacy) return;
      const { expires, remembered } = found.session;
      return sessionCookie(authority, found.token, remembered ? Math.floor((expires - Date.now()) / 1000) : undefined);
    },
    logout(request: Request, authority: URL, token: Buffer): string {
      checkWrite(request, token);
      const previous = findCookie(request, authority);
      if (previous) revoke(previous.key, previous.session);
      return sessionCookie(authority, "", 0);
    },
    authorize(request: Request, expected: URL, token: Buffer, address?: string): Response | CookieSession | undefined {
      const authority = requestAuthority(request, expected);
      const session = digest && findCookie(request, authority)?.session;
      if (digest && !session) {
        const auth = request.headers.get("Authorization");
        const encoded = auth && auth.length <= 182 ? /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(auth)?.[1] : undefined;
        const source = address && encoded && Buffer.from(encoded, "base64").includes(0x3a) ? address : undefined;
        const retryAfter = source ? limiter.check(source) : undefined;
        if (retryAfter !== undefined) {
          return new Response(null, { status: 429, headers: { ...headers, "Retry-After": String(retryAfter) } });
        }
        // Only plausible encodings reach the fixed-length digest comparison.
        if (!encoded || encoded.length < 8 || encoded.length > 176 || !passwordMatches(encoded)) {
          if (source) limiter.record(source);
          return Response.json({ code: "authentication_required", error: "请登录 OmO Web。" }, { status: 401, headers });
        }
      }
      if (request.method === "POST") {
        checkWrite(request, token);
      } else if (request.method !== "GET") {
        throw new WebError(405, "method_refused", "该 HTTP 方法不可用。");
      }
      return session;
    },
  };
}
