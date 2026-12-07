import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const [mode = "", stateDir = ""] = process.argv.slice(2);
const reply = (id: string, data: unknown = {}) => `${JSON.stringify({ type: "response", id, success: true, data })}\n`;

function spawnRetainingDescendant(detached: boolean): number {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], {
    stdio: ["ignore", 1, 2],
    detached,
    windowsHide: true,
  });
  if (detached) child.unref();
  const descendantPid = child.pid ?? -1;
  writeFileSync(join(stateDir, "pids.json"), JSON.stringify({ launcherPid: process.pid, descendantPid }));
  return descendantPid;
}

if (mode === "launcher-exit-same-group") {
  spawnRetainingDescendant(false);
  process.exit(0);
}

if (mode === "launcher-exit-detached") {
  spawnRetainingDescendant(true);
  process.exit(0);
}

if (mode === "fail-once-then-ok") {
  const marker = join(stateDir, "attempt");
  const attempt = existsSync(marker) ? Number(readFileSync(marker, "utf8")) + 1 : 1;
  writeFileSync(marker, String(attempt));
  if (attempt === 1) {
    spawnRetainingDescendant(true);
    process.exit(1);
  }
}

if (mode === "restart-counter") {
  appendFileSync(join(stateDir, "boots.log"), `${process.pid}\n`);
}

if (mode === "hang-boot-ignore-eof") {
  spawnRetainingDescendant(false);
  // Keep process alive and ignore stdin EOF and RPC requests.
  setInterval(() => {}, 10_000);
  await new Promise(() => {});
}

for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line) as { id: string; type: string; message?: string };
  switch (request.type) {
    case "get_protocol_info":
      process.stdout.write(reply(request.id, {
        mode: "multi",
        protocolVersion: 1,
        serverVersion: "stdio-lifecycle-fixture",
        capabilities: ["multi_session"],
      }));
      break;
    case "set_client_info":
      process.stdout.write(reply(request.id, {}));
      break;
    case "spawn_descendant":
      spawnRetainingDescendant(false);
      process.stdout.write(reply(request.id, { ok: true }));
      break;
    case "prompt":
      appendFileSync(join(stateDir, "writes.log"), `${request.id}:${request.message ?? ""}\n`);
      if (mode === "online-then-exit-mid-write") {
        spawnRetainingDescendant(true);
        process.exit(1);
      }
      process.stdout.write(reply(request.id, { ok: true }));
      break;
    default:
      process.stdout.write(reply(request.id, { echoed: request.type }));
  }
}

if (mode === "online-with-descendant-eof-exit") process.exit(0);
