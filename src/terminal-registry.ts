import { createHash } from "node:crypto";
import { constants } from "node:fs";
import type { BigIntStats } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import type { HistoryOwner } from "./cli-history.ts";
import { verifyWindowsTerminalAcl } from "./windows-terminal-acl.ts";
import { windowsTerminalEndpoint, windowsTerminalPath } from "./windows-terminal-endpoint.ts";

const registryName = /^[0-9a-f]{16}$/;
const socketName = /^t-[0-9a-f]{16}\.sock$/;
const rpcHostSocketName = /^p-[0-9a-f]{16}\.sock$/;
const rpcHostLaunchProfileId = /^[0-9a-f]{64}$/;
const MAX_REGISTRY_ENTRIES = 256;
const MAX_SOCKET_PATH_BYTES = 103;
const MAX_REGISTRY_BYTES = 8_192;
const SECRET_BYTES = 32;
const uid = process.getuid?.();
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

const manifest = z.object({
  layout: z.literal(2), registry_version: z.literal(1), endpoint_kind: z.literal("tui"),
  socket: z.string().min(1).max(MAX_SOCKET_PATH_BYTES), created_at: z.iso.datetime(),
});
const startTime = z.string().min(1).max(128);
const writer = z.object({ pid: z.int().positive(), startTime });
const pointer = z.object({
  layout: z.literal(2), instance_id: z.uuid(), generation_dir: z.string(), writer,
});
const generation = z.object({
  instance_id: z.uuid(), generation: z.literal(0), launchProfileId: z.literal("tui"),
  pid: z.int().positive(), processStartTime: startTime, socket: z.string(), writer,
});
const manifestRpcHost = z.object({
  layout: z.literal(2), registry_version: z.literal(1), endpoint_kind: z.literal("rpc_host"),
  socket: z.string().min(1).max(MAX_SOCKET_PATH_BYTES), created_at: z.iso.datetime(),
});
const generationRpcHost = z.object({
  instance_id: z.uuid(), generation: z.literal(0), launchProfileId: z.string().regex(rpcHostLaunchProfileId),
  pid: z.int().positive(), processStartTime: startTime, socket: z.string(), writer,
});
const parkedRecord = z.object({
  sessionPath: z.string().max(4096).refine(path => isAbsolute(path) && !path.includes("\0")),
  durableSessionId: z.string().min(1).max(256).optional(),
  retainOnDisconnect: z.boolean(),
});

export type TerminalRegistry = {
  readonly profile: string;
  readonly directory: string;
  readonly names: readonly string[];
};

export type TerminalEndpoint = {
  readonly instance: string;
  readonly socket: string;
  readonly stamp: string;
  readonly name: string;
};
type WindowsOwnerEndpoint = { readonly endpoint: TerminalEndpoint; readonly secret: Buffer };

function parkedOwner(name: string, record: z.infer<typeof parkedRecord>): HistoryOwner | undefined {
  if (name !== `${hash(record.sessionPath).slice(0, 16)}.json`) return;
  return { path: record.sessionPath, nativeId: record.durableSessionId, parked: true };
}

/** A bounded two-phase registry snapshot. No secret is put on the wire until
 * the filesystem identities and effective ACLs of the snapshot are checked. */
