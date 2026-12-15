import { constants } from "node:fs";
import type { BigIntStats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { basename, posix, win32 } from "node:path";
import { createHash } from "node:crypto";
import { selectAttachmentRange } from "./attachment-range.ts";
import { WebError } from "./protocol.ts";

export type DownloadPlatform = "win32" | "posix";

const MAX_PATH_LENGTH = 4096;
// Keep in step with workspace-access.ts: control and format characters are
// never part of a downloadable path.
const displayControls = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const deviceName = /^(?:CON|PRN|AUX|NUL|CLOCK\$|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])$/i;

function validWindowsPart(part: string): boolean {
  return !/[<>:"|?*]/.test(part) && !/[. ]$/.test(part) &&
    !deviceName.test(part.split(".", 1)[0]?.trimEnd() ?? "");
}

const invalid = () => new WebError(400, "download_invalid_path", "请求参数不正确。");
const refused = () => new WebError(403, "download_refused", "无法从此会话下载该文件。");
const missing = () => new WebError(404, "download_not_found", "找不到此文件。");

function platformPath(platform: DownloadPlatform): typeof posix {
  return platform === "win32" ? win32 : posix;
}

/**
 * Pure path resolution for a session download: a session-relative path
 * confined to the workspace, or a native absolute path (which may lie
 * outside the workspace when the service OS account can read the canonical
 * regular file it names) in the platform dialect of the workspace. No
 * filesystem access, so Windows behavior is testable from any host.
 * Platform-foreign, device-named, alias-shaped or API-shaped input is
 * refused before a handle is ever opened. Canonical-regular-file and
 * no-alias checks for the absolute case run in downloadWorkspaceFile.
 */
export function resolveDownloadPath(workspace: string, input: string,
  platform: DownloadPlatform = process.platform === "win32" ? "win32" : "posix"): string {
  if (input.length < 1 || input.length > MAX_PATH_LENGTH || displayControls.test(input) ||
      !workspace || displayControls.test(workspace)) throw invalid();
  const p = platformPath(platform);
  const root = p.resolve(workspace);
  if (!p.isAbsolute(root)) throw refused();
  if (input.startsWith("//") || input.startsWith("\\\\")) throw refused();
  const windowsAbsolute = /^[a-zA-Z]:[\\/]/.test(input);
  if (platform === "posix" && windowsAbsolute) throw refused();
  if (platform === "win32") {
    // Drive-relative (C:foo), routed roots (\foo) and alternate data streams
    // (file:stream) are aliases this surface never serves.
    if (/^[a-zA-Z]:/.test(input) && !windowsAbsolute) throw refused();
    if (/^[\\/]/.test(input) && !windowsAbsolute) throw refused();
    if ((windowsAbsolute ? input.slice(2) : input).includes(":")) throw refused();
  }
  const absolute = p.isAbsolute(input);
  if (absolute) {
    // An absolute /api/... (or drive-rooted API) path is an unrelated API
    // route, never a file this endpoint may open, even when the workspace
    // is the root.
    const tail = platform === "win32" ? input.slice(input.indexOf(":") + 1) : input;
    const first = tail.replace(/^[\\/]+/u, "").split(/[\\/]/u)[0]?.toLowerCase();
    if (first === "api") throw refused();
  }
  const candidate = absolute ? p.resolve(input) : p.resolve(root, input);
  if (absolute) {
    if (candidate === root) throw refused();
    if (platform === "win32") {
      const local = p.relative(p.parse(candidate).root, candidate);
      if (!local || local === ".." || local.startsWith(`..${p.sep}`) || p.isAbsolute(local)) {
        throw refused();
      }
      for (const part of local.split(/[\\/]/u)) {
        if (!validWindowsPart(part)) throw refused();
      }
    } else if (candidate === p.parse(candidate).root) {
      throw refused();
    }
    return candidate;
  }
  const local = p.relative(root, candidate);
  if (!local || local === ".." || local.startsWith(`..${p.sep}`) || p.isAbsolute(local)) throw refused();
  if (platform === "win32") {
    for (const part of local.split(/[\\/]/u)) {
      if (!validWindowsPart(part)) throw refused();
    }
  }
  return candidate;
}

function sameIdentity(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.nlink === b.nlink && a.size === b.size &&
    a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.mode === b.mode;
}

function fsErrorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error ? String((error as { code?: unknown }).code) : undefined;
}

