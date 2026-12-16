import { isIP } from "node:net";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { ClientRequest, IncomingHttpHeaders, IncomingMessage } from "node:http";
import { brotliDecompress, gunzip, inflate } from "node:zlib";
import { z } from "zod";
import { cliTr } from "../packaging/npm/locale.js";
import { WebError } from "./protocol.ts";
import type { SessionKey } from "./protocol.ts";
import { WebAccessConfigError } from "./web-access.ts";

export const LINK_IDLE_MS = 30 * 60 * 1000;
export const LINK_ABSOLUTE_MS = 8 * 60 * 60 * 1000;
export const LINK_PER_SESSION = 5;
export const LINK_TOTAL = 20;
export const LINK_MAX_REQUEST_BYTES = 1024 * 1024;
export const LINK_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const LINK_REQUEST_ENVELOPE_BYTES = 2 * 1024 * 1024;
const LINK_MAX_SCRIPT_BYTES = 4 * 1024 * 1024;
export const LINK_RESPONSE_ENVELOPE_BYTES = Math.ceil(LINK_MAX_SCRIPT_BYTES / 3) * 4 + 128 * 1024;
export const LINK_UPSTREAM_TIMEOUT_MS = 30_000;
export const LINK_MAX_REDIRECTS = 5;
export const LINK_MAX_REQUEST_HEADERS = 32;
export const LINK_MAX_REQUEST_HEADER_VALUE = 8 * 1024;
export const LINK_MAX_REQUEST_HEADER_BYTES = 16 * 1024;
export const LINK_MAX_RESPONSE_HEADER_VALUE = 8 * 1024;
export const LINK_MAX_RESPONSE_HEADER_BYTES = 32 * 1024;
export const LINK_MAX_RESPONSE_HEADERS = 64;
export const LINK_MAX_IN_FLIGHT_PER_LEASE = 8;
export const LINK_MAX_IN_FLIGHT_TOTAL = 32;
export const LINK_MAX_COOKIES = 64;
export const LINK_MAX_JAR_BYTES = 16 * 1024;
export const LINK_MAX_JARS_PER_LEASE = 32;
export const LINK_MAX_STREAMS_PER_LEASE = 8;
export const LINK_MAX_STREAMS_TOTAL = 32;
export const LINK_MAX_STREAM_MESSAGE_BYTES = 256 * 1024;
export const LINK_MAX_STREAM_EVENT_BYTES = 384 * 1024;
export const LINK_MAX_STREAM_BUFFER_BYTES = 1024 * 1024;
export const LINK_MAX_STREAM_QUEUE_EVENTS = 512;
export const LINK_MAX_STREAM_POLL_EVENTS = 64;
export const LINK_MAX_STREAM_POLL_BYTES = 400 * 1024;
export const LINK_MAX_STREAM_POLL_WAIT_MS = 15_000;
export const LINK_MAX_STREAM_POLL_IDLE_MS = 30_000;
export const LINK_MAX_STREAM_PROTOCOLS = 8;
export const LINK_MAX_STREAM_PROTOCOL_LENGTH = 128;
export const LINK_MAX_STREAM_EVENT_ID = 4096;
export const LINK_STREAM_SEND_BYTES = 2 * 1024 * 1024;
const LINK_MAX_UPSTREAM_HEADER_BYTES = 64 * 1024;
const LINK_MAX_TITLE = 120;
const LINK_MAX_URL = 4096;
const LINK_MAX_PATH = 4096;

export const linkIdSchema = z.uuid().regex(/^[a-f0-9-]+$/u);
const controlChars = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const headerName = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,64}$/u;
const cookieName = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,256}$/u;
const cookieValue = /^[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]*$/u;
const base64Pattern = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;
const maxBodyBase64 = Math.ceil(LINK_MAX_REQUEST_BYTES / 3) * 4;
const protocolToken = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u;
const maxStreamBase64 = Math.ceil(LINK_MAX_STREAM_MESSAGE_BYTES / 3) * 4;

const titleSchema = z.string().trim().min(1).max(LINK_MAX_TITLE).refine(value => !controlChars.test(value));
export const linkRegistrationSchema = z.strictObject({
  sessionId: z.string().min(1).max(200),
  sessionFile: z.string().min(1).max(4096),
  cwd: z.string().min(1).max(4096),
  url: z.string().trim().min(1).max(LINK_MAX_URL).refine(value => !controlChars.test(value)),
  title: titleSchema.optional(),
});
export type LinkRegistration = z.infer<typeof linkRegistrationSchema>;

const methods = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;
export const linkRequestSchema = z.strictObject({
  method: z.enum(methods).default("GET"),
  path: z.string().min(1).max(LINK_MAX_PATH).optional(),
  headers: z.record(z.string().min(1).max(64), z.string().max(LINK_MAX_REQUEST_HEADER_VALUE))
    .refine(value => Object.keys(value).length <= LINK_MAX_REQUEST_HEADERS).optional(),
  bodyBase64: z.string().max(maxBodyBase64).refine(value => base64Pattern.test(value)).optional(),
});
export type LinkRequest = z.infer<typeof linkRequestSchema>;

const linkStreamIdSchema = z.uuid().regex(/^[a-f0-9-]+$/u);

export const linkStreamOpenSchema = z.strictObject({
  action: z.literal("open"),
  kind: z.enum(["ws", "sse"]),
  path: z.string().min(1).max(LINK_MAX_PATH).optional(),
  protocols: z.array(z.string().min(1).max(LINK_MAX_STREAM_PROTOCOL_LENGTH).regex(protocolToken))
    .max(LINK_MAX_STREAM_PROTOCOLS).optional(),
  lastEventId: z.string().max(LINK_MAX_STREAM_EVENT_ID).refine(value => !/[\r\n\0]/u.test(value)).optional(),
}).superRefine((value, ctx) => {
  if (value.protocols && new Set(value.protocols).size !== value.protocols.length) {
    ctx.addIssue({ code: "custom", message: "Duplicate protocol." });
  }
  if (value.kind === "ws" && value.lastEventId !== undefined) {
    ctx.addIssue({ code: "custom", message: "lastEventId is only for SSE." });
  }
  if (value.kind === "sse" && value.protocols !== undefined) {
    ctx.addIssue({ code: "custom", message: "protocols are only for WebSocket." });
  }
});
export type LinkStreamOpen = z.infer<typeof linkStreamOpenSchema>;

export const linkStreamPollSchema = z.strictObject({
  action: z.literal("poll"),
  id: linkStreamIdSchema,
  timeoutMs: z.number().int().min(0).max(LINK_MAX_STREAM_POLL_WAIT_MS).optional(),
});
export type LinkStreamPoll = z.infer<typeof linkStreamPollSchema>;

export const linkStreamSendSchema = z.strictObject({
  action: z.literal("send"),
  id: linkStreamIdSchema,
  data: z.string().max(maxStreamBase64),
  binary: z.boolean(),
}).superRefine((value, ctx) => {
  if (value.binary) {
    if (value.data.length > maxStreamBase64 || !base64Pattern.test(value.data) || Buffer.byteLength(value.data, "base64") > LINK_MAX_STREAM_MESSAGE_BYTES) {
      ctx.addIssue({ code: "custom", message: "Invalid binary data." });
    }
  } else if (Buffer.byteLength(value.data) > LINK_MAX_STREAM_MESSAGE_BYTES) {
    ctx.addIssue({ code: "custom", message: "Message too large." });
  }
});
export type LinkStreamSend = z.infer<typeof linkStreamSendSchema>;

export const linkStreamCloseSchema = z.strictObject({
  action: z.literal("close"),
  id: linkStreamIdSchema,
  code: z.number().int().optional(),
  reason: z.string().max(123).optional(),
});
export type LinkStreamClose = z.infer<typeof linkStreamCloseSchema>;

export const linkStreamRequestSchema = z.discriminatedUnion("action", [
  linkStreamOpenSchema, linkStreamPollSchema, linkStreamSendSchema, linkStreamCloseSchema,
]);
export type LinkStreamRequest = z.infer<typeof linkStreamRequestSchema>;

export type LinkStreamEvent = Record<string, unknown>;

export type LinkReceipt = { readonly id: string; readonly title: string };
export type LinkBinding = { readonly id: SessionKey; readonly verify: () => Promise<void> };
export type LinkMetadata = {
  readonly id: string;
  readonly title: string;
  readonly status: "pending" | "active";
  readonly createdAt: number;
  readonly lastActivityAt: number;
  readonly idleExpiresAt: number;
  readonly expiresAt: number;
  readonly origin: string;
  readonly entryPath: string;
  readonly entryHash: string;
};
export type LinkActivity = {
  readonly id: string;
  readonly status: "pending" | "active";
  readonly inFlight: number;
  readonly requests: number;
  readonly failures: number;
  readonly lastRequestAt: number | null;
  readonly lastCompletedAt: number | null;
  readonly lastUpstreamStatus: number | null;
  readonly lastActivityAt: number;
  readonly idleExpiresAt: number;
  readonly expiresAt: number;
};
export type LinkTransportResponse = {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly contentType: string | null;
  readonly bodyBase64: string;
  readonly bodyBytes: number;
  readonly path: string;
};
export type LinkRequestOptions = { readonly loginKey: string; readonly signal?: AbortSignal; readonly workbenchOrigin?: string };

