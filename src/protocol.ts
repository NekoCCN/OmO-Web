import { z } from "zod";
import { COMPOSER_FILE_LIMIT } from "./composer-attachments.ts";
import { genuiToolName, hasGenuiFallback, isGenuiCallId, parseGenuiSurface } from "./web/genui-schema.ts";

export const sessionKey = z.uuid().brand<"WebSessionId">();
export type SessionKey = z.infer<typeof sessionKey>;
export const object = z.record(z.string(), z.unknown());
export type WireObject = z.infer<typeof object>;

export function record(value: unknown): WireObject {
  const parsed = object.safeParse(value);
  return parsed.success ? parsed.data : {};
}

export function array(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

export function pick(value: unknown, keys: readonly string[]): WireObject {
  const source = record(value);
  return Object.fromEntries(keys.flatMap(key => Object.hasOwn(source, key) ? [[key, source[key]]] : []));
}

export class WebError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = "WebError";
  }
}

const noControlChars = (value: string): boolean => {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) return false;
  }
  return true;
};

export const openInput = z.strictObject({ cwd: z.string().min(1).max(4096), name: z.string().trim().min(1).max(120).optional() });
export const emptyBody = z.strictObject({});
export const entryId = z.string().min(1).max(200).regex(/^[A-Za-z0-9_-]+$/u);
export const attachmentId = z.uuid().regex(/^[a-f0-9-]+$/u);
export const actions = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("resume") }),
  z.strictObject({ action: z.literal("close") }),
  z.strictObject({
    action: z.literal("prompt"), message: z.string().max(200_000),
    mode: z.enum(["prompt", "steer", "follow_up"]).default("prompt"),
    clientMessageId: z.uuid().optional(), expectedTurnId: z.string().min(1).max(100).optional(),
    files: z.array(attachmentId).max(COMPOSER_FILE_LIMIT).optional(),
    images: z.array(z.strictObject({
      type: z.literal("image"),
      data: z.string().min(4).max(2_800_000).refine(value => value.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(value)),
      mimeType: z.enum(["image/png", "image/jpeg", "image/gif", "image/webp"]),
    })).max(4).optional(),
  }),
  z.strictObject({
    action: z.literal("command"),
    invocation: z.string().min(2).max(80).refine(value => /^[/$][A-Za-z0-9_\-:]+$/.test(value)),
    arguments: z.string().max(2000).refine(value => noControlChars(value)).optional(),
    input: object.optional(),
    clientMessageId: z.uuid().optional(),
  }).refine(value => value.input === undefined || value.arguments === undefined),
  z.strictObject({ action: z.literal("abort") }),
  z.strictObject({ action: z.literal("rename"), name: z.string().trim().min(1).max(120) }),
  z.strictObject({ action: z.literal("archive"), enabled: z.boolean() }),
  z.strictObject({ action: z.literal("settle"), enabled: z.boolean() }),
  z.strictObject({ action: z.literal("model"), provider: z.string().min(1).max(120), modelId: z.string().min(1).max(250) }),
  z.strictObject({ action: z.literal("thinking"), level: z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]) }),
  z.strictObject({ action: z.literal("fast"), enabled: z.boolean() }),
  z.strictObject({ action: z.literal("autoCompaction"), enabled: z.boolean() }),
  z.strictObject({ action: z.literal("compact"), instructions: z.string().max(6000).optional() }),
  z.strictObject({ action: z.literal("clearQueue") }),
  z.strictObject({ action: z.literal("navigate"), targetId: entryId.nullable(), expectedLeafId: entryId.nullable().optional() }),
  z.strictObject({
    action: z.literal("answer"), requestId: z.string().min(1).max(200), value: z.string().max(30_000).optional(),
    confirmed: z.boolean().optional(), cancelled: z.literal(true).optional(),
    answers: z.record(z.string().max(200), z.strictObject({ selected: z.array(z.string().max(2000)).max(40), text: z.string().max(12_000).optional() })).optional(),
    comment: z.string().max(12_000).optional(),
  }).refine(value => [value.value, value.confirmed, value.cancelled, value.answers].filter(x => x !== undefined).length === 1
    && (value.comment === undefined || value.answers !== undefined)),
]);
export type Action = z.infer<typeof actions>;

export function model(value: unknown): WireObject | null {
  return value == null ? null : pick(value, ["id", "provider", "name", "contextWindow", "maxTokens", "reasoning", "input", "supportedThinkingLevels"]);
}

