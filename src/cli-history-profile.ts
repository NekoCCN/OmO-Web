import { constants } from "node:fs";
import type { BigIntStats } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import { applyContextReplacement } from "./cli-history.ts";
import { fileStamp, hasFsCode, historyStoreKey, nodeKey, owned, ownedDirectory, sessionDirName, validHistoryId } from "./cli-history-identity.ts";
import { record } from "./protocol.ts";
import type { WireObject } from "./protocol.ts";

const STORE_SCAN_ENTRIES = 8_192;
const BUCKET_SCAN_ENTRIES = 4_000;
const HEADER_BYTES = 4_096;
const TITLE_WINDOW_BYTES = 32_768;
const MAX_CWD_LENGTH = 4_096;
// Streaming/indexed transcript read. Real journals reach 144 MiB, so no
// whole-file buffer and no 8 MiB file cap: pass 1 scans line-by-line in
// 64 KiB chunks and keeps only id/parent/offset metadata. The latest-branch
// walk then retains message offsets and context-edit offsets only; entry
// bodies are re-read from the pinned journal when a page actually needs
// them, so no transcript-size disk or memory copy is ever made.
const JOURNAL_SCAN_MAX_BYTES = 256 * 1024 * 1024;
const JOURNAL_READ_CHUNK = 64 * 1024;
const JOURNAL_MAX_LINE = 4 * 1024 * 1024;
const JOURNAL_INDEX_MAX_ENTRIES = 131_072;
const displayControls = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const linux = process.platform === "linux";
const readFlags = constants.O_RDONLY | (linux ? constants.O_NOFOLLOW | constants.O_NONBLOCK : 0);

export type ProfileJournal = {
  readonly nativeSessionId: string;
  readonly cwd: string;
  readonly directory: string;
  readonly filename: string;
  readonly updatedAt: number;
  readonly journal: { readonly path: string; readonly stamp: string; readonly bucketKey: string;
    readonly profileKey: string };
};

type Directory = { readonly path: string; readonly key: string; readonly info: BigIntStats };
type Group = { readonly cwd: string; readonly journals: readonly ProfileJournal[] };
type ProfileScan = { readonly available: boolean; readonly truncated: boolean; readonly groups: readonly Group[];
  readonly profileKey?: string };

function samePath(a: string, b: string) {
  return a === b || (process.platform === "win32" && a.slice(1) === b.slice(1) &&
    a[0]?.toUpperCase() === b[0]?.toUpperCase());
}

async function canonicalDirectory(path: string, expectedKey?: string): Promise<Directory | undefined> {
  try {
    const info = await lstat(path, { bigint: true });
    const key = nodeKey(info);
    if (!info.isDirectory() || info.ino === 0n || (linux && !ownedDirectory(info)) ||
        (expectedKey !== undefined && key !== expectedKey) || !samePath(await realpath(path), path) ||
        nodeKey(await lstat(path, { bigint: true })) !== key) return;
    return { path, key, info };
  } catch (error) {
    if (!hasFsCode(error)) throw error;
    return undefined;
  }
}

export async function historyProfileStore(profile: string | undefined) {
  if (profile === undefined) return;
  const root = await canonicalDirectory(profile);
  const base = root && await canonicalDirectory(join(profile, "sessions"));
  if (!root || !base) return;
  const profileKey = historyStoreKey(root.info, base.info);
  if (profileKey !== undefined) return { root, base, profileKey };
}

async function pinnedDirectory<T>(directory: Directory, body: (path: string) => Promise<T>): Promise<T | undefined> {
  try {
    await using handle = linux ? await open(directory.path, readFlags | constants.O_DIRECTORY) : undefined;
    const path = handle ? `/proc/self/fd/${handle.fd}` : directory.path;
    if (handle && (nodeKey(await handle.stat({ bigint: true })) !== directory.key ||
        await realpath(path) !== directory.path)) return;
    const result = await body(path);
    if (await canonicalDirectory(directory.path, directory.key)) return result;
  } catch (error) {
    if (!hasFsCode(error)) throw error;
    return undefined;
  }
}

function jsonRecord(text: string) {
  try { return record(JSON.parse(text)); }
  catch (error) {
    if (error instanceof SyntaxError) return {};
    throw error;
  }
}

async function readWindow(handle: FileHandle, position: number, size: number): Promise<string> {
  const bytes = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await handle.read(bytes, offset, size - offset, position + offset);
    if (bytesRead === 0) break;
    offset += bytesRead;
  }
  return bytes.toString("utf8", 0, offset);
}

