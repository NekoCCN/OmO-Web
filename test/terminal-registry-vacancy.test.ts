import { expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyVacantTerminalRegistry } from "../src/terminal-registry.ts";

test("distinguishes a vacant Native registry from unknown, legacy or redirected registrations", async () => {
  const profile = await realpath(await mkdtemp(join(tmpdir(), "omo-reg-vacant-")));
  const registry = join(profile, "rpc-host-daemon");
  try {
    await mkdir(registry);
    expect(await verifyVacantTerminalRegistry(profile)).toBe(true);
    const marker = join(registry, "layout.json");
    await writeFile(marker, JSON.stringify({ layout: 2, dir: "0123456789abcdef" }));
    expect(await verifyVacantTerminalRegistry(profile)).toBe(true);
    await writeFile(marker, JSON.stringify({ layout: 1 }));
    expect(await verifyVacantTerminalRegistry(profile)).toBe(false);
    await rm(marker);
    const registration = join(registry, "0123456789abcdef");
    await mkdir(registration);
    expect(await verifyVacantTerminalRegistry(profile)).toBe(false);
    await rm(registration, { recursive: true });
    await writeFile(join(registry, "host.pid"), "{}");
    expect(await verifyVacantTerminalRegistry(profile)).toBe(false);
    await rm(registry, { recursive: true });
    const elsewhere = join(profile, "redirected");
    await mkdir(elsewhere);
    await symlink(elsewhere, registry, process.platform === "win32" ? "junction" : "dir");
    expect(await verifyVacantTerminalRegistry(profile)).toBe(false);
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});
