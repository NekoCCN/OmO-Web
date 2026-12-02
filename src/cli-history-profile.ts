import { constants } from "node:fs";
import type { BigIntStats } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import { fileStamp, hasFsCode, historyStoreKey, nodeKey, owned, ownedDirectory, sessionDirName, validHistoryId } from "./cli-history-identity.ts";
import { record } from "./protocol.ts";

const STORE_SCAN_ENTRIES = 8_192;
const BUCKET_SCAN_ENTRIES = 4_000;
const HEADER_BYTES = 4_096;
const TITLE_WINDOW_BYTES = 32_768;
const MAX_CWD_LENGTH = 4_096;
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