// Admit only the Native edit/write text receipt, not extension details or both encodings.
export function nativeFileDetails(result: WireObject): WireObject | undefined {
  if (result.role !== "toolResult" || result.isError !== false || result.partial === true || result.truncated === true ||
      (typeof result.errorMessage === "string" && result.errorMessage) ||
      typeof result.toolCallId !== "string" || !result.toolCallId || result.toolCallId.length > 256) return;
  const details = result.details;
  if (typeof details !== "object" || details === null || Array.isArray(details)) return;
  const { diff, patch, operation, omitted } = details as WireObject;
  const edit = result.toolName === "edit";
  if (!edit && !(result.toolName === "write" && (operation === "add" || operation === "update"))) return;
  const key = typeof patch === "string" && patch ? "patch" : "diff";
  const text = key === "patch" ? patch : edit ? diff : undefined;
  const limit = 24 * 1024;
  const evidence = omitted === true || (typeof text === "string" &&
      (text.length > limit || Buffer.byteLength(JSON.stringify(text)) > limit))
    ? { omitted: true } : typeof text === "string" && text ? { [key]: text } : undefined;
  if (evidence) return edit ? evidence : { ...evidence, operation };
}

export function genuiResult(result: WireObject) {
  if (result.role !== "toolResult" || result.toolName !== genuiToolName || !isGenuiCallId(result.toolCallId) ||
      result.isError !== false || result.partial === true || result.truncated === true || result.errorMessage ||
      !hasGenuiFallback(result.content)) return;
  return parseGenuiSurface(record(result.details).genui);
}

export function message(value: unknown, includeFinalDetails = true): WireObject {
  const m = pick(value, ["role", "content", "timestamp", "toolName", "toolCallId", "isError", "stopReason", "errorMessage", "usage", "provider", "model", "customType"]);
  if (m.role === "toolResult") {
    const raw = record(value);
    for (const key of ["partial", "truncated"]) if (raw[key] === true) m[key] = true;
    if (includeFinalDetails) {
      const details = nativeFileDetails(raw);
      if (details) m.fileChange = pick(details, ["patch", "diff", "omitted"]);
      const genui = genuiResult(raw);
      if (genui) m.genui = genui;
    }
  }
  if (Array.isArray(m.content)) m.content = m.content.flatMap((part: unknown) => {
    const block = record(part);
    if (block.type === "image" && !["image/png", "image/jpeg", "image/gif", "image/webp"].includes(String(block.mimeType))) return [];
    return [pick(block, ["type", "text", "thinking", "id", "name", "arguments", "mimeType", "data", "mediaId"])];
  });
  return m.role === "bashExecution" ? { ...m, ...pick(value, ["command", "output", "exitCode", "cancelled", "truncated"]) } : m;
}

export function transcriptMessage(value: unknown, includeFinalDetails = true): WireObject | undefined {
  const raw = record(value);
  if (raw.role === "custom" ? raw.display !== true : !["user", "assistant", "toolResult", "bashExecution"].includes(String(raw.role))) {
    return;
  }
  return message(raw, includeFinalDetails);
}

const safeLabel = z.string().trim().min(1).max(120).refine(noControlChars);
const questionOption = z.object({
  label: z.string().min(1).max(2000),
  description: z.string().max(12000).optional(),
});
const questionRow = z.object({
  id: z.string().min(1).max(200),
  header: z.string().max(2000).optional(),
  question: z.string().max(12000).optional(),
  multiSelect: z.boolean().optional(),
  options: z.array(questionOption).max(40).optional(),
});

export function dialog(value: unknown): WireObject | undefined {
  const d = record(value);
  if (!["select", "confirm", "input", "editor", "question"].includes(String(d.method)) ||
    d.secret === true || d.private === true || d.privateInput) return;
  const projected = d.method === "question"
    ? pick(d, ["id", "type", "method", "requestId", "toolCallId", "deadlineAtMs", "askedAtMs", "remainingMs", "timeout"])
    : pick(d, ["id", "type", "method", "title", "message", "options", "placeholder", "prefill", "defaultValue",
      "requestId", "toolCallId", "parentToolCallId", "deadlineAtMs", "askedAtMs", "remainingMs", "timeout"]);
  if (d.method === "question") {
    for (const key of ["id", "type", "method", "requestId", "toolCallId"]) {
      if (typeof projected[key] !== "string") delete projected[key];
    }
    projected.questions = array(d.questions).flatMap(raw => {
      const row = record(raw);
      if (row.secret === true || row.private === true || row.privateInput) return [];
      const options = array(row.options).filter(rawOption => {
        const option = record(rawOption);
        return option.secret !== true && option.private !== true && !option.privateInput;
      });
      const parsed = questionRow.safeParse({ ...row, ...(row.options === undefined ? {} : { options }) });
      return parsed.success ? [parsed.data] : [];
    });
    if (typeof d.waitForAnswer === "boolean") projected.waitForAnswer = d.waitForAnswer;
    const raisedBy = safeLabel.safeParse(d.raisedBy);
    if (raisedBy.success) projected.raisedBy = raisedBy.data;
    for (const key of ["deadlineAtMs", "askedAtMs", "remainingMs", "timeout"]) {
      if (typeof projected[key] !== "number" || !Number.isFinite(projected[key])) delete projected[key];
    }
  }
  return projected;
}

