import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, mkdir, open, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const owned = "# Managed by omo-web service\n";
const execute = promisify(execFile);

function systemdQuote(value) {
  if (/[\x00-\x1f\x7f]/u.test(value)) throw new Error("The service path contains a control character.");
  return `"${value.replace(/[\\"]/gu, "\\$&").replaceAll("%", "%%")}"`;
}

export function linuxUnit({ node, cli, args, cwd }) {
  return `${owned}[Unit]
Description=OmO Web (user service)
StartLimitIntervalSec=60
StartLimitBurst=5

[Service]
Type=exec
WorkingDirectory=${workingDirectory(cwd)}
ExecStart=:${[node, cli, ...args].map(arg => systemdQuote(arg)).join(" ")}
Restart=on-failure
RestartSec=5s
TimeoutStopSec=15s
KillMode=mixed

[Install]
WantedBy=default.target
`;
}

function workingDirectory(value) {
  if (/[\x00-\x1f\x7f]|\s$/u.test(value)) throw new Error("The working directory ends in whitespace or contains a control character.");
  return value.replaceAll("%", "%%");
}

async function localUnit(path) {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
  try {
    const stat = await handle.stat();
    const marker = Buffer.alloc(owned.length);
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1 || (stat.mode & 0o022) !== 0 ||
        (await handle.read(marker)).bytesRead !== marker.length || marker.toString() !== owned) {
      throw new Error("A unit at this path is not managed by OmO Web; it was left untouched.");
    }
    return true;
  } finally { await handle.close(); }
}

export async function linuxService(action, target) {
  const unit = `${target.name}.service`;
  const dir = resolve(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "systemd", "user");
  const file = join(dir, unit);
  const systemctl = async (...args) => {
    try { return (await execute("systemctl", ["--user", ...args], { timeout: 45_000, maxBuffer: 64 * 1024 })).stdout; }
    catch (error) { throw new Error(`systemctl --user ${args[0]}: ${error.stderr?.trim() || error.code || "failed"}`); }
  };
  const properties = async () => Object.fromEntries((await systemctl("show", "--property=LoadState,FragmentPath,ActiveState,SubState,MainPID,Result,NRestarts", "--", unit))
    .trim().split("\n").map(line => line.split(/=(.*)/u, 2)));
  const registered = await localUnit(file);
  const existing = await properties();
  if (action === "register") {
    if (registered || existing.LoadState !== "not-found") throw new Error("The service name is already registered; use service restart, or unregister first to change the registration.");
    const content = linuxUnit(target);
    await mkdir(dir, { recursive: true });
    const directory = await lstat(dir);
    if (!directory.isDirectory() || directory.uid !== process.getuid() || (directory.mode & 0o022) !== 0) throw new Error("The systemd user unit directory is not owned by the current user.");
    const handle = await open(file, "wx", 0o600);
    try {
      await handle.writeFile(content);
      await handle.close();
      await systemctl("daemon-reload");
      if ((await properties()).FragmentPath !== file) throw new Error("The user manager did not load the new unit from the expected XDG_CONFIG_HOME. No service was started.");
    } catch (error) {
      await handle.close();
      await unlink(file);
      throw error;
    }
    await systemctl("enable", "--now", "--", unit);
    console.log(`Registered ${unit}. Use omo-web service status to check it.`);
    return;
  }
  if (!registered) throw new Error("Service is not registered. Run omo-web service register.");
  if (existing.FragmentPath !== file && existing.LoadState !== "not-found") throw new Error("The loaded unit does not match this registration; it was left untouched.");
  if (action === "status") {
    console.log([unit, `${existing.ActiveState ?? "unknown"}/${existing.SubState ?? "unknown"}`,
      `PID: ${existing.MainPID || "0"}`, `Restarts: ${existing.NRestarts || "0"}`, `Result: ${existing.Result || "unknown"}`].join(" · "));
    return;
  }
  if (action === "unregister") {
    if (existing.LoadState !== "not-found") await systemctl("disable", "--now", "--", unit);
    await unlink(file);
    await systemctl("daemon-reload");
  } else {
    if (existing.LoadState === "not-found") throw new Error("The user manager has not loaded this registration. Check the systemd user configuration directory.");
    if ((action === "start" || action === "restart") && existing.ActiveState === "failed") await systemctl("reset-failed", "--", unit);
    await systemctl(action, "--", unit);
  }
  console.log(`${action}: ${unit}`);
}
