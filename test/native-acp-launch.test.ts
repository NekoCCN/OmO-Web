import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { resolveWebAcpLaunch } from "../src/native-acp-launch.ts";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

const posixTest = test.skipIf(process.getuid === undefined);
const task = "plugin/extensions/omo-task.js";
const entry = "bin/omo.js";
const bridge = [
  "runtime.js", "external-subagents-child.js", "external-subagents-tool-progress.js", "external-subagents-transcript.js",
] as const;
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

async function write(path: string, contents: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
}

async function installation(version = "5.1.99") {
  const ownerHome = await realpath(homedir());
  const scratch = await realpath(join(ownerHome, ".cache")).catch(() => ownerHome);
  const home = await mkdtemp(join(scratch, "omo-web-acp-"));
  roots.push(home);
  const profile = join(home, ".omo/agent");
  const stock = join(home, "installed/node_modules/omo-ai");
  const bin = join(home, "installed/bin");
  const env = { HOME: home, PATH: bin };
  const bridgeDir = join(profile, "extensions/external-subagents");
  const manifest = join(home, ".omo/acp-manifest.json");
  const roles = Object.fromEntries(["agy", "codex", "claude"].map(vendor => [
    `external-${vendor}`, join(profile, "acp", `${vendor}.mjs`),
  ]));

  const pkg = { name: "omo-ai", version };
  const original = "export const stockTask = true;\n";
  const runtimeFiles = bridge.map(name => [name, `throw new Error(${JSON.stringify(name)});\n`] as const);
  const stage = "throw new Error('stage must not run');\n";
  const stockEntry = "#!/usr/bin/env node\nthrow new Error('stock must not run');\n";
  const guard = {
    source: stock, version: pkg.version, taskHash: digest(original), stageHash: digest(stage),
    bridgeHash: digest(JSON.stringify(runtimeFiles.map(([name, bytes]) => [name, digest(bytes)]))),
  };
  const key = digest([guard.source, guard.version, guard.taskHash, guard.bridgeHash, guard.stageHash].join("\n")).slice(0, 32);
  const overlay = join(profile, "acp/cache", key);

  await Promise.all([
    write(join(profile, "acp-launch.mjs"), "throw new Error('launcher must not run');\n"),
    write(join(profile, "acp/bootstrap.mjs"), "throw new Error('bootstrap must not run');\n"),
    write(join(bridgeDir, "stage.js"), stage),
    ...runtimeFiles.flatMap(([name, bytes]) => [
      write(join(bridgeDir, name), bytes),
      write(join(overlay, "plugin/extensions", name === "runtime.js" ? "external-subagents-runtime.js" : name), bytes),
    ]),
    write(join(stock, "package.json"), JSON.stringify(pkg)), write(join(stock, task), original),
    write(join(stock, entry), stockEntry), write(join(overlay, entry), stockEntry),
    write(join(overlay, "package.json"), JSON.stringify(pkg)),
    write(join(overlay, task), 'import { createBridge as __omoExternalBridge } from "./external-subagents-runtime.js";\n'),
    write(join(overlay, ".omo-acp-guard.json"), JSON.stringify({ ...guard, key })),
    write(manifest, JSON.stringify({ version: 1, roles })),
    ...Object.values(roles).map(path => write(path, "throw new Error('ACP must not run');\n")),
    mkdir(bin, { recursive: true }),
  ]);
  await chmod(join(stock, entry), 0o755);
  await symlink(join(stock, entry), join(bin, "omo"));
  await symlink(dirname(stock), join(overlay, "node_modules"));
  return { home, env, profile, stock, guard, key, overlay, manifest, roles, bridgeDir };
}

posixTest("discovers only the exact TUI guard and never executes launcher, bootstrap or bridge", async () => {
  const { env, profile, overlay, manifest } = await installation();
  await mkdir(join(dirname(overlay), "ffffffffffffffffffffffffffffffff"));
  expect(await resolveWebAcpLaunch(env, profile)).toEqual({ entry: join(overlay, entry), manifest, profile: "acp" });
});

posixTest("164 requires the staged session memory gate even with a matching task guard", async () => {
  const { env, profile, overlay } = await installation("5.1.164");
  const memory = join(overlay, "plugin/extensions/omo.js");
  await write(memory, "export const stockMemory = true;");
  expect(await resolveWebAcpLaunch(env, profile)).toBeUndefined();
  await write(memory, 'const marker = "extra-omo-extension.session-memory.v1"; set({allowed:extraGate.allowed}); extraGate.attach(x.pause);');
  expect(await resolveWebAcpLaunch(env, profile)).toEqual({ entry: join(overlay, entry), manifest: join(env.HOME, ".omo/acp-manifest.json"), profile: "acp" });
});

posixTest("uses the named TUI profile and exact explicit manifest override", async () => {
  const { home, env, profile, overlay, roles } = await installation();
  const manifest = join(home, ".omo/override.json");
  await write(manifest, JSON.stringify({ version: 1, roles }));
  expect(await resolveWebAcpLaunch({ ...env, OMO_PROFILE: "herdr", OCX_PROFILE: "custom",
    OMO_EXTERNAL_SUBAGENTS_MANIFEST: manifest }, profile)).toEqual({ entry: join(overlay, entry), manifest, profile: "herdr-acp" });
});