export function state(value: unknown): WireObject {
  const s = pick(value, ["thinkingLevel", "fastMode", "isStreaming", "isCompacting", "currentTurnId", "pendingMessageCount",
    "autoCompactionEnabled", "contextUsage", "usageTotals", "pendingModelSwitch"]);
  const raw = record(value);
  const thinkingLevelSource = safeLabel.safeParse(raw.thinkingLevelSource);
  if (thinkingLevelSource.success) s.thinkingLevelSource = thinkingLevelSource.data;
  return { ...s, model: model(raw.model), pendingDialogs: array(raw.pendingDialogs).flatMap(d => dialog(d) ?? []),
    pendingQuestions: array(raw.pendingQuestions).flatMap(q => dialog(q) ?? []) };
}

// Monitor roster snapshot. Native emits `terminal_monitor_state`; some
// transports only expose it through the session-local observer. Absence
// must stay distinguishable from confirmed empty. Raw command
// and filter source in the Native payload are never forwarded.
export const MONITOR_SNAPSHOT_LIMIT = 256;
const monitorId = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/u);
const monitorDescription = z.string().max(640).transform(value =>
  value.replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, " ").replace(/\s+/gu, " ").trim().slice(0, 320));
const monitorEntry = z.object({
  id: monitorId,
  description: monitorDescription.refine(value => value.length > 0),
  paused: z.boolean(),
  startedAtMs: z.number().int().nonnegative(),
});
export type MonitorSnapshot = { readonly activeCount: number;
  readonly monitors: readonly (z.infer<typeof monitorEntry>)[]; readonly truncated: boolean };
export function monitorState(value: unknown, bounded = false): MonitorSnapshot | undefined {
  const raw = record(value);
  const activeCount = raw.activeCount;
  if (typeof activeCount !== "number" || !Number.isInteger(activeCount) || activeCount < 0) return;
  if (!Array.isArray(raw.monitors) || (raw.monitors.length !== activeCount &&
      !(bounded && raw.truncated === true && activeCount > MONITOR_SNAPSHOT_LIMIT && raw.monitors.length === MONITOR_SNAPSHOT_LIMIT))) return;
  const seen = new Set<string>();
  const rows: (z.infer<typeof monitorEntry>)[] = [];
  for (const entry of raw.monitors) {
    const parsed = monitorEntry.safeParse(record(entry));
    // Atomic: any invalid or duplicate row invalidates the whole snapshot.
    // A broken roster must never masquerade as a partial or empty ok roster.
    if (!parsed.success) return;
    if (seen.has(parsed.data.id)) return;
    seen.add(parsed.data.id);
    // Bound output allocation: only the first LIMIT rows cross the wire.
    if (rows.length < MONITOR_SNAPSHOT_LIMIT) rows.push(parsed.data);
  }
  return { activeCount, monitors: rows, truncated: activeCount > MONITOR_SNAPSHOT_LIMIT };
}

// Monitor ended log. Native emits `terminal_monitor_ended` once per ended
// monitor (contract §5.2(b)/§8.1.2): the payload is undocumented, so only
// the code `.d.ts` shape crosses, validated atomically. `disposed` rows
// are shutdown/reload bookkeeping, never a user-visible end, and are
// dropped here rather than cached. Raw command/filter never cross.
const monitorEndReason = z.enum(["exit", "timeout", "killed", "disposed"]);
const monitorEndedEntry = z.object({
  id: monitorId,
  description: monitorDescription.refine(value => value.length > 0),
  startedAtMs: z.number().int().nonnegative(),
  endedAtMs: z.number().int().nonnegative(),
  reason: monitorEndReason,
  exitCode: z.number().int().nullable(),
  fireCount: z.number().int().nonnegative(),
});
export type MonitorEnded = z.infer<typeof monitorEndedEntry>;
export function monitorEnded(value: unknown): MonitorEnded | undefined {
  const parsed = monitorEndedEntry.safeParse(record(value));
  if (!parsed.success || parsed.data.reason === "disposed") return;
  return parsed.data;
}

