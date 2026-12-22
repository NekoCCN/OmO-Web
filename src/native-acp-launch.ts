import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { access, lstat, open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";

export type WebAcpLaunch = {
  readonly entry: string;
  readonly manifest: string;
  readonly profile: "acp" | "herdr-acp";
};

const entryFile = "bin/omo.js";
const taskFile = "plugin/extensions/omo-task.js";
const bridgeFiles = [
  "runtime.js", "external-subagents-child.js", "external-subagents-tool-progress.js", "external-subagents-transcript.js",
] as const;
const requiredRoles = ["external-agy", "external-codex", "external-claude"] as const;
const digest = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
const packageSchema = z.object({ name: z.literal("omo-ai"), version: z.string().min(1) });
const guardSchema = z.object({
  source: z.string(), version: z.string(), taskHash: z.string(), bridgeHash: z.string(), stageHash: z.string(), key: z.string(),
});
const model = z.string().min(1).max(160).regex(/^[^\s\p{Cs}\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+$/u);
const bindings = z.record(z.string(), z.strictObject({
  backend: z.string(), model: model.nullable(),
  reasoning: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u).nullish(),
}));
const manifestSchema = z.object({
  version: z.literal(1), roles: z.record(z.string().regex(/^external-[a-z0-9][a-z0-9-]*$/u), z.string()),
  managedModels: z.record(z.string(), model.nullable()).optional(),
  disabledBackends: z.record(z.string(), z.literal(true)).optional(),
  roleBindings: bindings.optional(), categoryBindings: bindings.optional(),
}).refine(({ roles, managedModels, disabledBackends, roleBindings, categoryBindings }) =>
  requiredRoles.every(role => Object.hasOwn(roles, role)) &&
  Object.values(roles).every(isAbsolute) &&
  [...Object.keys(managedModels ?? {}), ...Object.keys(disabledBackends ?? {})].every(role => Object.hasOwn(roles, role)) &&
  [roleBindings, categoryBindings].every(map => Object.entries(map ?? {}).every(([name, binding]) =>
    name.length > 0 && name.trim() === name && !/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(name) &&
    !Object.hasOwn(roles, name) && Object.hasOwn(roles, binding.backend) &&
    (binding.reasoning == null || binding.model !== null))));

function requestedProfile(env: Readonly<NodeJS.ProcessEnv>): WebAcpLaunch["profile"] | undefined {
  const requested = env.OMO_PROFILE?.trim() || env.OCX_PROFILE?.trim() ||
    env.OPENCODE_CONFIG_DIR?.trim().match(/(?:^|[\\/])profiles[\\/]([^\\/]+)[\\/]*$/u)?.[1] || "";
  if (requested === "" || requested === "acp") return "acp";
  if (requested === "herdr" || requested === "herdr-acp") return "herdr-acp";
  return undefined;
}

// Match the first visible TUI executable. Never search past a shim, and do not
// interpret relative or empty PATH entries against a workspace directory.
async function stockOnPath(path: string | undefined): Promise<string | undefined> {
  for (const dir of (path ?? "").split(delimiter)) {
    if (!isAbsolute(dir)) return undefined;
    const candidate = join(dir, "omo");
    try {
      await access(candidate, constants.X_OK);
      if (!(await lstat(await realpath(candidate))).isFile()) continue;
      return candidate;
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) ||
          !["ENOENT", "ENOTDIR", "EACCES", "EPERM"].some(code => code === error.code)) throw error;
    }
  }
  return undefined;
}

function installedFiles(uid: number) {
  const directories = new Map<string, Promise<boolean>>();
  const trusted = (file: Stats) => (file.uid === uid || file.uid === 0) && (file.mode & 0o022) === 0;

  function directory(path: string): Promise<boolean> {
    const previous = directories.get(path);
    if (previous) return previous;
    const check = (async () => {
      const parent = dirname(path);
      if (parent !== path && !(await directory(parent))) return false;
      const file = await lstat(path);
      return file.isDirectory() && trusted(file);
    })();
    directories.set(path, check);
    return check;
  }

  async function read(path: string, limit = 16 * 1024 * 1024): Promise<Buffer> {
    if (!(await directory(dirname(path)))) throw new Error("Untrusted ACP directory");
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stats = await file.stat();
      if (!stats.isFile() || !trusted(stats) || stats.size > limit) throw new Error("Untrusted ACP file");
      return await file.readFile();
    } finally {
      await file.close();
    }
  }

  const json = async (path: string): Promise<unknown> => JSON.parse((await read(path, 256 * 1024)).toString("utf8"));
  return { directory, read, json };
}