export async function captureWindowsTerminalOwners(agentDir: string, signal: AbortSignal) {
  const profile = resolve(agentDir);
  const directory = join(profile, "rpc-host-daemon");
  const paths = new Map<string, { kind: "ancestor" | "directory" | "file" | "secret"; stamp: string; identity: string }>();
  const identity = (info: BigIntStats) => `${inode(info)}:${info.birthtimeNs}`;
  const absentNames = new Set<string>();
  const proveAbsent = async (path: string) => {
    if (!await absent(path)) return false;
    absentNames.add(path);
    return true;
  };
  const remember = async (path: string, kind: "ancestor" | "directory" | "file" | "secret") => {
    if (signal.aborted || paths.size >= 512) return;
    const info = await stat(path);
    const canonical = await fileOperation(realpath(path));
    const isDirectory = kind === "directory" || kind === "ancestor";
    if (!info || info.ino === 0n || !canonical ||
        canonical.toLowerCase() !== path.toLowerCase() ||
        (isDirectory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1n)) return;
    paths.set(path, { kind, stamp: version(info), identity: identity(info) });
    return info;
  };
  const contents = async (path: string, cap: number, kind: "file" | "secret") => {
    const info = await remember(path, kind);
    if (!info || info.size > BigInt(cap)) return;
    const opened = await fileOperation(open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)));
    if (!opened) return;
    try {
      const fileInfo = await fileOperation(opened.stat({ bigint: true }));
      if (!fileInfo || version(fileInfo) !== version(info)) return;
      const bytes = Buffer.alloc(Number(info.size) + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const read = await fileOperation(opened.read(bytes, offset, bytes.length - offset, offset));
        if (!read) return;
        if (!read.bytesRead) break;
        offset += read.bytesRead;
      }
      if (offset === Number(info.size)) return bytes.subarray(0, offset);
    } finally { await fileOperation(opened.close()); }
  };
  const json = async <T>(path: string, schema: z.ZodType<T>) => {
    const bytes = await contents(path, MAX_REGISTRY_BYTES, "file");
    if (!bytes) return;
    try {
      const data = schema.safeParse(JSON.parse(bytes.toString("utf8")));
      return data.success ? data.data : undefined;
    } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  };
  const names = async (path: string, limit: number) => {
    if (!await remember(path, "directory")) return;
    const dir = await fileOperation(opendir(path));
    if (!dir) return;
    const entries = [];
    try {
      for (let i = 0; i <= limit; i++) {
        if (signal.aborted) return;
        const entry = await fileOperation(dir.read());
        if (entry === null) return entries;
        if (!entry || i === limit) return;
        entries.push(entry);
      }
    } finally { await fileOperation(dir.close()); }
  };
  if (!windowsTerminalPath(profile)) return;
  for (let parent = dirname(profile); ; parent = dirname(parent)) {
    if (!await remember(parent, "ancestor")) return;
    if (parent === dirname(parent)) break;
  }
  if (!await remember(profile, "directory")) return;
  const entries = await names(directory, MAX_REGISTRY_ENTRIES);
  if (!entries) return;
  const terminals: WindowsOwnerEndpoint[] = [];
  const parkedOwners: HistoryOwner[] = [];
  for (const entry of entries) {
    if (entry.name === "layout.json" && entry.isFile()) {
      if (!await json(join(directory, entry.name), z.strictObject({ layout: z.literal(2), dir: z.string().regex(registryName) }))) return;
      continue;
    }
    if (!registryName.test(entry.name) || !entry.isDirectory()) return;
    const dir = join(directory, entry.name);
    if (!await remember(dir, "directory")) return;
    const record = await json(join(dir, "endpoint.json"), z.union([
      manifest.extend({ socket: z.string().max(4096) }),
      manifestRpcHost.extend({ socket: z.string().max(4096) }),
    ]));
    if (!record) return;
    if (record.endpoint_kind === "rpc_host") {
      const logical = windowsTerminalPath(record.socket);
      const filename = basename(record.socket);
      const socket = join(profile, "rpc", "shards", filename);
      if (!logical || !rpcHostSocketName.test(filename) || logical !== windowsTerminalPath(socket) ||
          hash(logical).slice(0, 16) !== entry.name ||
          !await remember(dirname(dirname(socket)), "directory") || !await remember(dirname(socket), "directory")) return;
      const pointerPath = join(dir, "host.pid");
      const generations = join(dir, "generations");
      const owner = await json(pointerPath, pointer);
      if (owner) {
        if (owner.generation_dir !== `generations/${owner.instance_id}`) return;
        const entries = await names(generations, 1);
        const generationDir = join(generations, owner.instance_id);
        if (entries?.length !== 1 || entries[0]?.name !== owner.instance_id || !entries[0].isDirectory() ||
            !await remember(generationDir, "directory")) return;
        const current = await json(join(generationDir, "host.pid"), generationRpcHost);
        if (!current || current.instance_id !== owner.instance_id || current.socket !== record.socket ||
            current.writer.pid !== owner.writer.pid || current.writer.startTime !== owner.writer.startTime) return;
        // RPC host journals are protected by Native's holder/move lease;
        // parked journals are recorded separately below (as on Linux).
      } else if (!await proveAbsent(pointerPath) || !await proveAbsent(`${socket}.secret`) || !await proveAbsent(socket) ||
          (await names(generations, 0))?.length !== 0 ||
          (await names(join(dir, "reservations"), 0))?.length !== 0) return;
      const parked = join(dir, "handover-parked");
      if (!await proveAbsent(parked)) {
        const records = await names(parked, MAX_REGISTRY_ENTRIES);
        if (!records) return;
        for (const file of records) {
          if (!file.isFile() || !/^[a-f0-9]{16}\.json$/u.test(file.name)) return;
          const record = await json(join(parked, file.name), parkedRecord);
          const owner = record && parkedOwner(file.name, record);
          if (!owner) return;
          parkedOwners.push(owner);
        }
      }
      continue;
    }
    const owner = await json(join(dir, "host.pid"), pointer);
    if (!owner || owner.generation_dir !== `generations/${owner.instance_id}`) return;
    const generationDir = join(dir, "generations", owner.instance_id);
    const generations = await names(dirname(generationDir), 1);
    if (generations?.length !== 1 || generations[0]?.name !== owner.instance_id ||
        !generations[0].isDirectory() || !await remember(generationDir, "directory")) return;
    const current = await json(join(generationDir, "host.pid"), generation);
    const filename = `t-${hash(owner.instance_id).slice(0, 16)}.sock`;
    const socket = join(profile, "rpc", "tui", filename);
    if (windowsTerminalPath(record.socket) !== windowsTerminalPath(socket) ||
        current?.instance_id !== owner.instance_id || current.socket !== record.socket ||
        current.pid !== owner.writer.pid || current.writer.pid !== owner.writer.pid ||
        current.processStartTime !== owner.writer.startTime || current.writer.startTime !== owner.writer.startTime ||
        !await remember(dirname(dirname(socket)), "directory") || !await remember(dirname(socket), "directory")) return;
    const secret = await contents(`${socket}.secret`, SECRET_BYTES, "secret");
    const pipe = secret && windowsTerminalEndpoint(socket, secret);
    if (!secret || !pipe || pipe.name !== entry.name) return;
    terminals.push({ endpoint: { name: pipe.name, instance: owner.instance_id, socket: pipe.address, stamp: pipe.address }, secret });
  }
  if (!await verifyWindowsTerminalAcl([...paths].map(([path, { kind }]) => ({ path, kind })), signal)) return;
  const unchanged = async (signal: AbortSignal) => {
    // Windows updates ancestor timestamps when unrelated siblings change.
    // Keep checking identity, and re-read ACLs if the ancestor stamp moves.
    const changed: { path: string; kind: "ancestor" }[] = [];
    const sameFiles = async (afterAcl: boolean) => {
      for (const [path, saved] of paths) {
        if (signal.aborted) return false;
        const info = await stat(path);
        if (!info || identity(info) !== saved.identity) return false;
        if (saved.kind === "ancestor") {
          if (!info.isDirectory()) return false;
          if (!afterAcl && version(info) !== saved.stamp) changed.push({ path, kind: "ancestor" });
        } else if (version(info) !== saved.stamp) return false;
      }
      return true;
    };
    if (!await sameFiles(false)) return false;
    if (changed.length && (!await verifyWindowsTerminalAcl(changed, signal) || !await sameFiles(true))) return false;
    for (const path of absentNames) if (signal.aborted || !await absent(path)) return false;
    return !signal.aborted;
  };
  if (!await unchanged(signal)) return;
  return { terminals, parkedOwners, unchanged };
}