async function readChunk(handle: FileHandle, position: number, size: number): Promise<Buffer> {
  const bytes = Buffer.alloc(size);
  const { bytesRead } = await handle.read(bytes, 0, size, position);
  return bytes.subarray(0, bytesRead);
}

async function withJournal<T>(location: { readonly path: string; readonly pinnedPath: string; readonly device: bigint },
  read: (handle: FileHandle, info: BigIntStats) => Promise<T | undefined>): Promise<T | undefined> {
  const { path, pinnedPath, device } = location;
  try {
    const before = await lstat(pinnedPath, { bigint: true });
    if (!before.isFile() || before.ino === 0n || before.nlink !== 1n || before.dev !== device ||
        (linux && (!owned(before) || (before.mode & 0o022n) !== 0n))) return;
    if (!samePath(await realpath(path), path)) return;
    await using handle = await open(pinnedPath, readFlags);
    const stamp = fileStamp(before);
    if (fileStamp(await handle.stat({ bigint: true })) !== stamp ||
        (linux && await realpath(`/proc/self/fd/${handle.fd}`) !== path)) return;
    const result = await read(handle, before);
    if (result !== undefined && fileStamp(await handle.stat({ bigint: true })) === stamp &&
        fileStamp(await lstat(path, { bigint: true })) === stamp && samePath(await realpath(path), path)) return result;
  } catch (error) {
    if (!hasFsCode(error)) throw error;
    return undefined;
  }
}

/** Scan only two levels below the selected profile; the recorded cwd is data,
 * never a path that the scanner opens. Defer body/name sampling to group pages. */
export async function scanHistoryProfile(profile: string | undefined): Promise<ProfileScan> {
  const unavailable = { available: false, truncated: false, groups: [] };
  const store = await historyProfileStore(profile);
  if (!store) return unavailable;
  const { root, base, profileKey } = store;

  const groups = new Map<string, ProfileJournal[]>();
  let count = 0;
  let truncated = false;
  const scanned = await pinnedDirectory(base, async basePath => {
    for await (const entry of await opendir(basePath)) {
      if (++count > STORE_SCAN_ENTRIES) { truncated = true; break; }
      if (!entry.isDirectory() || !entry.name.startsWith("--") || !entry.name.endsWith("--")) continue;
      const bucket = await canonicalDirectory(join(base.path, entry.name));
      if (!bucket || bucket.info.dev !== base.info.dev) continue;
      const journals = await pinnedDirectory(bucket, async bucketPath => {
        const found: ProfileJournal[] = [];
        let bucketEntries = 0;
        for await (const item of await opendir(bucketPath)) {
          if (++count > STORE_SCAN_ENTRIES || ++bucketEntries > BUCKET_SCAN_ENTRIES) { truncated = true; break; }
          if (!item.isFile() || !item.name.endsWith(".jsonl")) continue;
          const path = join(bucket.path, item.name);
          const journal = await withJournal({ path, pinnedPath: join(bucketPath, item.name), device: bucket.info.dev },
            async (handle, info): Promise<ProfileJournal | undefined> => {
              const prefix = await readWindow(handle, 0, Math.min(Number(info.size), HEADER_BYTES));
              const end = prefix.indexOf("\n");
              if (end < 0 && info.size > BigInt(HEADER_BYTES)) return;
              const { type, version, id, cwd } = jsonRecord(end < 0 ? prefix : prefix.slice(0, end));
              if (type !== "session" || version !== 3 || !validHistoryId(id) || typeof cwd !== "string" ||
                  cwd.length > MAX_CWD_LENGTH || displayControls.test(cwd) ||
                  !isAbsolute(cwd) || resolve(cwd) !== cwd || sessionDirName(cwd) !== entry.name) return;
              return { nativeSessionId: id, cwd, updatedAt: Number(info.mtimeNs / 1_000_000n), directory: bucket.path,
                filename: item.name, journal: { path, stamp: fileStamp(info), bucketKey: bucket.key, profileKey } };
            });
          if (journal) found.push(journal);
        }
        return found;
      });
      for (const journal of journals ?? []) {
        const group = groups.get(journal.cwd);
        if (group) group.push(journal);
        else groups.set(journal.cwd, [journal]);
      }
      if (count > STORE_SCAN_ENTRIES) break;
    }
    return true;
  });
  if (!scanned || !await canonicalDirectory(root.path, root.key) ||
      !await canonicalDirectory(base.path, base.key)) return unavailable;
  return { available: true, truncated, profileKey, groups: [...groups.keys()].sort().flatMap(cwd => {
    const journals = groups.get(cwd);
    if (!journals) return [];
    journals.sort((a, b) => b.updatedAt - a.updatedAt || (a.filename < b.filename ? -1 : Number(a.filename > b.filename)));
    return [{ cwd, journals }];
  }) };
}

