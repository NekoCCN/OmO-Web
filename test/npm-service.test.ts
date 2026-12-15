import { expect, test } from "bun:test";
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const node = Bun.which("node");
const cli = fileURLToPath(new URL("../packaging/npm/omo-web.js", import.meta.url));

test.skipIf(!node)("the installed launcher advertises the user service lifecycle without running a daemon", async () => {
  if (!node) throw new Error("Node is required");
  const proc = Bun.spawn([node, cli, "service", "--help"], { env: { ...process.env, LANG: "en_US.UTF-8" }, stdout: "pipe", stderr: "pipe" });
  const [code, text] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
  expect(code).toBe(0);
  for (const action of ["register", "start", "stop", "restart", "status", "unregister"]) expect(text).toContain(action);
  expect(text).not.toContain("OmO Web: http");
});

test.skipIf(!node)("a managed launch reloads the TUI file from the same profile and uses the current package bytes", async () => {
  if (!node) throw new Error("Node is required");
  const root = await mkdtemp(join(tmpdir(), "ow-service-"));
  const data = join(root, "settings with spaces");
  const cwd = join(root, "project directory");
  const config = join(data, "launcher", "settings.json");
  const runLog = join(root, "receipt");
  const entry = join(root, "server.js");
  const service = new URL("../packaging/npm/service.js", import.meta.url).href;
  const manifest = join(cwd, "ACP manifest.json");
  const selectedLauncher = join(cwd, "staged Native.mjs");
  const explicitNativeScript = join(cwd, "registered Native.mjs");
  const env = { ...process.env, OMO_WEB_DATA: data, OMO_WEB_HOST: "0.0.0.0", OMO_WEB_ORIGIN: "https://old.invalid",
    OMO_WEB_PASSWORD_FILE: join(root, "old-password"), OMO_WEB_PORT: "4317", OMO_WEB_BIN: "omo",
    OMO_EXTERNAL_SUBAGENTS_MANIFEST: "ACP manifest.json", OMO_OFFLINE: "1",
    OMO_WEB_LINK_ORIGINS: "http://127.0.0.1:5173,http://192.168.1.10:8080",
    ...(process.platform === "win32" ? { OMO_WEB_NATIVE_SCRIPT: "registered Native.mjs" } : {}) };
  const source = `import { serviceCommand } from ${JSON.stringify(service)};
    import { snapshotService } from ${JSON.stringify(service)};
    const payload = await snapshotService();
    delete process.env.OMO_WEB_LINK_ORIGINS;
    delete process.env.OMO_EXTERNAL_SUBAGENTS_MANIFEST;
    delete process.env.OMO_WEB_NATIVE_SCRIPT;
    delete process.env.OMO_OFFLINE;
    process.exitCode = await serviceCommand(['run', payload], { cli: ${JSON.stringify(cli)}, entry: ${JSON.stringify(entry)}, fromScheduler: false });`;
  try {
    await Promise.all([mkdir(dirname(config), { recursive: true, mode: 0o700 }), mkdir(cwd)]);
    for (const [revision, host] of [["first", "127.0.0.1"], ["second", "::1"]]) {
      const overrides = revision === "second" ? { OMO_WEB_BIN: selectedLauncher, OMO_EXTERNAL_SUBAGENTS_MANIFEST: join(cwd, "other manifest.json") } : {};
      await writeFile(config, JSON.stringify({ OMO_WEB_HOST: host, OMO_WEB_PASSWORD_FILE: null, httpsEnabled: "0", ...overrides }), { mode: 0o600 });
      await writeFile(entry, `import {writeFileSync} from 'node:fs';
        writeFileSync(${JSON.stringify(runLog)}, JSON.stringify({revision:${JSON.stringify(revision)}, cwd:process.cwd(), host:process.env.OMO_WEB_HOST,
        origin:process.env.OMO_WEB_ORIGIN??null,password:process.env.OMO_WEB_PASSWORD_FILE??null, data:process.env.OMO_WEB_DATA,
        manifest: process.env.OMO_EXTERNAL_SUBAGENTS_MANIFEST, native: process.env.OMO_WEB_BIN,
        linkOrigins: process.env.OMO_WEB_LINK_ORIGINS,
        nativeScript: process.env.OMO_WEB_NATIVE_SCRIPT ?? null, offline: process.env.OMO_OFFLINE ?? null}));`);
      const proc = Bun.spawn([node, "--input-type=module", "-e", source], { cwd, env, stdout: "ignore", stderr: "pipe", timeout: 12_000 });
      const [code, error] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
      expect(code, error).toBe(0);
      expect(JSON.parse(await readFile(runLog, "utf8"))).toEqual({ revision, cwd, host, origin: null, password: null, data,
        manifest: overrides.OMO_EXTERNAL_SUBAGENTS_MANIFEST ?? manifest, native: overrides.OMO_WEB_BIN ?? env.OMO_WEB_BIN,
        linkOrigins: env.OMO_WEB_LINK_ORIGINS,
        nativeScript: process.platform === "win32" ? overrides.OMO_WEB_BIN ?? explicitNativeScript : null, offline: "1" });
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test.skipIf(process.platform !== "linux" || !Bun.which("systemd-analyze"))("systemd accepts the unit and escapes percent in data paths", async () => {
  const { linuxUnit } = await import("../packaging/npm/service-linux.js");
  const root = await mkdtemp(join(tmpdir(), "ow-unit-"));
  try {
    const cwd = join(root, "project %n \u6d4b\u8bd5");
    await mkdir(cwd);
    const file = join(root, "test-omo-web.service");
    const contents = linuxUnit({ node: node ?? process.execPath, cli: join(cwd, "$root entry.js"), args: ["service", "run", "snapshot"], cwd });
    await writeFile(file, contents);
    const proc = Bun.spawn(["systemd-analyze", "--user", "verify", file], { env: process.env, stdout: "pipe", stderr: "pipe" });
    const [code, error] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
    expect(code, error).toBe(0);
    expect(contents).toContain("WorkingDirectory=" + cwd.replaceAll("%", "%%"));
    expect(contents).toContain('ExecStart=:');
    expect(contents).toContain('%%n');
    expect(contents).toContain('$root entry.js');
    expect(contents).toContain('KillMode=mixed');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Windows task arguments retain spaces, quote marks, and a trailing backslash", async () => {
  const { windowsArguments, servicePipe } = await import("../packaging/npm/service-windows.js");
  expect(windowsArguments(["C:\\Program Files\\OmO\\web.js", "service", "", 'a"b', "C:\\dir\\"]))
    .toBe('"C:\\Program Files\\OmO\\web.js" "service" "" "a\\"b" "C:\\dir\\\\"');
  const name = "omo-web-0000000000000000";
  expect(servicePipe(name, Buffer.from("first"))).toMatch(/^\\\\\.\\pipe\\omo-web-0000000000000000-[0-9a-f]{32}$/u);
  expect(servicePipe(name, Buffer.from("first"))).not.toBe(servicePipe(name, Buffer.from("second")));
});

test.skipIf(!node)("Windows Native npm fallback accepts Path from copied launcher settings and prefers an executable", async () => {
  if (!node) throw new Error("Node is required");
  const root = await mkdtemp(join(tmpdir(), "ow-native-"));
  const script = join(root, "node_modules", "omo-ai", "bin", "omo.js");
  const helper = new URL("../packaging/npm/native-launcher.js", import.meta.url).href;
  const source = `import { writeFileSync } from 'node:fs';
    import { nativeLaunchEnv } from ${JSON.stringify(helper)};
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const env = { Path: ${JSON.stringify(`"${root}"`)} };
    const shim = nativeLaunchEnv(env).OMO_WEB_NATIVE_SCRIPT;
    writeFileSync(${JSON.stringify(join(root, "omo.exe"))}, '');
    console.log(JSON.stringify([shim, nativeLaunchEnv(env).OMO_WEB_NATIVE_SCRIPT]));`;
  try {
    await mkdir(dirname(script), { recursive: true });
    await writeFile(script, "");
    const proc = Bun.spawn([node, "--input-type=module", "-e", source], { env: process.env, stdout: "pipe", stderr: "pipe", timeout: 3000 });
    const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    expect(code, stderr).toBe(0);
    expect(JSON.parse(stdout)).toEqual([script, null]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform !== "win32" || process.env.OMO_WEB_TEST_WINDOWS_SERVICE !== "1")(
  "Windows Task Scheduler starts, restarts, and stops an isolated user service after an in-place update", async () => {
    if (!node) throw new Error("Node is required");
    const root = await mkdtemp(join(tmpdir(), "ow-scheduler-"));
    const data = join(root, "launcher profile %TEMP%");
    const bin = join(root, "install with spaces & 中文", "bin");
    const dist = join(bin, "..", "dist");
    const config = join(data, "launcher", "settings.json");
    const receipt = join(root, "listener.json");
    const shutdown = join(root, "shutdown");
    const entry = join(bin, "omo-web.js");
    const env = { ...process.env, OMO_WEB_DATA: data, OMO_WEB_HOST: "0.0.0.0", LANG: "en_US.UTF-8" };
    const taskName = "omo-web-" + createHash("sha256").update(data.toLowerCase()).digest("hex").slice(0, 16);
    const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const consoleProbe = fileURLToPath(new URL("../scripts/windows-service-console-probe.ps1", import.meta.url));
    const runPowerShell = async (...args: string[]) => {
      const proc = Bun.spawn([powershell, "-NoProfile", "-NonInteractive", ...args], { env: process.env, stdout: "pipe", stderr: "pipe", timeout: 15000 });
      const [code, text, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      expect(code, stderr).toBe(0);
      return text.trim();
    };
    const verifyNoConsole = async (wrapperPid: number) => {
      const visible = await runPowerShell("-File", consoleProbe, "-ProcessId", String(wrapperPid));
      expect(visible).toMatch(/^(?:no-console|hidden-console)$/u);
      // A console executable as the scheduler action could flash a window before it starts the app.
      expect(await runPowerShell("-Command", `(Get-ScheduledTask -TaskName '${taskName}').Actions.Execute`)).toMatch(/\\wscript\.exe$/iu);
    };
    let registered = false;
    const service = async (action: string) => {
      const proc = Bun.spawn([node, entry, "service", action], { cwd: root, env, stdout: "pipe", stderr: "pipe", timeout: 60_000 });
      const [code, text, error] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      if (code !== 0) throw new Error(`${action}: ${text}${error}`);
      return text;
    };
    const update = async (version: string) => {
      await writeFile(config, JSON.stringify({ OMO_WEB_HOST: "127.0.0.1", OMO_WEB_PROXY_ORIGIN: `https://${version}.invalid` }));
      await writeFile(join(dist, "server.js"), `import { writeFileSync } from 'node:fs';
        const info = {version:${JSON.stringify(version)}, pid:process.pid, wrapperPid:process.ppid, proxy:process.env.OMO_WEB_PROXY_ORIGIN};
        const server = Bun.serve({hostname:process.env.OMO_WEB_HOST, port:0, fetch:() => Response.json(info)});
        writeFileSync(${JSON.stringify(receipt)}, JSON.stringify({url:server.url.href, ...info}));
        process.stdin.once('end', () => { writeFileSync(${JSON.stringify(shutdown)}, String(process.pid)); server.stop(true); });
        process.stdin.resume();`);
    };
    const online = async (version: string): Promise<{ readonly pid: number; readonly wrapperPid: number }> => {
      for (const until = Date.now() + 22000; Date.now() < until;) {
        try {
          const { url } = JSON.parse(await readFile(receipt, "utf8"));
          const reply = await fetch(url, { signal: AbortSignal.timeout(1000) });
          const row = await reply.json();
          if (row.version === version && row.proxy === `https://${version}.invalid`) return { pid: row.pid, wrapperPid: row.wrapperPid };
        } catch (error) { if (!(error instanceof Error)) throw error; }
        await Bun.sleep(200);
      }
      throw new Error(`The Windows test listener did not report ${version}. Scheduler: ${await service("status")}`);
    };
    try {
      await Promise.all([bin, dist, dirname(config)].map(path => mkdir(path, { recursive: true })));
      await writeFile(join(bin, "..", "package.json"), JSON.stringify({ type: "module", version: "0.0.0" }));
      await Promise.all(["omo-web.js", "launcher-settings.js", "tui.js", "launcher-tls.js", "locale.js", "windows-password.js",
        "listen-address.js", "access-policy.js", "native-launcher.js", "service.js", "service-linux.js", "service-windows.js", "service-windows.wsf"]
        .map(file => copyFile(join(dirname(cli), file), join(bin, file))));
      await update("first");
      registered = true;
      await service("register");
      const first = await online("first");
      await verifyNoConsole(first.wrapperPid);
      await update("second");
      await service("restart");
      expect(await readFile(shutdown, "utf8")).toBe(String(first.pid));
      const second = await online("second");
      expect(second.pid).not.toBe(first.pid);
      await verifyNoConsole(second.wrapperPid);
      await service("stop");
      expect(await readFile(shutdown, "utf8")).toBe(String(second.pid));
      expect(await service("status")).toContain("Disabled");
      await service("unregister");
      registered = false;
      expect(JSON.parse(await readFile(config, "utf8")).OMO_WEB_PROXY_ORIGIN).toBe("https://second.invalid");
    } finally {
      try { if (registered) await service("unregister"); }
      finally { await rm(root, { recursive: true, force: true }); }
    }
  }, 115_000);
