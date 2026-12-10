import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { record } from "../src/protocol.ts";

const mode = process.argv[2];
const log = process.argv[3];
let route = "rpc-private-route";
let durable = "native-private-durable";
let monitorsSent = false;
let monitorsReplaced = false;
const time = "2026-11-25T12:34:56.000Z";
const secret = "PRIVATE-DO-NOT-RETURN";
let state: Record<string, unknown> = {};
let reads = 0;
let lists = 0;
let openings = 0;
let outputReads = 0;
let taskLists = 0;
const paging = mode?.startsWith("tree-");
let leafId: string | null = mode === "tree-null-leaf" ? null :
  mode === "tree-todo-snapshots" ? "entry-200" : "entry-42";
const pagingEntries = Array.from({ length: mode === "tree-budget" || mode === "tree-todo-snapshots" ? 201 : 45 }, (_, i) => ({
  id: `entry-${i}`, parentId: i === 0 ? null : `entry-${i - 1}`, type: "message",
  message: { role: "assistant", content: [{ type: "text", text: secret }] },
}));
const activeTodo = { id: "entry-3", parentId: "entry-1", type: "custom", customType: "senpi.todo-state",
  data: { schema: "v2", phases: [{ name: "Checks", tasks: [{ content: "Paged Todo", status: "in_progress" }] }] } };
const siblingMemory = { id: "entry-2", parentId: "entry-1", type: "custom", customType: "omo-kibitzer:nudged",
  data: { version: 1, nudges: [{ hint: secret, path: secret }] } };
const activeMemory = { id: "entry-4", parentId: "entry-3", type: "custom", customType: "omo-kibitzer:gate",
  data: { version: 1, status: "skipped", consecutiveFailures: 1, candidateCount: 2 } };
const labelRecord = { id: "entry-44", parentId: "entry-43", type: "label",
  targetId: "entry-3", label: secret };
const runId = "dag_22222222-2222-4222-8222-222222222222";
const taskId = "st_12345678";
const siblingId = "st_12345679";
const missingId = "st_12345670";
const dagTasks = mode?.startsWith("select-");
const historyRunId = (i: number) => `dag_33333333-3333-4333-8333-${String(i).padStart(12, "0")}`;
const todoDetails = (tasks: readonly { content: string; status: string }[]) =>
  ({ schema: "v2", phases: [{ name: "Checks", tasks }], ask: { text: secret } });

function todoEntries() {
  const tasks = mode === "todo-zero" ? [{ content: "Done", status: "completed" }]
    : [{ content: "Review changes", status: "in_progress" }, { content: secret, status: "pending" }];
  return mode === "empty" ? [] : [{ id: secret, parentId: null, type: "custom", customType: "senpi.todo-state",
    data: { schema: "v2", phases: [{ name: secret, tasks: mode === "todo-budget" ? Array(501).fill(tasks[0]) : tasks }] } }];
}