function sampledTitle(text: string, initial: string | undefined, completeEnd: boolean) {
  const lines = text.split("\n");
  if (!completeEnd) lines.pop();
  let title = initial;
  for (const line of lines) {
    if (!line.includes("session_info")) continue;
    const { type, name } = jsonRecord(line);
    if (type === "session_info" && typeof name === "string") title = name.trim() || undefined;
  }
  return title;
}

export async function summarizeProfileJournal(profile: string, row: ProfileJournal): Promise<string | undefined> {
  if ((await historyProfileStore(profile))?.profileKey !== row.journal.profileKey) return;
  const folder = await canonicalDirectory(row.directory, row.journal.bucketKey);
  if (!folder) return;
  const path = row.journal.path;
  return pinnedDirectory(folder, bucketPath => withJournal({ path, pinnedPath: join(bucketPath, basename(path)),
    device: folder.info.dev }, async (handle, info) => {
    if (fileStamp(info) !== row.journal.stamp) return;
    const size = Number(info.size);
    const headLength = Math.min(size, TITLE_WINDOW_BYTES);
    const head = await readWindow(handle, 0, headLength);
    let title = sampledTitle(head, undefined, size === headLength);
    if (size > headLength) {
      const tail = await readWindow(handle, Math.max(TITLE_WINDOW_BYTES, size - TITLE_WINDOW_BYTES),
        Math.min(size - TITLE_WINDOW_BYTES, TITLE_WINDOW_BYTES));
      const nextLine = tail.indexOf("\n");
      if (nextLine >= 0) title = sampledTitle(tail.slice(nextLine + 1), title, true);
    }
    return (title ?? row.cwd).slice(0, 256);
  }));
}

export type ProfileJournalIndex = {
  readonly rows: readonly { readonly offset: number; readonly length: number }[];
  readonly edits: ReadonlyMap<string, { readonly offset: number; readonly length: number }>;
  readonly truncated: boolean;
};

type JournalIndexEntry = { readonly offset: number; readonly length: number;
  readonly parentId: string | undefined; readonly type: string; readonly targetId: string | undefined };

function journalRecord(text: string): WireObject | undefined {
  try { return record(JSON.parse(text)); }
  catch { return undefined; }
}

/** Lightweight identity revalidation for paging: profile, bucket, and journal stamp
 * only (stat + canonical paths). Never opens the recorded cwd and never reads the body. */
export async function verifyProfileJournal(profile: string | undefined, row: ProfileJournal): Promise<boolean> {
  if (profile === undefined) return false;
  try {
    if ((await historyProfileStore(profile))?.profileKey !== row.journal.profileKey) return false;
    const folder = await canonicalDirectory(row.directory, row.journal.bucketKey);
    if (!folder) return false;
    const path = row.journal.path;
    const info = await lstat(path, { bigint: true });
    return info.isFile() && info.ino !== 0n && info.nlink === 1n && info.dev === folder.info.dev &&
      (!linux || (owned(info) && (info.mode & 0o022n) === 0n)) &&
      fileStamp(info) === row.journal.stamp && samePath(await realpath(path), path);
  } catch (error) {
    if (!hasFsCode(error)) throw error;
    return false;
  }
}

/** Streaming/indexed read of the exact selected journal for transcript paging.
 * Pass 1 scans the snapshot line-by-line (64 KiB chunks, one bounded line at
 * a time, overlong lines skipped) and indexes only id/parent/offset per
 * entry, evicting oldest metadata beyond JOURNAL_INDEX_MAX_ENTRIES. Pass 2
 * walks the latest branch from the last entry through that index and
 * retains only message offsets plus context-edit offsets; entry bodies are
 * re-read per page by readProfileJournalPage, so retention is bounded
 * metadata, never messages. Returns undefined when identity no longer
 * matches (stale), "unavailable" when the journal exceeds the 256 MiB scan
 * budget or its header does not match the selection. The truncated flag is
 * true whenever older branch content was omitted (evicted index or broken
 * parent chain); callers must surface it. The recorded cwd is data only;
 * only the pinned bucket journal is opened, and withJournal revalidates the
 * stamp after both passes. */
