import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { projectCommands } from "../src/commands.ts";
import { prepareExtraStartup } from "../src/extra-startup.ts";

const source = "git:github.com/NekoCCN/extra-omo-extension@f487f3c8f7f3429092a0e3a26c5879fb613694c0";
const repoParts = ["git", "github.com", "NekoCCN", "extra-omo-extension"];
const modules = ["acpagent", "agent-detail-style", "auto-compact", "herdr-status", "planning-guide", "prompts", "sidebar-density", "subagent-model"];
const entries = modules.map(name => `extensions/${name}/index.js`);
const launcher = `
  import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
  import { dirname, join } from "node:path";
  const profile = process.env.OMO_CODING_AGENT_DIR;
  appendFileSync(process.env.FIXTURE_LOG, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(),
    profile, senpi: process.env.SENPI_CODING_AGENT_DIR, pi: process.env.PI_CODING_AGENT_DIR, passwordFile: Boolean(process.env.OMO_WEB_PASSWORD_FILE) }) + "\\n");
  if (process.env.FIXTURE_RESULT === "hang") await Bun.sleep(60_000);
  if (process.env.FIXTURE_RESULT === "refused") {
    console.error("private-native-diagnostic");
    process.exit(1);
  }
  if (process.env.FIXTURE_RESULT === "delay") await Bun.sleep(250);
  const repo = join(profile, ...${JSON.stringify(repoParts)});
  const entries = ${JSON.stringify(entries)};
  for (const entry of entries) {
    const path = join(repo, entry);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "export default () => {};\\n");
  }
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "omo-native-extensions", pi: { extensions: entries } }));
  const git = (args) => {
    if (Bun.spawnSync(["git", "-C", repo, ...args], { stdout: "ignore", stderr: "ignore" }).exitCode !== 0) process.exit(1);
  };
  git(["init", "-q"]);
  git(["remote", "add", "origin", "https://github.com/NekoCCN/extra-omo-extension"]);
  git(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture", "--allow-empty"]);
`;