/** Discovery only. On undefined, keep the existing native command and environment exactly as configured. */
export async function resolveWebAcpLaunch(
  env: Readonly<NodeJS.ProcessEnv>, agentDir: string | undefined,
): Promise<WebAcpLaunch | undefined> {
  const uid = process.geteuid?.();
  const profile = requestedProfile(env);
  const home = env.HOME || homedir();
  if (uid === undefined || env.OMO_WEB_BIN || env.OMO_WEB_NATIVE_SCRIPT || env.OMO_NO_ACP === "1" ||
      !profile || !isAbsolute(home) || agentDir !== join(home, ".omo/agent")) return undefined;

  const { directory, read, json } = installedFiles(uid);
  try {
    // Mirror the installed launcher's guard inputs, not launcher execution or cache staging.
    const override = env.OMO_ACP_SOURCE?.trim();
    let source: string;
    if (override) {
      if (!isAbsolute(override)) return undefined;
      source = await realpath(override);
    } else {
      const stock = await stockOnPath(env.PATH);
      if (!stock || !(await directory(dirname(stock)))) return undefined;
      const stockEntry = await realpath(stock);
      source = dirname(dirname(stockEntry));
      if (stockEntry !== join(source, entryFile)) return undefined;
    }

    const manifestOverride = env.OMO_EXTERNAL_SUBAGENTS_MANIFEST?.trim();
    if (manifestOverride && (!isAbsolute(manifestOverride) || resolve(manifestOverride) !== manifestOverride)) return undefined;
    const manifest = manifestOverride || join(home, ".omo/acp-manifest.json");
    const bridgeDir = join(agentDir, "extensions/external-subagents");
    const acpDir = join(agentDir, "acp");
    const [pkg, originalTask, bridge, stage, , , rawManifest] = await Promise.all([
      json(join(source, "package.json")), read(join(source, taskFile)),
      Promise.all(bridgeFiles.map(async name => [name, digest(await read(join(bridgeDir, name)))] as const)),
      read(join(bridgeDir, "stage.js")), read(join(agentDir, "acp-launch.mjs")), read(join(acpDir, "bootstrap.mjs")),
      json(manifest),
    ]);
    const { version } = packageSchema.parse(pkg);
    const { roles } = manifestSchema.parse(rawManifest);
    // Automatic launcher selection never trusts backend code outside the owner's ACP installation.
    const rolePaths = Object.values(roles);
    if (rolePaths.some(path => resolve(path) !== path || dirname(path) !== acpDir)) return undefined;

    const taskHash = digest(originalTask);
    const bridgeHash = digest(JSON.stringify(bridge));
    const stageHash = digest(stage);
    const key = digest([source, version, taskHash, bridgeHash, stageHash].join("\n")).slice(0, 32);
    const overlay = join(acpDir, "cache", key);
    const entry = join(overlay, entryFile);
    const guard = guardSchema.parse(await json(join(overlay, ".omo-acp-guard.json")));
    if (guard.source !== source || guard.version !== version || guard.taskHash !== taskHash ||
        guard.bridgeHash !== bridgeHash || guard.stageHash !== stageHash || guard.key !== key) return undefined;

    const [overlayPackage, overlayEntry, stockEntry, patchedTask, runtimeMatches, dependencies] = await Promise.all([
      json(join(overlay, "package.json")), read(entry), read(join(source, entryFile)), read(join(overlay, taskFile)),
      Promise.all(bridge.map(async ([name, hash]) => {
        const target = name === "runtime.js" ? "external-subagents-runtime.js" : name;
        return digest(await read(join(overlay, "plugin/extensions", target))) === hash;
      })),
      lstat(join(overlay, "node_modules")),
      Promise.all(rolePaths.map(path => read(path))),
    ]);
    if (packageSchema.parse(overlayPackage).version !== version || !overlayEntry.equals(stockEntry) ||
        !patchedTask.includes("external-subagents-runtime.js") || !patchedTask.includes("__omoExternalBridge") ||
        !runtimeMatches.every(Boolean)) return undefined;
    // The launcher's task guard alone does not cover the separate memory bundle.
    if (version === "5.1.164") {
      const memory = await read(join(overlay, "plugin/extensions/omo.js"));
      if (!memory.includes("extra-omo-extension.session-memory.v1") ||
          !memory.includes("allowed:extraGate.allowed") || !memory.includes("extraGate.attach(x.pause)")) return undefined;
    }
    if (dependencies.isSymbolicLink()) {
      if (await realpath(join(overlay, "node_modules")) !== dirname(source)) return undefined;
    } else if (!(await directory(join(overlay, "node_modules")))) return undefined;

    return { entry, manifest, profile };
  } catch {
    // Missing, incompatible or unreadable owner install: do not break stock Web startup.
    return undefined;
  }
}