export async function indexProfileJournal(profile: string | undefined, row: ProfileJournal):
  Promise<ProfileJournalIndex | "unavailable" | undefined> {
  if (profile === undefined) return;
  if ((await historyProfileStore(profile))?.profileKey !== row.journal.profileKey) return;
  const folder = await canonicalDirectory(row.directory, row.journal.bucketKey);
  if (!folder) return;
  const path = row.journal.path;
  return pinnedDirectory(folder, bucketPath => withJournal({ path, pinnedPath: join(bucketPath, basename(path)),
    device: folder.info.dev }, async (handle, info): Promise<ProfileJournalIndex | "unavailable" | undefined> => {
    if (fileStamp(info) !== row.journal.stamp) return;
    if (info.size > BigInt(JOURNAL_SCAN_MAX_BYTES)) return "unavailable";
    const size = Number(info.size);
    // Pass 1: index scan.
    const index = new Map<string, JournalIndexEntry>();
    let lastId: string | undefined;
    let truncated = false;
    let headerSeen = false;
    let pos = 0;
    let pending = Buffer.alloc(0);
    let pendingOffset = 0;
    while (pos < size || pending.length > 0) {
      if (!pending.includes(0x0a)) {
        if (pending.length > JOURNAL_MAX_LINE) {
          truncated = true;
          pending = Buffer.alloc(0);
          pendingOffset = pos;
          let found = false;
          while (pos < size && !found) {
            const chunk = await readChunk(handle, pos, Math.min(JOURNAL_READ_CHUNK, size - pos));
            if (chunk.length === 0) break;
            pos += chunk.length;
            const at = chunk.indexOf(0x0a);
            if (at >= 0) { pending = Buffer.from(chunk.subarray(at + 1)); pendingOffset = pos - pending.length; found = true; }
          }
          if (!found) break;
          continue;
        }
        if (pos >= size) {
          if (pending.length === 0) break;
          // Trailing line without LF at EOF: fall through and process it once.
        } else {
          const chunk = await readChunk(handle, pos, Math.min(JOURNAL_READ_CHUNK, size - pos));
          if (chunk.length === 0) break;
          pos += chunk.length;
          pending = Buffer.concat([pending, Buffer.from(chunk)]);
          continue;
        }
      }
      const at = pending.indexOf(0x0a);
      const lineStart = pendingOffset;
      const line = at >= 0 ? pending.subarray(0, at) : pending;
      pending = Buffer.from(pending.subarray(at >= 0 ? at + 1 : pending.length));
      pendingOffset = lineStart + line.length + (at >= 0 ? 1 : 0);
      if (line.length === 0 || line.toString("utf8").trim().length === 0) continue;
      if (line.length > JOURNAL_MAX_LINE) { truncated = true; continue; }
      const entry = journalRecord(line.toString("utf8"));
      if (!headerSeen) {
        headerSeen = true;
        if (!entry || entry.type !== "session" || entry.version !== 3 || entry.id !== row.nativeSessionId || entry.cwd !== row.cwd) {
          return "unavailable";
        }
        continue;
      }
      if (!entry || typeof entry.id !== "string" || !entry.id || entry.type === "session") continue;
      lastId = entry.id;
      if (index.has(entry.id)) index.delete(entry.id);
      index.set(entry.id, { offset: lineStart, length: line.length,
        parentId: typeof entry.parentId === "string" && entry.parentId ? entry.parentId : undefined,
        type: typeof entry.type === "string" ? entry.type : "",
        targetId: entry.type === "context_edit" && typeof entry.targetId === "string" ? entry.targetId : undefined });
      while (index.size > JOURNAL_INDEX_MAX_ENTRIES) {
        // Oldest metadata is evicted; the branch walk below can then no
        // longer reach older content and flags the transcript truncated.
        const oldest = index.keys().next();
        if (oldest.done) break;
        index.delete(oldest.value);
      }
      if (at < 0) break;
    }
    if (!headerSeen) return "unavailable";
    // Pass 2: latest-branch walk through the index, newest first, retaining
    // only message offsets and context-edit offsets, in chronological order.
    const branch: JournalIndexEntry[] = [];
    const seen = new Set<string>();
    let current = lastId;
    while (current !== undefined) {
      if (seen.has(current)) { truncated = true; break; }
      seen.add(current);
      const indexed = index.get(current);
      if (!indexed) {
        // Parent evicted or its line skipped: older branch content is unreachable.
        truncated = true;
        break;
      }
      branch.push(indexed);
      current = indexed.parentId;
    }
    const rows: { offset: number; length: number }[] = [];
    const edits = new Map<string, { offset: number; length: number }>();
    for (const entry of branch.reverse()) {
      if (entry.type === "message") rows.push({ offset: entry.offset, length: entry.length });
      if (entry.type === "context_edit" && entry.targetId !== undefined) {
        // The branch index already bounds this map. Dropping an edit could
        // show the original text of a message the user removed.
        edits.set(entry.targetId, { offset: entry.offset, length: entry.length });
      }
    }
    return { rows, edits, truncated };
  }));
}