type Limits = {
  idleMs: number; absoluteMs: number; perSession: number; total: number;
  requestTimeoutMs: number; maxRedirects: number; maxRequestBytes: number; maxResponseBytes: number;
  maxInFlightPerLease: number; maxInFlightTotal: number; maxCookies: number; maxJarBytes: number; maxJarsPerLease: number;
  streamPollWaitMs: number; streamPollIdleMs: number;
};
export type LinkServiceOptions = Partial<Limits> & { readonly now?: () => number; readonly selfOrigins?: Iterable<string> };

type Cookie = { readonly name: string; readonly value: string; readonly path: string; readonly expiresAt?: number; readonly secure: boolean };
type ActivityStats = {
  inFlight: number; requests: number; failures: number;
  lastRequestAt: number | null; lastCompletedAt: number | null; lastUpstreamStatus: number | null;
};
type Lease = {
  readonly id: string; readonly sessionId: SessionKey; readonly origin: string;
  readonly entryPath: string; readonly entryHash: string; readonly title: string;
  readonly createdAt: number; readonly expiresAt: number;
  idleExpiresAt: number; lastActivityAt: number; status: "pending" | "active";
  readonly abort: AbortController; timer?: ReturnType<typeof setTimeout>;
  readonly jars: Map<string, Map<string, Cookie>>; readonly activity: ActivityStats;
  readonly streams: Set<LinkStream>;
};
type RawResponse = { readonly status: number; readonly headers: IncomingHttpHeaders; readonly body: Buffer };
type StreamUpstream = {
  send?: (kind: "text" | "binary", data: string | Buffer) => void;
  dispose?: (graceful?: { readonly code: number; readonly reason: string }) => void;
};
type LinkStream = {
  readonly id: string; readonly lease: Lease; readonly loginKey: string; readonly kind: "websocket" | "eventsource";
  readonly abort: AbortController;
  queue: { readonly event: LinkStreamEvent; readonly bytes: number }[];
  queuedBytes: number; waiters: (() => void)[]; released: boolean;
  upstream?: StreamUpstream;
  pollIdleTimer?: ReturnType<typeof setTimeout>; cleanupTimer?: ReturnType<typeof setTimeout>;
  retryMs: number; lastEventId: string;
};

const linkGone = () => new WebError(404, "link_not_found", "找不到这个链接，它可能已过期或关闭。");
const linkStopped = () => new WebError(503, "link_service_stopped", "链接服务已停止。");
const invalidRequest = (message = "链接请求参数不正确。") => new WebError(400, "invalid_request", message);
const originRefused = () => new WebError(403, "link_origin_refused", "无法预览该目标，请检查 HTTP(S) 地址、服务自身地址和来源配置。");
const redirectRefused = () => new WebError(502, "link_redirect_refused", "上游重定向到了未授权地址。");

const forbiddenRequestHeaders = new Set([
  "host", "connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection",
  "te", "trailer", "transfer-encoding", "upgrade", "content-length", "content-encoding", "accept-encoding",
  "cookie", "set-cookie", "set-cookie2", "authorization", "origin", "referer", "forwarded", "via", "x-omo-token",
]);
const forbiddenResponseHeaders = new Set([
  "set-cookie", "set-cookie2", "cookie", "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade", "content-length", "content-encoding",
  "location",
]);

function configError(reason: string): WebAccessConfigError {
  return new WebAccessConfigError("OMO_WEB_LINK_ORIGINS", cliTr(
    `${reason} 需要逗号分隔、规范化的 IPv4 回环或私网 HTTP origin（例如 http://127.0.0.1:5173）。`,
    `${reason} Use comma-separated canonical HTTP origins on IPv4 loopback/private addresses (for example http://127.0.0.1:5173).`,
  ));
}

export function isTrustedLinkHost(hostname: string): boolean {
  if (isIP(hostname) !== 4) return false;
  const octets = hostname.split(".").map(Number);
  if (octets.length !== 4 || octets.some(value => !Number.isInteger(value) || value < 0 || value > 255)) return false;
  const [first, second] = octets;
  return first === 127 || first === 10 || (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168);
}

function trustedOrigin(raw: string): string {
  const value = raw.trim();
  let url: URL;
  try { url = new URL(value); }
  catch { throw configError(`Invalid origin ${JSON.stringify(raw)}.`); }
  if (url.protocol !== "http:" || url.origin !== value || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash || url.port === "0" || !isTrustedLinkHost(url.hostname)) {
    throw configError(`Refused origin ${JSON.stringify(raw)}.`);
  }
  return url.origin;
}

export function parseLinkOrigins(raw: string | undefined | null): readonly string[] {
  if (raw === undefined || raw === null || raw.trim() === "") return [];
  const origins = new Set<string>();
  for (const part of raw.split(",")) {
    if (!part.trim()) throw configError("Empty origin entry.");
    origins.add(trustedOrigin(part));
  }
  return [...origins];
}

function defaultTitle(url: URL): string {
  return url.host;
}

function safeOrigin(url: URL): string {
  return url.origin;
}

function targetUrl(raw: string, origins: ReadonlySet<string>, self: ReadonlySet<string>): URL {
  let url: URL;
  try { url = new URL(raw.trim()); }
  catch { throw originRefused(); }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password || url.port === "0" ||
      (origins.size > 0 && !origins.has(url.origin)) ||
      self.has(url.origin)) throw originRefused();
  if (controlChars.test(url.href) || url.pathname.startsWith("//") || url.pathname.length + url.search.length > LINK_MAX_PATH) throw originRefused();
  return url;
}

function resolveRequestPath(lease: Lease, raw: string | undefined): string {
  const value = raw ?? lease.entryPath;
  if (value.length < 1 || value.length > LINK_MAX_PATH || controlChars.test(value) ||
      !value.startsWith("/") || value.includes("\\") || value.includes("#")) throw invalidRequest("链接路径无效。");
  let url: URL;
  try { url = new URL(value, lease.origin); }
  catch { throw invalidRequest("链接路径无效。"); }
  if (url.origin !== lease.origin || url.username || url.password) {
    throw invalidRequest("链接路径不能离开受信任源。");
  }
  return `${url.pathname || "/"}${url.search}`;
}

function normalizeHeaders(input: Record<string, string> | undefined): Record<string, string> {
  if (!input) return {};
  const entries = Object.entries(input);
  if (entries.length > LINK_MAX_REQUEST_HEADERS) throw invalidRequest("请求头过多。");
  const result: Record<string, string> = {};
  const seen = new Set<string>();
  let bytes = 0;
  for (const [rawName, value] of entries) {
    if (!headerName.test(rawName)) throw invalidRequest("请求头名称无效。");
    const name = rawName.toLowerCase();
    if (seen.has(name)) throw invalidRequest("请求头重复。");
    if (forbiddenRequestHeaders.has(name) || name.startsWith("sec-") || name.startsWith("x-forwarded-") ||
        name.startsWith("x-omo-") || name.startsWith("proxy-")) throw invalidRequest("此请求头不能转发。");
    if (typeof value !== "string" || value.length > LINK_MAX_REQUEST_HEADER_VALUE ||
        /[\p{Cc}\p{Cf}]/u.test(value)) throw invalidRequest("请求头值无效。");
    for (const character of value) {
      if ((character.codePointAt(0) ?? 0) > 255) throw invalidRequest("请求头值无效。");
    }
    bytes += Buffer.byteLength(name) + Buffer.byteLength(value) + 4;
    if (bytes > LINK_MAX_REQUEST_HEADER_BYTES) throw invalidRequest("请求头过大。");
    seen.add(name);
    result[name] = value;
  }
  return result;
}

function decodeBody(value: string | undefined, method: string, limit: number): Buffer | undefined {
  if (value === undefined) return undefined;
  const bytes = Buffer.from(value, "base64");
  if (bytes.length > limit) throw new WebError(413, "request_too_large", "请求体超过上限。");
  if ((method === "GET" || method === "HEAD") && bytes.length > 0) throw invalidRequest("GET/HEAD 不能携带请求体。");
  return bytes;
}

function stripEntityHeaders(headers: Record<string, string>): Record<string, string> {
  const next = { ...headers };
  delete next["content-type"];
  delete next["content-length"];
  return next;
}

function headerValue(headers: IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name];
  if (Array.isArray(value)) return value[0];
  return value;
}

function defaultCookiePath(requestPath: string): string {
  const index = requestPath.lastIndexOf("/");
  if (index <= 0) return "/";
  return requestPath.slice(0, index) || "/";
}

function cookiePathMatches(requestPath: string, cookiePath: string): boolean {
  if (requestPath === cookiePath) return true;
  if (!requestPath.startsWith(cookiePath)) return false;
  return cookiePath.endsWith("/") || requestPath[cookiePath.length] === "/";
}

function decompress(kind: "gzip" | "deflate" | "br", data: Buffer, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const callback = (error: Error | null, result: Buffer) => error ? reject(error) : resolve(result);
    const options = { maxOutputLength: limit };
    if (kind === "gzip") gunzip(data, options, callback);
    else if (kind === "deflate") inflate(data, options, callback);
    else brotliDecompress(data, options, callback);
  });
}