/**
 * Serve one canonical regular file for a session whose workspace is
 * `workspace` (an already-authorized session directory) directly from an
 * opened handle, never through a path the caller controls as a base.
 * Relative paths stay inside the workspace; native absolute paths may
 * name a file outside it. The workspace itself is still pinned to the
 * session binding (canonical directory) before the candidate is opened.
 * Links, hard links, non-regular files and races past the identity
 * checks refuse instead of serving.
 */
export async function downloadWorkspaceFile(workspace: string, input: string,
  requestHeaders: Headers, probe = false): Promise<Response> {
  const platform: DownloadPlatform = process.platform === "win32" ? "win32" : "posix";
  const p = platformPath(platform);
  const candidate = resolveDownloadPath(workspace, input, platform);
  const root = p.resolve(workspace);
  try {
    const info = await lstat(root);
    if (!info.isDirectory() || await realpath(root) !== root) throw refused();
  } catch (error) {
    if (error instanceof WebError) throw error;
    if (fsErrorCode(error) !== undefined) throw refused();
    throw error;
  }
  let before: BigIntStats;
  try {
    before = await lstat(candidate, { bigint: true });
  } catch (error) {
    if (fsErrorCode(error) === "ENOENT") throw missing();
    if (fsErrorCode(error) !== undefined) throw refused();
    throw error;
  }
  if (!before.isFile() || before.nlink !== 1n || before.size > BigInt(Number.MAX_SAFE_INTEGER)) throw refused();
  let handle: FileHandle;
  try {
    handle = await open(candidate, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (fsErrorCode(error) === "ENOENT") throw missing();
    if (fsErrorCode(error) !== undefined) throw refused();
    throw error;
  }
  try {
    const opened = await handle.stat({ bigint: true });
    if (!sameIdentity(before, opened)) throw refused();
    const [again, canonical] = await Promise.all([lstat(candidate, { bigint: true }), realpath(candidate)]);
    if (!sameIdentity(before, again) || canonical !== candidate) throw refused();
    if (probe) {
      await handle.close();
      return new Response(null, { status: 204 });
    }
    const size = Number(opened.size);
    const etag = `"${createHash("sha256")
      .update(`${opened.dev}:${opened.ino}:${opened.size}:${opened.mtimeNs}:${opened.ctimeNs}`).digest("hex")}"`;
    const range = selectAttachmentRange(requestHeaders, size, etag);
    const headers = new Headers({
      "Accept-Ranges": "bytes", ETag: etag, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    });
    if (requestHeaders.get("If-None-Match") === etag) {
      await handle.close();
      return new Response(null, { status: 304, headers });
    }
    if (range.kind === "unsatisfiable") {
      headers.set("Content-Range", `bytes */${size}`);
      await handle.close();
      return new Response(null, { status: 416, headers });
    }
    const name = basename(candidate);
    const encoded = encodeURIComponent(name).replace(/[!'()*]/gu,
      value => `%${value.charCodeAt(0).toString(16).toUpperCase()}`);
    const offset = range.kind === "partial" ? range.start : 0;
    const end = range.kind === "partial" ? range.end + 1 : size;
    headers.set("Content-Type", "application/octet-stream");
    headers.set("Content-Disposition", `attachment; filename="download"; filename*=UTF-8''${encoded}`);
    headers.set("Content-Length", String(end - offset));
    if (range.kind === "partial") headers.set("Content-Range", `bytes ${offset}-${end - 1}/${size}`);
    if (offset === end) {
      await handle.close();
      return new Response(null, { headers });
    }
    let position = offset;
    let closed = false;
    const close = async () => {
      if (closed) return;
      closed = true;
      await handle.close().catch(() => undefined);
    };
    // Pull-based: read only when the consumer pulls, so the socket or
    // reader backpressure bounds the work. The opened handle stays pinned
    // to its version via the per-chunk identity check.
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (closed) return;
        if (position >= end) {
          controller.close();
          await close();
          return;
        }
        try {
          // The ETag names the opened version. A mutation past open aborts
          // the response instead of splicing two versions' bytes.
          if (!sameIdentity(opened, await handle.stat({ bigint: true }))) throw refused();
          const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, end - position));
          const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
          if (!bytesRead) throw refused();
          controller.enqueue(chunk.subarray(0, bytesRead));
          position += bytesRead;
        } catch (error) {
          try { controller.error(error); } catch { /* already closed */ }
          await close();
        }
      },
      async cancel() { await close(); },
    });
    return new Response(stream, { status: range.kind === "partial" ? 206 : 200, headers });
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
}
