import { expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { request as httpsRequest } from "node:https";
import { networkInterfaces, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkServerIdentity } from "node:tls";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { readWindowsPasswordFile } from "../packaging/npm/windows-password.js";

const node = Bun.which("node");
const supported = process.platform !== "win32" && typeof Bun.Terminal === "function" && Boolean(node);
const evidence = process.env.OMO_TUI_EVIDENCE;
const launcher = new URL("../packaging/npm/tui.js", import.meta.url).href;
const cli = fileURLToPath(new URL("../packaging/npm/omo-web.js", import.meta.url));
const sourceServer = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const installedCli = process.env.OMO_TUI_INSTALLED_CLI;

async function terminalFixture(
  cols: number, rows: number, color: boolean,
  verify: (view: {
    readonly workspace: string;
    readonly second: string;
    readonly keys: (text: string) => void;
    readonly restart: () => Promise<void>;
    readonly resize: (cols: number, rows: number) => void;
    readonly mark: () => number;
    readonly after: (pattern: RegExp, mark?: number, raw?: boolean) => Promise<RegExpMatchArray>;
    readonly raw: () => string;
    readonly capture: (name: string) => Promise<void>;
    readonly exited: Promise<number>;
    readonly launchLog: string;
  }) => Promise<void>,
  settings: { readonly env?: NodeJS.ProcessEnv; readonly failure?: string; readonly real?: boolean;
    readonly prepare?: (root: string, entry: string) => Promise<{ command: string[]; env: NodeJS.ProcessEnv }> } = {},
): Promise<void> {
  if (!node) throw new Error("Node is required to run the launcher.");
  const root = await mkdtemp(join(tmpdir(), "omo-web-tui-test-"));
  const workspace = join(root, "alpha");
  const second = join(root, "beta-第二项目");
  const entry = join(root, "server.ts");
  const launchLog = join(root, "launches");
  const decoder = new TextDecoder();
  let stream = "";
  const listeners = new Set<() => void>();
  try {
    await Promise.all([mkdir(workspace), mkdir(second)]);
    await Bun.write(entry, `
      import { appendFileSync } from "node:fs";
      appendFileSync(${JSON.stringify(launchLog)}, "launch\\n");
      ${settings.failure ?? ""}
      const server = Bun.serve({
        hostname: "127.0.0.1", port: 0,
        fetch: () => Response.json({
          cwd: process.cwd(), directories: process.env.OMO_WEB_WORKSPACES,
          allow: process.env.OMO_WEB_ALLOW_UNAUTHENTICATED,
          host: process.env.OMO_WEB_HOST, passwordFile: process.env.OMO_WEB_PASSWORD_FILE,
          nativeScript: process.env.OMO_WEB_NATIVE_SCRIPT,
          ...(process.env.OMO_EXTERNAL_SUBAGENTS_MANIFEST ? {
            native: process.env.OMO_WEB_BIN, manifest: process.env.OMO_EXTERNAL_SUBAGENTS_MANIFEST,
          } : {}),
        }),
      });
      console.log("OmO Web: " + server.url.href);
      process.once("SIGTERM", () => server.stop(true));
      process.once("SIGINT", () => server.stop(true));
    `);
    await using pty = new Bun.Terminal({ cols, rows, name: "xterm-256color", data(_terminal, bytes) {
      stream += decoder.decode(bytes, { stream: true });
      for (const check of listeners) check();
    } });
    const prepared = await settings.prepare?.(root, entry);
    const command = prepared?.command ?? (settings.real && installedCli ? [node, installedCli, "tui"] : [node, "--input-type=module", "-e",
      `import { startTui } from ${JSON.stringify(launcher)};
       process.exitCode = await startTui({ entry: ${JSON.stringify(settings.real ? sourceServer : entry)}, version: "test" });`,
    ]);
    const spawnLauncher = () => Bun.spawn(command, {
      cwd: workspace, terminal: pty, timeout: 25_000,
      env: {
        PATH: `${process.execPath.slice(0, process.execPath.lastIndexOf("/"))}:${process.env.PATH ?? ""}`,
        HOME: root, TERM: "xterm-256color", OMO_WEB_PORT: "0", LANG: "en_US.UTF-8",
        OMO_WEB_CLI_AGENT_DIR: join(root, "native profile"), OMO_OFFLINE: "1",
        OMO_WEB_BIN: join(root, "no native host needed by launcher tests"),
        ...(color ? {} : { NO_COLOR: "1" }),
        ...settings.env,
        ...prepared?.env,
      },
    });
    let proc = spawnLauncher();
    try {
      await verify({
        workspace, second, launchLog,
        keys: text => { pty.write(text); },
        async restart() {
          if (await proc.exited !== 0) throw new Error("Launcher did not quit normally before restarting.");
          proc = spawnLauncher();
        },
        resize: (width, height) => {
          pty.resize(width, height);
          // Bun.Terminal updates the window size but this fixture has no foreground process group.
          proc.kill("SIGWINCH");
        },
        mark: () => stream.length,
        raw: () => stream,
        async capture(name) { if (evidence) await Bun.write(join(evidence, `${name}.ansi`), stream); },
        get exited() { return proc.exited; },
        after(pattern, mark = 0, raw = false) {
          return new Promise((resolve, reject) => {
            const check = () => {
              const text = stream.slice(mark);
              const match = (raw ? text : stripVTControlCharacters(text)).match(pattern);
              if (match) { clearTimeout(timeout); listeners.delete(check); resolve(match); }
            };
            const timeout = setTimeout(() => {
              listeners.delete(check);
              reject(new Error(`Missing ${pattern} in terminal:\n${stripVTControlCharacters(stream.slice(mark)).slice(-1000)}`));
            }, 2800);
            listeners.add(check);
            check();
          });
        },
      });
    } finally {
      if (proc.exitCode === null) proc.kill("SIGTERM");
      await proc.exited;
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function isolatedService(root: string, entry: string) {
  if (!node) throw new Error("Node is required to run the launcher.");
  const install = join(root, "安装 with spaces");
  const bin = join(install, "bin");
  const dist = join(install, "dist");
  const path = join(root, "fake manager");
  const config = join(root, "isolated config");
  const profile = join(root, "isolated data");
  const calls = join(root, "manager calls");
  await Promise.all([bin, dist, path].map(dir => mkdir(dir, { recursive: true })));
  await Promise.all([
    ...Array.from(new Bun.Glob("*.js").scanSync({ cwd: dirname(cli) }), file => copyFile(join(dirname(cli), file), join(bin, file))),
    copyFile(entry, join(dist, "server.js")),
    symlink(node, join(path, "node")), symlink(process.execPath, join(path, "bun")),
    writeFile(join(install, "package.json"), '{"type":"module","version":"0.0.0"}'),
    writeFile(join(path, "systemctl"), `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const [user, action, ...args] = process.argv.slice(2);
if (user !== '--user') process.exit(90);
const stateFile = ${JSON.stringify(join(root, "fake state"))};
const unit = args.at(-1);
let active = fs.existsSync(stateFile);
fs.appendFileSync(${JSON.stringify(calls)}, action + '\\n');
switch (action) {
  case 'show': {
    const file = path.join(process.env.XDG_CONFIG_HOME, 'systemd', 'user', unit);
    console.log(fs.existsSync(file) ? 'LoadState=loaded\\nFragmentPath=' + file : 'LoadState=not-found');
    console.log('ActiveState=' + (active ? 'active\\nSubState=running\\nMainPID=1234' : 'inactive\\nSubState=dead'));
    break;
  }
  case 'enable': case 'start': fs.writeFileSync(stateFile, 'active'); break;
  case 'restart':
    if (fs.existsSync(stateFile + '.refused')) { fs.writeFileSync(stateFile, 'active'); break; }
    fs.writeFileSync(stateFile + '.refused', 'yes');
    setTimeout(() => {
      process.stderr.write('\\x1b[31mRestart refused\\x1b[0m\\u202e\\n' + 'x'.repeat(512) + 'RAW_STDERR');
      process.exitCode = 1;
    }, 350);
    break;
  case 'stop': case 'disable': fs.rmSync(stateFile, { force: true }); break;
  case 'daemon-reload': break;
  default: process.exitCode = 91;
}
`, { mode: 0o700 }),
  ]);
  return { command: [node, join(bin, "omo-web.js"), "tui"],
    env: { PATH: path, LC_ALL: "en_US.UTF-8", OMO_WEB_DATA: profile, XDG_CONFIG_HOME: config } };
}

test.skipIf(!supported || process.platform !== "linux")("PTY manages an isolated background service and never owns its process", async () => {
  await terminalFixture(86, 22, false, async view => {
    const actions = () => readFile(join(dirname(view.workspace), "manager calls"), "utf8");
    const down = (count: number) => "\x1b[B".repeat(count);
    await view.after(/> Start web/u);
    let mark = view.mark();
    view.keys(down(3) + "\r");
    await view.after(/> Status/u, mark);
    await view.after(/Service is not registered/u, mark);
    mark = view.mark();
    view.keys(down(1) + "\r\r\r");
    await view.after(/active\/running/u, mark);
    const registered = await actions();
    expect(registered.match(/^enable$/gm)).toHaveLength(1);
    view.keys("q");
    mark = view.mark();
    await view.restart();
    expect(await actions()).toBe(registered);
    await view.after(/> Start web/u, mark);
    mark = view.mark();
    view.keys(down(3) + "\r");
    await view.after(/active\/running/u, mark);
    mark = view.mark();
    view.keys(down(3) + "\r\r\r");
    await view.after(/Restart refused[\s\S]*active\/running/u, mark);
    expect((await actions()).match(/^restart$/gm)).toHaveLength(1);
    expect(view.raw().slice(mark)).not.toMatch(/RAW_STDERR|\x1b\[31m|\u202e/u);
    mark = view.mark();
    view.keys("\r");
    await view.after(/restart: [\s\S]*active\/running/u, mark);
    expect((await actions()).match(/^restart$/gm)).toHaveLength(2);
    mark = view.mark();
    view.keys(down(1) + "\r");
    await view.after(/inactive\/dead/u, mark);
    mark = view.mark();
    view.keys("\x1b[A\x1b[A\r");
    await view.after(/active\/running/u, mark);
    mark = view.mark();
    view.keys(down(3) + "\r");
    await view.after(/> Back[\s\S]*Confirm removal/u, mark);
    expect(await actions()).not.toMatch(/^disable$/m);
    mark = view.mark();
    view.resize(44, 6);
    await view.after(/Enlarge the terminal to confirm removal/u, mark);
    mark = view.mark();
    view.keys(down(1) + "\r");
    await view.after(/> Unregister/u, mark);
    mark = view.mark();
    view.resize(86, 22);
    await view.after(/> Unregister/u, mark);
    expect(await actions()).not.toMatch(/^disable$/m);
    mark = view.mark();
    view.keys("\r" + down(1) + "\r");
    await view.after(/unregister:/u, mark);
    expect((await actions()).match(/^disable$/gm)).toHaveLength(1);
    await expect(stat(view.launchLog)).rejects.toHaveProperty("code", "ENOENT");
    const beforeQuit = await actions();
    view.keys("q");
    expect(await view.exited).toBe(0);
    expect(await actions()).toBe(beforeQuit);
    await view.after(/\x1b\[\?1049l/u, 0, true);
  }, { prepare: isolatedService });
}, 15_000);

test.skipIf(!supported || process.platform !== "linux")("PTY leaves an existing foreground listener alone when registration would collide", async () => {
  using listener = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("existing listener") });
  await terminalFixture(86, 22, false, async view => {
    await view.after(/> Start web/u);
    let mark = view.mark();
    view.keys("\x1b[B".repeat(3) + "\r");
    await view.after(/Service is not registered/u, mark);
    mark = view.mark();
    view.keys("\x1b[B\r");
    await view.after(/Port .* is already in use/u, mark);
    expect(await readFile(join(dirname(view.workspace), "manager calls"), "utf8")).toBe("show\n");
    mark = view.mark();
    view.keys("\x1b");
    await view.after(/> Start web/u, mark);
    mark = view.mark();
    view.keys("\r");
    await view.after(/Port is already in use/u, mark);
    view.keys("q");
    expect(await view.exited).toBe(0);
    expect(await (await fetch(listener.url)).text()).toBe("existing listener");
  }, { prepare: isolatedService, env: { OMO_WEB_PORT: String(listener.port), OMO_WEB_HOST: "127.0.0.1" }, failure: `
    Bun.serve({ hostname: process.env.OMO_WEB_HOST, port: Number(process.env.OMO_WEB_PORT), fetch: () => new Response() });
    throw new Error("Fixture unexpectedly bound the existing listener's port");
  ` });
});

test.skipIf(!supported)("the launcher saves the CLI runtime and ACP manifest and uses both at next start", async () => {
  await terminalFixture(98, 29, false, async view => {
    const launcherFile = join(view.workspace, "staged Native.mjs");
    const manifest = join(view.workspace, "ACP manifest.json");
    await Promise.all([writeFile(launcherFile, "export {};"), writeFile(manifest, '{"version":1,"roles":{}}')]);
    const down = (count: number) => "\x1b[B".repeat(count);
    await view.after(/> Start web/u);
    let mark = view.mark();
    view.keys(down(5) + "\r");
    await view.after(/> Choose OmO launcher/u, mark);
    mark = view.mark();
    view.keys("\r");
    await view.after(/Use the same script or executable as the CLI/u, mark);
    mark = view.mark();
    view.keys("\x15" + launcherFile + "\r");
    await view.after(/Saved\. Applies on the next start/u, mark);
    mark = view.mark();
    view.keys(down(1) + "\r");
    await view.after(/Use the same file as the CLI/u, mark);
    mark = view.mark();
    view.keys("\x15" + manifest + "\r");
    await view.after(/Saved\. Applies on the next start/u, mark);
    mark = view.mark();
    view.keys(down(1) + "\r");
    await view.after(/> Start web/u, mark);
    mark = view.mark();
    view.keys("\r");
    const [, url] = await view.after(/(http:\/\/127\.0\.0\.1:\d+\/)/u, mark);
    const response = await fetch(url);
    expect(await response.json()).toMatchObject({ native: launcherFile, manifest });
    view.keys("q");
    expect(await view.exited).toBe(0);
  });
});

test.skipIf(!supported || process.platform !== "linux")("Windows entry dispatch passes an absolute Native script to the foreground launchers", async () => {
  if (!node) throw new Error("Node is required to run the launcher.");
  const script = (root: string) => join(root, "Native ACP entry.mjs");
  await terminalFixture(80, 20, false, async view => {
    await view.after(/> Start web/u);
    const mark = view.mark();
    view.keys("\r");
    const [, url] = await view.after(/(http:\/\/127\.0\.0\.1:\d+\/)/u, mark);
    expect(await (await fetch(url!)).json()).toHaveProperty("nativeScript", script(dirname(view.workspace)));
    view.keys("q");
    expect(await view.exited).toBe(0);
  }, { async prepare(root, entry) {
    const sandbox = await isolatedService(root, entry);
    const path = sandbox.command[1]!;
    const preload = join(root, "Windows runtime.cjs");
    await writeFile(preload, `Object.defineProperty(process, 'platform', { value: 'win32' });`);
    const command = [node, "--require", preload, path];
    const child = Bun.spawn([...command, "serve"], {
      env: { ...sandbox.env, OMO_WEB_BIN: script(root), OMO_WEB_PORT: "0" },
      cwd: root, stdout: "pipe", stderr: "pipe", stdin: "ignore", timeout: 3000,
    });
    try {
      const reader = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
      const { value } = await reader.read();
      const url = value?.match(/OmO Web: (http:\/\/127\.0\.0\.1:\d+\/)/u)?.[1];
      if (!url) throw new Error("Foreground serve did not emit a listener URL.");
      expect(await (await fetch(url)).json()).toHaveProperty("nativeScript", script(root));
    } finally {
      if (child.exitCode === null) child.kill("SIGTERM");
      await child.exited;
    }
    return { command: [...command, "tui"],
      env: { ...sandbox.env, OMO_WEB_BIN: script(root) } };
  } });
}, 15_000);

test.skipIf(!supported)("The PTY shows no service actions on an unsupported platform", async () => {
  await terminalFixture(86, 22, false, async view => {
    await view.after(/> Start web/u);
    const mark = view.mark();
    view.keys("\x1b[B".repeat(3) + "\r");
    await view.after(/> Back[\s\S]*supported on Linux and Windows only/u, mark);
    expect(view.raw().slice(mark)).not.toContain("Register and start");
    view.keys("q");
    expect(await view.exited).toBe(0);
  }, { async prepare(_root, entry) {
    if (!node) throw new Error("Node is required to run the launcher.");
    return { command: [node, "--input-type=module", "-e", `
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      const { startTui } = await import(${JSON.stringify(launcher)});
      process.exitCode = await startTui({ entry: ${JSON.stringify(entry)}, version: "test" });`], env: { LC_ALL: "en_US.UTF-8" } };
  } });
});

test.skipIf(!supported)("The terminal launcher edits directories and starts and stops the selected Web service", async () => {
  await terminalFixture(84, 24, true, async view => {
    await view.after(/Start web/i);
    await view.capture("84-idle");
    let mark = view.mark();
    view.keys("\x1b[B\r");
    await view.after(/Edit directories/i, mark);
    await view.capture("84-editor");
    mark = view.mark();
    view.keys(`\x15${join(view.workspace, "missing-directory")}\r`);
    await view.after(/Not a directory/i, mark);
    mark = view.mark();
    view.keys(`\x15${view.second}\r`);
    await view.after(/Start web/i, mark);
    mark = view.mark();
    // Returning from the editor leaves the directory action selected; Up goes to Start.
    view.keys("\x1b[A\r");
    const match = await view.after(/(http:\/\/127\.0\.0\.1:\d+\/)/i, mark);
    const url = match[1];
    if (!url) throw new Error("No Web listener URL in the terminal.");
    const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
    expect(await response.json()).toEqual({ cwd: view.workspace, directories: view.second });
    await view.after(/Stop web/i, mark);
    await view.capture("84-running");
    mark = view.mark();
    view.keys("\x1b[B\r");
    await view.after(/Start web/i, mark);
    await expect(fetch(url, { signal: AbortSignal.timeout(1500) })).rejects.toThrow();
    view.keys("q");
    expect(await view.exited).toBe(0);
    await view.after(/\x1b\[\?1049l/u, 0, true);
  });
}, 18000);

test.skipIf(!supported)("A narrow no-color terminal remains usable after resize and restores the screen on Ctrl+C", async () => {
  await terminalFixture(52, 18, false, async view => {
    await view.after(/Start web/i);
    expect(view.raw()).not.toMatch(/\x1b\[[0-9;]*m/u);
    await view.capture("52-idle");
    const mark = view.mark();
    view.resize(44, 14);
    await view.after(/Start web/i, mark);
    await view.capture("44-idle");
    view.keys("\r");
    const [, url] = await view.after(/(http:\/\/127\.0\.0\.1:\d+\/)/i, mark);
    if (!url) throw new Error("No Web listener URL in the narrow terminal.");
    const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
    expect(response.status).toBe(200);
    view.keys("\x03");
    expect([0, 130]).toContain(await view.exited);
    await expect(fetch(url, { signal: AbortSignal.timeout(1500) })).rejects.toThrow();
    await view.after(/\x1b\[\?1049l/u, 0, true);
  });
}, 15000);

test.skipIf(!supported)("A Chinese PTY defaults the remote risk confirmation to Back without launching", async () => {
  await terminalFixture(44, 14, false, async view => {
    await view.after(/启动 Web/u);
    let mark = view.mark();
    view.keys("\r");
    await view.after(/> 返回/u, mark);
    const prompt = stripVTControlCharacters(view.raw().slice(mark)).replace(/\s+/gu, "");
    expect(prompt).toContain("0.0.0.0");
    expect(prompt).toMatch(/无密码.*工作目录/u);
    mark = view.mark();
    view.keys("\r");
    await view.after(/> 启动 Web/u, mark);
    mark = view.mark();
    view.keys("\r");
    await view.after(/> 返回/u, mark);
    mark = view.mark();
    view.keys("\x1b");
    await view.after(/> 启动 Web/u, mark);
    view.keys("q");
    expect(await view.exited).toBe(0);
    await expect(stat(view.launchLog)).rejects.toHaveProperty("code", "ENOENT");
  }, { env: { LC_ALL: "zh_CN.UTF-8", LC_MESSAGES: "en_US.UTF-8", OMO_WEB_HOST: "0.0.0.0" } });
});

test.skipIf(!supported)("Password changes and its toggle control real HTTP authorization without echoing the secret", async () => {
  const password = "terminal fixture secret 42";
  const replacement = "rotated-fixture";
  await terminalFixture(84, 24, false, async view => {
    await view.after(/> Start web/u);
    let mark = view.mark();
    view.keys("\x1b[B\x1b[B\r");
    await view.after(/> Listen address/u, mark);
    await view.capture("84-settings");
    mark = view.mark();
    view.keys("\x1b[B\x1b[B\r");
    await view.after(/New password/u, mark);
    view.keys(password);
    await view.after(/\*{20}/u, mark);
    await view.capture("84-password");
    mark = view.mark();
    view.keys("\r");
    await view.after(/Password: On/u, mark);
    async function startHttp() {
      const returning = view.mark();
      view.keys("\x1b");
      await view.after(/> Start web/u, returning);
      const starting = view.mark();
      view.keys("\r");
      const [, url] = await view.after(/(http:\/\/127\.0\.0\.1:\d+\/)/u, starting);
      if (!url) throw new Error("Missing HTTP listener.");
      return (secret?: string, path = "/api/bootstrap") => fetch(new URL(path, url), {
        signal: AbortSignal.timeout(2500),
        headers: secret === undefined ? {} : { Authorization: `Basic ${Buffer.from(`omo:${secret}`).toString("base64")}` },
      });
    }
    async function stopHttp() {
      const stopping = view.mark();
      view.keys("\x1b[B\r");
      await view.after(/> Start web/u, stopping);
      view.keys("\x1b[B\x1b[B\r");
      await view.after(/> Listen address/u, stopping);
    }
    const first = await startHttp();
    expect((await first()).status).toBe(401);
    expect((await first(password)).status).toBe(200);
    const signIn = await first(undefined, "/");
    expect(signIn.status).toBe(200);
    expect(signIn.headers.has("WWW-Authenticate")).toBe(false);
    expect(await signIn.text()).toContain('type="password"');
    await stopHttp();

    mark = view.mark();
    view.keys("\x1b[B\x1b[B\r");
    await view.after(/New password/u, mark);
    mark = view.mark();
    view.keys(`${replacement}\r`);
    await view.after(/Password: On/u, mark);
    await view.after(/at least 20/u, mark);
    await view.capture("84-short-password-saved");
    const rotated = await startHttp();
    expect((await rotated(password)).status).toBe(401);
    expect((await rotated(replacement)).status).toBe(200);
    await stopHttp();

    mark = view.mark();
    view.keys("\x1b[B\r");
    await view.after(/Password: Off/u, mark);
    expect((await (await startHttp())()).status).toBe(200);
    await stopHttp();
    mark = view.mark();
    view.keys("\x1b[B\r");
    await view.after(/Password: On/u, mark);
    const enabled = await startHttp();
    expect((await enabled()).status).toBe(401);
    expect((await enabled(replacement)).status).toBe(200);
    view.keys("q");
    mark = view.mark();
    await view.restart();
    await view.after(/> Start web/u, mark);
    mark = view.mark();
    view.keys("\r");
    const [, restarted] = await view.after(/(http:\/\/127\.0\.0\.1:\d+\/)/u, mark);
    if (!restarted) throw new Error("Missing listener after restarting the launcher.");
    const restartedApi = new URL("/api/bootstrap", restarted);
    expect((await fetch(restartedApi, { signal: AbortSignal.timeout(2000) })).status).toBe(401);
    expect((await fetch(restartedApi, { signal: AbortSignal.timeout(2000),
      headers: { Authorization: `Basic ${Buffer.from(`omo:${replacement}`).toString("base64")}` } })).status).toBe(200);
    expect(view.raw()).not.toContain(password);
    expect(view.raw()).not.toContain(replacement);
    view.keys("q");
    expect(await view.exited).toBe(0);
  }, { real: true });
}, 27_000);

test.skipIf(!supported)("The launcher saves a proxy origin and the real listener accepts it after restart", async () => {
  const external = new URL("https://workbench.example.test");
  await terminalFixture(90, 24, false, async view => {
    await view.after(/> Start web/u);
    let mark = view.mark();
    view.keys("\x1b[B\x1b[B\r");
    await view.after(/> Listen address/u, mark);
    mark = view.mark();
    view.keys("\x1b[B\x1b[B\r");
    await view.after(/New password/u, mark);
    const password = "separate fixture credential";
    view.keys(`${password}\r`);
    await view.after(/Password: On/u, mark);
    mark = view.mark();
    view.keys("\x1b[B\x1b[B\x1b[B\r");
    await view.after(/External HTTPS origin/u, mark);
    await view.capture("90-proxy-origin");
    mark = view.mark();
    view.keys(`${external.origin}\r`);
    await view.after(/Proxy origin: https:\/\/workbench\.example\.test/u, mark);
    view.keys("q");
    mark = view.mark();
    await view.restart();
    await view.after(/> Start web/u, mark);
    view.keys("\r");
    await view.after(/Browser URL[\r\n]+ +https:\/\/workbench\.example\.test[\r\n]+ +Local upstream/u, mark);
    const [, url] = await view.after(/(http:\/\/127\.0\.0\.1:\d+\/)/u, mark);
    if (!url) throw new Error("Missing local upstream URL.");
    const request = await fetch(url, {
      headers: { Host: external.host, Origin: external.origin, Authorization: `Basic ${Buffer.from(`omo:${password}`).toString("base64")}` },
      signal: AbortSignal.timeout(2000),
    });
    expect(request.status).toBe(200);
    await request.body?.cancel();
    view.keys("q");
    expect(await view.exited).toBe(0);
  }, { real: true });
}, 15_000);

test.skipIf(!supported)("The launcher wraps the exact proxy URL without substituting the listener port", async () => {
  const origin = "https://internal-workbench-long-entry-for-terminal-checks.research-projects.example.test:8447";
  await terminalFixture(44, 14, false, async view => {
    await view.after(/> Start web/u);
    const mark = view.mark();
    view.keys("\r");
    const [, address] = await view.after(/Browser URL([\s\S]+?)Local upstream/u, mark);
    expect(address?.replace(/\s+/gu, "")).toBe(origin);
    const [, upstream] = await view.after(/Local upstream[\r\n]+ +(http:\/\/127\.0\.0\.1:\d+\/)/u, mark);
    expect(upstream).toBeDefined();
    expect(new URL(upstream!).origin).not.toBe(origin);
    await view.capture("44-proxy-ready");
    view.keys("q");
    expect(await view.exited).toBe(0);
  }, { env: { OMO_WEB_PROXY_ORIGIN: origin, OMO_WEB_ALLOW_UNAUTHENTICATED: "1" } });
}, 12_000);

test.skipIf(!supported || process.env.OMO_WEB_TEST_TLS !== "1")(
  "TUI switches between trusted HTTPS and remote HTTP, warning when HTTPS is off", async () => {
    const lan = Object.values(networkInterfaces()).flatMap(entries => entries ?? [])
      .find(address => address.family === "IPv4" && !address.internal);
    const address = lan?.address ?? "127.0.0.1";
    const reservation = Bun.serve({ hostname: address, port: 0, fetch: () => new Response() });
    const port = reservation.port;
    await reservation.stop(true);
    if (!port) throw new Error("Missing test listener port.");
    const origin = `https://${address}:${port}`;
    await terminalFixture(90, 25, false, async view => {
      await view.after(/> Start web/u);
      let mark = view.mark();
      view.keys("\x1b[B\x1b[B\r");
      await view.after(/> Listen address/u, mark);
      mark = view.mark();
      view.keys("\r");
      await view.after(/All IPv4 interfaces/u, mark);
      await view.capture("90-listen");
      if (lan) {
        const index = Object.values(networkInterfaces()).flatMap(entries => entries ?? [])
          .filter(entry => entry.family === "IPv4" && !entry.internal)
          .findIndex(entry => entry.address === address);
        mark = view.mark();
        view.keys(`${"\x1b[B".repeat(index + 2)}\r`);
        await view.after(new RegExp(`> Listen address: ${address.replaceAll(".", "\\.")}`, "u"), mark);
      } else view.keys("\r");
      mark = view.mark();
      view.keys("\x1b[B\x1b[B\x1b[B\x1b[B\r");
      await view.after(/Certificate host/u, mark);
      await view.capture("90-certificate");
      mark = view.mark();
      view.keys(`\x15${address}\r`);
      await view.after(/HTTPS: On/u, mark);
      const certDir = join(view.workspace, "data", "launcher");
      const pem = await Array.fromAsync(new Bun.Glob("tls-*/cert.pem").scan({ cwd: certDir }));
      expect(pem).toHaveLength(1);
      const [certificate] = pem;
      if (!certificate) throw new Error("Missing generated certificate.");
      const ca = await readFile(join(certDir, certificate));
      const get = (hostname: string) => new Promise<number | undefined>((resolve, reject) => {
        const req = httpsRequest(origin, { hostname, ca, headers: { Host: new URL(origin).host },
          checkServerIdentity: (_name, cert) => checkServerIdentity(address, cert),
          agent: false, signal: AbortSignal.timeout(1800) }, response => {
          response.resume();
          response.once("end", () => resolve(response.statusCode));
        });
        req.once("error", reject);
        req.end();
      });
      mark = view.mark();
      view.keys("\x1b");
      await view.after(/> Start web/u, mark);
      mark = view.mark();
      view.keys("\r");
      if (lan) {
        await view.after(/> Back/u, mark);
        mark = view.mark();
        view.keys("\x1b[B\r");
      }
      await view.after(new RegExp(origin.replaceAll(".", "\\."), "u"), mark);
      expect(await get(address)).toBe(200);
      if (lan) await expect(get("127.0.0.1")).rejects.toHaveProperty("code", "ECONNREFUSED");

      mark = view.mark();
      view.keys("\x1b[B\r");
      await view.after(/> Start web/u, mark);
      mark = view.mark();
      view.keys("\x1b[B\x1b[B\r\r");
      await view.after(/All IPv4 interfaces/u, mark);
      mark = view.mark();
      view.keys("\x1b[B\r");
      await view.after(/> Listen address: 0\.0\.0\.0/u, mark);
      mark = view.mark();
      view.keys("\x1b");
      await view.after(/> Start web/u, mark);
      mark = view.mark();
      view.keys("\r");
      await view.after(/> Back/u, mark);
      await view.capture("90-confirm");
      await expect(get(address)).rejects.toHaveProperty("code", "ECONNREFUSED");
      mark = view.mark();
      view.keys("\x1b[B\r");
      await view.after(new RegExp(origin.replaceAll(".", "\\."), "u"), mark);
      if (lan) expect(await get(address)).toBe(200);
      // Connect via loopback while preserving the certificate name and exact HTTP authority.
      expect(await get("127.0.0.1")).toBe(200);
      mark = view.mark();
      view.keys("\x1b[B\r");
      await view.after(/> Start web/u, mark);
      mark = view.mark();
      view.keys("\x1b[B\x1b[B\r\x1b[B\x1b[B\x1b[B\r");
      await view.after(/HTTPS: Off/u, mark);
      mark = view.mark();
      view.keys("\x1b");
      await view.after(/> Start web/u, mark);
      mark = view.mark();
      view.keys("\r");
      await view.after(/> Back/u, mark);
      mark = view.mark();
      view.keys("\x1b[B\r");
      await view.after(/HTTPS is off\. Remote connections use plain HTTP/u, mark);
      expect((await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) })).status).toBe(200);
      await expect(get("127.0.0.1")).rejects.toThrow();
      mark = view.mark();
      view.keys("\x1b[B\r");
      await view.after(/> Start web/u, mark);
      mark = view.mark();
      view.keys("\x1b[B\x1b[B\r");
      await view.after(/> Listen address/u, mark);
      mark = view.mark();
      view.keys("\x1b[B\x1b[B\x1b[B\r");
      await view.after(/HTTPS: On/u, mark);
      mark = view.mark();
      view.keys("\x1b");
      await view.after(/> Start web/u, mark);
      mark = view.mark();
      view.keys("\r");
      await view.after(/> Back/u, mark);
      mark = view.mark();
      view.keys("\x1b[B\r");
      await view.after(new RegExp(origin.replaceAll(".", "\\."), "u"), mark);
      expect(await get("127.0.0.1")).toBe(200);
      view.keys("q");
      expect(await view.exited).toBe(0);
    }, { real: true, env: { OMO_WEB_PORT: String(port), OMO_WEB_DATA: "data" } });
  }, 28_000);

test.skipIf(!supported)("Confirming starts exactly one unprotected child and asks again after Stop", async () => {
  await terminalFixture(84, 24, false, async view => {
    await view.after(/> Start web/i);
    let mark = view.mark();
    view.keys("\r");
    await view.after(/> Back/i, mark);
    mark = view.mark();
    view.keys("\x1b[B\r");
    const [, url] = await view.after(/(http:\/\/127\.0\.0\.1:\d+\/)/i, mark);
    if (!url) throw new Error("No Web listener URL after confirmation.");
    expect(await (await fetch(url, { signal: AbortSignal.timeout(1500) })).json())
      .toEqual({ cwd: view.workspace, host: "0.0.0.0", allow: "1" });
    const ready = stripVTControlCharacters(view.raw().slice(mark));
    expect(ready).toMatch(/Listening/);
    expect(ready).toMatch(/No password protection/);
    mark = view.mark();
    view.keys("\x1b[B\r");
    await view.after(/Stopped.*> Start web/is, mark);
    mark = view.mark();
    view.keys("\r");
    await view.after(/> Back/i, mark);
    view.keys("q");
    expect(await view.exited).toBe(0);
    expect(await readFile(view.launchLog, "utf8")).toBe("launch\n");
  }, { env: { OMO_WEB_HOST: "0.0.0.0", OMO_WEB_ALLOW_UNAUTHENTICATED: "0" } });
});

for (const remote of [
  { label: "an explicit opt-in", allow: "1", passwordFile: undefined, warn: true },
  { label: "a configured password, even with the opt-in", allow: "1", passwordFile: "private-password", warn: false },
  { label: "a configured password without the opt-in", allow: undefined, passwordFile: "private-password", warn: false },
]) {
  test.skipIf(!supported)(`Remote start with ${remote.label} skips confirmation`, async () => {
    await terminalFixture(84, 24, false, async view => {
      await view.after(/> Start web/i);
      const mark = view.mark();
      expect(view.raw().includes("No password protection")).toBe(remote.warn);
      view.keys("\r");
      const [, url] = await view.after(/(http:\/\/127\.0\.0\.1:\d+\/)/i, mark);
      if (!url) throw new Error("No Web listener URL for configured remote start.");
      expect(await (await fetch(url, { signal: AbortSignal.timeout(1500) })).json())
        .toEqual({ cwd: view.workspace, host: "0.0.0.0", allow: remote.allow, passwordFile: remote.passwordFile });
      expect(view.raw().slice(mark).includes("No password protection")).toBe(remote.warn);
      if (remote.warn) {
        const compact = view.mark();
        view.resize(44, 5);
        await view.after(/Listening[\s\S]*No password protection[\s\S]*> Open browser/u, compact);
      }
      view.keys("q");
      expect(await view.exited).toBe(0);
    }, { env: {
      OMO_WEB_HOST: "0.0.0.0",
      ...(remote.allow === undefined ? {} : { OMO_WEB_ALLOW_UNAUTHENTICATED: remote.allow }),
      ...(remote.passwordFile === undefined ? {} : { OMO_WEB_PASSWORD_FILE: remote.passwordFile }),
    } });
  });
}

test.skipIf(!supported)("The PTY displays only the first bounded, sanitized configuration receipt from stderr", async () => {
  await terminalFixture(84, 24, false, async view => {
    await view.after(/> Start web/i);
    const mark = view.mark();
    view.keys("\r");
    await view.after(/TLS setting is invalid/u, mark);
    const raw = view.raw().slice(mark);
    expect(raw).not.toMatch(/RAW_STDERR|FALSE_PREFIX|OVERSIZED|SECOND_RECEIPT|WRONG_STREAM|\x1b\[31m|\u202e/u);
    view.keys("q");
    expect(await view.exited).toBe(0);
  }, { failure: `
    console.log("OmO Web config: WRONG_STREAM");
    console.error("RAW_STDERR\\n OmO Web config: FALSE_PREFIX");
    console.error("OmO Web config: OVERSIZED" + "x".repeat(8192));
    process.stderr.write("OmO Web con");
    console.error("fig: TLS \\u001b[31msetting\\u001b[0m is invalid\\u202e");
    console.error("OmO Web config: SECOND_RECEIPT");
    process.exit(1);
  ` });
});

test.skipIf(!node)("CLI help respects locale precedence without translating commands", async () => {
  if (!node) throw new Error("Node is required to run the launcher.");
  for (const [settings, usage] of [
    [{ LC_MESSAGES: "zh_CN.UTF-8", LANG: "en_US.UTF-8" }, "用法"],
    [{ LC_ALL: "fr_FR.UTF-8", LC_MESSAGES: "zh_CN.UTF-8" }, "Usage"],
  ] as const) {
    const child = Bun.spawn([node, cli, "--help"], {
      env: settings, stdin: "ignore", stdout: "pipe", stderr: "pipe",
    });
    const stdout = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    expect(stdout).toMatch(new RegExp(`^${usage}[:：] omo-web`, "u"));
    expect(stdout).toContain("omo-web password-file <path>");
    expect(stdout).toContain("OMO_WEB_ALLOW_UNAUTHENTICATED=1");
    expect(await new Response(child.stderr).text()).toBe("");
  }
});

test.skipIf(!node)("password-file creates private random files exclusively without printing their contents", async () => {
  if (!node) throw new Error("Node is required to run the launcher.");
  const root = await mkdtemp(join(tmpdir(), "omo-web-password-test-"));
  const create = async (path: string) => {
    const child = Bun.spawn([node, cli, "password-file", path], {
      env: { ...process.env, LC_ALL: "en_US.UTF-8" }, cwd: root, stdin: "ignore", stdout: "pipe", stderr: "pipe",
      timeout: 12_000,
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    return { stdout, stderr, code };
  };
  try {
    const first = await create("first password");
    expect(first.code).toBe(0);
    const one = await readFile(join(root, "first password"), "utf8");
    expect(one).toMatch(/^[!-~]{20,128}\n?$/u);
    if (process.platform === "win32") {
      expect((await readWindowsPasswordFile(join(root, "first password"))).toString("utf8")).toBe(one);
    } else {
      expect((await stat(join(root, "first password"))).mode & 0o777).toBe(0o600);
    }
    const second = await create("second");
    expect(second.code).toBe(0);
    const two = await readFile(join(root, "second"), "utf8");
    expect(two).not.toBe(one);
    const existing = await create("first password");
    expect(existing.code).not.toBe(0);
    expect(await readFile(join(root, "first password"), "utf8")).toBe(one);
    const attempts = [first, second, existing];
    if (process.platform !== "win32") {
      await symlink("not-created", join(root, "symlink"));
      const linked = await create("symlink");
      expect(linked.code).not.toBe(0);
      await expect(stat(join(root, "not-created"))).rejects.toHaveProperty("code", "ENOENT");
      attempts.push(linked);
    }
    for (const result of attempts) {
      expect(result.stdout + result.stderr).not.toContain(one.trim());
      expect(result.stdout + result.stderr).not.toContain(two.trim());
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

test.if(Boolean(node && installedCli))("Installed launcher rotates a short password and starts the protected proxy listener", async () => {
  if (!node || !installedCli) throw new Error("Install the npm candidate first.");
  const root = await mkdtemp(join(tmpdir(), "omo-web-installed-"));
  const data = join(root, "私有 data");
  const path = join(data, "launcher", "password.txt");
  const origin = new URL("https://package.example.test");
  const launcherCommand = process.env.OMO_WEB_NPM_LAUNCHER;
  const env = {
    ...process.env, LC_ALL: "en_US.UTF-8", OMO_WEB_PORT: "0", OMO_WEB_HOST: "127.0.0.1", OMO_WEB_WORKSPACES: root,
    OMO_WEB_DATA: data, OMO_WEB_PASSWORD_FILE: path, OMO_WEB_PROXY_ORIGIN: origin.origin,
    OMO_WEB_CLI_AGENT_DIR: join(root, "native profile"), OMO_OFFLINE: "1",
  };
  const module = new URL("launcher-settings.js", pathToFileURL(installedCli)).href;
  const passwords = ["long fixture credential", "new-7"] as const;
  try {
    const setup = Bun.spawn([node, "--input-type=module", "-e", `
      import { loadLauncherSettings } from ${JSON.stringify(module)};
      for (const value of ${JSON.stringify(passwords)}) {
        const settings = await loadLauncherSettings(process.env);
        await settings.changePassword(value);
      }
    `], { cwd: root, env, stdin: "ignore", stdout: "ignore", stderr: "pipe", timeout: 15_000 });
    const [prepared, setupError] = await Promise.all([setup.exited, new Response(setup.stderr).text()]);
    expect(prepared, setupError).toBe(0);
    if (process.platform === "win32") expect(String(await readWindowsPasswordFile(path))).toBe(`${passwords[1]}\n`);
    // Exercise the same npm-generated executable users invoke, including the
    // Windows .cmd shim, which CreateProcess cannot execute directly.
    const installedCommand = !launcherCommand ? [node, installedCli, "serve"]
      : process.platform !== "win32" ? [launcherCommand, "serve"]
      : [join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
        "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand",
        Buffer.from("& $env:OMO_WEB_NPM_LAUNCHER serve; exit $LASTEXITCODE", "utf16le").toString("base64")];
    const child = Bun.spawn(installedCommand, {
      cwd: root, env, stdin: "ignore", stdout: "pipe", stderr: "pipe",
    });
    const stderr = new Response(child.stderr).text();
    const reader = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
    const deadline = AbortSignal.timeout(15_000);
    async function listenerUrl() {
      let output = "";
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error(`Installed service did not start: ${await stderr}`);
        output += chunk.value;
        const url = /^OmO Web: (http:\/\/127\.0\.0\.1:\d+\/)\r?$/m.exec(output)?.[1];
        if (url) return url;
      }
    }
    try {
      const url = await Promise.race([listenerUrl(), new Promise<never>((_, reject) =>
        deadline.addEventListener("abort", () => reject(deadline.reason), { once: true }))]);
      for (const [index, password] of passwords.entries()) {
        const response = await fetch(url, { headers: { Host: origin.host, Origin: origin.origin,
          Authorization: `Basic ${Buffer.from(`omo:${password}`).toString("base64")}` }, signal: AbortSignal.timeout(3000) });
        expect(response.status).toBe(index === 0 ? 401 : 200);
        await response.body?.cancel();
      }
    } finally {
      if (child.exitCode === null) {
        if (process.platform === "win32") {
          const taskkill = join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
          const cleanup = Bun.spawn([taskkill, "/PID", String(child.pid), "/T", "/F"], {
            env: process.env, stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: 5000,
          });
          if (await cleanup.exited !== 0 && child.exitCode === null) child.kill();
        } else child.kill("SIGTERM");
      }
      await child.exited;
      await reader.cancel();
    }
    const warning = await stderr;
    expect(warning).toContain("OmO Web warning:");
    for (const password of passwords) expect(warning).not.toContain(password);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}, 30_000);