async function decodeResponseBody(body: Buffer, encoding: string | undefined, limit: number): Promise<Buffer> {
  if (!encoding) return body;
  const values = encoding.split(",").map(value => value.trim().toLowerCase()).filter(Boolean);
  if (values.length === 0 || (values.length === 1 && values[0] === "identity")) return body;
  if (values.length !== 1) throw new WebError(502, "link_upstream_encoding", "上游返回了不支持的压缩编码。");
  const kind = values[0] === "gzip" || values[0] === "x-gzip" ? "gzip"
    : values[0] === "deflate" ? "deflate" : values[0] === "br" ? "br" : undefined;
  if (!kind) throw new WebError(502, "link_upstream_encoding", "上游返回了不支持的压缩编码。");
  try {
    const decoded = await decompress(kind, body, limit);
    if (decoded.length > limit) throw new WebError(502, "link_response_too_large", "上游响应超过大小限制。");
    return decoded;
  } catch (error) {
    if (error instanceof WebError) throw error;
    if (error instanceof Error && "code" in error && error.code === "ERR_BUFFER_TOO_LARGE") {
      throw new WebError(502, "link_response_too_large", "上游响应超过大小限制。");
    }
    throw new WebError(502, "link_upstream_invalid", "上游响应无法解压。");
  }
}

export class LinkService {
  readonly #origins: ReadonlySet<string>;
  readonly #selfOrigins = new Set<string>();
  readonly #leases = new Map<string, Lease>();
  readonly #streams = new Map<string, LinkStream>();
  readonly #limits: Limits;
  readonly #now: () => number;
  #inFlightTotal = 0;
  #stopped = false;

