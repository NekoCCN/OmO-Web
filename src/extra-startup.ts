import { execFile, spawn, type ChildProcess } from "node:child_process";
import { lstat, mkdir, readFile, readdir, realpath, rmdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const repository = "NekoCCN/extra-omo-extension";
const review = "ba63d3d3778dab1c182512b7b08fcb483a4ae4c7";
const installSource = `git:github.com/${repository}@${review}`;
const webModules = ["acpagent", "agent-detail-style", "auto-compact", "planning-guide", "prompts", "sidebar-density", "subagent-model"];
const startBudgetMs = 22_000; // The managed foreground launcher waits up to 30 seconds for the URL.
const run = promisify(execFile);

type Startup = {
  readonly native: readonly [string, ...string[]];
  readonly cwd: string;
  readonly profile: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
};
export type PreparedExtra = {
  readonly paths: readonly string[];
  readonly acp?: { readonly agents: string; readonly routes: string };
  readonly management?: { readonly prompts: string; readonly planning: string; readonly compaction: string };
  readonly unavailable?: true;
};

async function installedRoot(profile: string): Promise<string | undefined> {
  let path = join(profile, "git");
  for (const expected of ["github.com", ...repository.split("/")]) {
    const names = await readdir(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const matches = names.filter(name => name.toLowerCase() === expected.toLowerCase());
    if (!matches.length) return;
    if (matches.length !== 1) throw new Error("Ambiguous Extra installation");
    path = join(path, matches[0]!);
  }
  if (await realpath(path) !== path) throw new Error("Extra installation redirects outside its managed path");
  return path;
}

async function verifiedExtra(root: string, env: Readonly<NodeJS.ProcessEnv>, pinned: boolean): Promise<PreparedExtra> {
  if (!(await lstat(join(root, ".git"))).isDirectory()) throw new Error("Not a Native-managed Git checkout");
  // Git environment overrides must not redirect these reads to another checkout.
  const gitEnv = Object.fromEntries(Object.entries(env).filter(([key]) => !/^GIT_/iu.test(key)));
  const git = async (...args: string[]) => (await run("git", ["-C", root, ...args], {
    env: gitEnv, timeout: 700, maxBuffer: 4096, windowsHide: true,
  })).stdout.trim();
  const [origin, revision] = await Promise.all([
    git("config", "--local", "--get-all", "remote.origin.url"),
    git("rev-parse", "--verify", "HEAD^{commit}"),
  ]);
  if (!/^(?:(?:https?|ssh|git):\/\/(?:git@)?github\.com\/|git@github\.com:)NekoCCN\/extra-omo-extension(?:\.git)?\/?$/iu.test(origin) ||
      !/^[a-f0-9]{40}$/u.test(revision) || (pinned && revision !== review)) throw new Error("Extra provenance could not be verified");
  const manifestPath = join(root, "package.json");
  if (await realpath(manifestPath) !== manifestPath || !(await stat(manifestPath)).isFile()) throw new Error("Invalid Extra manifest path");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (manifest?.name !== "omo-native-extensions" || !Array.isArray(manifest.pi?.extensions)) {
    throw new Error("Invalid Extra package manifest");
  }
  // Existing profiles can still have a verified Extra from before session-memory.
  const declared = (entry: string) => manifest.pi.extensions.some((value: unknown) => value === `./${entry}` || value === entry);
  const modules = declared("extensions/session-memory/index.js") ? [...webModules, "session-memory"] : webModules;
  const paths = await Promise.all(modules.map(async name => {
    const entry = `extensions/${name}/index.js`;
    if (!declared(entry)) throw new Error("Incomplete Extra manifest");
    const path = join(root, entry);
    if (await realpath(path) !== path || !(await stat(path)).isFile()) throw new Error("Invalid Extra module path");
    return path;
  }));
  const [agents, routes, prompts, planning, compaction] = await Promise.all([
    "extensions/acpagent/agents.js", "extensions/subagent-model/management.js",
    "extensions/prompts/store.js", "extensions/planning-guide/index.js", "extensions/auto-compact/machine.js"]
    .map(async entry => {
      const path = join(root, entry);
      try { if (await realpath(path) === path && (await stat(path)).isFile()) return path; }
      catch (error) { if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error; }
    }));
  return { paths, ...(agents && routes ? { acp: { agents, routes } } : {}),
    ...(prompts && planning && compaction ? { management: { prompts, planning, compaction } } : {}) };
}

function killInstall(child: ChildProcess, env: Readonly<NodeJS.ProcessEnv>): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const killChild = () => { child.kill("SIGKILL"); };
  if (process.platform === "win32") {
    const command = join(env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
    const killer = spawn(command, ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    killer.once("error", killChild);
    killer.once("exit", code => { if (code !== 0) killChild(); });
    return;
  }
  try { process.kill(-child.pid, "SIGKILL"); }
  catch { killChild(); }
}

function installExtra({ native: [program, ...prefix], cwd, profile, env }: Startup, budgetMs: number): Promise<boolean> {
  const { OMO_WEB_PASSWORD_FILE: _passwordFile, ...nativeEnv } = env;
  return new Promise(resolve => {
    const child = spawn(program, [...prefix, "install", installSource, "--no-approve"], {
      cwd, stdio: "ignore", detached: process.platform !== "win32", windowsHide: true,
      env: { ...nativeEnv, OMO_CODING_AGENT_DIR: profile, SENPI_CODING_AGENT_DIR: profile, PI_CODING_AGENT_DIR: profile,
        GIT_TERMINAL_PROMPT: "0" },
    });
    const onStop = () => killInstall(child, env);
    const timer = setTimeout(onStop, budgetMs);
    process.once("SIGINT", onStop);
    process.once("SIGTERM", onStop);
    const done = (success: boolean) => {
      clearTimeout(timer);
      process.off("SIGINT", onStop);
      process.off("SIGTERM", onStop);
      resolve(success);
    };
    child.once("error", () => done(false));
    child.once("exit", code => done(code === 0));
  });
}

export async function prepareExtraStartup(startup: Startup, budgetMs = startBudgetMs): Promise<PreparedExtra> {
  const unavailable = { paths: [], unavailable: true } as const;
  try {
    const profile = await realpath(startup.profile).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return startup.profile;
      throw error;
    });
    const lock = join(profile, "web-extra-install.lock");
    const installing = await lstat(lock).then(() => true, (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;
      throw error;
    });
    if (installing) return unavailable;
    const existing = await installedRoot(profile);
    if (existing) {
      // The lock is held from before Native clones until the new checkout is verified.
      // Recheck after discovery in case another Web boot entered that interval.
      if (await lstat(lock).then(() => true, (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return false;
        throw error;
      })) return unavailable;
      return await verifiedExtra(existing, startup.env, false);
    }
    const offline = [startup.env.OMO_OFFLINE, startup.env.SENPI_OFFLINE, startup.env.PI_OFFLINE];
    if (offline.some(value => value !== undefined && /^(?:1|true|yes)$/iu.test(value))) return unavailable;
    await mkdir(profile, { recursive: true });
    await mkdir(lock);
    try {
      const raced = await installedRoot(profile);
      if (raced) return await verifiedExtra(raced, startup.env, false);
      if (!await installExtra(startup, budgetMs)) return unavailable;
      const installed = await installedRoot(profile);
      return installed ? await verifiedExtra(installed, startup.env, true) : unavailable;
    } finally {
      await rmdir(lock);
    }
  } catch {
    // Native package-manager and filesystem errors may contain local paths or credentials.
    return unavailable;
  }
}