posixTest("does not replace explicit Web launchers, ACP opt-out or custom Native profiles", async () => {
  const { env, profile, home } = await installation();
  for (const override of [
    { OMO_WEB_BIN: "omo" }, { OMO_WEB_BIN: "./preferred.mjs" }, { OMO_NO_ACP: "1", OMO_PROFILE: "acp" },
    { OMO_PROFILE: "custom", OCX_PROFILE: "acp" }, { OCX_PROFILE: "custom" },
    { OPENCODE_CONFIG_DIR: join(home, "profiles/custom") },
  ]) expect(await resolveWebAcpLaunch({ ...env, ...override }, profile)).toBeUndefined();
  expect(await resolveWebAcpLaunch(env, join(home, "custom-agent"))).toBeUndefined();
  expect(await resolveWebAcpLaunch(env, undefined)).toBeUndefined();
});

posixTest("recomputes the guard when source, stage or a bridge component changes", async () => {
  for (const changed of ["stock", "stage.js", "external-subagents-transcript.js"]) {
    const { env, profile, stock, bridgeDir } = await installation();
    await write(changed === "stock" ? join(stock, task) : join(bridgeDir, changed), "changed\n");
    expect(await resolveWebAcpLaunch(env, profile)).toBeUndefined();
  }
});

posixTest("does not accept a mismatched guard at the correct key", async () => {
  const { env, profile, guard, key, overlay } = await installation();
  await write(join(overlay, ".omo-acp-guard.json"), JSON.stringify({ ...guard, key, version: "wrong" }));
  expect(await resolveWebAcpLaunch(env, profile)).toBeUndefined();
});

posixTest("does not stage a missing cache or bootstrap a missing or invalid manifest", async () => {
  const { env, profile, overlay, manifest, roles } = await installation();
  await rm(manifest);
  expect(await resolveWebAcpLaunch(env, profile)).toBeUndefined();
  await expect(lstat(manifest)).rejects.toMatchObject({ code: "ENOENT" });
  await write(manifest, JSON.stringify({ version: 1, roles: {} }));
  expect(await resolveWebAcpLaunch(env, profile)).toBeUndefined();
  await write(manifest, JSON.stringify({ version: 1, roles }));
  await rm(overlay, { recursive: true });
  expect(await resolveWebAcpLaunch(env, profile)).toBeUndefined();
  await expect(lstat(overlay)).rejects.toMatchObject({ code: "ENOENT" });
});

posixTest("selects stock from the supplied PATH rather than searching past the first launcher", async () => {
  const { env, profile, home, stock, manifest, overlay } = await installation();
  const first = join(home, "first-bin/omo");
  await write(first, "#!/bin/sh\nexit 1\n");
  await chmod(first, 0o755);
  const effectiveEnv = { ...env, PATH: [dirname(first), env.PATH].join(delimiter) };
  expect(await resolveWebAcpLaunch(effectiveEnv, profile)).toBeUndefined();
  expect(await resolveWebAcpLaunch({ ...effectiveEnv, OMO_ACP_SOURCE: stock }, profile))
    .toEqual({ entry: join(overlay, entry), manifest, profile: "acp" });
});

posixTest("rejects symlinked cache entries, untrusted write modes, and project-local backend paths", async () => {
  const symlinked = await installation();
  await rm(join(symlinked.overlay, entry));
  await symlink(join(symlinked.stock, entry), join(symlinked.overlay, entry));
  expect(await resolveWebAcpLaunch(symlinked.env, symlinked.profile)).toBeUndefined();

  const writable = await installation();
  await chmod(writable.overlay, 0o775);
  expect(await resolveWebAcpLaunch(writable.env, writable.profile)).toBeUndefined();

  const project = await installation();
  const adapter = join(project.home, "workspace/adapter.mjs");
  await write(adapter, "export {};\n");
  await write(project.manifest, JSON.stringify({ version: 1, roles: { ...project.roles, "external-codex": adapter } }));
  expect(await resolveWebAcpLaunch(project.env, project.profile)).toBeUndefined();
  expect(await resolveWebAcpLaunch({ ...project.env, OMO_EXTERNAL_SUBAGENTS_MANIFEST: project.manifest }, project.profile))
    .toBeUndefined();
});

posixTest("does not return a manifest path that can resolve differently from the validated file", async () => {
  const { env, profile, home } = await installation();
  await mkdir(join(home, "workspace/subdir"), { recursive: true });
  await symlink(join(home, "workspace/subdir"), join(home, ".omo/redirect"));
  const OMO_EXTERNAL_SUBAGENTS_MANIFEST = `${home}/.omo/redirect/../acp-manifest.json`;
  expect(await resolveWebAcpLaunch({ ...env, OMO_EXTERNAL_SUBAGENTS_MANIFEST }, profile)).toBeUndefined();
});

posixTest("rejects a staged bridge whose bytes differ despite a matching guard", async () => {
  const { env, profile, overlay } = await installation();
  await write(join(overlay, "plugin/extensions/external-subagents-runtime.js"), "changed\n");
  expect(await resolveWebAcpLaunch(env, profile)).toBeUndefined();
});