  constructor(origins: readonly string[], options: LinkServiceOptions = {}) {
    this.#origins = new Set(origins.map(trustedOrigin));
    this.#limits = {
      idleMs: LINK_IDLE_MS, absoluteMs: LINK_ABSOLUTE_MS, perSession: LINK_PER_SESSION, total: LINK_TOTAL,
      requestTimeoutMs: LINK_UPSTREAM_TIMEOUT_MS, maxRedirects: LINK_MAX_REDIRECTS,
      maxRequestBytes: LINK_MAX_REQUEST_BYTES, maxResponseBytes: LINK_MAX_RESPONSE_BYTES,
      maxInFlightPerLease: LINK_MAX_IN_FLIGHT_PER_LEASE, maxInFlightTotal: LINK_MAX_IN_FLIGHT_TOTAL,
      maxCookies: LINK_MAX_COOKIES, maxJarBytes: LINK_MAX_JAR_BYTES, maxJarsPerLease: LINK_MAX_JARS_PER_LEASE,
      streamPollWaitMs: LINK_MAX_STREAM_POLL_WAIT_MS, streamPollIdleMs: LINK_MAX_STREAM_POLL_IDLE_MS,
      ...Object.fromEntries(Object.entries(options).filter(([key, value]) => key !== "now" && key !== "selfOrigins" && value !== undefined)),
    } as Limits;
    this.#now = options.now ?? Date.now;
    if (options.selfOrigins) this.setSelfOrigins(options.selfOrigins);
  }

  setSelfOrigins(origins: Iterable<string>): void {
    this.#selfOrigins.clear();
    for (const origin of origins) {
      try {
        const url = new URL(origin);
        this.#selfOrigins.add(url.origin);
        if (url.hostname === "127.0.0.1" || url.hostname === "[::1]") {
          url.hostname = "localhost";
          this.#selfOrigins.add(url.origin);
        }
      }
      catch {}
    }
  }

  isSelfOrigin(origin: string): boolean {
    return this.#selfOrigins.has(origin);
  }

  #assertNotSelf(origin: string, requestOrigin?: string): void {
    if (this.#selfOrigins.has(origin) || (requestOrigin !== undefined && origin === requestOrigin)) throw originRefused();
  }

  #schedule(lease: Lease): void {
    if (lease.timer) clearTimeout(lease.timer);
    if (this.#stopped || this.#leases.get(lease.id) !== lease) return;
    const now = this.#now();
    const deadline = Math.min(lease.idleExpiresAt, lease.expiresAt);
    const delay = Math.max(0, Math.min(0x7fffffff, deadline - now));
    lease.timer = setTimeout(() => {
      lease.timer = undefined;
      if (this.#leases.get(lease.id) !== lease) return;
      const current = this.#now();
      if (current >= Math.min(lease.idleExpiresAt, lease.expiresAt)) this.#remove(lease, linkGone());
      else this.#schedule(lease);
    }, delay);
    lease.timer.unref?.();
  }

  #remove(lease: Lease, reason: WebError): void {
    if (this.#leases.get(lease.id) !== lease) return;
    this.#leases.delete(lease.id);
    if (lease.timer) clearTimeout(lease.timer);
    lease.timer = undefined;
    const streamReason = reason.code === "link_service_stopped" ? "stopped" : "link_closed";
    for (const stream of [...lease.streams]) this.#terminateStream(stream, streamReason);
    lease.jars.clear();
    if (!lease.abort.signal.aborted) lease.abort.abort(reason);
  }

  #pruneExpired(now: number): void {
    for (const lease of [...this.#leases.values()]) {
      if (now >= lease.expiresAt || now >= lease.idleExpiresAt) this.#remove(lease, linkGone());
    }
  }

  #get(sessionId: SessionKey, rawId: string): Lease {
    if (this.#stopped) throw linkStopped();
    this.#pruneExpired(this.#now());
    const id = linkIdSchema.safeParse(rawId);
    if (!id.success) throw linkGone();
    const lease = this.#leases.get(id.data);
    if (!lease || lease.sessionId !== sessionId) throw linkGone();
    return lease;
  }

  #metadata(lease: Lease): LinkMetadata {
    return {
      id: lease.id, title: lease.title, status: lease.status, createdAt: lease.createdAt,
      lastActivityAt: lease.lastActivityAt, idleExpiresAt: lease.idleExpiresAt, expiresAt: lease.expiresAt,
      origin: lease.origin, entryPath: lease.entryPath, entryHash: lease.entryHash,
    };
  }

  async register(input: LinkRegistration, binding: LinkBinding, signal?: AbortSignal): Promise<LinkReceipt> {
    if (this.#stopped) throw linkStopped();
    const parsed = linkRegistrationSchema.parse(input);
    const url = targetUrl(parsed.url, this.#origins, this.#selfOrigins);
    signal?.throwIfAborted();
    await binding.verify();
    if (this.#stopped) throw linkStopped();
    signal?.throwIfAborted();
    const now = this.#now();
    this.#pruneExpired(now);
    let sessionCount = 0;
    for (const lease of this.#leases.values()) if (lease.sessionId === binding.id) sessionCount++;
    if (sessionCount >= this.#limits.perSession || this.#leases.size >= this.#limits.total) {
      throw new WebError(429, "link_limit_reached", "活动链接数量已达上限。");
    }
    const id = linkIdSchema.parse(crypto.randomUUID());
    const title = parsed.title ?? defaultTitle(url);
    const lease: Lease = {
      id, sessionId: binding.id, origin: safeOrigin(url), title,
      entryPath: `${url.pathname || "/"}${url.search}`, entryHash: url.hash,
      createdAt: now, expiresAt: now + this.#limits.absoluteMs,
      idleExpiresAt: now + Math.min(this.#limits.idleMs, this.#limits.absoluteMs),
      lastActivityAt: now, status: "pending", abort: new AbortController(), jars: new Map(), streams: new Set(),
      activity: { inFlight: 0, requests: 0, failures: 0, lastRequestAt: null, lastCompletedAt: null, lastUpstreamStatus: null },
    };
    this.#leases.set(id, lease);
    this.#schedule(lease);
    return { id, title };
  }

  sessionForLink(id: string): SessionKey {
    this.#pruneExpired(this.#now());
    const lease = this.#leases.get(id);
    if (!lease) throw linkGone();
    return lease.sessionId;
  }

  metadata(sessionId: SessionKey, rawId: string): LinkMetadata {
    return this.#metadata(this.#get(sessionId, rawId));
  }

  activity(sessionId: SessionKey, rawId: string): LinkActivity {
    const lease = this.#get(sessionId, rawId);
    const { inFlight, requests, failures, lastRequestAt, lastCompletedAt, lastUpstreamStatus } = lease.activity;
    return { id: lease.id, status: lease.status, inFlight, requests, failures, lastRequestAt, lastCompletedAt,
      lastUpstreamStatus, lastActivityAt: lease.lastActivityAt, idleExpiresAt: lease.idleExpiresAt, expiresAt: lease.expiresAt };
  }

  extend(sessionId: SessionKey, rawId: string): LinkMetadata {
    const lease = this.#get(sessionId, rawId);
    lease.idleExpiresAt = Math.min(this.#now() + this.#limits.idleMs, lease.expiresAt);
    this.#schedule(lease);
    return this.#metadata(lease);
  }

  close(sessionId: SessionKey, rawId: string): { readonly id: string; readonly closed: true } {
    const lease = this.#get(sessionId, rawId);
    this.#remove(lease, linkGone());
    return { id: lease.id, closed: true };
  }

  revokeLogin(loginKey: string): void {
    for (const lease of this.#leases.values()) lease.jars.delete(loginKey);
    for (const stream of [...this.#streams.values()]) {
      if (stream.loginKey === loginKey) this.#terminateStream(stream, "logout");
    }
  }

  revokeSession(sessionId: SessionKey): number {
    let count = 0;
    for (const lease of [...this.#leases.values()]) {
      if (lease.sessionId !== sessionId) continue;
      this.#remove(lease, linkGone());
      count++;
    }
    return count;
  }

  stop(): void {
    if (this.#stopped) return;
    this.#stopped = true;
    for (const lease of [...this.#leases.values()]) this.#remove(lease, linkStopped());
    for (const stream of [...this.#streams.values()]) this.#terminateStream(stream, "stopped");
    for (const stream of [...this.#streams.values()]) this.#forgetStream(stream);
    this.#streams.clear();
    this.#leases.clear();
    this.#inFlightTotal = 0;
  }

  #jar(lease: Lease, loginKey: string): Map<string, Cookie> {
    let jar = lease.jars.get(loginKey);
    if (jar) {
      lease.jars.delete(loginKey);
      lease.jars.set(loginKey, jar);
      return jar;
    }
    while (lease.jars.size >= this.#limits.maxJarsPerLease) {
      const oldest = lease.jars.keys().next().value;
      if (oldest === undefined) break;
      lease.jars.delete(oldest);
    }
    jar = new Map();
    lease.jars.set(loginKey, jar);
    return jar;
  }

  #cookieHeader(jar: Map<string, Cookie>, requestPath: string, now: number): string {
    const selected: Cookie[] = [];
    for (const [key, cookie] of jar) {
      if (cookie.expiresAt !== undefined && cookie.expiresAt <= now) { jar.delete(key); continue; }
      if (cookie.secure || !cookiePathMatches(requestPath, cookie.path)) continue;
      selected.push(cookie);
    }
    selected.sort((a, b) => b.path.length - a.path.length || a.name.localeCompare(b.name));
    let header = "";
    let bytes = 0;
    for (const cookie of selected) {
      const part = `${cookie.name}=${cookie.value}`;
      const extra = bytes ? 2 : 0;
      if (bytes + extra + Buffer.byteLength(part) > this.#limits.maxJarBytes) break;
      header += `${bytes ? "; " : ""}${part}`;
      bytes += extra + Buffer.byteLength(part);
    }
    return header;
  }

  #jarBytes(jar: Map<string, Cookie>): number {
    let total = 0;
    for (const cookie of jar.values()) total += Buffer.byteLength(cookie.name) + Buffer.byteLength(cookie.value) + Buffer.byteLength(cookie.path) + 8;
    return total;
  }

  #storeCookies(jar: Map<string, Cookie>, value: string | string[] | undefined, requestPath: string, host: string, now: number): void {
    if (!value) return;
    const headers = (Array.isArray(value) ? value : [value]).slice(0, 64);
    for (const header of headers) {
      if (typeof header !== "string" || header.length > 8192) continue;
      const parts = header.split(";");
      const pair = parts.shift()?.trim() ?? "";
      const separator = pair.indexOf("=");
      if (separator <= 0) continue;
      const name = pair.slice(0, separator).trim();
      const cookieValueText = pair.slice(separator + 1).trim();
      if (!cookieName.test(name) || cookieValueText.length > 4096 || !cookieValue.test(cookieValueText)) continue;
      let path = defaultCookiePath(requestPath);
      let expires: number | undefined;
      let maxAgeDeadline: number | undefined;
      let secure = false;
      let domainAllowed = true;
      for (const raw of parts) {
        const index = raw.indexOf("=");
        const attr = (index < 0 ? raw : raw.slice(0, index)).trim().toLowerCase();
        const attrValue = (index < 0 ? "" : raw.slice(index + 1)).trim();
        if (attr === "max-age") {
          if (!/^-?\d+$/u.test(attrValue)) continue;
          const seconds = Number(attrValue);
          if (!Number.isSafeInteger(seconds)) continue;
          maxAgeDeadline = now + Math.min(seconds * 1000, 365 * 24 * 60 * 60 * 1000);
        } else if (attr === "expires") {
          const parsed = Date.parse(attrValue);
          if (Number.isFinite(parsed)) expires = parsed;
        } else if (attr === "path") {
          if (attrValue.startsWith("/") && attrValue.length <= 1024 && !controlChars.test(attrValue)) path = attrValue;
        } else if (attr === "domain") {
          const domain = attrValue.toLowerCase().replace(/^\./u, "");
          if (domain !== host.toLowerCase()) domainAllowed = false;
        } else if (attr === "secure") {
          secure = true;
        }
      }
      if (!domainAllowed) continue;
      const key = `${name}\0${path}`;
      const expiresAt = maxAgeDeadline ?? expires;
      jar.delete(key);
      if (expiresAt !== undefined && expiresAt <= now) continue;
      while (jar.size >= this.#limits.maxCookies) {
        const oldest = jar.keys().next().value;
        if (oldest === undefined) break;
        jar.delete(oldest);
      }
      const cookie: Cookie = { name, value: cookieValueText, path, secure, ...(expiresAt === undefined ? {} : { expiresAt }) };
      jar.set(key, cookie);
      while (jar.size > 1 && this.#jarBytes(jar) > this.#limits.maxJarBytes) {
        const oldest = jar.keys().next().value;
        if (oldest === undefined) break;
        jar.delete(oldest);
      }
      if (this.#jarBytes(jar) > this.#limits.maxJarBytes) jar.delete(key);
    }
  }

  async request(sessionId: SessionKey, rawId: string, input: LinkRequest, options: LinkRequestOptions): Promise<LinkTransportResponse> {
    const lease = this.#get(sessionId, rawId);
    this.#assertNotSelf(lease.origin, options.workbenchOrigin);
    if (!options.loginKey || options.loginKey.length > 256) throw new WebError(500, "invalid_login", "无法识别当前登录。");
    const parsed = linkRequestSchema.parse(input);
    const method = parsed.method;
    const path = resolveRequestPath(lease, parsed.path);
    const headers = normalizeHeaders(parsed.headers);
    const body = decodeBody(parsed.bodyBase64, method, this.#limits.maxRequestBytes);
    if (lease.activity.inFlight >= this.#limits.maxInFlightPerLease || this.#inFlightTotal >= this.#limits.maxInFlightTotal) {
      throw new WebError(429, "link_busy", "链接请求过多，请稍候重试。");
    }
    const now = this.#now();
    const firstOpen = lease.status === "pending";
    lease.status = "active";
    lease.lastActivityAt = now;
    if (firstOpen) {
      lease.idleExpiresAt = Math.min(now + this.#limits.idleMs, lease.expiresAt);
      this.#schedule(lease);
    }
    lease.activity.inFlight++;
    lease.activity.requests++;
    lease.activity.lastRequestAt = now;
    this.#inFlightTotal++;
    let finished = false;
    try {
      const response = await this.#fetchUpstream(lease, method, path, headers, body, options);
      if (lease.abort.signal.aborted) throw lease.abort.signal.reason instanceof WebError ? lease.abort.signal.reason : linkGone();
      if (this.#leases.get(lease.id) !== lease) throw linkGone();
      finished = true;
      lease.activity.lastCompletedAt = this.#now();
      lease.activity.lastUpstreamStatus = response.status;
      return response;
    } finally {
      lease.activity.inFlight = Math.max(0, lease.activity.inFlight - 1);
      this.#inFlightTotal = Math.max(0, this.#inFlightTotal - 1);
      if (!finished) {
        lease.activity.failures++;
        lease.activity.lastCompletedAt = this.#now();
      }
    }
  }

  #jsonBytes(value: unknown): number {
    try { return Buffer.byteLength(JSON.stringify(value)); } catch { return Infinity; }
  }

  #touchPollIdle(stream: LinkStream): void {
    if (stream.pollIdleTimer) clearTimeout(stream.pollIdleTimer);
    stream.pollIdleTimer = undefined;
    if (stream.released || this.#stopped) return;
    stream.pollIdleTimer = setTimeout(() => {
      stream.pollIdleTimer = undefined;
      if (!stream.released) this.#finishStream(stream, [], false);
    }, this.#limits.streamPollIdleMs);
    stream.pollIdleTimer.unref?.();
  }

  #scheduleStreamCleanup(stream: LinkStream): void {
    if (stream.cleanupTimer) clearTimeout(stream.cleanupTimer);
    stream.cleanupTimer = setTimeout(() => this.#forgetStream(stream), 5000);
    stream.cleanupTimer.unref?.();
  }

  #forgetStream(stream: LinkStream): void {
    if (stream.pollIdleTimer) clearTimeout(stream.pollIdleTimer);
    if (stream.cleanupTimer) clearTimeout(stream.cleanupTimer);
    stream.pollIdleTimer = undefined;
    stream.cleanupTimer = undefined;
    if (this.#streams.get(stream.id) === stream) this.#streams.delete(stream.id);
  }

  #wakeStream(stream: LinkStream): void {
    for (const wake of stream.waiters.splice(0)) wake();
  }

  #pushStreamEvent(stream: LinkStream, event: LinkStreamEvent): boolean {
    if (stream.released) return false;
    const bytes = this.#jsonBytes(event);
    if (!Number.isFinite(bytes) || bytes > LINK_MAX_STREAM_EVENT_BYTES) {
      stream.queue = [];
      stream.queuedBytes = 0;
      this.#finishStream(stream, [
        { type: "error", fatal: true, code: "link_stream_message_too_large", message: "Stream message exceeds the Web UI limit." },
        { type: "close", code: 1009, reason: "message too large", wasClean: false },
      ], true);
      return false;
    }
    if (stream.queue.length >= LINK_MAX_STREAM_QUEUE_EVENTS || stream.queuedBytes + bytes > LINK_MAX_STREAM_BUFFER_BYTES) {
      stream.queue = [];
      stream.queuedBytes = 0;
      this.#finishStream(stream, [
        { type: "error", fatal: true, code: "link_stream_overflow", message: "Stream buffer exceeded." },
        { type: "close", code: 1009, reason: "overflow", wasClean: false },
      ], true);
      return false;
    }
    stream.queue.push({ event, bytes });
    stream.queuedBytes += bytes;
    this.#wakeStream(stream);
    return true;
  }

  #finishStream(stream: LinkStream, terminals: LinkStreamEvent[], failed: boolean, graceful?: { readonly code: number; readonly reason: string }): void {
    if (stream.released) return;
    for (const event of terminals) {
      const bytes = this.#jsonBytes(event);
      if (!Number.isFinite(bytes) || stream.queuedBytes + bytes > LINK_MAX_STREAM_BUFFER_BYTES) continue;
      stream.queue.push({ event, bytes });
      stream.queuedBytes += bytes;
    }
    stream.released = true;
    if (stream.pollIdleTimer) clearTimeout(stream.pollIdleTimer);
    stream.pollIdleTimer = undefined;
    stream.lease.streams.delete(stream);
    const now = this.#now();
    stream.lease.activity.inFlight = Math.max(0, stream.lease.activity.inFlight - 1);
    this.#inFlightTotal = Math.max(0, this.#inFlightTotal - 1);
    stream.lease.activity.lastCompletedAt = now;
    if (failed) stream.lease.activity.failures++;
    stream.lease.lastActivityAt = now;
    const upstream = stream.upstream;
    stream.upstream = undefined;
    if (graceful) {
      upstream?.dispose?.(graceful);
    } else {
      if (!stream.abort.signal.aborted) stream.abort.abort(linkGone());
      upstream?.dispose?.();
    }
    this.#wakeStream(stream);
    this.#scheduleStreamCleanup(stream);
  }

  #terminateStream(stream: LinkStream, reason: "link_closed" | "logout" | "stopped"): void {
    if (stream.released) return;
    stream.queue.length = 0;
    stream.queuedBytes = 0;
    const message = reason === "logout" ? "Signed out." : reason === "stopped" ? "Link service stopped." : "Link closed.";
    const closeReason = reason === "link_closed" ? "link closed" : reason;
    this.#finishStream(stream, [
      { type: "error", fatal: true, code: "link_closed", message },
      { type: "close", code: stream.kind === "websocket" ? 1001 : 1006, reason: closeReason, wasClean: false },
    ], false);
  }

  #failStream(stream: LinkStream, error: unknown): void {
    if (stream.released) return;
    const web = error instanceof WebError ? error : new WebError(502, "link_upstream_unreachable", "无法连接上游应用。");
    if (stream.kind === "websocket" || web.code === "link_redirect_refused" || web.code === "link_redirect_limit") {
      this.#finishStream(stream, [
        { type: "error", fatal: true, code: web.code, message: web.message },
        { type: "close", code: 1006, reason: stream.kind === "websocket" ? "" : "response", wasClean: false },
      ], true);
    } else {
      this.#finishStream(stream, [{ type: "error", retry: stream.retryMs }], true);
    }
  }

  #streamFor(lease: Lease, loginKey: string, id: string): LinkStream {
    const stream = this.#streams.get(id);
    if (!stream || stream.lease !== lease || stream.loginKey !== loginKey) {
      throw new WebError(404, "link_stream_not_found", "链接流不存在或已关闭。");
    }
    return stream;
  }

  #drainStream(stream: LinkStream): LinkStreamEvent[] {
    const events: LinkStreamEvent[] = [];
    let total = 2;
    while (stream.queue.length > 0 && events.length < LINK_MAX_STREAM_POLL_EVENTS) {
      const next = stream.queue[0]!;
      if (events.length > 0 && total + next.bytes + 1 > LINK_MAX_STREAM_POLL_BYTES) break;
      stream.queue.shift();
      stream.queuedBytes -= next.bytes;
      total += next.bytes + (events.length > 0 ? 1 : 0);
      events.push(next.event);
    }
    if (stream.released && stream.queue.length === 0) this.#forgetStream(stream);
    return events;
  }

  openStream(sessionId: SessionKey, rawId: string, input: LinkStreamOpen, options: LinkRequestOptions): { readonly id: string } {
    const lease = this.#get(sessionId, rawId);
    this.#assertNotSelf(lease.origin, options.workbenchOrigin);
    if (!options.loginKey || options.loginKey.length > 256) throw new WebError(500, "invalid_login", "无法识别当前登录。");
    const parsed = linkStreamOpenSchema.parse(input);
    const path = resolveRequestPath(lease, parsed.path);
    const now = this.#now();
    let active = 0;
    for (const stream of this.#streams.values()) if (!stream.released) active++;
    if (lease.activity.inFlight >= this.#limits.maxInFlightPerLease || this.#inFlightTotal >= this.#limits.maxInFlightTotal ||
        lease.streams.size >= LINK_MAX_STREAMS_PER_LEASE || active >= LINK_MAX_STREAMS_TOTAL) {
      throw new WebError(429, "link_busy", "链接请求过多，请稍候重试。");
    }
    if (this.#streams.size >= LINK_MAX_STREAMS_TOTAL * 4) {
      for (const stream of [...this.#streams.values()]) if (stream.released) this.#forgetStream(stream);
    }
    const firstOpen = lease.status === "pending";
    lease.status = "active";
    lease.lastActivityAt = now;
    if (firstOpen) {
      lease.idleExpiresAt = Math.min(now + this.#limits.idleMs, lease.expiresAt);
      this.#schedule(lease);
    }
    lease.activity.inFlight++;
    lease.activity.requests++;
    lease.activity.lastRequestAt = now;
    this.#inFlightTotal++;
    const id = linkIdSchema.parse(crypto.randomUUID());
    const stream: LinkStream = {
      id, lease, loginKey: options.loginKey, kind: parsed.kind === "ws" ? "websocket" : "eventsource",
      abort: new AbortController(), queue: [], queuedBytes: 0, waiters: [], released: false,
      retryMs: 3000, lastEventId: parsed.lastEventId ?? "",
    };
    this.#streams.set(id, stream);
    lease.streams.add(stream);
    this.#touchPollIdle(stream);
    void this.#runStream(stream, parsed, path, options).catch(error => this.#failStream(stream, error));
    return { id };
  }

  async pollStream(sessionId: SessionKey, rawId: string, input: LinkStreamPoll,
    options: Pick<LinkRequestOptions, "loginKey" | "workbenchOrigin" | "signal">): Promise<{ readonly events: LinkStreamEvent[] }> {
    const lease = this.#get(sessionId, rawId);
    this.#assertNotSelf(lease.origin, options.workbenchOrigin);
    if (!options.loginKey || options.loginKey.length > 256) throw new WebError(500, "invalid_login", "无法识别当前登录。");
    const parsed = linkStreamPollSchema.parse(input);
    const stream = this.#streamFor(lease, options.loginKey, parsed.id);
    if (stream.waiters.length) throw new WebError(429, "link_busy", "此连接已有等待中的请求。");
    if (stream.released && stream.queue.length === 0) {
      this.#forgetStream(stream);
      throw new WebError(404, "link_stream_not_found", "链接流不存在或已关闭。");
    }
    this.#touchPollIdle(stream);
    const immediate = this.#drainStream(stream);
    if (immediate.length > 0) return { events: immediate };
    const timeoutMs = parsed.timeoutMs ?? this.#limits.streamPollWaitMs;
    if (timeoutMs <= 0) return { events: [] };
    // Waiting for the server is not an idle client; reap only between polls.
    clearTimeout(stream.pollIdleTimer);
    await new Promise<void>(resolve => {
      let settled = false;
      const wake = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        stream.waiters = stream.waiters.filter(item => item !== wake);
        options.signal?.removeEventListener("abort", wake);
        resolve();
      };
      const timer = setTimeout(wake, timeoutMs);
      timer.unref?.();
      stream.waiters.push(wake);
      options.signal?.addEventListener("abort", wake, { once: true });
      if (options.signal?.aborted) wake();
    });
    this.#touchPollIdle(stream);
    if (options.signal?.aborted) return { events: stream.released ? this.#drainStream(stream).filter(e => e.type === "close" || e.type === "error") : [] };
    const events = this.#drainStream(stream);
    if (events.length === 0 && stream.released) {
      this.#forgetStream(stream);
      throw new WebError(404, "link_stream_not_found", "链接流不存在或已关闭。");
    }
    return { events };
  }

  sendStream(sessionId: SessionKey, rawId: string, input: LinkStreamSend,
    options: Pick<LinkRequestOptions, "loginKey" | "workbenchOrigin">): { readonly ok: true } {
    const lease = this.#get(sessionId, rawId);
    this.#assertNotSelf(lease.origin, options.workbenchOrigin);
    if (!options.loginKey || options.loginKey.length > 256) throw new WebError(500, "invalid_login", "无法识别当前登录。");
    const parsed = linkStreamSendSchema.parse(input);
    const stream = this.#streamFor(lease, options.loginKey, parsed.id);
    if (stream.released) throw new WebError(404, "link_stream_not_found", "链接流不存在或已关闭。");
    if (stream.kind !== "websocket" || !stream.upstream?.send) throw new WebError(400, "link_stream_kind", "此链接流不支持发送消息。");
    const data = parsed.binary ? Buffer.from(parsed.data, "base64") : parsed.data;
    stream.upstream.send(parsed.binary ? "binary" : "text", data);
    lease.lastActivityAt = this.#now();
    return { ok: true };
  }

  closeStream(sessionId: SessionKey, rawId: string, input: LinkStreamClose,
    options: Pick<LinkRequestOptions, "loginKey" | "workbenchOrigin">): { readonly ok: true } {
    const lease = this.#get(sessionId, rawId);
    this.#assertNotSelf(lease.origin, options.workbenchOrigin);
    if (!options.loginKey || options.loginKey.length > 256) throw new WebError(500, "invalid_login", "无法识别当前登录。");
    const parsed = linkStreamCloseSchema.parse(input);
    const stream = this.#streams.get(parsed.id);
    if (!stream) return { ok: true };
    if (stream.lease !== lease || stream.loginKey !== options.loginKey) throw new WebError(404, "link_stream_not_found", "链接流不存在或已关闭。");
    if (stream.released) return { ok: true };
    if (stream.kind === "websocket") {
      const code = parsed.code ?? 1000;
      const reason = parsed.reason ?? "";
      if (!(code === 1000 || (code >= 3000 && code <= 4999))) throw invalidRequest("关闭代码无效。");
      if (Buffer.byteLength(reason) > 123) throw invalidRequest("关闭原因过长。");
      this.#finishStream(stream, [{ type: "close", code, reason, wasClean: true }], false, { code, reason });
    } else {
      this.#finishStream(stream, [], false);
    }
    lease.lastActivityAt = this.#now();
    return { ok: true };
  }

  async #runStream(stream: LinkStream, input: LinkStreamOpen, path: string, options: LinkRequestOptions): Promise<void> {
    if (input.kind === "sse") await this.#runEventSource(stream, input, path, options);
    else await this.#runWebSocket(stream, input, path, options);
  }

  async #runWebSocket(stream: LinkStream, input: LinkStreamOpen, path: string, options: LinkRequestOptions): Promise<void> {
    const lease = stream.lease;
    if (stream.released) return;
    let url: URL;
    try { url = new URL(path, lease.origin); } catch { throw invalidRequest("链接路径无效。"); }
    if (url.origin !== lease.origin || url.username || url.password) throw redirectRefused();
    this.#assertNotSelf(url.origin, options.workbenchOrigin);
    const jar = this.#jar(lease, stream.loginKey);
    const cookie = this.#cookieHeader(jar, url.pathname || "/", this.#now());
    const headers: Record<string, string> = { origin: lease.origin };
    if (cookie) headers.cookie = cookie;
    const Socket = globalThis.WebSocket as typeof WebSocket & (new (url: string, options: Bun.WebSocketOptions) => WebSocket);
    let ws: (WebSocket & { terminate?: () => void }) | undefined;
    try {
      const protocol = url.protocol === "https:" ? "wss:" : "ws:";
      ws = new Socket(`${protocol}//${url.host}${url.pathname || "/"}${url.search}`, { ...(input.protocols?.length ? { protocols: input.protocols } : {}), headers });
      ws.binaryType = "arraybuffer";
    } catch {
      this.#finishStream(stream, [
        { type: "error", fatal: true, code: "link_upstream_unreachable", message: "无法连接上游 WebSocket。" },
        { type: "close", code: 1006, reason: "", wasClean: false },
      ], true);
      return;
    }
    let errorSent = false;
    let opened = false;
    let disposed = false;
    let connectTimer: ReturnType<typeof setTimeout> | undefined;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    function clearTimers() {
      if (connectTimer) clearTimeout(connectTimer);
      if (settleTimer) clearTimeout(settleTimer);
      if (graceTimer) clearTimeout(graceTimer);
      connectTimer = settleTimer = graceTimer = undefined;
    }
    function emitError(code: string, message: string) {
      if (errorSent) return;
      errorSent = true;
      service.#pushStreamEvent(stream, { type: "error", fatal: true, code, message });
    }
    const service = this;
    function dispose(graceful?: { readonly code: number; readonly reason: string }) {
      if (disposed) return;
      disposed = true;
      clearTimers();
      ws?.removeEventListener("open", onOpen);
      ws?.removeEventListener("message", onMessage);
      ws?.removeEventListener("error", onError);
      ws?.removeEventListener("close", onClose);
      if (graceful) {
        try { ws?.close(graceful.code, graceful.reason); } catch {}
        graceTimer = setTimeout(() => { try { ws?.terminate?.(); } catch {} graceTimer = undefined; }, 1000);
        graceTimer.unref?.();
      } else {
        try { ws?.terminate?.(); } catch {}
        try { if (ws && ws.readyState <= 1) ws.close(); } catch {}
      }
    }
    function finish(terminals: LinkStreamEvent[], failed: boolean, graceful?: { readonly code: number; readonly reason: string }) {
      if (stream.released) return;
      service.#finishStream(stream, terminals, failed, graceful);
    }
    function tooLarge() {
      if (stream.released) return;
      emitError("link_stream_message_too_large", "上游消息超过上限。");
      finish([{ type: "close", code: 1009, reason: "message too large", wasClean: false }], true);
    }
    function onOpen() {
      if (stream.released || disposed) return;
      opened = true;
      if (connectTimer) { clearTimeout(connectTimer); connectTimer = undefined; }
      lease.activity.lastUpstreamStatus = 101;
      lease.lastActivityAt = service.#now();
      service.#pushStreamEvent(stream, { type: "open", protocol: ws?.protocol ?? "" });
    }
    function onMessage(event: MessageEvent) {
      if (stream.released || disposed) return;
      const data = event.data as unknown;
      if (typeof data === "string") {
        if (Buffer.byteLength(data) > LINK_MAX_STREAM_MESSAGE_BYTES) { tooLarge(); return; }
        lease.lastActivityAt = service.#now();
        service.#pushStreamEvent(stream, { type: "message", data });
      } else if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
        const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        if (bytes.byteLength > LINK_MAX_STREAM_MESSAGE_BYTES) { tooLarge(); return; }
        lease.lastActivityAt = service.#now();
        service.#pushStreamEvent(stream, { type: "message", data: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64"), binary: true });
      } else if (typeof Blob !== "undefined" && data instanceof Blob) {
        if (data.size > LINK_MAX_STREAM_MESSAGE_BYTES) { tooLarge(); return; }
        void data.arrayBuffer().then(buffer => {
          if (stream.released || disposed) return;
          service.#pushStreamEvent(stream, { type: "message", data: Buffer.from(buffer).toString("base64"), binary: true });
        }, () => undefined);
      }
    }
    function onError() {
      if (stream.released || disposed) return;
      emitError("link_upstream_unreachable", "无法连接上游 WebSocket。");
      if (!settleTimer) {
        settleTimer = setTimeout(() => {
          settleTimer = undefined;
          if (!stream.released) finish([{ type: "close", code: 1006, reason: "", wasClean: false }], true);
        }, 500);
        settleTimer.unref?.();
      }
    }
    function onClose(event: CloseEvent) {
      if (stream.released || disposed) return;
      if (settleTimer) { clearTimeout(settleTimer); settleTimer = undefined; }
      const code = Number.isInteger(event.code) && event.code >= 1000 ? event.code : 1006;
      const wasClean = !!event.wasClean && !errorSent;
      if (!wasClean) emitError("link_upstream_unreachable", "上游 WebSocket 已断开。");
      finish([{ type: "close", code, reason: typeof event.reason === "string" ? event.reason.slice(0, 123) : "", wasClean }], !wasClean);
    }
    stream.upstream = {
      send: (kind, data) => {
        if (!ws || ws.readyState !== 1) throw new WebError(409, "link_stream_not_open", "链接流尚未连接。");
        try { ws.send(kind === "text" ? data as string : data as Buffer); }
        catch { throw new WebError(502, "link_upstream_unreachable", "无法向上游发送消息。"); }
      },
      dispose,
    };
    ws.addEventListener("open", onOpen);
    ws.addEventListener("message", onMessage);
    ws.addEventListener("error", onError);
    ws.addEventListener("close", onClose);
    connectTimer = setTimeout(() => {
      connectTimer = undefined;
      if (stream.released || opened) return;
      emitError("link_upstream_timeout", "上游响应超时。");
      finish([{ type: "close", code: 1006, reason: "", wasClean: false }], true);
    }, this.#limits.requestTimeoutMs);
    connectTimer.unref?.();
  }

  async #runEventSource(stream: LinkStream, input: LinkStreamOpen, initialPath: string, options: LinkRequestOptions): Promise<void> {
    const lease = stream.lease;
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(new WebError(504, "link_upstream_timeout", "上游响应超时。")), this.#limits.requestTimeoutMs);
    timer.unref?.();
    const combined = new AbortController();
    const relay = (source: AbortSignal) => () => { if (!combined.signal.aborted) combined.abort(source.reason); };
    const relayStream = relay(stream.abort.signal);
    const relayTimeout = relay(timeout.signal);
    stream.abort.signal.addEventListener("abort", relayStream, { once: true });
    timeout.signal.addEventListener("abort", relayTimeout, { once: true });
    if (stream.abort.signal.aborted) combined.abort(stream.abort.signal.reason);
    else if (timeout.signal.aborted) combined.abort(timeout.signal.reason);
    let path = initialPath;
    let hops = 0;
    try {
      for (;;) {
        if (combined.signal.aborted) throw combined.signal.reason ?? new Error("aborted");
        let url: URL;
        try { url = new URL(path, lease.origin); } catch { throw invalidRequest("链接路径无效。"); }
        if (url.origin !== lease.origin || url.username || url.password) throw redirectRefused();
        this.#assertNotSelf(url.origin, options.workbenchOrigin);
        const jar = this.#jar(lease, stream.loginKey);
        const cookie = this.#cookieHeader(jar, url.pathname || "/", this.#now());
        const headers: Record<string, string> = {
          accept: "text/event-stream", "cache-control": "no-cache", "accept-encoding": "identity", connection: "close",
        };
        if (cookie) headers.cookie = cookie;
        if (stream.lastEventId) headers["last-event-id"] = stream.lastEventId;
        const result = await this.#streamOnce(url, headers, combined.signal);
        this.#storeCookies(jar, result.headers["set-cookie"], url.pathname || "/", url.hostname, this.#now());
        const redirect = result.status === 301 || result.status === 302 || result.status === 303 || result.status === 307 || result.status === 308;
        const location = headerValue(result.headers, "location");
        if (redirect && location !== undefined) {
          result.incoming.destroy();
          let next: URL;
          try { next = new URL(location, url); } catch { throw redirectRefused(); }
          if (next.protocol !== url.protocol || next.origin !== lease.origin || next.username || next.password) throw redirectRefused();
          this.#assertNotSelf(next.origin, options.workbenchOrigin);
          if (hops >= this.#limits.maxRedirects) throw new WebError(502, "link_redirect_limit", "上游重定向次数过多。");
          hops++;
          path = `${next.pathname || "/"}${next.search}`;
          continue;
        }
        clearTimeout(timer);
        const contentType = headerValue(result.headers, "content-type") ?? null;
        lease.activity.lastUpstreamStatus = result.status;
        const eventStream = result.status === 200 && contentType !== null &&
          contentType.split(";")[0]!.trim().toLowerCase() === "text/event-stream";
        if (!eventStream) {
          result.incoming.destroy();
          if (stream.released) return;
          this.#finishStream(stream, [
            { type: "error", fatal: true, code: "link_upstream_response", status: result.status, message: "上游未返回事件流。" },
            { type: "close", code: 1006, reason: "response", wasClean: false },
          ], true);
          return;
        }
        this.#pushStreamEvent(stream, { type: "open" });
        await this.#consumeSse(stream, result.incoming, combined.signal);
        return;
      }
    } catch (error) {
      if (stream.released) return;
      if (timeout.signal.aborted) {
        this.#finishStream(stream, [{ type: "error", retry: stream.retryMs }], true);
        return;
      }
      if (stream.abort.signal.aborted) return;
      const code = error instanceof WebError ? error.code : "link_upstream_unreachable";
      if (code === "link_redirect_refused" || code === "link_redirect_limit") {
        this.#finishStream(stream, [
          { type: "error", fatal: true, code, message: error instanceof WebError ? error.message : "上游重定向未授权。" },
          { type: "close", code: 1006, reason: "response", wasClean: false },
        ], true);
      } else {
        this.#finishStream(stream, [{ type: "error", retry: stream.retryMs }], true);
      }
    } finally {
      clearTimeout(timer);
      stream.abort.signal.removeEventListener("abort", relayStream);
      timeout.signal.removeEventListener("abort", relayTimeout);
    }
  }

  #consumeSse(stream: LinkStream, incoming: IncomingMessage, signal: AbortSignal): Promise<void> {
    return new Promise<void>(resolve => {
      const decoder = new TextDecoder();
      let settled = false;
      const state = { line: "", data: [] as string[], dataBytes: 0, event: "", pendingCR: false, first: true };
      function cleanup() {
        signal.removeEventListener("abort", onAbort);
        incoming.removeListener("data", onData);
        incoming.removeListener("end", onEnd);
        incoming.removeListener("error", onError);
        incoming.removeListener("aborted", onError);
        incoming.removeListener("close", onError);
      }
      function settle(events: LinkStreamEvent[] | undefined, failed = true) {
        if (settled) return;
        settled = true;
        cleanup();
        if (events && !stream.released) service.#finishStream(stream, events, failed);
        resolve();
      }
      function dispatch() {
        if (state.data.length === 0) { state.event = ""; return; }
        const event: LinkStreamEvent = { type: "message", data: state.data.join("\n") };
        if (state.event) event.event = state.event;
        event.lastEventId = stream.lastEventId;
        state.data = [];
        state.dataBytes = 0;
        state.event = "";
        service.#pushStreamEvent(stream, event);
      }
      function tooLarge() {
        settle([
          { type: "error", fatal: true, code: "link_stream_message_too_large", message: "上游事件超过上限。" },
          { type: "close", code: 1009, reason: "message too large", wasClean: false },
        ], true);
        incoming.destroy();
      }
      function consumeLine() {
        const line = state.line;
        state.line = "";
        if (line === "") { dispatch(); return; }
        if (line.charCodeAt(0) === 58) return;
        const colon = line.indexOf(":");
        const field = colon < 0 ? line : line.slice(0, colon);
        let value = colon < 0 ? "" : line.slice(colon + 1);
        if (value.startsWith(" ")) value = value.slice(1);
        if (field === "data") {
          state.data.push(value);
          state.dataBytes += Buffer.byteLength(value) + 1;
          if (state.dataBytes > LINK_MAX_STREAM_MESSAGE_BYTES) tooLarge();
        } else if (field === "event") {
          state.event = value.slice(0, 1024);
        } else if (field === "id") {
          if (!value.includes("\0")) stream.lastEventId = value.slice(0, LINK_MAX_STREAM_EVENT_ID);
        } else if (field === "retry" && /^[0-9]+$/u.test(value)) {
          const ms = Number(value);
          if (Number.isSafeInteger(ms)) stream.retryMs = Math.max(0, Math.min(ms, 60_000));
        }
      }
      function feed(text: string) {
        if (state.first) {
          state.first = false;
          if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
        }
        for (let i = 0; i < text.length && !settled && !stream.released; i++) {
          const ch = text[i]!;
          if (state.pendingCR) { state.pendingCR = false; if (ch === "\n") continue; }
          if (ch === "\r") { state.pendingCR = true; consumeLine(); }
          else if (ch === "\n") consumeLine();
          else {
            state.line += ch;
            if (state.line.length > LINK_MAX_STREAM_MESSAGE_BYTES) tooLarge();
          }
        }
        if (stream.released && !settled) settle(undefined);
      }
      function onData(chunk: Buffer | string) {
        if (settled || stream.released) return;
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const text = decoder.decode(buffer, { stream: true });
        stream.lease.lastActivityAt = service.#now();
        if (text) feed(text);
      }
      function onEnd() {
        if (settled || stream.released) return;
        const tail = decoder.decode();
        if (tail) feed(tail);
        settle([{ type: "error", retry: stream.retryMs, lastEventId: stream.lastEventId }], true);
      }
      function onError() {
        if (settled || stream.released) return;
        settle([{ type: "error", retry: stream.retryMs, lastEventId: stream.lastEventId }], true);
      }
      function onAbort() {
        if (settled) return;
        settled = true;
        cleanup();
        incoming.destroy();
        resolve();
      }
      const service = this;
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) { onAbort(); return; }
      incoming.on("data", onData);
      incoming.on("end", onEnd);
      incoming.on("error", onError);
      incoming.on("aborted", onError);
      incoming.on("close", onError);
      incoming.resume();
    });
  }

  #streamOnce(url: URL, headers: Record<string, string>, signal: AbortSignal): Promise<{ status: number; headers: IncomingHttpHeaders; incoming: IncomingMessage }> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let req: ClientRequest | undefined;
      let incoming: IncomingMessage | undefined;
      function cleanup() { signal.removeEventListener("abort", onAbort); }
      function fail(error: unknown) {
        if (settled) return;
        settled = true;
        cleanup();
        incoming?.destroy();
        req?.destroy();
        reject(error);
      }
      function onAbort() { fail(signal.reason ?? new Error("aborted")); }
      if (signal.aborted) { fail(signal.reason ?? new Error("aborted")); return; }
      signal.addEventListener("abort", onAbort, { once: true });
      const request = url.protocol === "https:" ? httpsRequest : httpRequest;
      req = request(url, {
        method: "GET", path: `${url.pathname || "/"}${url.search}`, headers, agent: false,
        maxHeaderSize: LINK_MAX_UPSTREAM_HEADER_BYTES,
      });
      req.on("error", fail);
      req.on("upgrade", (_res, socket) => {
        socket.destroy();
        fail(new WebError(502, "link_upstream_protocol_refused", "上游尝试切换协议，未支持。"));
      });
      req.on("response", res => {
        if (settled) { res.destroy(); return; }
        settled = true;
        cleanup();
        incoming = res;
        resolve({ status: res.statusCode ?? 502, headers: res.headers, incoming: res });
      });
      req.end();
    });
  }

  async #fetchUpstream(lease: Lease, initialMethod: (typeof methods)[number], initialPath: string,
    initialHeaders: Record<string, string>, initialBody: Buffer | undefined, options: LinkRequestOptions): Promise<LinkTransportResponse> {
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(new WebError(504, "link_upstream_timeout", "上游响应超时。")), this.#limits.requestTimeoutMs);
    timer.unref?.();
    const clientSignal = options.signal ?? new AbortController().signal;
    const combined = new AbortController();
    const relay = (source: AbortSignal) => () => { if (!combined.signal.aborted) combined.abort(source.reason); };
    const relayClient = relay(clientSignal);
    const relayLease = relay(lease.abort.signal);
    const relayTimeout = relay(timeout.signal);
    clientSignal.addEventListener("abort", relayClient, { once: true });
    lease.abort.signal.addEventListener("abort", relayLease, { once: true });
    timeout.signal.addEventListener("abort", relayTimeout, { once: true });
    if (clientSignal.aborted) combined.abort(clientSignal.reason);
    else if (lease.abort.signal.aborted) combined.abort(lease.abort.signal.reason);
    const signal = combined.signal;
    let method: (typeof methods)[number] = initialMethod;
    let path = initialPath;
    let headers = { ...initialHeaders };
    let body = initialBody;
    let hops = 0;
    try {
      for (;;) {
        if (signal.aborted) throw signal.reason ?? new Error("aborted");
        let url: URL;
        try { url = new URL(path, lease.origin); }
        catch { throw invalidRequest("链接路径无效。"); }
        if (url.origin !== lease.origin || url.username || url.password) throw redirectRefused();
        this.#assertNotSelf(url.origin, options.workbenchOrigin);
        const jar = this.#jar(lease, options.loginKey);
        const cookie = this.#cookieHeader(jar, url.pathname, this.#now());
        const outgoing: Record<string, string> = { ...headers, "accept-encoding": "identity", connection: "close" };
        if (method !== "GET" && method !== "HEAD") outgoing.origin = lease.origin;
        else { delete outgoing.origin; delete outgoing["content-type"]; delete outgoing["content-length"]; }
        if (method === "GET" || method === "HEAD") {
          delete outgoing["content-length"];
        } else {
          outgoing["content-length"] = String(body?.length ?? 0);
        }
        if (cookie) outgoing.cookie = cookie;
        const raw = await this.#once(url, method, outgoing, body, signal);
        this.#storeCookies(jar, raw.headers["set-cookie"], url.pathname, url.hostname, this.#now());
        const redirect = raw.status === 301 || raw.status === 302 || raw.status === 303 || raw.status === 307 || raw.status === 308;
        if (!redirect) {
          const response = await this.#envelope(raw, url, method);
          if (signal.aborted) throw signal.reason ?? new Error("aborted");
          if (this.#leases.get(lease.id) !== lease) throw linkGone();
          return response;
        }
        const location = headerValue(raw.headers, "location");
        if (location === undefined) {
          const response = await this.#envelope(raw, url, method);
          if (signal.aborted) throw signal.reason ?? new Error("aborted");
          if (this.#leases.get(lease.id) !== lease) throw linkGone();
          return response;
        }
        let next: URL;
        try { next = new URL(location, url); }
        catch { throw redirectRefused(); }
        if (next.protocol !== url.protocol || next.origin !== lease.origin || next.username || next.password) throw redirectRefused();
        this.#assertNotSelf(next.origin, options.workbenchOrigin);
        if (hops >= this.#limits.maxRedirects) throw new WebError(502, "link_redirect_limit", "上游重定向次数过多。");
        hops++;
        if (raw.status === 303 || ((raw.status === 301 || raw.status === 302) && method === "POST")) {
          if (method !== "HEAD") method = "GET";
          body = undefined;
          headers = stripEntityHeaders(headers);
        }
        path = `${next.pathname || "/"}${next.search}`;
      }
    } catch (error) {
      if (lease.abort.signal.aborted && lease.abort.signal.reason instanceof WebError) throw lease.abort.signal.reason;
      if (timeout.signal.aborted) throw timeout.signal.reason instanceof WebError ? timeout.signal.reason
        : new WebError(504, "link_upstream_timeout", "上游响应超时。");
      if (clientSignal.aborted) throw new WebError(408, "request_aborted", "本次请求已取消。");
      if (error instanceof WebError) throw error;
      throw new WebError(502, "link_upstream_unreachable", "无法连接上游应用。");
    } finally {
      clearTimeout(timer);
      clientSignal.removeEventListener("abort", relayClient);
      lease.abort.signal.removeEventListener("abort", relayLease);
      timeout.signal.removeEventListener("abort", relayTimeout);
    }
  }

  #responseLimit(headers: IncomingHttpHeaders): number {
    const base = this.#limits.maxResponseBytes;
    const type = headerValue(headers, "content-type") ?? "";
    return base === LINK_MAX_RESPONSE_BYTES && /^(?:text|application)\/javascript(?:\s*;|$)/i.test(type) ? LINK_MAX_SCRIPT_BYTES : base;
  }

  #once(url: URL, method: string, headers: Record<string, string>, body: Buffer | undefined, signal: AbortSignal): Promise<RawResponse> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let response: import("node:http").IncomingMessage | undefined;
      let req: import("node:http").ClientRequest | undefined;
      const cleanup = () => signal.removeEventListener("abort", onAbort);
      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (response) response.destroy();
        req?.destroy();
        reject(error);
      };
      const onAbort = () => fail(signal.reason ?? new Error("aborted"));
      if (signal.aborted) { fail(signal.reason ?? new Error("aborted")); return; }
      const request = url.protocol === "https:" ? httpsRequest : httpRequest;
      req = request(url, {
        method, path: `${url.pathname || "/"}${url.search}`, headers, agent: false,
        maxHeaderSize: LINK_MAX_UPSTREAM_HEADER_BYTES,
      });
      signal.addEventListener("abort", onAbort, { once: true });
      req.on("error", fail);
      req.on("upgrade", (_res, socket) => {
        socket.destroy();
        fail(new WebError(502, "link_upstream_protocol_refused", "上游尝试切换协议，未支持。"));
      });
      req.on("response", incoming => {
        response = incoming;
        const chunks: Buffer[] = [];
        let size = 0;
        const limit = this.#responseLimit(incoming.headers);
        const overflow = () => fail(new WebError(502, "link_response_too_large", "上游响应超过大小限制。"));
        incoming.on("data", (chunk: Buffer | string) => {
          if (settled) return;
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          size += buffer.length;
          if (size > limit) { overflow(); return; }
          chunks.push(buffer);
        });
        incoming.on("error", fail);
        incoming.on("aborted", () => fail(new WebError(502, "link_upstream_unreachable", "上游连接中断。")));
        incoming.on("end", () => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve({ status: incoming.statusCode ?? 502, headers: incoming.headers, body: Buffer.concat(chunks, size) });
        });
      });
      try {
        if (body && body.length > 0) req.write(body);
        req.end();
      } catch (error) {
        fail(error);
      }
    });
  }

  async #envelope(raw: RawResponse, url: URL, method: string): Promise<LinkTransportResponse> {
    const empty = method === "HEAD" || raw.status === 204 || raw.status === 304;
    let body = empty ? Buffer.alloc(0) : raw.body;
    if (!empty) body = await decodeResponseBody(body, headerValue(raw.headers, "content-encoding"), this.#responseLimit(raw.headers));
    const headers: Record<string, string> = {};
    let count = 0;
    let bytes = 0;
    for (const [rawName, rawValue] of Object.entries(raw.headers)) {
      const name = rawName.toLowerCase();
      if (rawValue === undefined || forbiddenResponseHeaders.has(name) || name.startsWith("x-omo-")) continue;
      if (!headerName.test(name) || count >= LINK_MAX_RESPONSE_HEADERS) continue;
      const value = Array.isArray(rawValue) ? rawValue.join(", ") : rawValue;
      if (typeof value !== "string" || /[\p{Cc}\p{Cf}]/u.test(value)) continue;
      const length = Buffer.byteLength(name) + Buffer.byteLength(value) + 4;
      if (length > LINK_MAX_RESPONSE_HEADER_VALUE) continue;
      if (bytes + length > LINK_MAX_RESPONSE_HEADER_BYTES) {
        throw new WebError(502, "link_response_too_large", "上游响应头过大。");
      }
      headers[name] = value;
      bytes += length;
      count++;
    }
    return {
      status: raw.status, headers, contentType: headers["content-type"] ?? null,
      bodyBase64: body.toString("base64"), bodyBytes: body.length, path: `${url.pathname || "/"}${url.search}`,
    };
  }
}