export type IndexedJournalRow = { readonly at: number; readonly row: WireObject; readonly omitted: boolean };
export type IndexedJournalPage = { readonly rows: readonly IndexedJournalRow[];
  readonly nextUntil: number; readonly truncated: boolean };
/** Maps one re-read branch message to the row the caller will serialize.
 * Returning undefined consumes the position without emitting a row (a
 * non-visible message), exactly like the previous transcript capture. */
export type JournalPageAssembler = (entry: WireObject, at: number) =>
  { readonly row: WireObject; readonly cost: number; readonly omitted: boolean } | undefined;

/** Reopens and pins the exact selected journal for one requested page, then
 * serves up to maxRows rows ending at `until` (exclusive) from the retained
 * offsets: newest first, byte-budgeted by envelopeBytes plus per-row cost
 * (plus one separator between consecutive rows), so the serialized page
 * fits maxBytes. Context edits are re-read and applied on read; corrupt
 * lines and dropped rows consume their position, and corrupt lines flag
 * truncation. At most maxDrops non-emitted positions are consumed per call,
 * which bounds the reads to maxRows + maxDrops + 1 lines of at most
 * JOURNAL_MAX_LINE each. The index is never rescanned, the recorded cwd is
 * never opened, and profile/bucket/stamp are revalidated with the source
 * pinned throughout, so a changed journal reads as stale (undefined). */
export async function readProfileJournalPage(profile: string | undefined, row: ProfileJournal,
  index: ProfileJournalIndex, request: { readonly until: number; readonly maxRows: number;
    readonly maxBytes: number; readonly envelopeBytes: number; readonly maxDrops: number;
    readonly assemble: JournalPageAssembler }): Promise<IndexedJournalPage | undefined> {
  if (profile === undefined) return;
  if ((await historyProfileStore(profile))?.profileKey !== row.journal.profileKey) return;
  const folder = await canonicalDirectory(row.directory, row.journal.bucketKey);
  if (!folder) return;
  const path = row.journal.path;
  return pinnedDirectory(folder, bucketPath => withJournal({ path, pinnedPath: join(bucketPath, basename(path)),
    device: folder.info.dev }, async (handle, info): Promise<IndexedJournalPage | undefined> => {
    if (fileStamp(info) !== row.journal.stamp) return;
    const line = async (loc: { readonly offset: number; readonly length: number }) =>
      journalRecord(await readWindow(handle, loc.offset, loc.length));
    const messageEvent = async (at: number): Promise<{ message: WireObject | undefined; corrupt: boolean }> => {
      const loc = index.rows[at];
      if (!loc) return { message: undefined, corrupt: true };
      const entry = await line(loc);
      if (!entry || entry.type !== "message" || typeof entry.id !== "string") return { message: undefined, corrupt: true };
      const editLoc = index.edits.get(entry.id);
      if (editLoc) {
        const edit = await line(editLoc);
        if (!edit || edit.type !== "context_edit" || edit.targetId !== entry.id) return { message: undefined, corrupt: true };
        const replaced = applyContextReplacement(record(entry.message), edit.replacement);
        return { message: replaced, corrupt: false };
      }
      return { message: record(entry.message), corrupt: false };
    };
    const picked: IndexedJournalRow[] = [];
    let truncated = index.truncated;
    let bytes = request.envelopeBytes;
    let drops = 0;
    let pos = Math.min(request.until, index.rows.length);
    while (picked.length < request.maxRows && pos > 0 && drops <= request.maxDrops) {
      const at = pos - 1;
      const event = await messageEvent(at);
      if (event.corrupt) truncated = true;
      if (event.message === undefined) { drops++; pos--; continue; }
      const assembled = request.assemble(event.message, at);
      if (assembled === undefined) { drops++; pos--; continue; }
      const cost = assembled.cost + (picked.length > 0 ? 1 : 0);
      if (bytes + cost > request.maxBytes) break; // Position at stays for the next page.
      picked.push({ at, row: assembled.row, omitted: assembled.omitted });
      bytes += cost;
      pos--;
    }
    picked.reverse();
    return { rows: picked, nextUntil: pos, truncated };
  }));
}