async function fixture(run: (setup: {
  readonly cwd: string;
  readonly profile: string;
  readonly native: readonly [string, ...string[]];
  readonly env: NodeJS.ProcessEnv;
  readonly repo: string;
  readonly log: string;
}) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(homedir(), ".cache", "ow-startup-")));
  try {
    const cwd = join(root, "workspace with spaces");
    const profile = join(root, "web profile");
    const log = join(root, "launches");
    const script = join(root, "mock launcher.ts");
    await mkdir(cwd);
    await mkdir(profile);
    await writeFile(script, launcher);
    const env = { PATH: process.env.PATH, FIXTURE_LOG: log, OMO_WEB_PASSWORD_FILE: "must-not-be-passed",
      OMO_CODING_AGENT_DIR: join(root, "not-the-web-profile") };
    await run({ cwd, profile, env, native: [process.execPath, "--no-env-file", script], repo: join(profile, ...repoParts), log });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const expectedPaths = (repo: string) => entries.filter(entry => !entry.includes("herdr-status")).map(entry => join(repo, entry));

test("installs the review pin with the selected Native prefix and profile; second Web boot never invokes install again", () => fixture(async setup => {
  // The fake installer produces a real local commit, not the reviewed remote SHA.
  expect(await prepareExtraStartup(setup)).toEqual({ paths: [], unavailable: true });
  expect(await prepareExtraStartup(setup)).toEqual({ paths: expectedPaths(setup.repo) });
  const launches = (await readFile(setup.log, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  expect(launches).toEqual([{ args: ["install", source, "--no-approve"], cwd: setup.cwd, profile: setup.profile,
    senpi: setup.profile, pi: setup.profile, passwordFile: false }]);
}));

test("uses an existing unpinned checkout despite Native per-package filtering, without editing profile settings", () => fixture(async setup => {
  const settings = join(setup.profile, "settings.jsonc");
  const original = `// User selection\n{"packages":[{"source":"git:github.com/NekoCCN/extra-omo-extension","extensions":[]}]}\n`;
  await writeFile(settings, original);
  for (const entry of entries) {
    const file = join(setup.repo, entry);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, "export default () => {};\n");
  }
  await writeFile(join(setup.repo, "package.json"), JSON.stringify({ name: "omo-native-extensions", pi: { extensions: entries } }));
  const git = (...args: string[]) => expect(Bun.spawnSync(["git", "-C", setup.repo, ...args], { stdout: "ignore", stderr: "ignore" }).exitCode).toBe(0);
  git("init", "-q");
  git("remote", "add", "origin", "https://github.com/NekoCCN/extra-omo-extension");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "unpinned", "--allow-empty");
  expect(await prepareExtraStartup(setup)).toEqual({ paths: expectedPaths(setup.repo) });
  expect(await readFile(settings, "utf8")).toBe(original);
  expect(await Bun.file(setup.log).exists()).toBe(false);
  git("remote", "set-url", "origin", "https://github.com/example/extra-omo-extension");
  expect(await prepareExtraStartup(setup)).toEqual({ paths: [], unavailable: true });
  git("remote", "set-url", "origin", "git@github.com:NekoCCN/extra-omo-extension.git");
  await rm(expectedPaths(setup.repo)[0]!);
  expect(await prepareExtraStartup(setup)).toEqual({ paths: [], unavailable: true });
  await symlink(expectedPaths(setup.repo)[1]!, expectedPaths(setup.repo)[0]!);
  expect(await prepareExtraStartup(setup)).toEqual({ paths: [], unavailable: true });
  expect(await Bun.file(setup.log).exists()).toBe(false);
}));

test("session-memory is optional on older Extra and requires a declared regular entry", () => fixture(async setup => {
  await prepareExtraStartup(setup);
  const entry = "extensions/session-memory/index.js";
  const file = join(setup.repo, entry);
  await mkdir(dirname(file));
  await writeFile(file, "export default () => {};\n");
  expect((await prepareExtraStartup(setup)).paths).toEqual(expectedPaths(setup.repo));
  await writeFile(join(setup.repo, "package.json"), JSON.stringify({ name: "omo-native-extensions", pi: { extensions: [...entries, `./${entry}`] } }));
  expect((await prepareExtraStartup(setup)).paths).toEqual([...expectedPaths(setup.repo), file]);
  await rm(file);
  await symlink(join(setup.repo, "extensions/prompts/index.js"), file);
  expect(await prepareExtraStartup(setup)).toEqual({ paths: [], unavailable: true });
}));

test("never installs over a lookalike directory", () => fixture(async setup => {
  expect(await prepareExtraStartup(setup)).toEqual({ paths: [], unavailable: true });
  expect(await Bun.file(join(setup.repo, "package.json")).exists()).toBe(true);
  await rm(join(setup.repo, ".git"), { recursive: true });
  expect(await prepareExtraStartup(setup)).toEqual({ paths: [], unavailable: true });
  expect((await readFile(setup.log, "utf8")).trim().split("\n")).toHaveLength(1);
}));

test("separately discovers the two headless ACP modules without using the TUI entry", () => fixture(async setup => {
  await prepareExtraStartup(setup);
  const agents = join(setup.repo, "extensions/acpagent/agents.js");
  const routes = join(setup.repo, "extensions/subagent-model/management.js");
  await writeFile(agents, "export const listAgents = () => [];");
  await writeFile(routes, "export const manageRoutes = () => [];");
  expect(await prepareExtraStartup(setup)).toEqual({ paths: expectedPaths(setup.repo), acp: { agents, routes } });
  await rm(routes);
  await symlink(agents, routes);
  expect(await prepareExtraStartup(setup)).toEqual({ paths: expectedPaths(setup.repo) });
}));

test("Web Extra management uses verified headless modules beside the existing extensions", () => fixture(async setup => {
  await prepareExtraStartup(setup);
  const prompts = join(setup.repo, "extensions/prompts/store.js");
  const compaction = join(setup.repo, "extensions/auto-compact/machine.js");
  const planning = join(setup.repo, "extensions/planning-guide/index.js");
  await writeFile(prompts, "export const managePrompts = () => [];");
  await writeFile(compaction, "export const machineAction = () => [];");
  expect(await prepareExtraStartup(setup)).toEqual({ paths: expectedPaths(setup.repo), management: { prompts, planning, compaction } });
  await rm(compaction);
  await symlink(prompts, compaction);
  expect(await prepareExtraStartup(setup)).toEqual({ paths: expectedPaths(setup.repo) });
}));

test("concurrent Web starts never run two Native installs for one profile", () => fixture(async setup => {
  const env = { ...setup.env, FIXTURE_RESULT: "delay" };
  const both = await Promise.all([prepareExtraStartup({ ...setup, env }), prepareExtraStartup({ ...setup, env })]);
  expect(both).toEqual([{ paths: [], unavailable: true }, { paths: [], unavailable: true }]);
  expect((await readFile(setup.log, "utf8")).trim().split("\n")).toHaveLength(1);
}));

test("never tries a network install when the selected Native launcher is offline", () => fixture(async setup => {
  expect(await prepareExtraStartup({ ...setup, env: { ...setup.env, OMO_OFFLINE: "yes" } })).toEqual({ paths: [], unavailable: true });
  expect(await Bun.file(setup.log).exists()).toBe(false);
}));

test("degrades on Native refusal, old launchers and a timed-out first install", () => fixture(async setup => {
  expect(await prepareExtraStartup({ ...setup, env: { ...setup.env, FIXTURE_RESULT: "refused" } })).toEqual({ paths: [], unavailable: true });
  expect(await prepareExtraStartup({ ...setup, native: [join(setup.cwd, "missing-launcher")] })).toEqual({ paths: [], unavailable: true });
  expect(await prepareExtraStartup({ ...setup, env: { ...setup.env, FIXTURE_RESULT: "hang" } }, 500)).toEqual({ paths: [], unavailable: true });
}));

test("only launch-verified exact CLI extension paths can use the machine protocol", () => {
  const path = join(homedir(), ".cache", ...repoParts, "extensions", "prompts", "index.js");
  const row = (name: string, candidate: string, scope = "temporary") => ({ name, source: "extension",
    sourceInfo: { source: "cli", scope, origin: "top-level", path: candidate } });
  const registry = [row("prompts", path), row("impostor", path + ".js"), row("wrong-scope", path, "project"),
    row("duplicate", path), row("duplicate", path + ".js")];
  expect(projectCommands(registry, new Set([path])).filter(command => command.machine)).toEqual([
    { name: "prompts", source: "extension", description: "", invocation: "/prompts", machine: "omo-ext-v1" },
  ]);
  expect(projectCommands(registry).some(command => command.machine)).toBe(false);
});
