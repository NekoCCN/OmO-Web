import { dlopen, ptr } from "bun:ffi";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, opendirSync,
  readSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, parse, relative } from "node:path";
import { fileStamp, hasFsCode, historyStoreKey, nodeKey, sameDirectoryIdentity } from "./cli-history-identity.ts";
import type { DeletionInventory, HistoryDeleteStatus, ScopedSummary } from "./cli-history.ts";

const flags = 0x02200000; // OPEN_REPARSE_POINT | BACKUP_SEMANTICS
const attributes = 0x80;
const shareRead = 1, shareWrite = 2;
const directory = 0x10, reparse = 0x400;
const kernel = () => dlopen("kernel32.dll", {
  CreateFileW: { args: ["ptr", "u32", "u32", "ptr", "u32", "u32", "ptr"], returns: "ptr" },
  GetFileInformationByHandle: { args: ["ptr", "ptr"], returns: "i32" },
  GetVolumeInformationByHandleW: { args: ["ptr", "ptr", "u32", "ptr", "ptr", "ptr", "ptr", "u32"], returns: "i32" },
  ReadFile: { args: ["ptr", "ptr", "u32", "ptr", "ptr"], returns: "i32" },
  SetFileInformationByHandle: { args: ["ptr", "i32", "ptr", "u32"], returns: "i32" },
  CloseHandle: { args: ["ptr"], returns: "i32" },
  GetLastError: { args: [], returns: "u32" },
});
let library: ReturnType<typeof kernel> | undefined;
export function windowsJournalMoveSupported(): boolean {
  if (process.platform !== "win32" || process.arch !== "x64") return false;
  try { return Boolean(library ??= kernel()); } catch { return false; }
}

const samePath = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const wide = (value: string) => Buffer.from(value + "\0", "utf16le");
const found = (path: string) => {
  try { return lstatSync(path, { bigint: true }); }
  catch (error) { if (!hasFsCode(error) || error.code !== "ENOENT") throw error; }
};
class MoveRefused extends Error {
  constructor(readonly status: HistoryDeleteStatus) { super(status); }
}

/** Pin every NTFS ancestor and acquire Native's move lease before examining or
 * renaming the exact journal. Rename by source handle, with no overwrite. */
