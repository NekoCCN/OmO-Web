import { constants } from "node:fs";
import type { Stats } from "node:fs";
import { lstat, mkdir, open, readFile, readdir, realpath, rename, rmdir, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createHash, timingSafeEqual } from "node:crypto";
import { Database } from "bun:sqlite";
import { z, ZodError } from "zod";
import { selectAttachmentRange } from "./attachment-range.ts";
import { COMPOSER_FILE_BYTES } from "./composer-attachments.ts";
import { attachmentId, sessionKey, WebError } from "./protocol.ts";
import type { SessionKey } from "./protocol.ts";

const displayControls = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const nameSchema = z.string().min(1).max(255).refine(name => !displayControls.test(name) && !/[:/\\]/u.test(name));
const receiptSchema = z.strictObject({ omoWebAttachment: z.literal(1), id: attachmentId, name: nameSchema,
  size: z.number().int().nonnegative() });
const metadataSchema = z.strictObject({ sessionId: sessionKey, receipt: receiptSchema, input: z.literal(true).optional(),
  workspaceHash: z.string().regex(/^[a-f0-9]{64}$/).optional() });
const registrationSchema = z.strictObject({ sessionId: z.string().min(1).max(200), sessionFile: z.string().min(1).max(4096),
  cwd: z.string().min(1).max(4096),
  path: z.string().min(1).max(4096) });
type Registration = Readonly<z.infer<typeof registrationSchema>>;
type Receipt = Readonly<z.infer<typeof receiptSchema>>;
export type AttachmentBinding = { readonly id: SessionKey; readonly verify: () => Promise<void> };
type ResolveBinding = (input: Registration) => Promise<AttachmentBinding>;
const refused = () => new WebError(403, "attachment_refused", "无法从此会话发送该文件。");
const missing = () => new WebError(404, "attachment_not_found", "找不到此附件。");
const quotaExceeded = () => new WebError(507, "attachment_quota_exceeded", "附件存储配额不足。");
const tooLarge = () => new WebError(413, "upload_too_large", "文件超过 8 MiB。");

function inputFilename(id: string, name: string): string {
  const extension = extname(name);
  return `${id}.input${/^\.[\da-z]{1,16}$/iu.test(extension) ? extension : ""}`;
}

function privateDirectory(info: Stats): boolean {
  return info.isDirectory() && (process.platform === "win32" ||
    (info.uid === process.getuid?.() && (info.mode & 0o077) === 0));
}

type UploadBinding = AttachmentBinding & { readonly cwd: string };

async function uploadDirectory(cwd: string, id: string, create: boolean) {
  if (!isAbsolute(cwd) || await realpath(cwd) !== cwd || !(await lstat(cwd)).isDirectory()) throw refused();
  let directory = cwd;
  for (const component of [".omo_web", "attach_file", id]) {
    directory = join(directory, component);
    if (create) await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (component === id || error.code !== "EEXIST") throw refused();
    });
    const stat = await lstat(directory);
    if (!stat.isDirectory() || await realpath(directory) !== directory ||
        (component !== ".omo_web" && !privateDirectory(stat))) throw refused();
  }
  return directory;
}

export class AttachmentStore {
  readonly #dataDir: string;
  #directory = "";
  #used = 0n;
  #uploads = 0;
  readonly #quota: bigint | undefined;
  #queue: Promise<unknown> = Promise.resolve();
  #lock: Database | undefined;
  #identity: { readonly dev: number; readonly ino: number } | undefined;

  constructor(dataDir: string, quotaBytes?: number) {
    this.#dataDir = resolve(dataDir);
    this.#quota = quotaBytes === undefined ? undefined : BigInt(quotaBytes);
  }