for await (const line of createInterface({ input: process.stdin })) {
  const cmd = record(JSON.parse(line));
  if (log) appendFileSync(log, `${JSON.stringify(cmd)}\n`);
  const reply = (data: unknown, errorCode?: string, error = secret) => {
    console.log(JSON.stringify({ type: "response", id: cmd.id, command: cmd.type,
      sessionId: cmd.sessionId, success: errorCode === undefined, data,
      ...(errorCode === undefined ? {} : { errorCode, error }) }));
  };
  switch (cmd.type) {
    case "get_protocol_info":
      reply({ mode: "multi", protocolVersion: 1, serverVersion: mode?.startsWith("legacy") ? "2026.10.01" : "2026.11.23" });
      break;
    case "set_client_info":
    case "set_session_name":
    case "set_session_archived":
    case "close_session":
      reply({});
      break;
    case "open_session":
      if ((paging || dagTasks) && ++openings > 1) {
        route = `rpc-private-route-${openings}`;
        durable = `native-private-durable-${openings}`;
      }
      state = { sessionId: mode === "legacy-route" ? route : durable, sessionFile: cmd.sessionPath, cwd: cmd.cwd,
        sessionName: cmd.name, ...(mode === "tree-busy" ? { pendingQuestions: [{ id: "pending" }] } : {}),
        ...(mode?.startsWith("acp-") ? { isStreaming: mode === "acp-busy", pendingMessageCount: 0 } : {}) };
      reply({ sessionId: route, state, permissionPreset: "ask", permissionPresetStatus: "applied" });
      break;
    case "get_state":
      if (cmd.sessionId !== route) { reply({}, "unknown_session"); break; }
      reads++;
      if (mode === "select-monitor" && !monitorsSent) {
        monitorsSent = true;
        console.log(JSON.stringify({ type: "extension_event", name: "terminal_monitor_state",
          sessionId: route,
          data: { activeCount: 2,
            monitors: [{ id: "bash_1", description: "watch checks", paused: false, startedAtMs: 1_710_000_000_000,
              command: "npm run dev", filter: "BUILD", persistent: true, deadlineMs: null, fireCount: 3, lastFiredAtMs: null },
            { id: "mon_2", description: "file watch", paused: true, startedAtMs: 1_710_000_001_000,
              command: null, filter: null, persistent: false, deadlineMs: 1_710_000_002_000, fireCount: 0, lastFiredAtMs: null }] } }));
      } else if (mode === "select-monitor-empty" && !monitorsSent) {
        monitorsSent = true;
        console.log(JSON.stringify({ type: "extension_event", name: "terminal_monitor_state",
          sessionId: route, data: { activeCount: 0, monitors: [] } }));
      } else if (mode === "select-monitor-leak" && !monitorsSent) {
        monitorsSent = true;
        const secretCommand = `rm -rf ${secret}/workspace`;
        const monitors = Array.from({ length: 300 }, (_, i) => ({
          id: `bash_${i}`, description: `watch ${i}`, paused: false, startedAtMs: 1_710_000_000_000 + i,
          command: secretCommand, filter: secret, persistent: true, deadlineMs: null, fireCount: 0, lastFiredAtMs: null }));
        console.log(JSON.stringify({ type: "extension_event", name: "terminal_monitor_state",
          sessionId: route, data: { activeCount: monitors.length, monitors } }));
      } else if (mode === "select-monitor-replace" && monitorsSent && reads === 3) {
        monitorsReplaced = true;
        console.log(JSON.stringify({ type: "session_replaced", sessionId: route }));
      } else if (mode === "select-monitor-replace" && !monitorsSent) {
        monitorsSent = true;
        console.log(JSON.stringify({ type: "extension_event", name: "terminal_monitor_state",
          sessionId: route,
          data: { activeCount: 1, monitors: [{ id: "bash_1", description: "watch checks", paused: false, startedAtMs: 1_710_000_000_000 }] } }));
      } else if (mode === "select-monitor-foreign" && !monitorsSent) {
        monitorsSent = true;
        console.log(JSON.stringify({ type: "extension_event", name: "terminal_monitor_state",
          sessionId: route,
          data: { activeCount: 1, monitors: [{ id: "bash_1", description: "watch checks", paused: false, startedAtMs: 1_710_000_000_000 }] } }));
      } else if (mode === "select-task-unavailable-monitor" && !monitorsSent) {
        monitorsSent = true;
        console.log(JSON.stringify({ type: "extension_event", name: "terminal_monitor_state",
          sessionId: route,
          data: { activeCount: 1, monitors: [{ id: "bash_1", description: "watch checks", paused: false, startedAtMs: 1_710_000_000_000 }] } }));
      } else if (mode === "select-monitor-ended" && !monitorsSent) {
        monitorsSent = true;
        console.log(JSON.stringify({ type: "extension_event", name: "terminal_monitor_ended",
          sessionId: route,
          data: { id: "bash_1", description: "watch checks", startedAtMs: 1_710_000_000_000,
            endedAtMs: 1_710_000_060_000, reason: "exit", exitCode: 0, fireCount: 3,
            command: secret, filter: secret } }));
      } else if (mode === "select-monitor-ended-disposed" && !monitorsSent) {
        monitorsSent = true;
        console.log(JSON.stringify({ type: "extension_event", name: "terminal_monitor_ended",
          sessionId: route,
          data: { id: "bash_1", description: "watch checks", startedAtMs: 1_710_000_000_000,
            endedAtMs: 1_710_000_060_000, reason: "disposed", exitCode: null, fireCount: 0 } }));
      } else if (mode === "select-shell-native-replay" && !monitorsSent) {
        monitorsSent = true;
        for (const [source, id, description] of [
          ["terminal-background-sessions", "bash_7", "Recovered Shell"],
          ["senpi-codemode", "bash_8", "PRIVATE-WAKE-SOURCE"],
        ]) {
          console.log(JSON.stringify({ type: "extension_event", name: "wake_source_state", sessionId: route,
            data: { source, activeCount: 1, items: [{ id, description, command: secret,
              startedAtMs: 1_710_000_000_000 }] } }));
        }
      } else if (mode === "select-background-age" && !monitorsSent) {
        monitorsSent = true;
        console.log(JSON.stringify({ type: "extension_event", name: "terminal_background_age",
          sessionId: route,
          data: { kind: "running", id: "bash_7", description: "sleep 60", command: secret,
            startedAtMs: 1_710_000_000_000, ageMs: 600_000, ageMinutes: 10, autoReapMinutes: null,
            stop: { tool: "kill_bash", args: { bash_id: "bash_7" } } } }));
      } else if (mode === "select-background-age-invalid" && !monitorsSent) {
        monitorsSent = true;
        console.log(JSON.stringify({ type: "extension_event", name: "terminal_background_age",
          sessionId: route,
          data: { kind: "running", id: "bash_7", description: "sleep 60",
            startedAtMs: 1_710_000_000_000, ageMs: 600_000, ageMinutes: 10, autoReapMinutes: null,
            stop: { tool: "kill_bash", args: { bash_id: "bash_9" } } } }));
      } else if (mode === "select-terminal-replace" && monitorsSent && !monitorsReplaced && taskLists === 2) {
        monitorsReplaced = true;
        console.log(JSON.stringify({ type: "session_replaced", sessionId: route }));
      } else if (mode === "select-terminal-replace" && !monitorsSent) {
        monitorsSent = true;
        console.log(JSON.stringify({ type: "extension_event", name: "terminal_monitor_state",
          sessionId: route,
          data: { activeCount: 1, monitors: [{ id: "bash_1", description: "watch checks", paused: false, startedAtMs: 1_710_000_000_000 }] } }));
        console.log(JSON.stringify({ type: "extension_event", name: "terminal_monitor_ended",
          sessionId: route,
          data: { id: "bash_1", description: "watch checks", startedAtMs: 1_710_000_000_000,
            endedAtMs: 1_710_000_060_000, reason: "exit", exitCode: 0, fireCount: 1 } }));
        console.log(JSON.stringify({ type: "extension_event", name: "terminal_background_age",
          sessionId: route,
          data: { kind: "running", id: "bash_7", description: "sleep 60",
            startedAtMs: 1_710_000_000_000, ageMs: 600_000, ageMinutes: 10, autoReapMinutes: null,
            stop: { tool: "kill_bash", args: { bash_id: "bash_7" } } } }));
      } else if (mode === "select-monitor-invalid" && !monitorsSent) {
        monitorsSent = true;
        console.log(JSON.stringify({ type: "extension_event", name: "terminal_monitor_state",
          sessionId: route,
          data: { activeCount: 2, monitors: [
            { id: "bash_1", description: "watch checks", paused: false, startedAtMs: 1_710_000_000_000 },
            { id: "bad id!", description: "broken", paused: false, startedAtMs: 1_710_000_001_000 }] } }));
      } else if (mode === "select-monitor-duplicate" && !monitorsSent) {
        monitorsSent = true;
        console.log(JSON.stringify({ type: "extension_event", name: "terminal_monitor_state",
          sessionId: route,
          data: { activeCount: 2, monitors: [
            { id: "bash_1", description: "first", paused: false, startedAtMs: 1_710_000_000_000 },
            { id: "bash_1", description: "second", paused: false, startedAtMs: 1_710_000_001_000 }] } }));
      }
      if (mode === "stale-route") { reply({}, "unknown_session"); break; }
      reply((mode === "identity-change" && reads === 2) || mode === "before-change"
        ? { ...state, sessionId: "other-private-durable" }
        : mode === "path-change" && reads === 2 ? { ...state, sessionFile: `/${secret}.jsonl` } : state);
      break;
    case "get_tree": {
      if (cmd.sessionId !== route) { reply({}, "unknown_session"); break; }
      if (mode === "todo-release") console.log(JSON.stringify({ type: "session_released", sessionId: route }));
      const entries = todoEntries();
      reply({ tree: entries.map(entry => ({ entry, children: [] })), leafId: entries.length === 0 ? null :
        mode === "todo-invalid" ? "unknown" : secret });
      break;
    }
    case "get_messages":
      reply({ messages: mode === "tree-transcript" ? Array.from({ length: 49 }, (_, timestamp) =>
        ({ role: "user", content: `active leaf ${leafId}`, timestamp })) : [] });
      break;
    case "get_session_stats":
      reply({ totalMessages: 7, failures: 0 });
      break;
    case "get_pending_inputs":
      reply({ lifetimeId: "lifetime", throughCursor: 0, inputs: [], outcomes: [] });
      break;
    case "list_sessions":
      reply({ sessions: [] });
      break;
    case "get_entries": {
      if (cmd.sessionId !== route) { reply({}, "unknown_session"); break; }
      if (cmd.maxBytes !== 262144 || (cmd.tail !== 40 && cmd.tail !== 1)) { reply({}, "wrong_paging"); break; }
      if (mode === "tree-unsupported") { reply({}, "unknown_command"); break; }
      if (mode === "todo-release") console.log(JSON.stringify({ type: "session_released", sessionId: route }));
      if (mode === "tree-replaced" && cmd.before !== undefined) {
        console.log(JSON.stringify({ type: "session_replaced", sessionId: route }));
      }
      const entries = paging ? pagingEntries.map((entry, i) => {
        if (mode === "tree-todo-snapshots" && i >= 194) {
          const task = { content: "Closed item", status: "completed" };
          const tasks = i === 194 ? Array(501).fill({ content: secret.repeat(27), status: "pending" })
            : i === 196 || i === 198 ? [{ content: secret, status: "pending" }]
            : i === 199 ? [] : i === 200 ? [{ content: "Current item", status: "in_progress" },
              { content: "Done item", status: "completed" }] : [task];
          const data = todoDetails(tasks);
          return i === 197 || i === 198 ? { ...entry, parentId: i === 197 ? "entry-195" : entry.parentId,
            message: { role: "toolResult", toolName: "todo", details: { ...data, op: i === 197 ? "done" : "view" } } }
            : { id: entry.id, parentId: i === 196 ? "entry-194" : entry.parentId,
              type: "custom", customType: "senpi.todo-state", data };
        }
        if (i === 2) return siblingMemory;
        if (i === 3) return activeTodo;
        if (i === 4 && mode === "tree-cycle") return { ...entry, parentId: "entry-6" };
        if (i === 4) return activeMemory;
        if (i === 1 && mode === "tree-cross-duplicate") return { ...entry, id: "entry-10" };
        if (i === 44 && mode === "tree-giant") return { ...entry, note: secret.repeat(30_000) };
        if (i === 44 && mode === "tree-bad-id") return { ...entry, id: "../private" };
        if (i === 44) return labelRecord;
        return entry;
      }) : todoEntries();
      const end = cmd.before === undefined ? entries.length : entries.findIndex(entry => entry.id === cmd.before);
      if (end < 0) { reply({}, "not_found"); break; }
      let start = mode === "tree-giant" && cmd.before === undefined ? end - 1 : Math.max(0, end - cmd.tail);
      if (mode === "tree-todo-snapshots") {
        while (start < end - 1 && Buffer.byteLength(JSON.stringify(entries.slice(start, end))) > 262144) start++;
      }
      const page = entries.slice(start, end);
      if (mode === "tree-repeat" && cmd.before !== undefined) {
        reply({ entries: [entries[end]], leafId, hasMore: true, next_before: cmd.before });
      } else {
        reply({ entries: page, leafId: mode === "tree-leaf-changed" && cmd.before !== undefined ? "newly-appended" :
          paging ? leafId : entries.length === 0 ? null :
          mode === "todo-invalid" ? "unknown" : secret, hasMore: start > 0,
          ...(start > 0 ? { next_before: mode === "tree-bad-next" ? "wrong" : page[0]?.id } : {}) });
      }
      break;
    }
    case "navigate_tree": {
      if (cmd.sessionId !== route) { reply({}, "unknown_session"); break; }
      if (cmd.expectedLeafId !== leafId) { reply({}, "stale_leaf"); break; }
      if (typeof cmd.targetId !== "string" || !pagingEntries.some(entry => entry.id === cmd.targetId)) {
        reply({}, "not_found");
        break;
      }
      leafId = cmd.targetId;
      reply({ cancelled: false, leafId });
      break;
    }
    case "extension_request": {
      const data = record(cmd.data);
      if (cmd.sessionId !== route) { reply({}, "unknown_session"); break; }
      if (cmd.name === "omo.web.extra") {
        reply({ ok: true, result: { mode: "omo", changed: false, sessionFile: `/home/${secret}` } });
        break;
      }
      if (cmd.name === "omo.web.acp") {
        if (mode === "acp-unsupported") { reply({}, "unknown_command"); break; }
        if (data.surface === "dag") { reply({ ok: true, result: { accepted: true } }); break; }
        reply({ ok: true, result: { manifestConfigured: true, agents: [{ role: "external-fixture", enabled: true }],
          manifest: `/home/${secret}`, stderr: secret } });
        break;
      }
      if (mode === "legacy-no-plugin") {
        reply({}, "engine_refused", `Unknown extension RPC request: ${cmd.name}`);
        break;
      }
      if (cmd.name === "omo.task.list" && data.parent_session_id === durable && Object.keys(data).length === 1) {
        taskLists++;
        if (mode === "route-change") console.log(JSON.stringify({ type: "session_released", sessionId: route }));
        const row = { task_id: dagTasks ? taskId : secret, status: mode === "select-output-running" ? "running" : "error",
          created_at: time, updated_at: time,
          error_message: secret, final_response: secret,
          ...(dagTasks ? { name: secret, agent_type: "explore", task_summary: "Review changes",
            description: "\u001b[32mInspect\tchanges\u001b[0m\u202e", model: "fixture/requested",
            effective_model: { provider: "fixture", model_id: "observed", reasoning: "high", error: secret },
            category: `${secret} /home/private`, execution_mode: "in-process" } : {}) };
        const sibling = { ...row, task_id: siblingId, description: "测".repeat(108) + secret,
          model: "fixture/fallback", effective_model: { provider: "fixture", model_id: "/home/private" } };
        const unobserved = { ...row, task_id: "st_12345671", task_summary: "Prepare checks", description: secret,
          description_truncated: true, model: "fixture/assigned", effective_model: undefined,
          resolved_model: { provider: "fixture", model_id: "not-observed" } };
        const tasks = mode === "select-task-duplicate" || (mode === "select-output-duplicate" && taskLists > 1)
          ? [row, { ...sibling, task_id: taskId }]
          : mode === "select-task-truncated" ? [row, ...Array.from({ length: 255 }, (_, i) =>
            ({ ...sibling, task_id: `st_${i.toString(16).padStart(8, "0")}` }))] : [row, sibling, unobserved];
        reply(mode === "select-shell-malformed-tasks" ? { parent_session_id: durable, tasks: null }
          : mode === "configured-unavailable" || mode === "select-task-unavailable" ||
            mode === "select-task-unavailable-monitor" ? { kind: "unavailable", reason: secret }
          : { parent_session_id: mode === "foreign-task" || mode === "select-task-foreign" ||
              mode === "select-monitor-foreign" ||
              (mode === "select-output-other-list" && taskLists > 1) ? secret : durable,
            tasks: mode === "invalid" ? [{ ...row, status: secret }]
              : mode === "oversize" ? Array(257).fill(row) : mode === "empty" ? [] : dagTasks ? tasks : [row],
            ...(mode === "select-task-truncated" ? { truncated_tasks: 4 } : {}) });
      } else if (cmd.name === "omo.task.output" && data.task_id === taskId &&
          (mode === "select-output-running" ? data.mode === "tail" && data.tail_lines === 12 && Object.keys(data).length === 3 :
            data.mode === "full" && Object.keys(data).length === 2)) {
        outputReads++;
        if (mode === "select-output-release") console.log(JSON.stringify({ type: "session_released", sessionId: route }));
        if (mode === "select-output-missing") { reply({ kind: "not_found", reason: secret }); break; }
        if (mode === "select-output-running") {
          reply({ kind: "transcript", mode: "tail", source: "event-log", truncated: true,
            snapshot: { task_id: taskId, parent_session_id: durable, status: "running" },
            transcript: `tool: read\nassistant: Recently checked item ${outputReads}\nProgress: verification underway` });
          break;
        }
        reply({ kind: "transcript", mode: "full", source: "event-log", truncated: true,
          snapshot: {
            task_id: mode === "select-output-other-task" ? siblingId : taskId,
            parent_session_id: mode === "select-output-foreign" ? secret : durable,
            status: "completed", final_response: `Final fixture${mode === "select-output-changing" ? ` ${outputReads}` : ""}`,
            error_message: secret, requested_model: { token: secret }, root_session_id: secret,
            effective_model: { provider: "fixture", model_id: "observed", reasoning_effort: "medium", token: secret },
          },
          transcript: [
            "assistant: First progress\nSecond progress line",
            "tool: read",
            `tool: ${secret}`,
            ...Array.from({ length: 12 }, (_, i) => `assistant: Segment ${i} ${"测".repeat(525)}`),
            "error: internal error",
            `assistant: ${secret}`,
          ].join("\n"),
          reason: secret, other: secret });
      } else if (cmd.name === "omo.dag.list" && data.limit === 256) {
        const active = JSON.stringify(data.statuses) === '["pending","running","paused"]';
        const history = JSON.stringify(data.statuses) === '["completed","failed","cancelled"]';
        if (!active && !history) { reply({}, "wrong_scope"); break; }
        if (mode === "dag-unavailable") { reply({ ok: false, error: { code: "history_unavailable", message: secret } }); break; }
        lists++;
        const selectable = mode?.startsWith("select-");
        const row = {
          runId: selectable ? runId : secret, ...(selectable ? { name: "Verify build" } : {}),
          parentSessionId: mode === "foreign-dag" ? secret : durable,
          status: "running", createdAt: time, updatedAt: time,
          counts: { total: mode === "invalid-dag" ? -1 : 3, ...(selectable ? { running: 1, completed: 2 } : {}) },
          nodes: [{ prompt: secret }], lastSeq: 42,
        };
        const runs = mode === "empty" || (active && mode === "select-saturated") ||
          (mode === "select-delisted" && lists > 1) ? [] :
          history && (mode === "select-split" || mode === "select-saturated") ?
            Array.from({ length: mode === "select-split" ? 255 : 256 }, (_, i) =>
            ({ ...row, status: "completed", runId: historyRunId(i) })) :
          !history || mode === "select-wrong-scope" ? [row] : [];
        reply({ ok: true, value: { limit: 256, runs } });
      } else if (cmd.name === "omo.dag.snapshot" && (data.runId === runId || data.runId === historyRunId(0)) &&
          Object.keys(data).length === 1) {
        if (mode === "select-release") console.log(JSON.stringify({ type: "session_released", sessionId: route }));
        const a = "private-build-id", b = "private-test-id", c = "private-report-id";
        const nodes = [
          { id: a, state: "completed", attempt: 1, dependsOn: [], label: "Inspect\u202e build", taskId,
            startedAt: time, completedAt: time, lastActivityAt: secret,
            route: { kind: "agent", agent: "explore", model: "fixture/node-override" } },
          { id: b, state: "completed", attempt: 2, dependsOn: [], label: `<b>${secret}</b>`, taskId: siblingId,
            route: { kind: "agent", agent: `explore ${secret}`, model: `fixture/${"x".repeat(128)}` } },
          { id: c, state: "running", attempt: 1, dependsOn: [b], label: "/home/private",
            taskId: missingId, route: { kind: "category", category: "quick" } },
        ].map(node => ({ ...node, prompt: secret, output: secret, error: secret }));
        reply({ ok: true, value: { schemaVersion: 1, runId: data.runId, name: "Verify build",
          createdAt: time, startedAt: time, completedAt: secret,
          parentSessionId: mode === "select-foreign" ? secret : durable,
          status: data.runId === runId && mode !== "select-crossed" ? "running" : "completed", counts: { total: 3 },
          nodes: mode === "select-overbudget" ? Array(65).fill(nodes[0]) : nodes,
          edges: [{ from: mode === "select-malformed" ? c : a, to: c }],
          waves: [{ index: 0, nodeIds: [a, b] }, { index: 1, nodeIds: [c] }],
          diagnostics: mode === "select-bytes" ? "x".repeat(1024 * 1024) : secret,
        } });
      } else if (cmd.name === "omo.task.send" && Object.keys(data).length === 2 &&
          typeof data.to === "string" && typeof data.message === "string" && data.message.length > 0 &&
          data.message.length <= 32_000) {
        // Mirror the installed handler: the task must exist under this parent.
        if (![taskId, siblingId, "st_12345671"].includes(data.to)) {
          reply({ kind: "not_found", reason: secret });
          break;
        }
        if (mode === "select-send-denied") { reply({ kind: "not_continuable", reason: secret, task_id: data.to }); break; }
        if (mode === "select-send-uncertain") { reply({ kind: "delivery_uncertain", reason: secret, task_id: data.to }); break; }
        if (mode === "select-send-unexpected") { reply({ kind: "mystery_kind", reason: secret, task_id: data.to }); break; }
        if (mode === "select-send-cross") { reply({ kind: "cancelled", reason: secret, task_id: data.to }); break; }
        reply({ kind: "queued", task_id: data.to, queue_position: 1, reason: secret, detail: secret,
          task: { id: data.to, prompt: secret } });
      } else if (cmd.name === "omo.task.cancel" &&
          (Object.keys(data).length === 1 || (Object.keys(data).length === 2 && typeof data.reason === "string" &&
            data.reason.length <= 2_000)) && typeof data.task_id === "string") {
        if (![taskId, siblingId, "st_12345671"].includes(data.task_id)) {
          reply({ kind: "not_found", reason: secret });
          break;
        }
        if (mode === "select-cancel-cross") { reply({ kind: "queued", reason: secret, task_id: data.task_id }); break; }
        reply({ kind: "cancelled", task_id: data.task_id, previous_status: "running", status: "cancelled",
          undelivered_messages: 0, reason: secret });
      } else if (cmd.name === "omo.memory.status" && Object.keys(data).length === 0) {
        if (mode === "memory-unavailable") { reply({ kind: "unavailable", reason: secret }); break; }
        reply({ schemaVersion: mode === "future-memory" ? 2 : 1, identity: secret, repo: { path: secret },
          journal: { sessionId: mode === "foreign-memory" ? secret : durable, totalSteps: 8,
            reflectedSteps: mode === "invalid-memory" ? secret : 5 },
          reflection: { lastOutcome: secret, backlogSteps: 3 }, sync: { url: secret }, nextCursor: secret });
      } else if (cmd.name === "omo.terminal.background.get" && Object.keys(data).length === 0) {
        if (mode === "select-shell-empty") { reply({ status: "ok", activeCount: 0, items: [] }); break; }
        if (mode === "select-shell-invalid") { reply({ status: "ok", activeCount: 2,
          items: [{ id: "bash_9", description: "a", startedAtMs: 1 },
            { id: "bash_9", description: "b", startedAtMs: 2, command: secret }] }); break; }
        if (mode === "select-shell-capped") { reply({ status: "ok", activeCount: 300,
          items: Array.from({ length: 300 }, (_, i) => ({ id: `bash_${i}`,
            description: `job ${i}`, startedAtMs: 1_710_000_000_000 + i, command: secret })) }); break; }
        if (mode === "select-shell-roster" || mode === "select-shell-malformed-tasks" || mode === "select-background-age" ||
            (mode === "select-terminal-replace" && openings <= 1)) {
          reply({ status: "ok", activeCount: 2,
            items: [{ id: "bash_7", description: "sleep 60", startedAtMs: 1_710_000_000_000, command: secret },
              { id: "bash_9", description: "probe sleep", startedAtMs: 1_710_000_001_000, command: secret }] });
          break;
        }
        reply({ status: "no_snapshot" });
      } else {
        reply({}, "fixture_unexpected_rpc");
      }
      break;
    }
    default:
      reply({}, "fixture_unexpected_rpc");
  }
}