// Background Shell age reminders. Native emits `terminal_background_age`
// for long-running background sessions (contract §5.2(c)). It rides along
// with the observer-provided Shell roster: the roster is the session's
// background sessions, the age log is their long-running observations.
// The raw `command` text and the `stop` hint object are reduced to the
// validated `bash_id` string, never forwarded. There is no control RPC;
// this stays read-only.
const backgroundAgeKind = z.enum(["running", "reaped", "reap_failed"]);
const backgroundAgeEntry = z.object({
  kind: backgroundAgeKind,
  id: z.string().min(1).max(128).regex(/^bash_\d+$/u),
  description: monitorDescription.optional(),
  startedAtMs: z.number().int().nonnegative(),
  ageMinutes: z.number().int().nonnegative(),
  autoReapMinutes: z.number().int().nonnegative().nullable(),
  reason: z.string().max(640).optional(),
  stop: z.object({ tool: z.literal("kill_bash"),
    args: z.object({ bash_id: z.string().regex(/^bash_\d+$/u) }) }),
});
export type BackgroundAge = { readonly kind: "running" | "reaped" | "reap_failed"; readonly id: string;
  readonly description?: string; readonly startedAtMs: number; readonly ageMinutes: number;
  readonly autoReapMinutes: number | null; readonly reason?: string; readonly stopBashId: string };
export function backgroundAge(value: unknown): BackgroundAge | undefined {
  const parsed = backgroundAgeEntry.safeParse(record(value));
  if (!parsed.success || parsed.data.stop.args.bash_id !== parsed.data.id) return;
  const { kind, id, description, startedAtMs, ageMinutes, autoReapMinutes, reason } = parsed.data;
  return { kind, id, ...(description === undefined ? {} : { description }), startedAtMs, ageMinutes,
    autoReapMinutes, ...(reason === undefined ? {} : { reason }), stopBashId: parsed.data.stop.args.bash_id };
}

// Background Shell roster. The terminal builtin emits `wake_source_state`
// (source "terminal-background-sessions", items [{id,description,startedAtMs}])
// in-process and can replay it directly on RPC subscription. The bundled
// observer forwards in-process changes and serves a fixed snapshot read.
// Validated atomically like the monitor roster: any invalid or duplicate
// row invalidates the whole roster, which must never masquerade as partial
// or empty. Only id/description/startedAtMs cross; there is no command
// text in the source payload and none is ever forwarded.
export const SHELL_SNAPSHOT_LIMIT = 256;
const shellId = z.string().min(1).max(128).regex(/^bash_\d+$/u);
const shellEntry = z.object({
  id: shellId,
  description: monitorDescription.optional(),
  startedAtMs: z.number().int().nonnegative(),
});
export type ShellSession = { readonly id: string; readonly description?: string;
  readonly startedAtMs: number };
export type ShellSnapshot = { readonly activeCount: number;
  readonly sessions: readonly ShellSession[]; readonly truncated: boolean };
export function shellSnapshot(value: unknown): ShellSnapshot | undefined {
  const raw = record(value);
  const activeCount = raw.activeCount;
  const items = raw.items ?? raw.sessions;
  if (typeof activeCount !== "number" || !Number.isInteger(activeCount) || activeCount < 0) return;
  if (!Array.isArray(items) || items.length !== activeCount) return;
  const seen = new Set<string>();
  const rows: ShellSession[] = [];
  for (const entry of items) {
    const parsed = shellEntry.safeParse(record(entry));
    if (!parsed.success) return;
    if (seen.has(parsed.data.id)) return;
    seen.add(parsed.data.id);
    if (rows.length < SHELL_SNAPSHOT_LIMIT) rows.push({
      id: parsed.data.id,
      ...(parsed.data.description === undefined ? {} : { description: parsed.data.description }),
      startedAtMs: parsed.data.startedAtMs,
    });
  }
  return { activeCount, sessions: rows, truncated: activeCount > SHELL_SNAPSHOT_LIMIT };
}

// Recent Shell/Monitor events are logs, not snapshots. Cap the per-session
// cache so a chatty Native can never grow it without bound; oldest drop.
export const TERMINAL_LOG_LIMIT = 64;

export function machineNotice(value: WireObject): value is WireObject & { message: string } {
  return value.type === "extension_ui_request" && value.method === "notify" &&
    typeof value.message === "string" && value.message.startsWith("OMO_EXT_");
}