export function moveWindowsJournal(row: ScopedSummary, inventory: DeletionInventory): HistoryDeleteStatus {
  if (!windowsJournalMoveSupported() || !library) return "unverified";
  const journal = row.journal;
  if (!journal || dirname(journal.path) !== inventory.bucket || journal.bucketKey !== nodeKey(inventory.identity) ||
      journal.profileKey !== inventory.profileKey || inventory.journalCounts.get(row.nativeSessionId) !== 1) return "stale";
  const root = parse(inventory.bucket).root;
  if (!/^[A-Za-z]:\\$/u.test(root) || !isAbsolute(journal.path)) return "unsafe";
  const native = library.symbols;
  const handles: NonNullable<ReturnType<typeof native.CreateFileW>>[] = [];
  const refuse = (status: HistoryDeleteStatus): never => { throw new MoveRefused(status); };
  function handle(path: string, access: number, share: number, folder: boolean) {
    const h = native.CreateFileW(ptr(wide(path)), access, share, null, 3, flags, null);
    if (h === null || h < 0 || h >= Number.MAX_SAFE_INTEGER) {
      const code = native.GetLastError();
      return refuse(code === 32 || code === 33 ? "in_use" : code === 2 || code === 3 ? "stale" : "unverified");
    }
    handles.push(h);
    const info = Buffer.alloc(52);
    if (!native.GetFileInformationByHandle(h, ptr(info))) return refuse("unverified");
    const attrs = info.readUInt32LE();
    if ((attrs & reparse) || Boolean(attrs & directory) !== folder) return refuse("unsafe");
    return { h, info };
  }
  let lock: { path: string; fd: number; stamp: string } | undefined;
  let renamed = false;
  try {
    if (row.workspaceKey !== undefined) {
      const workspace = found(row.cwd);
      if (!workspace?.isDirectory() || !sameDirectoryIdentity(row.workspaceKey, nodeKey(workspace)) ||
          !samePath(realpathSync(row.cwd), row.cwd)) return "stale";
    }
    const volume = handle(root, attributes, shareRead | shareWrite, true);
    const fs = Buffer.alloc(64);
    if (!native.GetVolumeInformationByHandleW(volume.h, null, 0, null, null, null, ptr(fs), 32) ||
        fs.toString("utf16le").split("\0", 1)[0] !== "NTFS") return "unverified";
    let current = root;
    for (const part of relative(root, inventory.bucket).split("\\")) {
      if (!part || part === "." || part === "..") return "unsafe";
      current = join(current, part);
      handle(current, attributes, shareRead | shareWrite, true);
      if (found(join(current, "omo-desktop-moved.json"))) return "unsafe";
    }
    if (!samePath(realpathSync(inventory.bucket), inventory.bucket)) return "unsafe";
    const base = dirname(inventory.bucket);
    if (historyStoreKey(lstatSync(dirname(base), { bigint: true }), lstatSync(base, { bigint: true })) !== inventory.profileKey) return "stale";
    const bucketStamp = () => fileStamp(lstatSync(inventory.bucket, { bigint: true }));
    if (bucketStamp() !== inventory.stamp) return "unverified";
    const source = handle(journal.path, 0x80010000, shareRead, false); // GENERIC_READ | DELETE; exclude other writers and movers
    const volumeId = source.info.readUInt32LE(28);
    if (source.info.readUInt32LE(40) !== 1 || volumeId !== volume.info.readUInt32LE(28)) return "unsafe";
    const before = lstatSync(journal.path, { bigint: true });
    if (!before.isFile() || fileStamp(before) !== journal.stamp || !samePath(realpathSync(journal.path), journal.path)) return "stale";
    const prefix = Buffer.alloc(4096), read = Buffer.alloc(4);
    if (!native.ReadFile(source.h, ptr(prefix), prefix.length, ptr(read), null)) return "unverified";
    const line = prefix.subarray(0, read.readUInt32LE()).toString("utf8").split("\n", 1)[0];
    const header = JSON.parse(line ?? "");
    if (header?.type !== "session" || header.version !== 3 || header.id !== row.nativeSessionId || header.cwd !== row.cwd) return "stale";
    const encoded = encodeURIComponent(row.nativeSessionId);
    if (!/^[A-Za-z0-9%_@-]{1,200}$/u.test(encoded)) return "unsafe";
    const ensure = (path: string, newOnly = false) => {
      try {
        mkdirSync(path);
        if (dirname(path) === inventory.bucket) inventory.stamp = bucketStamp();
      } catch (error) { if (newOnly || !hasFsCode(error) || error.code !== "EEXIST") throw error; }
      const opened = handle(path, attributes, shareRead | shareWrite, true);
      if (opened.info.readUInt32LE(28) !== volumeId || !samePath(realpathSync(path), path)) return refuse("unsafe");
    };
    const holders = join(inventory.bucket, "session-holders");
    ensure(holders);
    const owner = join(holders, encoded);
    ensure(owner);
    const lease = join(owner, "move.lock");
    let fd: number;
    try { fd = openSync(lease, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY); }
    catch (error) { if (hasFsCode(error) && error.code === "EEXIST") return "in_use"; throw error; }
    lock = { path: lease, fd, stamp: fileStamp(fstatSync(fd, { bigint: true })) };
    writeFileSync(fd, inventory.mover);
    lock.stamp = fileStamp(fstatSync(fd, { bigint: true }));
    const occupied = () => {
      const dir = opendirSync(owner);
      try {
        for (let item = dir.readSync(); item; item = dir.readSync()) if (item.name !== "move.lock") return true;
        return false;
      } finally { dir.closeSync(); }
    };
    if (occupied()) return "in_use";
    const trash = join(inventory.bucket, ".omo-web-trash");
    ensure(trash);
    const slot = join(trash, crypto.randomUUID());
    ensure(slot, true);
    const target = join(slot, basename(journal.path).slice(0, -".jsonl".length) + ".trash");
    const leaseStat = found(lease);
    if (!leaseStat || fileStamp(leaseStat) !== lock.stamp || Date.now() - Number(leaseStat.mtimeMs) >= 10_000 ||
        occupied()) return "in_use";
    if (bucketStamp() !== inventory.stamp || fileStamp(lstatSync(journal.path, { bigint: true })) !== journal.stamp ||
        found(target)) return "stale";
    const targetName = Buffer.from(target, "utf16le");
    // FILE_RENAME_INFO, x64: false ReplaceIfExists, NULL RootDirectory, byte count, name.
    const rename = Buffer.alloc(20 + targetName.length + 2);
    rename.writeUInt32LE(targetName.length, 16);
    targetName.copy(rename, 20);
    if (!native.SetFileInformationByHandle(source.h, 3, ptr(rename), rename.length)) return "unverified";
    renamed = true;
    inventory.stamp = bucketStamp();
    const after = lstatSync(target, { bigint: true });
    return after.isFile() && after.nlink === 1n && nodeKey(after) === nodeKey(before) ? "deleted" : "outcome_unknown";
  } catch (error) {
    return renamed ? "outcome_unknown" : error instanceof MoveRefused ? error.status : "unverified";
  } finally {
    try {
      if (lock) {
        closeSync(lock.fd);
        const current = found(lock.path);
        if (current?.isFile() && current.nlink === 1n && fileStamp(current) === lock.stamp) unlinkSync(lock.path);
      }
    } catch { /* An unremovable lease remains fail-closed. */ }
    for (const h of handles.reverse()) native.CloseHandle(h);
  }
}