  async load(): Promise<void> {
    await mkdir(this.#dataDir, { recursive: true, mode: 0o700 });
    // The configured root can be a Windows short path or a mounted alias;
    // the store itself must still be a real, stable private directory.
    this.#directory = join(await realpath(this.#dataDir), "attachments");
    await mkdir(this.#directory, { recursive: true, mode: 0o700 });
    const directory = await lstat(this.#directory);
    if (!privateDirectory(directory) || await realpath(this.#directory) !== this.#directory) throw refused();
    const lockPath = join(dirname(this.#directory), ".attachments-lock.sqlite");
    const lockFile = await open(lockPath, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
    try { if (!(await lockFile.stat()).isFile()) throw refused(); } finally { await lockFile.close(); }
    const lock = new Database(lockPath);
    try {
      lock.exec("PRAGMA busy_timeout = 300");
      try {
        lock.exec("BEGIN EXCLUSIVE");
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "SQLITE_BUSY")) throw error;
        let pid = "";
        try { pid = (await readFile(join(dirname(this.#directory), "omo-web.pid"), "utf8")).trim().match(/^\d+$/)?.[0] ?? ""; } catch { /* no pidfile yet */ }
        throw new WebError(409, "data_dir_in_use",
          `数据目录 ${dirname(this.#directory)} 已被另一个 OmO Web 进程占用${pid ? `（PID ${pid}）` : ""}。请先停止已在运行的 omo-web serve，再重新启动；如需并行运行，可用 OMO_WEB_DATA 指定别的目录。另一个进程已在运行的话，也可以直接打开它输出的网址。`);
      }
      this.#used = 0n;
      for (const entry of await readdir(this.#directory, { withFileTypes: true })) {
        if (!entry.isFile()) throw refused();
        if (this.#quota !== undefined) {
          const file = join(this.#directory, entry.name);
          const size = (await lstat(file, { bigint: true })).size;
          this.#used += size;
          if (entry.name.endsWith(".json") && size <= 4096n) {
            try {
              const meta = metadataSchema.safeParse(JSON.parse(await readFile(file, "utf8")));
              if (meta.success && meta.data.workspaceHash) this.#used += BigInt(meta.data.receipt.size);
            } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
          }
        }
      }
      this.#identity = { dev: directory.dev, ino: directory.ino };
      await this.#verifyDirectory();
      this.#lock = lock;
      try { await writeFile(join(dirname(this.#directory), "omo-web.pid"), `${process.pid}\n`, { mode: 0o600 }); }
      catch { /* pidfile is a hint only; the SQLite lock above is the real guard */ }
    } catch (error) {
      lock.close();
      throw error;
    }
  }

  async close(): Promise<void> {
    await this.#queue;
    this.#lock?.close();
    this.#lock = undefined;
    this.#identity = undefined;
    const pidPath = join(dirname(this.#directory), "omo-web.pid");
    try {
      if ((await readFile(pidPath, "utf8")).trim() === String(process.pid)) await unlink(pidPath);
    } catch { /* already gone */ }
  }

  async #verifyDirectory(): Promise<void> {
    if (!this.#identity) throw refused();
    const directory = await lstat(this.#directory);
    if (!privateDirectory(directory) || directory.dev !== this.#identity.dev ||
      directory.ino !== this.#identity.ino || await realpath(this.#directory) !== this.#directory) throw refused();
  }

  register(input: Registration, binding: AttachmentBinding, signal?: AbortSignal): Promise<Receipt> {
    const operation = this.#queue.then(() => this.#copy(input, binding, signal));
    this.#queue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  async upload(name: string, body: ReadableStream<Uint8Array> | null, binding: UploadBinding, signal: AbortSignal) {
    if (!nameSchema.safeParse(name).success || name === "." || name === ".." || Buffer.byteLength(name) > 255) {
      throw new WebError(400, "invalid_upload_name", "文件名无效。");
    }
    if (!body) throw new WebError(400, "empty_upload", "文件为空。");
    if (this.#uploads >= 8) throw new WebError(429, "upload_busy", "正在处理其他附件，请稍后重试。");
    this.#uploads++;
    const operation = this.#queue.then(() => this.#upload(name, body, binding, signal));
    this.#queue = operation.then(() => undefined, () => undefined);
    try { return await operation; } finally { this.#uploads--; }
  }

  async #upload(name: string, body: ReadableStream<Uint8Array>, binding: UploadBinding, signal: AbortSignal) {
    signal.throwIfAborted();
    await binding.verify();
    await this.#verifyDirectory();
    const id = crypto.randomUUID();
    const directory = await uploadDirectory(binding.cwd, id, true);
    const path = join(directory, name);
    const hash = createHash("sha256");
    const meta = join(this.#directory, `${id}.json`);
    let size = 0, created = false, createdMeta = false, committed = false;
    try {
      const file = await open(path, "wx", 0o600);
      created = true;
      const reader = body.getReader();
      const cancel = () => { void reader.cancel().catch(() => undefined); };
      signal.addEventListener("abort", cancel, { once: true });
      try {
        for (;;) {
          signal.throwIfAborted();
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > COMPOSER_FILE_BYTES) throw tooLarge();
          if (this.#quota !== undefined && this.#used + BigInt(size) > this.#quota) throw quotaExceeded();
          hash.update(value);
          await file.writeFile(value);
        }
      } finally {
        signal.removeEventListener("abort", cancel);
        cancel();
        reader.releaseLock();
        await file.close();
      }
      signal.throwIfAborted();
      if (!size) throw new WebError(400, "empty_upload", "文件为空。");
      const receipt = { omoWebAttachment: 1, id, name, size };
      await uploadDirectory(binding.cwd, id, false);
      const metadata = JSON.stringify({ sessionId: binding.id, receipt, input: true, workspaceHash: hash.digest("hex") });
      const bytes = BigInt(size + Buffer.byteLength(metadata));
      if (this.#quota !== undefined && this.#used + bytes > this.#quota) throw quotaExceeded();
      await binding.verify();
      await this.#verifyDirectory();
      signal.throwIfAborted();
      const index = await open(meta, "wx", 0o600);
      createdMeta = true;
      try { await index.writeFile(metadata); } finally { await index.close(); }
      this.#used += bytes;
      committed = true;
      return { id, name, size };
    } catch (error) {
      if (signal.aborted) throw new WebError(408, "upload_aborted", "附件上传已取消或超时。");
      if (error instanceof Error && "code" in error && ["EDQUOT", "ENOSPC"].includes(String(error.code))) {
        throw new WebError(507, "upload_no_space", "空间不足，无法上传。");
      }
      throw error;
    } finally {
      if (!committed) {
        await this.#verifyDirectory();
        if (createdMeta) await unlink(meta);
        await uploadDirectory(binding.cwd, id, false);
        if (created) await unlink(path);
        await rmdir(directory);
      }
    }
  }

  async #copy(input: Registration, binding: AttachmentBinding, signal?: AbortSignal): Promise<Receipt> {
    signal?.throwIfAborted();
    await binding.verify();
    await this.#verifyDirectory();
    if (displayControls.test(input.path) || !nameSchema.safeParse(basename(input.path)).success ||
      (process.platform === "win32" && input.path.replace(/^[a-z]:/iu, "").includes(":"))) throw refused();
    const workspace = resolve(input.cwd);
    const source = resolve(workspace, input.path);
    const local = relative(workspace, source);
    if (!local || local === ".." || local.startsWith(`..${sep}`) || isAbsolute(local) ||
      await realpath(workspace) !== workspace || await realpath(source) !== source) throw refused();
    const name = basename(source);
    const before = await lstat(source, { bigint: true });
    if (!before.isFile() || before.nlink > 1n || before.size > BigInt(Number.MAX_SAFE_INTEGER)) throw refused();
    const size = Number(before.size);
    const identity = (a: typeof before, b: typeof before) => a.dev === b.dev && a.ino === b.ino && a.nlink === b.nlink &&
      a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.mode === b.mode;
    const id = crypto.randomUUID();
    const receipt: Receipt = { omoWebAttachment: 1, id, name, size };
    const metadata = JSON.stringify({ sessionId: binding.id, receipt });
    const metadataSize = BigInt(Buffer.byteLength(metadata));
    if (this.#quota !== undefined && this.#used + before.size + metadataSize > this.#quota) throw quotaExceeded();
    const stage = join(this.#directory, `${id}.stage`);
    const blob = join(this.#directory, `${id}.blob`);
    const sourceFile = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let staged = false;
    let reserved = false;
    let attemptedMetadata = false;
    try {
      if (!identity(before, await sourceFile.stat({ bigint: true }))) throw refused();
      const target = await open(stage, "wx", 0o600);
      staged = true;
      this.#used += before.size + metadataSize;
      reserved = true;
      try {
        const buffer = Buffer.allocUnsafe(64 * 1024);
        let offset = 0;
        while (offset < size) {
          signal?.throwIfAborted();
          const { bytesRead } = await sourceFile.read(buffer, 0, Math.min(buffer.length, size - offset), offset);
          if (!bytesRead) throw refused();
          await target.writeFile(buffer.subarray(0, bytesRead));
          offset += bytesRead;
        }
        await target.sync();
      } finally {
        await target.close();
      }
      if (!identity(before, await sourceFile.stat({ bigint: true })) ||
        !identity(before, await lstat(source, { bigint: true })) || await realpath(source) !== source) throw refused();
      await binding.verify();
      await this.#verifyDirectory();
      signal?.throwIfAborted();
      await rename(stage, blob);
      staged = false;
      attemptedMetadata = true;
      await writeFile(join(this.#directory, `${id}.json`), metadata, { flag: "wx", mode: 0o600 });
      return receipt;
    } finally {
      await sourceFile.close();
      if (staged) {
        await this.#verifyDirectory();
        await unlink(stage);
        this.#used -= before.size;
      }
      if (reserved && !attemptedMetadata) this.#used -= metadataSize;
    }
  }

  async #read(sessionId: SessionKey, id: string, cwd?: string) {
    await this.#verifyDirectory();
    const parsed = attachmentId.safeParse(id);
    if (!parsed.success) throw missing();
    const path = join(this.#directory, `${parsed.data}.json`);
    let data: unknown;
    try {
      const metadata = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const info = await metadata.stat();
        if (!info.isFile() || info.size > 4096) throw missing();
        const bytes = Buffer.alloc(info.size);
        let offset = 0;
        while (offset < bytes.length) {
          const { bytesRead } = await metadata.read(bytes, offset, bytes.length - offset, offset);
          if (!bytesRead) throw missing();
          offset += bytesRead;
        }
        if ((await metadata.stat()).size !== info.size) throw missing();
        data = JSON.parse(bytes.toString("utf8"));
      } finally {
        await metadata.close();
      }
    } catch (error) {
      if (error instanceof WebError) throw error;
      if (error instanceof SyntaxError || (error instanceof Error && "code" in error && error.code === "ENOENT")) throw missing();
      throw error;
    }
    const meta = metadataSchema.safeParse(data);
    if (!meta.success || meta.data.sessionId !== sessionId || meta.data.receipt.id !== id) throw missing();
    await this.#verifyDirectory();
    const { receipt, input, workspaceHash } = meta.data;
    let blob = join(this.#directory, input ? inputFilename(id, receipt.name) : `${id}.blob`);
    if (workspaceHash) {
      if (!cwd || !input || receipt.size > COMPOSER_FILE_BYTES || receipt.name === "." || receipt.name === "..") throw missing();
      const directory = await uploadDirectory(cwd, id, false).catch(() => { throw missing(); });
      blob = join(directory, receipt.name);
      if (await realpath(blob).catch(() => undefined) !== blob) throw missing();
    }
    const file = await open(blob, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ELOOP" || error.code === "ENOTDIR") throw missing();
      throw error;
    });
    try {
      const info = await file.stat({ bigint: true });
      if (!info.isFile() || info.nlink !== 1n || info.size !== BigInt(receipt.size)) throw missing();
      let bytes: Buffer<ArrayBuffer> | undefined;
      if (workspaceHash) {
        bytes = Buffer.alloc(receipt.size);
        for (let offset = 0; offset < bytes.length;) {
          const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
          if (!bytesRead) throw missing();
          offset += bytesRead;
        }
        if (createHash("sha256").update(bytes).digest("hex") !== workspaceHash) throw missing();
      }
      return { blob, info, receipt, input, bytes };
    } finally { await file.close(); }
  }

  async inspect(sessionId: SessionKey, id: string, cwd: string) {
    const { receipt, input } = await this.#read(sessionId, id, cwd);
    return { name: receipt.name, size: receipt.size, input: Boolean(input) };
  }

  async inputReferences(sessionId: SessionKey, ids: readonly string[], cwd: string): Promise<string[]> {
    return Promise.all([...new Set(ids)].map(async id => {
      const { blob, receipt, input } = await this.#read(sessionId, id, cwd);
      if (!input) throw missing();
      return `- ${JSON.stringify(receipt.name)}: ${JSON.stringify(blob)}`;
    }));
  }

  async download(sessionId: SessionKey, id: string, requestHeaders = new Headers(), cwd?: string): Promise<Response> {
    const { blob, info, receipt: { name, size }, bytes } = await this.#read(sessionId, id, cwd);
    // A copy is never rewritten. Include its on-disk identity so even a
    // replaced blob cannot make a client splice bytes from two versions.
    const etag = `"${createHash("sha256")
      .update(`${id}:${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`).digest("hex")}"`;
    const range = selectAttachmentRange(requestHeaders, size, etag);
    const headers = new Headers({
      "Accept-Ranges": "bytes", ETag: etag, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    });
    if (range.kind === "unsatisfiable") {
      headers.set("Content-Range", `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
    const encoded = encodeURIComponent(name).replace(/[!'()*]/gu,
      value => `%${value.charCodeAt(0).toString(16).toUpperCase()}`);
    const end = range.kind === "partial" ? range.end + 1 : size;
    const offset = range.kind === "partial" ? range.start : 0;
    headers.set("Content-Type", "application/octet-stream");
    headers.set("Content-Disposition", `attachment; filename="download"; filename*=UTF-8''${encoded}`);
    headers.set("Content-Length", String(end - offset));
    if (range.kind === "partial") headers.set("Content-Range", `bytes ${offset}-${end - 1}/${size}`);
    if (offset === end) return new Response(null, { headers });
    if (bytes) return new Response(bytes.subarray(offset, end), { status: range.kind === "partial" ? 206 : 200, headers });
    await this.#verifyDirectory();
    const current = await lstat(blob, { bigint: true });
    if (!current.isFile() || current.nlink !== 1n || current.dev !== info.dev || current.ino !== info.ino ||
      current.size !== info.size || current.mtimeNs !== info.mtimeNs || current.ctimeNs !== info.ctimeNs) throw missing();
    // Bun gives a file-backed Blob a fixed wire length, including TLS. Its
    // async ReadableStream path strips Content-Length in supported Bun builds.
    const body = Bun.file(blob).slice(offset, end);
    return new Response(body, { status: range.kind === "partial" ? 206 : 200, headers });
  }
}

export async function startSendFile(dataDir: string, resolveBinding: ResolveBinding, quotaBytes?: number,
  link?: { readonly secret: string; readonly register: (input: unknown, signal: AbortSignal) => Promise<unknown> }) {
  const store = new AttachmentStore(dataDir, quotaBytes);
  await store.load();
  const secret = crypto.randomUUID() + crypto.randomUUID();
  let server: Bun.Server<undefined>;
  try {
    server = Bun.serve({
    hostname: "127.0.0.1", port: 0, maxRequestBodySize: 64 * 1024,
    async fetch(request, listener) {
      const pathname = new URL(request.url).pathname;
      const linkRoute = pathname === "/link" ? link : undefined;
      try {
        const candidateSecret = linkRoute ? linkRoute.secret : secret;
        const expectedPath = linkRoute ? "/link" : "/register";
        const bodyLimit = linkRoute ? 16 * 1024 : 8192;
        const auth = Buffer.from(request.headers.get("authorization") ?? "");
        const secretBytes = Buffer.from(`Bearer ${candidateSecret}`);
        if (request.method !== "POST" || pathname !== expectedPath ||
          request.headers.get("host") !== listener.url.host || request.headers.has("origin") ||
          request.headers.has("sec-fetch-site") || auth.length !== secretBytes.length || !timingSafeEqual(auth, secretBytes) ||
          request.headers.get("content-type") !== "application/json") throw refused();
        const text = await request.text();
        if (Buffer.byteLength(text) > bodyLimit) throw refused();
        const input: unknown = JSON.parse(text);
        if (linkRoute) {
          return Response.json(await linkRoute.register(input, request.signal), { headers: { "Cache-Control": "no-store" } });
        }
        const registration = registrationSchema.parse(input);
        const binding = await resolveBinding(registration);
        listener.timeout(request, 0);
        return Response.json(await store.register(registration, binding, request.signal), { headers: { "Cache-Control": "no-store" } });
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        if (request.signal.aborted) return new Response(null, { status: 408 });
        if (linkRoute) {
          if (error instanceof WebError && error.status === 429) {
            return Response.json({ code: error.code, error: "Link registration refused" }, { status: 429 });
          }
          const expected = error instanceof WebError || error instanceof ZodError || error instanceof SyntaxError ||
            ("code" in error && ["ENOENT", "EACCES", "EPERM", "ENOTDIR", "ELOOP", "ENAMETOOLONG"].includes(String(error.code)));
          if (!expected) console.error("OmO Web link registration failed", error);
          return Response.json({ error: "Link registration refused" }, { status: expected ? 403 : 500 });
        }
        if (error instanceof WebError && error.code === "attachment_quota_exceeded") {
          return Response.json({ code: error.code }, { status: error.status });
        }
        const expected = error instanceof WebError || error instanceof ZodError || error instanceof SyntaxError ||
          ("code" in error && ["ENOENT", "EACCES", "EPERM", "ENOTDIR", "ELOOP", "ENAMETOOLONG"].includes(String(error.code)));
        if (!expected) console.error("OmO Web attachment registration failed", error);
        return Response.json({ error: "File registration refused" }, { status: expected ? 403 : 500 });
      }
    },
    });
  } catch (error) {
    await store.close();
    throw error;
  }
  return { store, url: new URL("/register", server.url).href, secret,
    ...(link ? { link: { url: new URL("/link", server.url).href, secret: link.secret } } : {}),
    async stop() {
      await server.stop(true);
      await store.close();
    } };
}
