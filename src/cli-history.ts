import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, opendirSync,
  readSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import type { BigIntStats } from "node:fs";
import { lstat, open, opendir, readFile, readdir, realpath } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { WebError, record, transcriptMessage } from "./protocol.ts";
import type { WireObject } from "./protocol.ts";
import type { BranchSource } from "./session-branches.ts";
import { WorkspaceAccess } from "./workspace-access.ts";
import { moveWindowsJournal, windowsJournalMoveSupported } from "./windows-journal-move.ts";
import { historyProfileStore } from "./cli-history-profile.ts";
import { fileStamp, hasFsCode, historyStoreKey, nodeKey, owned, ownedDirectory,
  sameDirectoryIdentity, sessionDirName, validHistoryId as validId } from "./cli-history-identity.ts";

export { sessionDirName } from "./cli-history-identity.ts";

/**
 * Scan and read budgets. An exact catalog checks only its native bucket and
 * ranks matching recorded cwd headers. Each exact summary samples at most
 * two maxHeaderBytes windows, regardless of journal size. Legacy list() stats
 * every candidate, ranks newest first,
 * then fully parses only what fits: at most maxListFiles files and
 * maxListBytes aggregate content bytes, returning at most maxSessions
 * summaries. Journals above maxFileBytes skip the full parse: list()
 * summarizes them from bounded head/tail windows (first and last
 * maxHeaderBytes, complete JSONL records only) so an oversized named journal
 * stays discoverable, while read() still refuses the full transcript and
 * branch/resume admission keeps its own bounded header checks. Sampling
 * misses renames that land strictly between the two windows; names found in
 * the tail window win over head names, otherwise the workspace cwd is shown.
 * read() returns at most maxMessages messages.
 */
export const CLI_HISTORY_LIMITS = {
  maxFileBytes: 8 * 1024 * 1024,
  maxFilesPerDir: 2000,
  maxListFiles: 200,
  maxListBytes: 32 * 1024 * 1024,
  maxSessions: 500,
  maxMessages: 1000,
  maxHeaderBytes: 131_072,
} as const;

export type CliSessionSummary = {
  readonly id: string;
  readonly name: string;
  readonly cwd: string;
  readonly updatedAt: number;
};

export type CliHistoryList = {
  readonly available: boolean;
  readonly sessions: readonly CliSessionSummary[];
};

export type CliSessionDetail = {
  readonly session: CliSessionSummary;
  readonly messages: readonly WireObject[];
  /** Server-only identity for workspace DAG matching. Never send to the browser. */
  readonly internal: { readonly nativeSessionId: string };
};

type HistoryDirectory = { readonly root: string; readonly workspaceKey?: string };
type FileRef = HistoryDirectory & { readonly path: string; readonly bucketKey?: string; readonly profileKey?: string };
export type ScopedBranchSource = BranchSource & { readonly workspaceKey?: string };
type JournalSelection = { readonly path: string; readonly stamp: string; readonly bucketKey: string;
  readonly profileKey?: string };
export type ScopedSummary = CliSessionSummary & { readonly nativeSessionId: string; readonly workspaceKey?: string;
  readonly journal?: JournalSelection };
export type HistoryDeleteStatus = "deleted" | "stale" | "unsafe" | "in_use" | "unverified" | "failed" | "outcome_unknown";
export type HistoryOwner = { readonly nativeId?: string | null; readonly path?: string | null; readonly parked?: true };
export type DeletionInventoryCause = "ok" | "unsupported" | "mover-unverified" | "scan-budget" | "bucket-changed" | "unsafe";
export type DeletionInventoryResult = {
  readonly inventory: DeletionInventory | "unsafe" | "unverified";
  readonly cause: DeletionInventoryCause;
};
export type DeletionInventory = {
  readonly bucket: string;
  readonly identity: BigIntStats;
  readonly profileKey: string | undefined;
  readonly journalCounts: ReadonlyMap<string, number>;
  readonly mover: string;
  stamp: string;
};

type LoadedContent = {
  readonly sessionId: string;
  readonly cwd: string;
  readonly updatedAt: number;
  readonly bytes: number;
  readonly entries: readonly WireObject[];
};

/**
 * Read-only view over native OmO CLI transcripts.
 *
 * Integrator notes: Main passes the resolved agent dir, or undefined when the
 * feature is off; undefined disables the reader (available:false, every read
 * rejected) and Main may skip instantiating it entirely. Pass
 * already-canonical workspace roots (the same roots given to Sessions).
 * Public session ids are the native header session ids, never file paths:
 * they are only matched against parsed headers, never used to touch the file
 * system. read() additionally returns internal.nativeSessionId, the durable
 * native session identity for workspace DAG matching; depend on that field,
 * not on the public id encoding, and never serialize it to the browser. The
 * reader is offline: it never contacts the engine and never touches the Web
 * data dir. Only <agentDir>/sessions/--<normalized cwd>-- directories of the
 * configured workspaces are scanned, newest first by file mtime; updatedAt is
 * that mtime. Raw history on the latest active branch is shown (compaction
 * summaries are not substituted), context edits are applied, and visible
 * messages go through the same transcriptMessage projection as Web snapshots.
 */
