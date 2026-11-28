import { appendFile, readFile, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { join } from "node:path";

type Request = { id: string; type: string; sessionId?: string; sessionPath?: string; cwd?: string; name?: string; message?: string };
const root = process.argv[2];
const live = new Map<string, { path: string; cwd: string; durable: string; name: string; running: boolean; queued: number }>();
const emit = (value: object) => console.log(JSON.stringify(value));
const gate = async (name: string) => {
  for (let i = 0; i < 1000; i++) {
    if (await Bun.file(join(root, name)).exists()) return;
    await Bun.sleep(5);
  }
  throw Error(`Missing test gate: ${name}`);
};

async function handle(request: Request) {
  const { id, type, sessionId = "" } = request;
  const ok = (data = {}) => emit({ type: "response", id, command: type, success: true, data });
  const refuse = (errorCode: string) => emit({ type: "response", id, command: type, success: false, errorCode });
  if (type === "get_protocol_info") return ok({ mode: "multi", protocolVersion: 1 });
  if (type === "set_client_info") return ok();
  if (type === "open_session") {
    const { sessionPath: path, cwd } = request;
    if (!path || !cwd) return refuse("missing_source");
    const route = crypto.randomUUID();
    await appendFile(join(root, "rpc"), `${type} ${route}\n`);
    if (await Bun.file(path).exists()) {
      if (await Bun.file(join(root, "hold-reopen")).exists()) await gate("finish-reopen");
    } else {
      await writeFile(path, `${JSON.stringify({ durable: crypto.randomUUID(), text: "Original journal" })}\n`);
    }
    const { durable } = JSON.parse(await readFile(path, "utf8"));
    live.set(route, { path, cwd, durable, name: "", running: false, queued: 0 });
    return ok({ sessionId: route, permissionPreset: "ask", permissionPresetStatus: "applied",
      state: { cwd, sessionFile: path, sessionId: durable, isStreaming: false, pendingMessageCount: 0 } });
  }
  const row = live.get(sessionId);
  await appendFile(join(root, "rpc"), `${type} ${sessionId}\n`);
  if (!row) return refuse("unknown_session");
  switch (type) {
    case "set_session_name": row.name = request.name ?? ""; return ok();
    case "get_state": return ok({ cwd: row.cwd, sessionId: row.durable, sessionFile: row.path,
      isStreaming: row.running && row.name !== "compacting", isCompacting: row.running && row.name === "compacting",
      runPaused: false, isBashRunning: false, pendingMessageCount: row.queued });
    case "get_messages": {
      if (await Bun.file(join(root, "hold-messages")).exists()) await gate("finish-messages");
      const { text } = JSON.parse(await readFile(row.path, "utf8"));
      return ok({ messages: [{ role: "user", content: row.name.startsWith("cursor-") ? text.repeat(16_000) : text }] });
    }
    case "get_commands":
      if (row.name === "held-command") await gate("finish-command");
      return ok({ commands: [{ name: "fixture", source: "prompt" }] });
    case "prompt":
      if (row.name === "held-prompt") await gate("finish-prompt");
      row.running = true;
      if (row.name !== "compacting") emit({ type: "agent_start", sessionId });
      return ok({ disposition: "started" });
    case "follow_up": row.queued++; return ok({ disposition: "queued" });
    case "clear_queue":
      if (row.name === "queue-refused") return refuse("queue_refused");
      row.queued = 0;
      return ok();
    case "abort":
      if (row.name === "abort-refused") return refuse("abort_refused");
      if (row.name !== "still-running") {
        row.running = false;
        emit({ type: "agent_settled", sessionId });
      }
      return ok();
    case "close_session":
      if (row.running) return refuse("active_turn");
      if (row.queued) return refuse("queue_not_empty");
      if (row.name === "close-refused") return refuse("close_refused");
      if (row.name === "broken-transport") process.exit(0);
      if (row.name === "replaced-before-ack") {
        emit({ type: "session_replaced", sessionId });
        return ok();
      }
      live.delete(sessionId);
      if (row.name === "held-command") {
        emit({ type: "session_closed", sessionId });
        await gate("finish-close");
      }
      return ok();
    default: return refuse("unknown_command");
  }
}

const pending = new Set<Promise<void>>();
for await (const line of createInterface({ input: process.stdin })) {
  const task = handle(JSON.parse(line)).catch(error => {
    console.error(error);
    process.exitCode = 1;
  }).finally(() => pending.delete(task));
  pending.add(task);
}
await Promise.all(pending);