async function fileOperation<T>(operation: Promise<T>): Promise<T | undefined> {
  try { return await operation; }
  catch (error) {
    if (error instanceof Error && "code" in error && typeof error.code === "string") return undefined;
    throw error;
  }
}

const stat = (path: string) => fileOperation(lstat(path, { bigint: true }));
const inode = (info: BigIntStats) => `${info.dev}:${info.ino}`;
const version = (info: BigIntStats) =>
  `${inode(info)}:${info.uid}:${info.mode}:${info.nlink}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
const permissions = (info: BigIntStats) => Number(info.mode & 0o7777n);
const owned = (info: BigIntStats) => uid !== undefined && info.uid === BigInt(uid);

// Reject symlinks and writable ancestors, except a root-owned sticky temp
// directory whose next component belongs to us (e.g. /tmp/agent-XXXX).
async function directoryChain(path: string, privateEnd: boolean): Promise<string | undefined> {
  const chain = [];
  for (let current = path; ; current = dirname(current)) {
    chain.unshift(current);
    if (dirname(current) === current) break;
  }
  const ids = [];
  let beneathSticky = false;
  for (const component of chain) {
    const info = await stat(component);
    if (!info?.isDirectory() || (!owned(info) && info.uid !== 0n) || (beneathSticky && !owned(info))) return;
    const mode = permissions(info);
    beneathSticky = (mode & 0o022) !== 0;
    if (beneathSticky && (info.uid !== 0n || (mode & 0o1000) === 0)) return;
    if (component === path && (!owned(info) || beneathSticky || (privateEnd && mode !== 0o700))) return;
    ids.push(inode(info));
  }
  return ids.join("/");
}

// O_NONBLOCK also prevents hanging if a file becomes a FIFO between lstat
// and open. Check both the opened inode and the name, before using its bytes.
async function protectedFile(path: string, maxBytes: number) {
  const valid = (info: BigIntStats) =>
    info.isFile() && owned(info) && permissions(info) === 0o600 && info.nlink === 1n && info.size <= BigInt(maxBytes);
  const before = await stat(path);
  if (!before || !valid(before)) return;
  const handle = await fileOperation(open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK));
  if (!handle) return;
  try {
    const opened = await fileOperation(handle.stat({ bigint: true }));
    if (!opened || !valid(opened) || version(opened) !== version(before)) return;
    const bytes = Buffer.alloc(Number(opened.size) + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const read = await fileOperation(handle.read(bytes, offset, bytes.length - offset, offset));
      if (!read) return;
      if (read.bytesRead === 0) break;
      offset += read.bytesRead;
    }
    const after = await stat(path);
    if (offset !== Number(opened.size) || !after || version(after) !== version(opened)) return;
    return { bytes: bytes.subarray(0, offset), stamp: version(opened) };
  } finally {
    await fileOperation(handle.close());
  }
}

async function registryFile<T>(path: string, schema: z.ZodType<T>) {
  const file = await protectedFile(path, MAX_REGISTRY_BYTES);
  if (!file) return;
  try {
    const value = schema.safeParse(JSON.parse(file.bytes.toString("utf8")));
    if (value.success) return { value: value.data, stamp: `${file.stamp}:${hash(file.bytes)}` };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
}

async function absent(path: string): Promise<boolean> {
  try { await lstat(path); return false; }
  catch (error) {
    return error instanceof Error && "code" in error && error.code === "ENOENT";
  }
}

export async function verifyVacantTerminalRegistry(profile: string): Promise<boolean> {
  const directory = join(resolve(profile), "rpc-host-daemon");
  const before = await stat(directory);
  if (before === undefined) return absent(directory);
  if (!before.isDirectory() || before.ino === 0n || await fileOperation(realpath(directory)) !== directory) return false;
  const entries = await fileOperation(opendir(directory));
  if (!entries) return false;
  let marker: string | undefined;
  try {
    const first = await fileOperation(entries.read());
    if (first !== null) {
      if (!first?.isFile() || first.name !== "layout.json" || await fileOperation(entries.read()) !== null) return false;
      marker = join(directory, first.name);
    }
  } finally { await fileOperation(entries.close()); }
  if (marker) {
    const info = await stat(marker);
    if (!info?.isFile() || info.nlink !== 1n || info.size > 512n) return false;
    const handle = await fileOperation(open(marker, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK));
    if (!handle) return false;
    try {
      const opened = await fileOperation(handle.stat({ bigint: true }));
      if (!opened || version(opened) !== version(info)) return false;
      const bytes = Buffer.alloc(Number(info.size) + 1);
      const read = await fileOperation(handle.read(bytes, 0, bytes.length, 0));
      if (read?.bytesRead !== Number(info.size)) return false;
      const after = await stat(marker);
      if (!after || version(after) !== version(info)) return false;
      try {
        if (!z.strictObject({ layout: z.literal(2), dir: z.string().regex(registryName) })
          .safeParse(JSON.parse(bytes.subarray(0, read.bytesRead).toString("utf8"))).success) return false;
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        return false;
      }
    } finally { await fileOperation(handle.close()); }
  }
  const after = await stat(directory);
  return after !== undefined && version(after) === version(before) && await fileOperation(realpath(directory)) === directory;
}

async function emptyPrivateDirectory(path: string): Promise<boolean> {
  const identity = await directoryChain(path, true);
  if (!identity) return false;
  const directory = await fileOperation(opendir(path));
  if (!directory) return false;
  try {
    return await fileOperation(directory.read()) === null && await directoryChain(path, true) === identity;
  } finally {
    await fileOperation(directory.close());
  }
}

export async function discoverTerminalRegistry(agentDir: string | undefined): Promise<TerminalRegistry | undefined> {
  if (!agentDir || uid === undefined || process.platform === "win32") return;
  const profile = resolve(agentDir);
  const directory = join(profile, "rpc-host-daemon");
  if (!(await directoryChain(directory, true)) || !(await directoryChain(profile, false))) return;
  const dir = await fileOperation(opendir(directory));
  if (!dir) return;
  const names = [];
  try {
    for (let count = 0; count <= MAX_REGISTRY_ENTRIES; count++) {
      const entry = await fileOperation(dir.read());
      if (entry === null) return { profile, directory, names };
      if (!entry || count === MAX_REGISTRY_ENTRIES) return;
      if (entry.isDirectory() && registryName.test(entry.name)) names.push(entry.name);
    }
  } finally {
    await fileOperation(dir.close());
  }
}

function processGone(pid: number): boolean {
  // kill(0) with an out-of-range, signed PID can address a process group.
  if (pid > 0x7fffffff) return false;
  try { process.kill(pid, 0); return false; }
  catch (error) { return error instanceof Error && "code" in error && error.code === "ESRCH"; }
}

async function retiredSocketStamp(path: string, signal: AbortSignal): Promise<string | undefined> {
  if (signal.aborted) return;
  const info = await stat(path);
  if (!info) return await absent(path) ? "absent" : undefined;
  if (!info.isSocket() || !owned(info) || permissions(info) !== 0o600 || info.nlink !== 1n) return;
  const refused = await new Promise<boolean>(resolve => {
    const socket = createConnection({ path });
    const finish = (value: boolean) => {
      signal.removeEventListener("abort", abort);
      socket.destroy();
      resolve(value);
    };
    const abort = () => finish(false);
    socket.once("connect", abort);
    socket.once("error", (error: NodeJS.ErrnoException) => finish(error.code === "ECONNREFUSED"));
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
  const after = await stat(path);
  if (refused && !signal.aborted && after !== undefined && version(info) === version(after)) return version(after);
}

async function tuiSocketDirectory(registry: TerminalRegistry, socket: string, filename: string): Promise<string | undefined> {
  if (Buffer.byteLength(socket) > MAX_SOCKET_PATH_BYTES) return;
  const primary = join(registry.profile, "rpc", "tui", filename);
  if (Buffer.byteLength(primary) <= MAX_SOCKET_PATH_BYTES) {
    if (socket !== primary) return;
  } else {
    const fallbackName = `senpi-rpc-${hash(registry.profile).slice(0, 8)}`;
    const scopedRoot = join(tmpdir(), fallbackName);
    const scoped = join(scopedRoot, "tui", filename);
    const fallback = Buffer.byteLength(scoped) <= MAX_SOCKET_PATH_BYTES ? scopedRoot : join("/tmp", fallbackName);
    if (socket !== join(fallback, "tui", filename) || !(await directoryChain(fallback, true))) return;
  }
  return directoryChain(dirname(socket), true);
}

/** No writer can be inferred from an unreachable socket alone. A retired TUI
 * must have no process and no listener, with the Native records still bound
 * to the exact socket name. Never remove anything from the registry here. */
export async function retiredTerminalStamp(registry: TerminalRegistry, name: string, signal: AbortSignal): Promise<string | undefined> {
  if (process.platform !== "linux" || signal.aborted) return;
  const dir = join(registry.directory, name);
  const identity = await directoryChain(dir, true);
  const info = await stat(dir);
  if (!identity || !info || !await directoryChain(registry.directory, true)) return;
  const currentDirectory = async () => {
    const current = await stat(dir);
    return current !== undefined && version(current) === version(info) && await directoryChain(dir, true) === identity;
  };
  if (await emptyPrivateDirectory(dir) && await currentDirectory()) return version(info);
  const manifestPath = join(dir, "endpoint.json");
  const manifestFile = await registryFile(manifestPath, manifest);
  if (!manifestFile && !await absent(manifestPath)) return;
  const pointerPath = join(dir, "host.pid");
  const owner = await registryFile(pointerPath, pointer);
  if (!owner || !processGone(owner.value.writer.pid)) return;
  const instance = owner.value.instance_id;
  if (owner.value.generation_dir !== `generations/${instance}`) return;
  const generations = join(dir, "generations");
  const generationDir = join(generations, instance);
  const generationPath = join(generationDir, "host.pid");
  const generationIdentity = await directoryChain(generationDir, true);
  if (!generationIdentity || !await directoryChain(generations, true)) return;
  const rows = await fileOperation(opendir(generations));
  if (!rows) return;
  try {
    const first = await fileOperation(rows.read());
    if (!first?.isDirectory() || first.name !== instance || await fileOperation(rows.read()) !== null) return;
  } finally { await fileOperation(rows.close()); }
  const current = await registryFile(generationPath, generation);
  if (!current || current.value.instance_id !== instance || current.value.pid !== owner.value.writer.pid ||
      current.value.writer.pid !== owner.value.writer.pid || current.value.processStartTime !== owner.value.writer.startTime ||
      current.value.writer.startTime !== owner.value.writer.startTime) return;
  const filename = `t-${hash(instance).slice(0, 16)}.sock`;
  const socket = current.value.socket;
  if (hash(socket).slice(0, 16) !== name || (manifestFile && manifestFile.value.socket !== socket)) return;
  const socketDirectory = await tuiSocketDirectory(registry, socket, filename);
  if (!socketDirectory) return;
  const socketStamp = await retiredSocketStamp(socket, signal);
  if (!socketStamp) return;
  const reservations = join(dir, "reservations");
  const parked = join(dir, "handover-parked");
  if (!(await absent(reservations) || await emptyPrivateDirectory(reservations)) ||
      !(await absent(parked) || await emptyPrivateDirectory(parked)) ||
      !await currentDirectory() || await directoryChain(generationDir, true) !== generationIdentity ||
      await tuiSocketDirectory(registry, socket, filename) !== socketDirectory ||
      (await registryFile(pointerPath, pointer))?.stamp !== owner.stamp ||
      (await registryFile(generationPath, generation))?.stamp !== current.stamp ||
      (manifestFile ? (await registryFile(manifestPath, manifest))?.stamp !== manifestFile.stamp : !await absent(manifestPath)) ||
      !processGone(owner.value.writer.pid) || signal.aborted) return;
  return JSON.stringify([identity, socketDirectory, generationIdentity, version(info), owner.stamp, current.stamp, manifestFile?.stamp, socketStamp]);
}

export async function registeredTerminal(registry: TerminalRegistry, name: string) {
  const dir = join(registry.directory, name);
  const directoryId = await directoryChain(dir, true);
  if (!directoryId || !(await directoryChain(registry.directory, true))) return;
  const endpointFile = await registryFile(join(dir, "endpoint.json"), manifest);
  if (!endpointFile) return;
  const socket = endpointFile.value.socket;
  const filename = basename(socket);
  if (!socketName.test(filename) || hash(socket).slice(0, 16) !== name) return;

  const socketDirectoryId = await tuiSocketDirectory(registry, socket, filename);
  if (!socketDirectoryId) return;

  const owner = await registryFile(join(dir, "host.pid"), pointer);
  if (!owner) return;
  const instance = owner.value.instance_id;
  if (filename !== `t-${hash(instance).slice(0, 16)}.sock` ||
      owner.value.generation_dir !== `generations/${instance}`) return;
  const generations = join(dir, "generations");
  const generationDir = join(generations, instance);
  const generationDirectoryId = await directoryChain(generationDir, true);
  if (!generationDirectoryId || !(await directoryChain(generations, true))) return;
  const entries = await fileOperation(opendir(generations));
  if (!entries) return;
  try {
    const first = await fileOperation(entries.read());
    if (!first?.isDirectory() || first.name !== instance || await fileOperation(entries.read()) !== null) return;
  } finally {
    await fileOperation(entries.close());
  }
  const current = await registryFile(join(generationDir, "host.pid"), generation);
  if (!current || current.value.instance_id !== instance || current.value.socket !== socket ||
      current.value.pid !== owner.value.writer.pid || current.value.writer.pid !== owner.value.writer.pid ||
      current.value.processStartTime !== owner.value.writer.startTime ||
      current.value.writer.startTime !== owner.value.writer.startTime) return;

  const socketInfo = await stat(socket);
  if (!socketInfo?.isSocket() || !owned(socketInfo) || permissions(socketInfo) !== 0o600 || socketInfo.nlink !== 1n) return;
  const secret = await protectedFile(`${socket}.secret`, SECRET_BYTES);
  if (!secret || secret.bytes.length !== SECRET_BYTES) return;
  const latest = await stat(socket);
  if (!latest || version(latest) !== version(socketInfo)) return;
  const stamp = hash(JSON.stringify([directoryId, socketDirectoryId, generationDirectoryId,
    endpointFile.stamp, owner.stamp, current.stamp, version(socketInfo), secret.stamp, hash(secret.bytes)]));
  const endpoint: TerminalEndpoint = { instance, socket, stamp, name };
  return { endpoint, secret: secret.bytes };
}

async function parkedRpcOwners(path: string, signal: AbortSignal) {
  const info = await stat(path);
  if (!info) return await absent(path) ? { stamp: "absent", owners: [] } : undefined;
  const identity = await directoryChain(path, true);
  const files = identity && await fileOperation(opendir(path));
  if (!files) return;
  const rows = new Map<string, { readonly stamp: string; readonly owner: HistoryOwner }>();
  try {
    while (!signal.aborted) {
      const file = await fileOperation(files.read());
      if (file === null) break;
      if (!file?.isFile() || !/^[a-f0-9]{16}\.json$/u.test(file.name) || rows.size >= MAX_REGISTRY_ENTRIES) return;
      const record = await registryFile(join(path, file.name), parkedRecord);
      const owner = record && parkedOwner(file.name, record.value);
      if (!record || !owner) return;
      rows.set(file.name, { stamp: record.stamp, owner });
    }
  } finally {
    await fileOperation(files.close());
  }
  for (const [name, row] of rows) {
    if (signal.aborted || (await registryFile(join(path, name), parkedRecord))?.stamp !== row.stamp) return;
  }
  const latest = await stat(path);
  if (signal.aborted || !latest || version(latest) !== version(info) || await directoryChain(path, true) !== identity) return;
  const names = [...rows.keys()].sort();
  return { stamp: JSON.stringify([version(info), names.map(name => [name, rows.get(name)?.stamp])]),
    owners: [...rows.values()].map(row => row.owner) };
}

/** A structurally valid, filesystem-bound rpc_host lives outside the terminal
 * registry but its parked records still reserve those sessions
 * for reopen. A valid rpc_host shares its pointer writer
 * with the creating terminal but its generation pid/processStartTime belong to the
 * RPC host daemon, so only the writer linkage is required. The socket file, secret,
 * and process liveness are deliberately not required: a dead endpoint must not
 * block history ownership once the registry metadata itself is authenticated.
 * Unknown kinds and any malformed metadata fail closed.
 */
export async function rpcHostHistoryProof(registry: TerminalRegistry, name: string, signal: AbortSignal): Promise<{
  readonly stamp: string; readonly owners: readonly HistoryOwner[];
} | undefined> {
  if (signal.aborted) return;
  const dir = join(registry.directory, name);
  const directoryId = await directoryChain(dir, true);
  if (!directoryId || !(await directoryChain(registry.directory, true))) return;
  const endpointFile = await registryFile(join(dir, "endpoint.json"), manifestRpcHost);
  if (!endpointFile) return;
  const socket = endpointFile.value.socket;
  const filename = basename(socket);
  if (!rpcHostSocketName.test(filename) || hash(socket).slice(0, 16) !== name) return;

  const primary = join(registry.profile, "rpc", "shards", filename);
  if (Buffer.byteLength(primary) <= MAX_SOCKET_PATH_BYTES) {
    if (socket !== primary) return;
  } else {
    const fallbackName = `senpi-rpc-${hash(registry.profile).slice(0, 8)}`;
    const scopedRoot = join(tmpdir(), fallbackName);
    const scoped = join(scopedRoot, "shards", filename);
    const fallback = Buffer.byteLength(scoped) <= MAX_SOCKET_PATH_BYTES ? scopedRoot : join("/tmp", fallbackName);
    if (socket !== join(fallback, "shards", filename) || !(await directoryChain(fallback, true))) return;
  }
  if (Buffer.byteLength(socket) > MAX_SOCKET_PATH_BYTES) return;
  const socketDirectoryId = await directoryChain(dirname(socket), true);
  if (!socketDirectoryId) return;

  const pointerPath = join(dir, "host.pid");
  const generations = join(dir, "generations");
  const owner = await registryFile(pointerPath, pointer);
  if (!owner) {
    // Native prunes the pointer and generations after exit, not the parked journals.
    if (!await absent(pointerPath) || !await absent(socket) || !await absent(`${socket}.secret`)) return;
    const parked = await parkedRpcOwners(join(dir, "handover-parked"), signal);
    if (!parked || !await emptyPrivateDirectory(generations) || !await emptyPrivateDirectory(join(dir, "reservations")) ||
        (await registryFile(join(dir, "endpoint.json"), manifestRpcHost))?.stamp !== endpointFile.stamp ||
        await directoryChain(dir, true) !== directoryId || await directoryChain(dirname(socket), true) !== socketDirectoryId ||
        !await absent(pointerPath) || !await absent(socket) || !await absent(`${socket}.secret`)) return;
    return { stamp: JSON.stringify([directoryId, socketDirectoryId, endpointFile.stamp, parked.stamp]), owners: parked.owners };
  }
  const instance = owner.value.instance_id;
  if (owner.value.generation_dir !== `generations/${instance}`) return;
  const generationDir = join(generations, instance);
  const generationDirectoryId = await directoryChain(generationDir, true);
  if (!generationDirectoryId || !(await directoryChain(generations, true))) return;
  const entries = await fileOperation(opendir(generations));
  if (!entries) return;
  try {
    const first = await fileOperation(entries.read());
    if (!first?.isDirectory() || first.name !== instance || await fileOperation(entries.read()) !== null) return;
  } finally {
    await fileOperation(entries.close());
  }
  const current = await registryFile(join(generationDir, "host.pid"), generationRpcHost);
  if (!current || current.value.instance_id !== instance || current.value.socket !== socket ||
    current.value.writer.pid !== owner.value.writer.pid ||
    current.value.writer.startTime !== owner.value.writer.startTime) return;
  const parked = await parkedRpcOwners(join(dir, "handover-parked"), signal);
  if (!parked) return;
  return { stamp: JSON.stringify([directoryId, socketDirectoryId, generationDirectoryId,
    endpointFile.stamp, owner.stamp, current.stamp, parked.stamp]), owners: parked.owners };
}