export type OwnedJournalHeader = { readonly sessionId: string; readonly cwd: string; readonly version: unknown };

/** Bounded canonical header read for an owned regular native journal: O_NOFOLLOW,
 * single-link, owner-only, descriptor-resolved, first 128 KiB only. Never parses the body,
 * so ordinary resume pays no full-transcript budget. Returns undefined when the file
 * cannot be proven to be the authorized journal (missing, link, foreign owner, oversized
 * header, or unparsable first line). */
export async function readOwnedJournalHeader(path: string): Promise<OwnedJournalHeader | undefined> {
  let handle: FileHandle | undefined;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const target = await handle.stat();
    if (!target.isFile() || target.nlink !== 1 || (process.getuid && target.uid !== process.getuid()) ||
      (process.platform === "linux" && await realpath(`/proc/self/fd/${handle.fd}`) !== path)) return undefined;
    const { header } = parse(await readPrefix(handle, CLI_HISTORY_LIMITS.maxHeaderBytes));
    if (!header || typeof header.cwd !== "string") return undefined;
    return { sessionId: header.id as string, cwd: header.cwd, version: header.version };
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export class CliHistory {
  readonly #agentDir: string | undefined;
  readonly #workspaces: readonly string[] | WorkspaceAccess;
  #roots: Promise<readonly string[]> | undefined;

  constructor(agentDir: string | undefined, workspaces: readonly string[] | WorkspaceAccess) {
    this.#agentDir = agentDir === undefined ? undefined : resolve(agentDir);
    this.#workspaces = workspaces instanceof WorkspaceAccess ? workspaces : [...workspaces];
  }

  async list(): Promise<CliHistoryList> {
    const detailed = await this.listWithIds();
    if (!detailed.available) return { available: false, sessions: [] };
    return { available: true,
      sessions: detailed.sessions.map(({ id, name, cwd, updatedAt }) => ({ id, name, cwd, updatedAt })) };
  }

  /** Server-only list carrying the durable native id per row for alias coalescing.
   * Never serialize nativeSessionId to the browser; the public list stays opaque. */
  async listWithIds(scope?: HistoryDirectory): Promise<{ readonly available: boolean;
    readonly sessions: readonly ScopedSummary[] }> {
    const scanned = await this.#scan(scope);
    if (!scanned.available) return { available: false, sessions: [] };
    const candidates: { file: FileRef; mtimeMs: number; size: number; sessionId?: string; stamp?: string }[] = [];
    for (const file of scanned.files) {
      try {
        const target = await lstat(file.path);
        if (!target.isFile()) continue;
        // Native's flattened bucket name is not injective. In a scoped list,
        // ignore journals for a colliding cwd before ranking or sampling.
        const header = scope === undefined ? undefined : await this.#headerOf(file.path);
        if (scope !== undefined && header?.cwd !== scope.root) continue;
        const identity = scope === undefined ? undefined : await lstat(file.path, { bigint: true });
        candidates.push({ file, mtimeMs: target.mtimeMs, size: target.size,
          ...(identity?.isFile() ? { stamp: fileStamp(identity) } : {}),
          ...(header === undefined ? {} : { sessionId: header.sessionId }) });
      } catch {
        continue;
      }
    }
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.file.path < b.file.path ? -1 : 1));
    const sessions: ScopedSummary[] = [];
    let bytes = 0;
    let parsed = 0;
    const sampleLimit = 2 * CLI_HISTORY_LIMITS.maxHeaderBytes;
    const fullLimit = scope === undefined ? CLI_HISTORY_LIMITS.maxFileBytes : sampleLimit;
    for (const candidate of candidates) {
      if (sessions.length >= CLI_HISTORY_LIMITS.maxSessions ||
        parsed >= CLI_HISTORY_LIMITS.maxListFiles || bytes >= CLI_HISTORY_LIMITS.maxListBytes) break;
      const budget = candidate.size <= fullLimit ? candidate.size : sampleLimit;
      // Reserve scoped bytes and attempts even if the candidate is invalidated
      // during the read. A growing small journal cannot exceed its reservation.
      if (scope !== undefined && budget > CLI_HISTORY_LIMITS.maxListBytes - bytes) continue;
      try {
        if (!await this.#rootMatches(candidate.file)) continue;
        if (scope !== undefined) {
          parsed += 1;
          bytes += budget;
        }
        const summary = candidate.size <= fullLimit
          ? await this.#loadContent(candidate.file.path, scope === undefined ? undefined : budget)
          : await this.#summarizeOversized(candidate.file.path, fullLimit);
        if (scope === undefined) {
          parsed += 1;
          bytes += summary.bytes;
        }
        if (summary.cwd !== candidate.file.root || (candidate.sessionId !== undefined && summary.sessionId !== candidate.sessionId) ||
          !await this.#rootMatches(candidate.file)) continue;
        const { sessionId, cwd, updatedAt } = summary;
        const name = "entries" in summary ? nameOf(summary.entries, cwd) : summary.name;
        const path = candidate.file.path;
        const stamp = candidate.stamp;
        const { bucketKey, profileKey } = candidate.file;
        const journal = stamp !== undefined && bucketKey !== undefined && profileKey !== undefined &&
          fileStamp(await lstat(path, { bigint: true })) === stamp
          ? { path, stamp, bucketKey, profileKey } : undefined;
        sessions.push({ id: sessionId, name, cwd, updatedAt, nativeSessionId: sessionId,
          ...(journal === undefined ? {} : { journal }),
          ...(candidate.file.workspaceKey === undefined ? {} : { workspaceKey: candidate.file.workspaceKey }) });
      } catch {
        continue;
      }
    }
    if (scope !== undefined && scanned.profileKey !== undefined && scanned.bucket !== undefined) {
      const currentProfile = (await historyProfileStore(this.#agentDir))?.profileKey;
      const currentBucket = await lstat(scanned.bucket.path, { bigint: true }).then(info =>
        info.isDirectory() ? nodeKey(info) : undefined, () => undefined);
      if (currentProfile !== scanned.profileKey || currentBucket !== scanned.bucket.key) {
        for (let i = 0; i < sessions.length; i++) {
          const { journal: _dropped, ...rest } = sessions[i]!;
          sessions[i] = rest;
        }
      }
    }
    sessions.sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return { available: true, sessions: sessions.slice(0, CLI_HISTORY_LIMITS.maxSessions) };
  }

  async read(id: string, cwd?: string, workspaceKey?: string): Promise<CliSessionDetail> {
    checkId(id);
    const scanned = await this.#scan(cwd === undefined ? undefined : { root: cwd, workspaceKey });
    if (!scanned.available) throw unavailable();
    for (const file of scanned.files) {
      if ((cwd !== undefined && cwd !== file.root) ||
          (workspaceKey !== undefined && (file.workspaceKey === undefined || !sameDirectoryIdentity(workspaceKey, file.workspaceKey))) || !await this.#rootMatches(file)) continue;
      const header = await this.#headerOf(file.path);
      if (!header || header.sessionId !== id || header.cwd !== file.root) continue;
      if (!await this.#rootMatches(file)) throw notFound();
      const loaded = await this.#loadContent(file.path);
      if (loaded.cwd !== file.root || loaded.sessionId !== id) throw invalid();
      if (!await this.#rootMatches(file)) throw notFound();
      const session = { id: loaded.sessionId, name: nameOf(loaded.entries, loaded.cwd),
        cwd: loaded.cwd, updatedAt: loaded.updatedAt };
      return { session, messages: project(loaded.entries), internal: { nativeSessionId: loaded.sessionId } };
    }
    throw notFound();
  }

  /** Server-only branch source. Resolve the previously authorized history id AND cwd,
   * not any candidate path supplied by a client. Sessions revalidates the file on its own descriptor. */
  async branchSource(id: string, cwd: string, expectedKey?: string): Promise<ScopedBranchSource> {
    checkId(id);
    const policy = this.#workspaces;
    const workspaceKey = policy instanceof WorkspaceAccess ? await policy.exact(cwd) : undefined;
    if (policy instanceof WorkspaceAccess ? workspaceKey === undefined ||
      (expectedKey !== undefined && !sameDirectoryIdentity(expectedKey, workspaceKey)) :
      !policy.includes(cwd) || await realpath(cwd).catch(() => undefined) !== cwd) throw notFound();
    const scanned = await this.#scan({ root: cwd, workspaceKey });
    if (!scanned.available) throw unavailable();
    let sourcePath: string | undefined;
    for (const file of scanned.files) {
      // Without a WorkspaceAccess policy there is no key to compare; the
      // plain path-list policy above already authorized this cwd.
      if (file.root !== cwd ||
        (policy instanceof WorkspaceAccess &&
          (file.workspaceKey === undefined || workspaceKey === undefined || !sameDirectoryIdentity(file.workspaceKey, workspaceKey))) ||
        await realpath(file.path).catch(() => undefined) !== file.path || !await this.#rootMatches(file)) continue;
      const header = await readOwnedJournalHeader(file.path);
      if (!header || header.sessionId !== id || header.cwd !== cwd || header.version !== 3) continue;
      if (sourcePath !== undefined) throw new WebError(409, "branch_stale", "CLI 会话身份不唯一，请刷新列表。");
      sourcePath = file.path;
    }
    if (!sourcePath || (policy instanceof WorkspaceAccess &&
        !sameDirectoryIdentity(workspaceKey ?? "", await policy.exact(cwd) ?? ""))) throw notFound();
    return { cwd, nativeSessionId: id, sourcePath, ...(workspaceKey === undefined ? {} : { workspaceKey }) };
  }

  /** One bounded exact-bucket identity pass per batch, not one transcript scan per selected row. */
  async deletionInventory(cwd: string): Promise<DeletionInventory | "unsafe" | "unverified"> {
    return (await this.deletionInventoryDetailed(cwd)).inventory;
  }
  /** Bounded per-cause receipt for the inventory above (codes only, no
   * paths). A busy bucket moving under the scan retries once before
   * failing closed; quarantine still revalidates the stamp and the exact
   * journal identity at move time. */
  async deletionInventoryDetailed(cwd: string): Promise<DeletionInventoryResult> {
    const first = await this.#deletionInventoryOnce(cwd);
    return first.cause === "bucket-changed" ? await this.#deletionInventoryOnce(cwd) : first;
  }
  async #deletionInventoryOnce(cwd: string): Promise<DeletionInventoryResult> {
    if (!historyQuarantineSupported() || this.#agentDir === undefined) return { inventory: "unverified", cause: "unsupported" };
    const base = join(this.#agentDir, "sessions");
    const bucket = join(base, sessionDirName(cwd));
    try {
      const mover = await nativeMoverRecord();
      if (!mover) return { inventory: "unverified", cause: "mover-unverified" };
      const identity = await lstat(bucket, { bigint: true });
      const windows = process.platform === "win32";
      const canonical = await realpath(bucket);
      if (windows ? !identity.isDirectory() || identity.ino === 0n || canonical.toLowerCase() !== bucket.toLowerCase()
        : !ownedDirectory(identity) || canonical !== bucket) return { inventory: "unsafe", cause: "unsafe" };
      const profileKey = historyStoreKey(await lstat(this.#agentDir, { bigint: true }), await lstat(base, { bigint: true }));
      const counts = new Map<string, number>();
      const dir = await opendir(bucket);
      let entries = 0;
      let journals = 0;
      for await (const entry of dir) {
        // Do not guess uniqueness when the directory exceeds the exact-catalog budget.
        if (++entries > 2 * CLI_HISTORY_LIMITS.maxFilesPerDir) return { inventory: "unverified", cause: "scan-budget" };
        if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
        if (++journals > CLI_HISTORY_LIMITS.maxFilesPerDir) return { inventory: "unverified", cause: "scan-budget" };
        const handle = await open(join(bucket, entry.name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const info = await handle.stat();
          if (!info.isFile()) return { inventory: "unsafe", cause: "unsafe" };
          const header = shortHeader(await readAt(handle, 0, Math.min(info.size, DELETE_HEADER_BYTES)), info.size);
          if (header && validId(header.id)) counts.set(header.id, (counts.get(header.id) ?? 0) + 1);
        } finally {
          await handle.close();
        }
      }
      const stamp = fileStamp(identity);
      if (fileStamp(await lstat(bucket, { bigint: true })) !== stamp) return { inventory: "unverified", cause: "bucket-changed" };
      return { inventory: { bucket, identity, profileKey, journalCounts: counts, mover, stamp }, cause: "ok" };
    } catch (error) {
      if (error instanceof UnsafeHistory || hasFsCode(error)) return { inventory: "unsafe", cause: "unsafe" };
      throw error;
    }
  }

  async #rootsList(): Promise<readonly string[]> {
    const policy = this.#workspaces;
    if (policy instanceof WorkspaceAccess) return policy.paths();
    this.#roots ??= (async () => {
      const canonical: string[] = [];
      for (const root of policy) {
        try {
          const target = await realpath(root);
          if ((await lstat(target)).isDirectory() && !canonical.includes(target)) canonical.push(target);
        } catch {
          continue;
        }
      }
      return canonical;
    })();
    return this.#roots;
  }

  async #rootMatches(file: FileRef): Promise<boolean> {
    return !(this.#workspaces instanceof WorkspaceAccess) ||
      (file.workspaceKey !== undefined && sameDirectoryIdentity(file.workspaceKey, await this.#workspaces.exact(file.root) ?? ""));
  }

  async #scan(scope?: HistoryDirectory): Promise<{ available: boolean; files: FileRef[]; profileKey?: string;
    bucket?: { readonly path: string; readonly key: string } }> {
    if (this.#agentDir === undefined) return { available: false, files: [] };
    const base = join(this.#agentDir, "sessions");
    try {
      if (!(await lstat(base)).isDirectory()) return { available: false, files: [] };
    } catch {
      return { available: false, files: [] };
    }
    const store = scope === undefined ? undefined : await historyProfileStore(this.#agentDir);
    const files: FileRef[] = [];
    let verifiedProfileKey: string | undefined;
    let verifiedBucket: { readonly path: string; readonly key: string } | undefined;
    const roots = await (scope === undefined || !(this.#workspaces instanceof WorkspaceAccess) ? this.#rootsList() : [scope.root]);
    for (const root of roots) {
      if (scope !== undefined && root !== scope.root) continue;
      const workspaceKey = this.#workspaces instanceof WorkspaceAccess ? await this.#workspaces.exact(root) : undefined;
      if ((this.#workspaces instanceof WorkspaceAccess && workspaceKey === undefined) ||
        (scope?.workspaceKey !== undefined && (workspaceKey === undefined || !sameDirectoryIdentity(scope.workspaceKey, workspaceKey)))) continue;
      const dir = join(base, sessionDirName(root));
      try {
        const bucket = await lstat(dir, { bigint: true });
        if (!bucket.isDirectory()) continue;
        const bucketKey = scope === undefined ? undefined : nodeKey(bucket);
        const dirents = await readdir(dir, { withFileTypes: true });
        const profileKey = store !== undefined && bucket.ino !== 0n && bucket.dev === store.base.info.dev &&
          (process.platform !== "linux" || ownedDirectory(bucket)) &&
          (await historyProfileStore(this.#agentDir))?.profileKey === store.profileKey &&
          nodeKey(await lstat(dir, { bigint: true })) === bucketKey
          ? store.profileKey : undefined;
        if (profileKey !== undefined && bucketKey !== undefined) {
          verifiedProfileKey = profileKey;
          verifiedBucket = { path: dir, key: bucketKey };
        }
        const names = dirents.filter(entry => entry.isFile() && entry.name.endsWith(".jsonl")).map(entry => entry.name);
        names.sort();
        for (const name of names.slice(0, CLI_HISTORY_LIMITS.maxFilesPerDir)) {
          files.push({ root, path: join(dir, name), ...(workspaceKey === undefined ? {} : { workspaceKey }),
            ...(bucketKey === undefined ? {} : { bucketKey }),
            ...(profileKey === undefined ? {} : { profileKey }) });
        }
      } catch {
        continue;
      }
    }
    return { available: true, files,
      ...(verifiedProfileKey === undefined ? {} : { profileKey: verifiedProfileKey }),
      ...(verifiedBucket === undefined ? {} : { bucket: verifiedBucket }) };
  }

  async #headerOf(path: string): Promise<{ sessionId: string; cwd: string } | undefined> {
    let handle: FileHandle | undefined;
    try {
      handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const target = await handle.stat();
      if (!target.isFile()) return undefined;
      // A well-formed native header is the first line. Avoid reading a
      // whole prefix while classifying each candidate in an exact catalog.
      const opening = await readAt(handle, 0, Math.min(target.size, 4096));
      const end = opening.indexOf("\n");
      const first = end < 0 ? undefined : parse(opening.slice(0, end)).header;
      const header = first ?? parse(await readPrefix(handle, CLI_HISTORY_LIMITS.maxHeaderBytes)).header;
      if (!header || typeof header.cwd !== "string") return undefined;
      return { sessionId: header.id as string, cwd: header.cwd };
    } catch {
      return undefined;
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  async #loadContent(path: string, summaryBudget?: number): Promise<LoadedContent> {
    let handle: FileHandle | undefined;
    try {
      handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const target = await handle.stat();
      if (!target.isFile()) throw invalid();
      if (summaryBudget !== undefined && target.size > summaryBudget) throw tooLarge();
      const { text, bytes } = summaryBudget === undefined
        ? await readText(handle, target.size, CLI_HISTORY_LIMITS.maxFileBytes)
        : { text: await readAt(handle, 0, target.size), bytes: target.size };
      const { header, entries } = parse(text);
      if (!header || typeof header.cwd !== "string") throw invalid();
      return { sessionId: header.id as string, cwd: header.cwd, updatedAt: Math.floor(target.mtimeMs), bytes, entries };
    } catch (error) {
      if (error instanceof WebError) throw error;
      if ((error as NodeJS.ErrnoException)?.code === "ELOOP") throw invalid();
      throw notFound();
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  /** Bounded summary for a journal above the current list's full-parse limit: header plus newest sampled
   * rename from the first and last maxHeaderBytes windows, complete records
   * only. Never reads the body between the windows and never projects messages.
   * A journal that shrank to the full-parse cap after listing is skipped here
   * and picked up on the next refresh. Sampling misses renames strictly between
   * the windows, falling back to the workspace cwd. The caller charges
   * bytes against list budgets and revalidates cwd and workspace. */
  async #summarizeOversized(path: string, fullLimit: number): Promise<{ readonly sessionId: string;
    readonly cwd: string; readonly name: string; readonly updatedAt: number; readonly bytes: number }> {
    const window = CLI_HISTORY_LIMITS.maxHeaderBytes;
    let handle: FileHandle | undefined;
    try {
      handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const target = await handle.stat();
      if (!target.isFile() || target.size <= fullLimit) throw invalid();
      const headText = await readAt(handle, 0, window);
      const cut = headText.lastIndexOf("\n");
      if (cut < 0) throw invalid();
      const { header, entries } = parse(headText.slice(0, cut));
      if (!header || typeof header.cwd !== "string") throw invalid();
      const tailLen = Math.min(target.size - window, window);
      const tailText = await readAt(handle, target.size - tailLen, tailLen);
      const first = tailText.indexOf("\n");
      const tailEntries: WireObject[] = [];
      for (const lineText of (first < 0 ? "" : tailText.slice(first + 1)).split("\n")) {
        if (!lineText.trim()) continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(lineText);
        } catch {
          continue;
        }
        const entry = record(parsed);
        if (typeof entry.id !== "string" || !entry.id || entry.type === "session") continue;
        tailEntries.push(entry);
      }
      return { sessionId: header.id as string, cwd: header.cwd,
        name: nameOf([...entries, ...tailEntries], header.cwd),
        updatedAt: Math.floor(target.mtimeMs), bytes: window + tailLen };
    } catch (error) {
      if (error instanceof WebError) throw error;
      if ((error as NodeJS.ErrnoException)?.code === "ELOOP") throw invalid();
      throw notFound();
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }
}

const DELETE_HEADER_BYTES = 4 * 1024;
const webStartedAt = Math.floor((Date.now() - process.uptime() * 1000) / 1000) * 1000;
const moveLockName = "move.lock";
const quarantineName = ".omo-web-trash";
const movedMarker = "omo-desktop-moved.json";
class UnsafeHistory extends Error {}

export function historyQuarantineSupported(): boolean {
  return (process.platform === "linux" && process.getuid !== undefined) || windowsJournalMoveSupported();
}

function shortHeader(text: string, size: number | bigint) {
  const cut = text.lastIndexOf("\n");
  const { header } = parse(size <= DELETE_HEADER_BYTES ? text : text.slice(0, cut + 1));
  if (header === undefined && size > DELETE_HEADER_BYTES) throw new UnsafeHistory();
  return header;
}

async function nativeMoverRecord() {
  if (process.platform === "win32") return JSON.stringify({ pid: process.pid });
  const boot = /^btime (\d+)$/m.exec(await readFile("/proc/stat", "utf8"));
  return boot && JSON.stringify({ pid: process.pid, bootAtMs: Number(boot[1]) * 1000, processStartedAtMs: webStartedAt });
}

function statIfPresent(path: string) {
  try { return lstatSync(path, { bigint: true }); }
  catch (error) {
    if (hasFsCode(error) && error.code === "ENOENT") return undefined;
    throw error;
  }
}

function containedJournal(info: BigIntStats, device: bigint) {
  return info.isFile() && owned(info) && info.dev === device && info.nlink === 1n && (info.mode & 0o022n) === 0n;
}

/** Hold a Native-compatible move.lock, then move only the exact, still-authorized
 * inode. Directory descriptors pin the source, lock, and private destination.
 * Never copy or unlink a journal, and never reclaim someone else's lease. */
export function quarantineCliHistory(row: ScopedSummary, inventory: DeletionInventory): HistoryDeleteStatus {
  if (!historyQuarantineSupported()) return "unverified";
  if (process.platform === "win32") return moveWindowsJournal(row, inventory);
  const journal = row.journal;
  if (!journal || dirname(journal.path) !== inventory.bucket) return "unsafe";
  if (journal.bucketKey !== nodeKey(inventory.identity)) return "stale";
  if (journal.profileKey !== undefined && journal.profileKey !== inventory.profileKey) return "stale";
  if ((inventory.journalCounts.get(row.nativeSessionId) ?? 0) > 1) return "unsafe";
  const uid = process.getuid?.();
  if (uid === undefined) return "unverified";
  const fds: number[] = [];
  const openAt = (path: string, flags: number, mode?: number) => {
    const fd = openSync(path, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, mode);
    fds.push(fd);
    return fd;
  };
  const infoAt = (fd: number) => fstatSync(fd, { bigint: true });
  const dirAt = (path: string, device: bigint, privateOnly = false) => {
    const fd = openAt(path, constants.O_RDONLY | constants.O_DIRECTORY);
    const info = infoAt(fd);
    if (!ownedDirectory(info) || info.dev !== device || (privateOnly && (info.mode & 0o077n) !== 0n)) throw new UnsafeHistory();
    return `/proc/self/fd/${fd}`;
  };
  const ensured = (path: string, created?: () => void, privateOnly = false) => {
    try {
      mkdirSync(path, { mode: 0o700 });
      created?.();
    }
    catch (error) { if (!hasFsCode(error) || error.code !== "EEXIST") throw error; }
    return dirAt(path, inventory.identity.dev, privateOnly);
  };
  const inBucket = () => {
    const current = statIfPresent(inventory.bucket);
    if (!current || !ownedDirectory(current) || nodeKey(current) !== nodeKey(inventory.identity) ||
        realpathSync(inventory.bucket) !== inventory.bucket) return false;
    if (journal.profileKey !== undefined) {
      const base = dirname(inventory.bucket);
      if (historyStoreKey(lstatSync(dirname(base), { bigint: true }), lstatSync(base, { bigint: true })) !== journal.profileKey) {
        return false;
      }
    }
    // Native may resolve a moved profile to a different holder directory.
    // Also reject ancestors where another uid could replace a path component.
    let child = current;
    for (let path = inventory.bucket; ; path = dirname(path)) {
      const dir = lstatSync(path, { bigint: true });
      const writable = (dir.mode & 0o022n) !== 0n;
      if (!dir.isDirectory() || (dir.uid !== BigInt(uid) && dir.uid !== 0n) ||
          (writable && (dir.uid !== 0n || (dir.mode & 0o1000n) === 0n || child.uid !== BigInt(uid))) ||
          statIfPresent(join(path, movedMarker))) return false;
      if (dirname(path) === path) return true;
      child = dir;
    }
  };
  let lock: { readonly path: string; readonly identity: BigIntStats } | undefined;
  let moved = false;
  try {
    // Legacy picker selections are always workspace-bound. Overview binds
    // to the profile instead and treats an unselected recorded cwd as data.
    if (journal.profileKey === undefined || row.workspaceKey !== undefined) {
      const workspace = statIfPresent(row.cwd);
      if (!workspace?.isDirectory() || row.workspaceKey === undefined || !sameDirectoryIdentity(row.workspaceKey, nodeKey(workspace)) || realpathSync(row.cwd) !== row.cwd) return "stale";
    }
    if (!inBucket()) return "unsafe";
    const device = inventory.identity.dev;
    const bucketFdPath = dirAt(inventory.bucket, device);
    if (realpathSync(bucketFdPath) !== inventory.bucket) return "unsafe";
    const bucketStamp = () => fileStamp(statSync(bucketFdPath, { bigint: true }));
    const recordBucketChange = () => { inventory.stamp = bucketStamp(); };
    if (bucketStamp() !== inventory.stamp) return "unverified";
    const name = basename(journal.path);
    const source = join(bucketFdPath, name);
    const before = statIfPresent(source);
    if (!before) return "stale";
    if (!containedJournal(before, device)) return "unsafe";
    if (fileStamp(before) !== journal.stamp) return "stale";
    const fd = openAt(source, constants.O_RDONLY);
    if (realpathSync(`/proc/self/fd/${fd}`) !== journal.path || fileStamp(infoAt(fd)) !== journal.stamp) return "stale";
    const prefix = Buffer.alloc(Math.min(Number(before.size), DELETE_HEADER_BYTES));
    const read = readSync(fd, prefix, 0, prefix.length, 0);
    if (read !== prefix.length) return "stale";
    const header = shortHeader(prefix.toString("utf8"), before.size);
    if (!header || header.id !== row.nativeSessionId || header.cwd !== row.cwd || header.version !== 3 ||
        inventory.journalCounts.get(row.nativeSessionId) !== 1) return "unsafe";

    const encoded = encodeURIComponent(row.nativeSessionId);
    if (encoded === "." || encoded === ".." || encoded.length > 255) return "unsafe";
    const holderRoot = ensured(join(bucketFdPath, "session-holders"), recordBucketChange);
    const holderDir = ensured(join(holderRoot, encoded));
    const lockPath = join(holderDir, moveLockName);
    let lockFd: number;
    try { lockFd = openAt(lockPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600); }
    catch (error) { if (hasFsCode(error) && error.code === "EEXIST") return "in_use"; throw error; }
    lock = { path: lockPath, identity: infoAt(lockFd) };
    writeFileSync(lockFd, inventory.mover);
    lock = { path: lockPath, identity: infoAt(lockFd) };
    const holders = opendirSync(holderDir);
    try {
      // An unverified record, temporary claim, or competing native move all
      // count as occupied. Never reclaim stale Native files from the Web.
      for (let entry = holders.readSync(); entry !== null; entry = holders.readSync()) {
        if (entry.name !== moveLockName) return "in_use";
      }
    } finally {
      holders.closeSync();
    }

    const trashPath = join(bucketFdPath, quarantineName);
    if (bucketStamp() !== inventory.stamp) return "unverified";
    const trash = ensured(trashPath, recordBucketChange, true);
    const receipt = crypto.randomUUID();
    const slot = join(trash, receipt);
    mkdirSync(slot, { mode: 0o700 });
    const targetDir = dirAt(slot, device, true);
    const target = join(targetDir, name.slice(0, -".jsonl".length) + ".trash");
    const latestLock = statIfPresent(lock.path);
    if (!inBucket() || !latestLock || fileStamp(latestLock) !== fileStamp(lock.identity) ||
        Date.now() - Number(latestLock.mtimeMs) >= 10_000 ||
        realpathSync(holderDir) !== join(inventory.bucket, "session-holders", encoded) ||
        realpathSync(targetDir) !== join(inventory.bucket, quarantineName, receipt) ||
        statIfPresent(target)) return "unsafe";
    if (bucketStamp() !== inventory.stamp) return "unverified";
    const last = statIfPresent(source);
    if (!last || fileStamp(last) !== journal.stamp || fileStamp(infoAt(fd)) !== journal.stamp) return "stale";
    renameSync(source, target);
    moved = true;
    recordBucketChange();
    const after = lstatSync(target, { bigint: true });
    return containedJournal(after, device) && nodeKey(after) === nodeKey(before) ? "deleted" : "outcome_unknown";
  } catch (error) {
    if (moved) return "outcome_unknown"; // Never roll back over a potentially unrelated occupant.
    if (error instanceof UnsafeHistory || error instanceof URIError) return "unsafe";
    if (!hasFsCode(error)) throw error;
    if (error.code === "EXDEV" || error.code === "ELOOP" || error.code === "ENOTDIR") return "unsafe";
    return error.code === "ENOENT" ? "stale" : "failed";
  } finally {
    try {
      const current = lock && statIfPresent(lock.path);
      if (lock && current && current.isFile() && current.nlink === 1n && fileStamp(current) === fileStamp(lock.identity)) {
        unlinkSync(lock.path);
      }
    } catch (error) {
      if (!hasFsCode(error)) throw error;
      // An unremovable lock safely blocks the next operation; do not retry or reclaim it.
    } finally {
      for (const fd of fds.reverse()) closeSync(fd);
    }
  }
}

function checkId(id: string): void {
  if (!validId(id)) throw new WebError(400, "history_invalid", "CLI 历史 ID 不正确。");
}

function unavailable(): WebError {
  return new WebError(503, "history_unavailable", "CLI 历史不可用：未配置本机 OmO 会话目录。");
}

function notFound(): WebError {
  return new WebError(404, "history_not_found", "找不到此 CLI 历史。");
}

function invalid(): WebError {
  return new WebError(400, "history_invalid", "这条 CLI 历史记录已损坏，无法读取。");
}

function tooLarge(): WebError {
  return new WebError(400, "history_too_large", "这条 CLI 历史记录过大，无法读取。");
}

async function readText(handle: FileHandle, size: number, cap: number): Promise<{ text: string; bytes: number }> {
  if (size > cap) throw tooLarge();
  const chunks: Buffer[] = [];
  let total = 0;
  const scratch = Buffer.allocUnsafe(65536);
  for (;;) {
    const { bytesRead } = await handle.read(scratch, 0, scratch.length, null);
    if (bytesRead === 0) break;
    total += bytesRead;
    if (total > cap) throw tooLarge();
    chunks.push(Buffer.from(scratch.subarray(0, bytesRead)));
  }
  return { text: Buffer.concat(chunks).toString("utf8"), bytes: total };
}

async function readPrefix(handle: FileHandle, cap: number): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  const scratch = Buffer.allocUnsafe(16384);
  for (;;) {
    const { bytesRead } = await handle.read(scratch, 0, Math.min(scratch.length, cap - total), null);
    if (bytesRead === 0) break;
    chunks.push(Buffer.from(scratch.subarray(0, bytesRead)));
    total += bytesRead;
    if (total >= cap) break;
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readAt(handle: FileHandle, offset: number, length: number): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  const scratch = Buffer.allocUnsafe(16384);
  while (total < length) {
    const { bytesRead } = await handle.read(scratch, 0, Math.min(scratch.length, length - total), offset + total);
    if (bytesRead === 0) break;
    chunks.push(Buffer.from(scratch.subarray(0, bytesRead)));
    total += bytesRead;
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parse(text: string): { header: WireObject | undefined; entries: WireObject[] } {
  let header: WireObject | undefined;
  const entries: WireObject[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    const entry = record(parsed);
    if (typeof entry.id !== "string" || !entry.id) continue;
    if (!header) {
      if (entry.type !== "session") return { header: undefined, entries: [] };
      if (!validId(entry.id) || typeof entry.cwd !== "string" || !entry.cwd) {
        return { header: undefined, entries: [] };
      }
      header = entry;
      continue;
    }
    if (entry.type === "session") continue;
    entries.push(entry);
  }
  return { header, entries };
}

/** Same bounded journal parser for exact-profile reads; callers validate identity. */
export { parse as parseJournal };

function nameOf(entries: readonly WireObject[], cwd: string): string {
  let name: string | undefined;
  for (const entry of entries) {
    if (entry.type === "session_info" && typeof entry.name === "string") name = entry.name.trim() || undefined;
  }
  return name ?? cwd;
}

/** Fresh context-edit replacement for one visible message, or undefined when the
 * edit removes it. Pure; shared by the legacy projection below and overview
 * journal paging, which re-reads the edit line on each page instead of
 * keeping a message cache. */
export function applyContextReplacement(base: WireObject, replacement: unknown): WireObject | undefined {
  if (replacement === null || replacement === undefined) return;
  const content = typeof replacement === "string" &&
    (base.role === "assistant" || base.role === "toolResult")
    ? [{ type: "text", text: replacement }]
    : replacement;
  return { ...base, content };
}

/** Visible raw messages on the latest branch, with context edits applied, before
 * transcriptMessage projection. Callers that project themselves (TranscriptCapture
 * and overview journal paging) must use this so custom display and tool-result
 * details survive one projection; the legacy path below is the only place the
 * last-N slice applies. */
export function projectJournalEntries(entries: readonly WireObject[]): WireObject[] {
  const byId = new Map<string, WireObject>();
  for (const entry of entries) byId.set(entry.id as string, entry);
  const path: WireObject[] = [];
  const seen = new Set<WireObject>();
  let current = entries.length ? byId.get(entries[entries.length - 1].id as string) : undefined;
  while (current && !seen.has(current)) {
    seen.add(current);
    path.push(current);
    const parent = current.parentId;
    current = typeof parent === "string" && parent ? byId.get(parent) : undefined;
  }
  path.reverse();
  const edits = new Map<string, unknown>();
  for (const entry of path) {
    if (entry.type === "context_edit" && typeof entry.targetId === "string") edits.set(entry.targetId, entry.replacement ?? null);
  }
  const messages: WireObject[] = [];
  for (const entry of path) {
    if (entry.type !== "message") continue;
    const base = record(entry.message);
    if (edits.has(entry.id as string)) {
      const replaced = applyContextReplacement(base, edits.get(entry.id as string));
      if (replaced) messages.push(replaced);
      continue;
    }
    messages.push(base);
  }
  return messages;
}

function project(entries: readonly WireObject[]): readonly WireObject[] {
  const messages: WireObject[] = [];
  for (const raw of projectJournalEntries(entries)) {
    const visible = transcriptMessage(raw);
    if (visible) messages.push(visible);
  }
  return messages.slice(-CLI_HISTORY_LIMITS.maxMessages);
}