export function browserEvent(value: WireObject): WireObject | undefined {
  switch (value.type) {
    case "message_start":
    case "message_update":
    case "message_end": {
      const visible = transcriptMessage(value.message, value.type === "message_end");
      // The execution events already carry progress. Don't let a non-final
      // tool message supersede an admitted execution-end receipt by call ID.
      if (value.type !== "message_end" && visible?.role === "toolResult" && visible.toolName === genuiToolName) return;
      return visible && { type: value.type, message: visible };
    }
    case "tool_execution_start":
    case "tool_execution_update":
    case "tool_execution_end": {
      const result = record(value.result ?? value.partialResult);
      const projected = result.content === undefined ? undefined : message(result, false);
      if (projected && value.type === "tool_execution_end" && value.result != null && value.toolName === genuiToolName &&
          value.isError === false && value.partial !== true && value.truncated !== true && !value.errorMessage &&
          (result.role === undefined || result.role === "toolResult") &&
          (result.toolName === undefined || result.toolName === value.toolName) &&
          (result.toolCallId === undefined || result.toolCallId === value.toolCallId) &&
          (result.isError === undefined || result.isError === false)) {
        // The live RPC attributes bare tool output on the event envelope.
        const genui = genuiResult({ ...result, role: "toolResult", toolName: value.toolName, toolCallId: value.toolCallId, isError: false });
        if (genui) projected.genui = genui;
      }
      return { ...pick(value, ["type", "toolName", "toolCallId", "args", "isError"]),
        ...(projected === undefined ? {} : { result: projected }) };
    }
    case "extension_ui_request": {
      if (value.method === "notify") {
        if (machineNotice(value)) return;
        if (value.secret === true || value.private === true || value.privateInput ||
          typeof value.message !== "string" || !value.message.trim()) return;
        const notifyType = value.notifyType === "warning" || value.notifyType === "error" ? value.notifyType : "info";
        const reload = /^(Hot-reloading|Hot-reloaded):/u.exec(value.message);
        return { type: value.type, method: "notify", message: reload?.[1] ?? value.message.slice(0, 2000), notifyType };
      }
      return dialog(value);
    }
    case "question_updated": {
      if (value.secret === true || value.private === true || value.privateInput) return;
      const full = dialog(value);
      if (full) return full;
      const update = pick(value, ["type", "id", "requestId", "deadlineAtMs", "remainingMs"]);
      for (const key of ["id", "requestId"]) if (typeof update[key] !== "string") delete update[key];
      for (const key of ["deadlineAtMs", "remainingMs"]) {
        if (typeof update[key] !== "number" || !Number.isFinite(update[key])) delete update[key];
      }
      return update;
    }
    case "question_resolved":
    case "extension_ui_resolved":
      return pick(value, ["type", "id", "requestId", "toolCallId", "outcome", "deadlineAtMs", "remainingMs"]);
    case "extension_event": {
      // Allowlist: the terminal monitor roster, its ended log, the
      // observer-forwarded Shell roster, and Shell age reminders
      // (contract §8.4). Other wake_source_state sources and
      // job_widget_state carry custody/display data and never cross.
      if (value.name === "terminal_monitor_state") {
        const snapshot = monitorState(value.data);
        return snapshot && { type: value.type, name: value.name, data: snapshot };
      }
      if (value.name === "terminal_monitor_ended") {
        const ended = monitorEnded(value.data);
        return ended && { type: value.type, name: value.name, data: ended };
      }
      if (value.name === "terminal_background_age") {
        const age = backgroundAge(value.data);
        return age && { type: value.type, name: value.name, data: age };
      }
      if (value.name === "omo.terminal.background" ||
          (value.name === "wake_source_state" && record(value.data).source === "terminal-background-sessions")) {
        const roster = shellSnapshot(value.data);
        return roster && { type: value.type, name: "omo.terminal.background", data: roster };
      }
      return;
    }
    case "model_changed":
      return { ...pick(value, ["type", "thinkingLevel", "source"]), model: model(value.model) };
    case "service_tier_changed":
      return pick(value, ["type", "tier", "fastMode"]);
    case "queue_update":
      return pick(value, ["type", "steering", "followUp"]);
    case "agent_start":
    case "agent_end":
    case "agent_settled":
    case "agent_idle":
    case "turn_start":
    case "turn_end":
    case "compaction_start":
    case "compaction_end":
    case "auto_retry_start":
    case "auto_retry_end":
    case "commands_changed":
    case "loaded_surfaces_changed":
    case "pending_input_update":
    case "session_closed":
    case "session_parked":
    case "session_released":
    case "session_replaced":
    case "extension_error":
    case "retry_fallback_exhausted":
    case "transcript_write_failed":
      return pick(value, ["type", "turnId", "reason", "willRetry", "attempt", "success", "aborted",
        "errorMessage", "error", "lastError"]);
    default:
      return;
  }
}
