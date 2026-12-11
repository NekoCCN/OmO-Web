import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { connect } from "node:net";
import { access, lstat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createWindowsPasswordFile, readWindowsPasswordFile } from "./windows-password.js";

const command = String.raw`
$ErrorActionPreference = 'Stop'
$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())) | ConvertFrom-Json
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$marker = 'OmO Web user service: ' + $sid
$task = Get-ScheduledTask | Where-Object { $_.TaskPath -eq '\' -and $_.TaskName -eq $p.name } | Select-Object -First 1
if ($null -ne $task -and $task.Description -cne $marker) { throw 'The task is not managed by OmO Web; it was left untouched.' }
if ($null -eq $task -and $p.action -ne 'inspect' -and $p.action -ne 'register') { throw 'Service is not registered.' }
switch ($p.action) {
  'inspect' {
    if ($null -ne $task) {
      $info = Get-ScheduledTaskInfo -InputObject $task
      $scheduler = New-Object -ComObject 'Schedule.Service'
      $scheduler.Connect()
      $registered = $scheduler.GetFolder('\').GetTask($p.name)
      [pscustomobject]@{ state = $task.State.ToString(); active = ($registered.GetInstances(0).Count -gt 0); lastResult = $info.LastTaskResult } | ConvertTo-Json -Compress
    }
  }
  'register' {
    if ($null -ne $task) { throw 'Service is already registered; use service restart, or unregister first to change the registration.' }
    $launch = New-ScheduledTaskAction -Execute $p.executable -Argument $p.arguments -WorkingDirectory $p.cwd
    $principal = New-ScheduledTaskPrincipal -UserId $sid -LogonType Interactive -RunLevel Limited
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $sid
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval ([TimeSpan]::FromMinutes(1)) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $p.name -TaskPath '\' -Action $launch -Principal $principal -Trigger $trigger -Settings $settings -Description $marker | Out-Null
  }
  'start' {
    if ($task.State -eq 'Disabled') { Enable-ScheduledTask -InputObject $task | Out-Null }
    Start-ScheduledTask -InputObject $task
  }
  'disable' { if ($task.State -ne 'Disabled') { Disable-ScheduledTask -InputObject $task | Out-Null } }
  'unregister' { Unregister-ScheduledTask -InputObject $task -Confirm:$false }
  default { throw 'Unsupported task operation.' }
}
`;

export const servicePipe = (name, secret) => `\\\\.\\pipe\\${name}-${createHash("sha256").update(secret).digest("hex").slice(0, 32)}`;

export function windowsArguments(argv) {
  return argv.map(value => `"${value.replace(/(\\*)"/gu, '$1$1\\"').replace(/\\+$/u, "$&$&")}"`).join(" ");
}

function invoke(data, timeout = 20_000) {
  const executable = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const encoded = Buffer.from(command, "utf16le").toString("base64");
  return new Promise((resolve, reject) => {
    const child = execFile(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
      timeout, maxBuffer: 65536, windowsHide: true,
    }, (error, stdout, stderr) => error
      ? reject(new Error(`Task Scheduler: ${stderr.trim() || error.code}`)) : resolve(stdout.trim()));
    child.stdin?.on("error", () => {});
    child.stdin?.end(Buffer.from(JSON.stringify(data), "utf8").toString("base64"));
  });
}

function requestStop(name, secret) {
  return new Promise(resolve => {
    const pipe = connect(servicePipe(name, secret));
    let answer = "";
    const finish = received => { pipe.destroy(); resolve(received); };
    pipe.setTimeout(750, () => finish(false));
    pipe.once("error", () => finish(false));
    pipe.once("connect", () => pipe.write(secret));
    pipe.on("data", bytes => {
      answer += bytes.toString();
      if (answer.length >= 3) finish(answer === "ok\n");
    });
    pipe.once("close", () => finish(false));
  });
}

const busy = task => task?.active || task?.state === "Running" || task?.state === "Queued";

export async function windowsService(action, target) {
  const { name, control } = target;
  const inspect = async timeout => {
    const text = await invoke({ action: "inspect", name }, timeout);
    return text ? JSON.parse(text) : undefined;
  };
  const existing = await inspect();
  if (action === "register") {
    if (existing) throw new Error("Service is already registered; use service restart, or unregister first to change the registration.");
    const executable = join(process.env.SystemRoot || "C:\\Windows", "System32", "wscript.exe");
    const launcher = fileURLToPath(new URL("./service-windows.wsf", import.meta.url));
    await Promise.all([access(executable), access(launcher)]);
    try {
      await lstat(control);
      throw new Error("A service control file already exists. It was left untouched.");
    } catch (error) { if (error.code !== "ENOENT") throw error; }
    await createWindowsPasswordFile(control, randomBytes(32).toString("base64url"));
    try {
      await invoke({ action, name, executable, cwd: target.cwd,
        arguments: `//B //NoLogo ${windowsArguments([launcher, target.node, target.cli, ...target.args])}` });
    } catch (error) {
      // A timeout can happen after the scheduler stored the definition.
      if (!await inspect()) await unlink(control);
      throw error;
    }
    await invoke({ action: "start", name });
    console.log(`Registered ${name}. Use omo-web service status to check it.`);
    return;
  }
  if (!existing) throw new Error("Service is not registered. Run omo-web service register.");
  if (action === "status") {
    console.log(`${name} · ${existing.state} · Last result: ${existing.lastResult}`);
    return;
  }
  if (action === "stop" || action === "restart" || action === "unregister") {
    // Disable triggers/retries before stopping so a queued restart cannot race the update.
    await invoke({ action: "disable", name });
    const disabled = await inspect();
    if (busy(disabled)) {
      const secret = await readWindowsPasswordFile(control);
      const deadline = Date.now() + 18_000;
      let sent = false;
      for (let task = disabled; busy(task);) {
        if (Date.now() >= deadline) throw new Error("The service did not confirm shutdown. No restart or removal was attempted.");
        if (!sent) sent = await requestStop(name, secret);
        await new Promise(resolve => setTimeout(resolve, sent ? 250 : 500));
        task = await inspect(Math.max(1, deadline - Date.now()));
      }
    }
  }
  if (action === "start" || action === "restart") await invoke({ action: "start", name });
  if (action === "unregister") {
    await invoke({ action, name });
    await unlink(control);
  }
  console.log(`${action}: ${name}`);
}
