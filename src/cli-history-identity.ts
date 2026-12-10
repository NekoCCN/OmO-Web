import type { BigIntStats } from "node:fs";

export const hasFsCode = (error: unknown): error is Error & { readonly code: string } =>
  error instanceof Error && "code" in error && typeof error.code === "string";

export const nodeKey = (info: BigIntStats) => `${info.dev}:${info.ino}:${info.birthtimeNs}`;
/** Same directory identity, ignoring the device number. The device number
 * is assigned per mount and per boot, so a key recorded before a reboot
 * must still match the same directory now. Inode plus birth time still
 * distinguish a deleted-and-recreated directory at the same path. Windows
 * volume serials are stable across boot, so this is a no-op there. */
export const sameDirectoryIdentity = (stored: string, current: string): boolean => {
  const tail = (value: string) => value.slice(value.indexOf(":") + 1);
  return stored === current || tail(stored) === tail(current);
};
export const fileStamp = (info: BigIntStats) =>
  `${nodeKey(info)}:${info.ctimeNs}:${info.mtimeNs}:${info.size}:${info.uid}:${info.mode}:${info.nlink}`;
export const owned = (info: BigIntStats) => info.ino !== 0n && Number(info.uid) === process.getuid?.();
export const ownedDirectory = (info: BigIntStats) => info.isDirectory() && owned(info) && (info.mode & 0o022n) === 0n;

export const historyStoreKey = (profile: BigIntStats, sessions: BigIntStats) =>
  profile.isDirectory() && profile.ino !== 0n && sessions.isDirectory() && sessions.ino !== 0n
    ? `${nodeKey(profile)}/${nodeKey(sessions)}` : undefined;

/** Native per-cwd journal bucket. This flattening is not injective. */
export function sessionDirName(cwd: string): string {
  return `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
}

export function validHistoryId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 200 && !/[/\\\0]/.test(value);
}
