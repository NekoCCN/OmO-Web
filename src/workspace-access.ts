import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import type { BigIntStats } from "node:fs";
import { link, lstat, mkdir, open, opendir, realpath, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { WebError } from "./protocol.ts";
import { sameDirectoryIdentity } from "./cli-history-identity.ts";
export { sameDirectoryIdentity };

export const workspacePlatform = process.platform === "win32" ? "win32" : "posix";
const MAX_ENTRIES = 256;
const MAX_CONFIRMATIONS = 256;
const CONFIRMATION_MS = 120_000;
export const MAX_WORKSPACE_UPLOAD_BYTES = 8 * 1024 * 1024;
// Include Unicode format controls (including bidi overrides and isolates) and line separators.
const displayControls = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const deviceName = /^(?:CON|PRN|AUX|NUL|CLOCK\$|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])$/i;

function validWindowsPart(part: string): boolean {
  return !/[<>:"|?*]/.test(part) && !/[. ]$/.test(part) &&
    !deviceName.test(part.split(".", 1)[0]?.trimEnd() ?? "");
}

function nativePath(input: string): string | undefined {
  if (displayControls.test(input)) return undefined;
  if (workspacePlatform === "win32") {
    if (!/^[a-z]:[/\\]/i.test(input)) return undefined;
    if (input.slice(3).split(/[/\\]/).some(part => part && part !== "." && part !== ".." && !validWindowsPart(part))) {
      return undefined;
    }
  } else if (!isAbsolute(input)) {
    return undefined;
  }
  return resolve(input);
}

function samePath(a: string, b: string): boolean {
  if (workspacePlatform === "win32") {
    return a[0]?.toUpperCase() === b[0]?.toUpperCase() && a.slice(1) === b.slice(1);
  }
  return a === b;
}

function contains(root: string, path: string, allowWindowsCase = false): boolean {
  const prefix = root.endsWith(sep) ? root : root + sep;
  if (allowWindowsCase && workspacePlatform === "win32") {
    return root.toLowerCase() === path.toLowerCase() || path.toLowerCase().startsWith(prefix.toLowerCase());
  }
  return samePath(root, path) || samePath(prefix, path.slice(0, prefix.length));
}

function directoryKey(stat: BigIntStats): string | undefined {
  const { dev, ino, birthtimeNs } = stat;
  return stat.isDirectory() && typeof dev === "bigint" && typeof ino === "bigint" && ino !== 0n &&
    typeof birthtimeNs === "bigint" ? `${dev}:${ino}:${birthtimeNs}` : undefined;
}

async function windowsCaseOnly(path: string, canonical: string): Promise<boolean> {
  if (path.toLowerCase() !== canonical.toLowerCase()) return false;
  const parts = canonical.slice(3).split("\\");
  let prefix = path.slice(0, 3);
  for (const [index, part] of path.slice(3).split("\\").entries()) {
    prefix = join(prefix, part);
    // A same-fold alias in a Windows case-sensitive directory can also be a junction.
    if (part !== parts[index] && !(await lstat(prefix)).isDirectory()) return false;
  }
  return true;
}

async function canonicalDirectory(path: string, allowWindowsCase = false) {
  try {
    const before = directoryKey(await lstat(path, { bigint: true }));
    if (before === undefined) return undefined;
    const canonical = nativePath(await realpath(path));
    if (!canonical) return undefined;
    if (!samePath(canonical, path)) {
      if (!allowWindowsCase || workspacePlatform !== "win32" || !await windowsCaseOnly(path, canonical) ||
          directoryKey(await lstat(canonical, { bigint: true })) !== before) return undefined;
    }
    if (directoryKey(await lstat(path, { bigint: true })) !== before) return undefined;
    return { path: canonical, key: before };
  } catch (error) {
    if (error instanceof Error && "code" in error) return undefined;
    throw error;
  }
}

const invalidPath = () => new WebError(400, "invalid_workspace", "请选择有效的本机绝对路径。");
const refused = () => new WebError(403, "workspace_refused", "此工作目录未获授权或已不可用。");
const stale = () => new WebError(409, "workspace_confirmation_stale", "目录确认已失效，请重新选择。");

/** One path segment a native host can create: no separators, no traversal, no
 * display controls, and the same Windows name rules the listing already uses. */
function folderName(name: string): string | undefined {
  if (!name || name === "." || name === ".." || name.length > 255) return undefined;
  if (displayControls.test(name) || /[/\\]/u.test(name)) return undefined;
  if (workspacePlatform === "win32" && !validWindowsPart(name)) return undefined;
  return name;
}

export type WorkspacePurpose = "workspace" | "browse";
type Directory = NonNullable<Awaited<ReturnType<typeof canonicalDirectory>>>;
export type WorkspaceRootEntry = Directory & { readonly removed?: true };
type Entry = { readonly name: string; readonly path: string; readonly kind: "directory" | "file" };
type Pending = { readonly directory: Directory; readonly expiresAt: number; readonly purpose: WorkspacePurpose };

/** Stable identity of an exact local directory, not a sandbox for the native runtime.
 * Workspace roots authorize inspecting and launching native sessions at the exact
 * directory. Browse roots only authorize listing that directory's subtree; they
 * never appear in paths() and never satisfy exact() for inspection or launch. */
export class WorkspaceAccess {
  onRootsChanged: ((entries: readonly WorkspaceRootEntry[]) => void) | undefined;
  readonly #roots = new Map<string, string>();
  readonly #browseRoots = new Map<string, string>();
  readonly #launchRoots: ReadonlyMap<string, string>;
  readonly #configured: ReadonlyMap<string, string>;
  readonly #removed = new Map<string, string>();
  readonly #pending = new Map<string, Pending>();
  readonly #uploadKey = randomBytes(32);

  private constructor(configured: readonly Directory[], restored: readonly WorkspaceRootEntry[]) {
    this.#configured = new Map(configured.map(({ path, key }) => [path, key]));
    for (const { path, key } of configured) this.#roots.set(path, key);
    for (const { path, key, removed } of restored) {
      if (removed) {
        this.#roots.delete(path);
        this.#removed.set(path, key);
      } else this.#roots.set(path, key);
    }
    this.#launchRoots = new Map([...this.#roots, ...this.#removed]);
  }

  static async fromConfig(roots: readonly string[], restored: readonly WorkspaceRootEntry[] = []) {
    const directories = await Promise.all(roots.map(async root => {
      if (displayControls.test(root)) throw invalidPath();
      const input = nativePath(resolve(root));
      if (!input) throw invalidPath();
      const path = nativePath(await realpath(input));
      if (!path) throw invalidPath();
      const directory = await canonicalDirectory(path);
      if (!directory) throw invalidPath();
      return directory;
    }));
    // A persisted folder returns only while the directory at that path is
    // still the same directory (same identity key). A deleted folder, or a
    // new folder created at the same path, is genuinely unavailable and is
    // not restored.
    const entries: WorkspaceRootEntry[] = [];
    for (const entry of restored) {
      if (displayControls.test(entry.path)) continue;
      const configured = directories.find(directory => directory.path === entry.path);
      if (entry.removed) {
        if (configured && sameDirectoryIdentity(entry.key, configured.key)) entries.push(entry);
        continue;
      }
      if (configured) continue;
      const directory = await canonicalDirectory(entry.path).catch(() => undefined);
      // Store the live key, not the restored one: a device number recorded
      // before a reboot is stale, and every later comparison in this
      // process (exact, launchKey, persisted roots) must use one form.
      if (directory && sameDirectoryIdentity(entry.key, directory.key)) entries.push(directory);
    }
    return new WorkspaceAccess(directories, entries);
  }

  rootEntries(): readonly WorkspaceRootEntry[] {
    return [...[...this.#roots].map(([path, key]) => ({ path, key })),
      ...[...this.#removed].map(([path, key]) => ({ path, key, removed: true as const }))];
  }

  #persistRoots(): void {
    this.onRootsChanged?.(this.rootEntries());
  }

  launchKey(path: string): string | undefined {
    return this.#launchRoots.get(path);
  }

  engineDirectory(): string | undefined {
    return this.#configured.keys().next().value ?? this.#roots.keys().next().value;
  }

  // A hidden configured folder may still be the host process cwd. Exact
  // browser/session access is checked separately against #roots.
  async verifyEngineDirectory(path: string): Promise<void> {
    const key = this.#configured.get(path);
    if (key !== undefined ? (await canonicalDirectory(path))?.key !== key : await this.exact(path) === undefined) throw refused();
  }

  forget(path: string): boolean {
    const key = this.#roots.get(path);
    if (key === undefined) return false;
    this.#roots.delete(path);
    if (this.#configured.get(path) === key) this.#removed.set(path, key);
    try { this.#persistRoots(); }
    catch (error) {
      this.#removed.delete(path);
      this.#roots.set(path, key);
      throw error;
    }
    return true;
  }

  async exact(path: string): Promise<string | undefined> {
    const key = this.#roots.get(path);
    if (key === undefined) return undefined;
    const current = await canonicalDirectory(path);
    if (this.#roots.get(path) !== key) return undefined;
    if (current?.key === key) return key;
    this.#roots.delete(path);
    // A moved workspace can contain the database itself. Deny the stale
    // identity even when the old database can no longer be updated.
    try { this.#persistRoots(); }
    catch (error) { console.error("OmO Web workspace invalidation could not be saved", error); }
    return undefined;
  }

  async paths(): Promise<string[]> {
    const roots = [...this.#roots.keys()];
    const keys = await Promise.all(roots.map(path => this.exact(path)));
    return roots.filter((_, i) => keys[i] !== undefined);
  }

  async browseExact(path: string): Promise<string | undefined> {
    const key = this.#browseRoots.get(path);
    if (key === undefined) return undefined;
    const current = await canonicalDirectory(path);
    if (this.#browseRoots.get(path) !== key) return undefined;
    if (current?.key === key) return key;
    this.#browseRoots.delete(path);
    return undefined;
  }

  private async browseableRoot(path: string): Promise<Directory | undefined> {
    for (const root of [...this.#roots.keys(), ...this.#browseRoots.keys()]) {
      if (!contains(root, path, true)) continue;
      const key = await this.exact(root) ?? await this.browseExact(root);
      if (key !== undefined) return { path: root, key };
    }
    return undefined;
  }

  async prepare(input: string, purpose: WorkspacePurpose = "workspace") {
    if (purpose !== "workspace" && purpose !== "browse") throw invalidPath();
    const path = nativePath(input);
    const directory = path && await canonicalDirectory(path, true);
    if (!directory) throw invalidPath();
    if (purpose === "workspace") {
      if (await this.exact(directory.path) === directory.key) {
        return { status: "authorized", path: directory.path, workspaces: await this.paths() } as const;
      }
    } else if (await this.browseableRoot(directory.path)) {
      return { status: "authorized", path: directory.path, workspaces: await this.paths() } as const;
    }
    const now = Date.now();
    for (const [id, pending] of this.#pending) {
      if (pending.expiresAt <= now) this.#pending.delete(id);
    }
    if (this.#pending.size >= MAX_CONFIRMATIONS) {
      throw new WebError(429, "workspace_confirmation_limit", "待确认目录过多，请先确认或取消。");
    }
    const confirmation = randomUUID();
    const expiresAt = now + CONFIRMATION_MS;
    this.#pending.set(confirmation, { directory, expiresAt, purpose });
    return { status: "confirmation_required", path: directory.path, confirmation, expiresAt } as const;
  }

  async remove(path: string) {
    if (!this.forget(path)) throw refused();
    return { path, workspaces: await this.paths() };
  }

  async confirm(confirmation: string, allow: boolean) {
    const pending = this.#pending.get(confirmation);
    this.#pending.delete(confirmation);
    if (!pending || pending.expiresAt <= Date.now()) throw stale();
    if (!allow) return { status: "cancelled" } as const;
    const { path, key } = pending.directory;
    await this.paths();
    if ((await canonicalDirectory(path))?.key !== key || pending.expiresAt <= Date.now()) throw stale();
    if (pending.purpose === "browse") {
      this.#browseRoots.set(path, key);
      return { path, workspaces: [...this.#roots.keys()], purpose: "browse" as const };
    }
    const removed = this.#removed.get(path);
    const previous = this.#roots.get(path);
    this.#removed.delete(path);
    this.#roots.set(path, key);
    try { this.#persistRoots(); }
    catch (error) {
      if (previous === undefined) this.#roots.delete(path);
      else this.#roots.set(path, previous);
      if (removed !== undefined) this.#removed.set(path, removed);
      throw error;
    }
    return { path, workspaces: [...this.#roots.keys()] };
  }

  /** Resolve the closest live root that still contains this path. */
  async #browseTarget(input: string, writable = false) {
    const requested = nativePath(input);
    if (!requested) throw invalidPath();
    const roots = [...this.#roots.keys(), ...(writable ? [] : this.#browseRoots.keys())]
      .filter(root => contains(root, requested, true)).sort((a, b) => a.length - b.length);
    for (const path of roots) {
      const key = await this.exact(path) ?? (writable ? undefined : await this.browseExact(path));
      if (key === undefined) continue;
      const target = await canonicalDirectory(requested, true);
      if (!target || !contains(path, target.path)) throw refused();
      return { root: { path, key }, target };
    }
    throw refused();
  }

  async browse(input: string) {
    const { root, target } = await this.#browseTarget(input);
    const entries = await this.#list(root, target);
    const up = dirname(target.path);
    const parent = samePath(up, target.path) ? null : up;
    return { path: target.path, parent, ...entries,
      ...(process.platform === "linux" && this.#roots.get(root.path) === root.key ? { uploadTarget: this.#uploadTarget(target) } : {}) };
  }

  #uploadTarget(target: Directory): string {
    return createHmac("sha256", this.#uploadKey).update(JSON.stringify([target.path, target.key])).digest("hex");
  }

  async upload(input: string, proof: string, name: string, body: ReadableStream<Uint8Array> | null) {
    // A pinned directory keeps staging and publication on the verified directory, not a replacement path.
    if (process.platform !== "linux") throw new WebError(501, "upload_unavailable", "此服务暂不支持文件上传。");
    if (!folderName(name) || !validWindowsPart(name) || Buffer.byteLength(name) > 255 || name.startsWith(".omo-upload-")) {
      throw new WebError(400, "invalid_upload_name", "文件名无效。");
    }
    if (!body) throw new WebError(400, "empty_upload", "文件为空。");
    const { root, target } = await this.#browseTarget(input, true);
    if (proof !== this.#uploadTarget(target)) throw refused();
    const verify = async () => {
      if (await this.exact(root.path) !== root.key || (await canonicalDirectory(target.path))?.key !== target.key) throw refused();
    };
    try {
      await using directory = await open(target.path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      if (directoryKey(await directory.stat({ bigint: true })) !== target.key) throw refused();
      await verify();
      const pinned = `/proc/self/fd/${directory.fd}`;
      const stage = join(pinned, `.omo-upload-${randomUUID()}`);
      const file = await open(stage, "wx", 0o600);
      let bytes = 0;
      try {
        const reader = body.getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > MAX_WORKSPACE_UPLOAD_BYTES) throw new WebError(413, "upload_too_large", "文件超过 8 MiB。");
            await file.writeFile(value);
          }
        } finally {
          void reader.cancel().catch(() => undefined);
          reader.releaseLock();
        }
        if (!bytes) throw new WebError(400, "empty_upload", "文件为空。");
        await file.close();
        await verify();
        await link(stage, join(pinned, name));
        await verify();
      } finally {
        try { await file.close(); }
        finally { await unlink(stage); }
      }
      return { path: target.path, name, bytes };
    } catch (error) {
      if (error instanceof WebError) throw error;
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (code === "EEXIST") throw new WebError(409, "upload_exists", "同名文件已存在。");
      if (code === "ENOSPC" || code === "EDQUOT") throw new WebError(507, "upload_no_space", "空间不足，无法上传。");
      throw new WebError(403, "upload_failed", "无法将文件保存到此目录。");
    }
  }

  /** Create one child directory inside an authorized listing, then return the
   * refreshed parent listing so a stale view cannot hide the new folder. */
  async createDirectory(input: string, name: string) {
    const folder = folderName(name);
    if (!folder) throw new WebError(400, "invalid_folder_name", "请输入单个文件夹名称。");
    const { root, target } = await this.#browseTarget(input);
    const created = join(target.path, folder);
    if (!samePath(dirname(created), target.path)) throw invalidPath();
    await this.#verify(root, target);
    try {
      await mkdir(created);
    } catch (error) {
      const code = error instanceof Error && "code" in error ? String(error.code) : "";
      if (code === "EEXIST") throw new WebError(409, "folder_exists", "同名文件夹已存在。");
      if (code === "ENOENT") throw refused();
      if (code === "ENOSPC" || code === "EDQUOT") throw new WebError(507, "folder_no_space", "空间不足，无法创建文件夹。");
      throw new WebError(403, "folder_denied", "无法在此目录创建文件夹。");
    }
    // The listing re-checks the root and the parent identity, so a swap during
    // creation is reported instead of returning entries for another directory.
    const entries = await this.#list(root, target);
    const up = dirname(target.path);
    const parent = samePath(up, target.path) ? null : up;
    return { path: target.path, parent, created, ...entries,
      ...(process.platform === "linux" && this.#roots.get(root.path) === root.key ? { uploadTarget: this.#uploadTarget(target) } : {}) };
  }

  async #verify(root: Directory, target: Directory) {
    const liveKey = await this.exact(root.path) ?? await this.browseExact(root.path);
    if (liveKey !== root.key || (await canonicalDirectory(target.path))?.key !== target.key) {
      throw refused();
    }
  }

  async #list(root: Directory, target: Directory) {
    try {
      await this.#verify(root, target);
      // Pin the directory before enumerating on Linux. O_DIRECTORY prevents
      // opening any file even if a replacement races the path checks.
      const handle = process.platform === "linux"
        ? await open(target.path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        : undefined;
      try {
        if (handle && directoryKey(await handle.stat({ bigint: true })) !== target.key) throw refused();
        const scanPath = handle ? `/proc/self/fd/${handle.fd}` : target.path;
        const entries: Entry[] = [];
        let truncated = false;
        await this.#verify(root, target);
        const directory = await opendir(scanPath);
        try {
          await this.#verify(root, target);
          for (let scanned = 0; scanned <= MAX_ENTRIES; scanned++) {
            const entry = await directory.read();
            if (!entry) break;
            if (scanned === MAX_ENTRIES) { truncated = true; break; }
            const { name } = entry;
            if (!name || name === "." || name === ".." || name.startsWith(".omo-upload-") || displayControls.test(name) || entry.isSymbolicLink() ||
                (workspacePlatform === "win32" && !validWindowsPart(name))) continue;
            if (entry.isFile() || entry.isDirectory()) {
              entries.push({ name, path: join(target.path, name), kind: entry.isDirectory() ? "directory" : "file" });
            }
          }
        } finally { await directory.close(); }
        await this.#verify(root, target);
        entries.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
        return { entries, truncated };
      } finally {
        await handle?.close();
      }
    } catch (error) {
      if (error instanceof Error && "code" in error) throw refused();
      throw error;
    }
  }
}
