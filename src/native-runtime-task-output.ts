import { stripVTControlCharacters } from "node:util";
import { createHash } from "node:crypto";
import { z } from "zod";
import { effectiveModel, identity, taskStatus } from "./native-runtime-projection.ts";
import { closesFence, fenceStart, splitTaskMarkdown } from "./native-task-markdown.ts";
import type { WireObject } from "./protocol.ts";

export const TASK_OUTPUT_PAGE_BYTES = 8192;
export const taskOutputCursor = z.string().regex(/^(?:0|[1-9]\d{0,3})\.[a-f0-9]{64}$/u);
const nativeText = z.string().max(32_000);
const snapshot = z.object({
  task_id: identity, parent_session_id: identity, status: taskStatus,
  effective_model: effectiveModel,
  final_response: nativeText.optional(),
  final_response_truncated: z.boolean().optional(),
});
const reply = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("transcript"), mode: z.enum(["full", "tail"]),
    source: z.enum(["event-log", "session-jsonl", "none"]), transcript: nativeText, truncated: z.boolean(), snapshot }),
  // The Native full reader returns a status snapshot, not a transcript, for a lost task.
  z.object({ kind: z.literal("status"), snapshot: snapshot.extend({ status: z.literal("lost") }) }),
]);

type Row =
  | { readonly kind: "assistant" | "final"; readonly text: string }
  | { readonly kind: "tool"; readonly text: string; readonly failed?: true };
const tools = new Set(["read", "write", "edit", "bash", "grep", "find", "glob", "ls", "apply_patch", "todo", "web_search",
  "webfetch", "task", "task_output", "ask_user", "request_user_input", "ctx_execute", "ctx_search", "eval"]);

// Inline redaction replaces only the unsafe fragment so legitimate Markdown
// (headings, links, fences, angle brackets) stays visible. Hard boundaries
// below stop parsing instead: nothing past them is trusted or resumed.
const hidden = "[已隐藏]";
const privateKey = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu;
const bearerToken = /\b(Bearer)[ \t]+[\w.-]+/giu;
const apiToken = /\b(?:sk-(?:proj-)?[\w-]{12,}|gh[pousr]_[\w-]{12,}|github_pat_[\w-]{12,}|AKIA[0-9A-Z]{16})\b/gu;
const credential = /\b(authorization|bearer|api[_ -]?key|password|(?:access[_ -]?)?token|secret)([ \t]*[:=][ \t]*)(?:Bearer[ \t]+[\w.-]+|"[^"\r\n]*(?:"|(?=\r?\n|$))|'[^'\r\n]*(?:'|(?=\r?\n|$))|`[^`\r\n]*(?:`|(?=\r?\n|$))|[^\s"'`]+)/giu;
const quotedPath = /(["'`])((?:~?\/|[A-Za-z]:[\\/]|\\\\|local:\/\/)[^\r\n]*?)\1/gu;
const homePath = /(?<=[\s"'`(=]|^)~\/[^\s"'`)\]}<>|,;]*/gu;
const absPath = /(?<=[\s"'`(=]|^)\/[^\s"'`)\]}<>|,;]+/gu;
const winPath = /(?<![A-Za-z])[A-Za-z]:[\\/][^\s"'`)\]}<>|,;]*/gu;
const uncPath = /\\\\[^\s"'`)\]}<>|,;]+/gu;
const localUrl = /local:\/\/[^\s"'`)\]}<>|,;]*/gu;

const control = /^\s*(?:system|developer|user|thinking|tool_result|tool-result)\s*:/u;
const wire = /^\s*(?:\{|\[\s*(?:"|\{|\[|\d))/u;
const toolMalformed = /^tool(?:\[error\])?:/u;
const team = /\[team message\b/u;
const toolRecord = /^tool(\[error\])?: ([a-z][a-z\d_.-]{0,63})$/iu;
const isBoundary = (line: string) => team.test(line) || control.test(line) || wire.test(line) || toolMalformed.test(line);

export const clean = (value: string) =>
  stripVTControlCharacters(value).replace(/[\p{Cf}\p{Cs}]|[^\S\r\n\t ]/gu, "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/gu, "");

export function redactInline(value: string) {
  let text = value.replace(privateKey, hidden).replace(credential, "$1$2" + hidden);
  text = text.replace(bearerToken, "$1 " + hidden).replace(apiToken, hidden).replace(quotedPath, `$1${hidden}$1`);
  text = text.replace(homePath, hidden).replace(absPath, hidden);
  text = text.replace(winPath, hidden).replace(uncPath, hidden).replace(localUrl, hidden);
  return { text, changed: text !== value };
}

export function projectTaskOutput(raw: WireObject, expected: {
  readonly parent: string; readonly taskId: string; readonly mode: "tail" | "full";
}) {
  if (raw.kind === "not_found") return { status: "ownership_changed" } as const;
  if (raw.kind === "unavailable") return { status: "unavailable", reason: "native_unavailable" } as const;
  const parsed = reply.safeParse(raw);
  if (!parsed.success) return { status: "malformed" } as const;
  const data = parsed.data;
  const { task_id, parent_session_id, status, final_response, final_response_truncated, effective_model } = data.snapshot;
  if (task_id !== expected.taskId || parent_session_id !== expected.parent) return { status: "ownership_changed" } as const;
  if (data.kind === "transcript" && data.mode !== expected.mode) return { status: "malformed" } as const;

  const records: Row[][] = [];
  let filtered = false;
  const add = (kind: Row["kind"], source: string, failed?: true) => {
    const redacted = redactInline(clean(source).trim());
    if (redacted.changed) filtered = true;
    const text = redacted.text.trim();
    if (!text) return;
    if (kind === "tool") {
      // Only a genuine allowlisted tool failure carries the marker; assistant
      // and final rows never do, and no arguments, results, or timestamps ride along.
      records.push([failed === true ? { kind, text, failed: true } : { kind, text }]);
      return;
    }
    records.push(splitTaskMarkdown(text).map(chunk => ({ kind, text: chunk })));
  };
  if (final_response && expected.mode === "full") {
    // A structured field is allowed only for the final answer itself, not its
    // adjacent diagnostics, directives, credentials, or code/data dumps.
    const lines = clean(final_response).split(/\r\n?|\n/u);
    let marker: string | undefined;
    const kept: string[] = [];
    for (const line of lines) {
      if (marker !== undefined) {
        kept.push(line);
        if (closesFence(line, marker)) marker = undefined;
        continue;
      }
      const found = fenceStart(line);
      if (found !== undefined) { marker = found; kept.push(line); continue; }
      if (isBoundary(line) || /^error:/u.test(line)) { filtered = true; break; }
      kept.push(line);
    }
    add("final", kept.join("\n"));
  }
  if (data.kind === "transcript" && data.source !== "none") {
    // Native flattens records using these prefixes; it has no escaping for
    // multiline payloads. A Native error or team payload is ambiguous even
    // after an unclosed assistant fence; never publish it or its continuation.
    let rendered = clean(data.transcript);
    const elision = /\r?\n\.\.\.\[elided \d+ chars\]\.\.\.\r?\n/u.exec(rendered);
    if (elision) rendered = rendered.slice(0, elision.index);
    if (elision) filtered = true;
    let assistant: string[] | undefined;
    let marker: string | undefined;
    const flush = () => {
      if (assistant) add("assistant", assistant.join("\n"));
      assistant = undefined;
    };
    for (const line of rendered.split(/\r\n?|\n/u)) {
      if (data.source === "event-log" && /^(?:error:|assistant: \[team message\b)/u.test(line)) {
        filtered = true;
        break;
      }
      if (marker !== undefined && assistant) {
        assistant.push(line);
        if (closesFence(line, marker)) marker = undefined;
        continue;
      }
      if (team.test(line)) { filtered = true; break; }
      if (line.startsWith("assistant: ")) {
        flush();
        const text = line.slice("assistant: ".length);
        if (isBoundary(text) || /^error:/u.test(text)) { filtered = true; break; }
        assistant = [text];
        const found = fenceStart(text);
        if (found !== undefined) marker = found;
        continue;
      }
      // Native's JSONL fallback contains assistant messages only, not tool events.
      const match = data.source === "event-log" ? toolRecord.exec(line) : undefined;
      const tool = match?.[2];
      if (tool) {
        flush();
        // A genuine Native failure marker is the literal `tool[error]:` prefix on an
        // allowlisted tool name. Anything else (unknown names, bare `error:` lines)
        // stays filtered without inventing a marker.
        if (tools.has(tool)) add("tool", tool, match?.[1] === "[error]" ? true : undefined);
        else filtered = true;
        continue;
      }
      const found = fenceStart(line);
      if (found !== undefined) {
        if (assistant) { assistant.push(line); marker = found; continue; }
        filtered = true; break;
      }
      if (isBoundary(line) || /^error:/u.test(line)) { filtered = true; break; }
      if (assistant) { assistant.push(line); continue; }
      if (!line.trim() || line.trim() === "(no transcript recorded for this task)") continue;
      // Unknown content between records is unverified; do not resume past it.
      filtered = true; break;
    }
    flush();
  }
  const hostTruncated = final_response_truncated === true || (data.kind === "transcript" && data.truncated);
  return { status: "ok", taskStatus: status, effectiveModel: effective_model, hostTruncated, filtered,
    coverage: expected.mode === "tail" ? "recent" : "full",
    rows: (expected.mode === "tail" ? records.reverse() : records).flat() } as const;
}

type Window = Extract<ReturnType<typeof projectTaskOutput>, { status: "ok" }>;
const windows = new Map<string, { readonly data: Window; readonly revision: string; readonly expires: number }>();

// Only verified projections are stored, never Native responses. A binding's
// opaque task key isolates the latest window from every other task/binding.
export function rememberTaskOutput(key: string, data: Window) {
  windows.delete(key);
  if (windows.size >= 32) {
    const oldest = windows.keys().next().value;
    if (oldest !== undefined) windows.delete(oldest);
  }
  const revision = createHash("sha256").update(JSON.stringify(data)).digest("hex");
  windows.set(key, { data, revision, expires: Date.now() + 5 * 60_000 });
}

const PAGE_ROWS = 6;
const PAGE_ROW_BUDGET = TASK_OUTPUT_PAGE_BYTES - 1024;
const rowBytes = (row: Row) => Buffer.byteLength(JSON.stringify(row), "utf8") + 1;

const pageEnd = (rows: readonly Row[], start: number) => {
  let end = start;
  let used = 0;
  while (end < rows.length && end - start < PAGE_ROWS) {
    const row = rows[end];
    if (row === undefined) break;
    const cost = rowBytes(row);
    if (end > start && used + cost > PAGE_ROW_BUDGET) break;
    used += cost;
    end++;
  }
  return end;
};

export function taskOutputPage(key: string, page: { readonly cursor?: string; readonly sign: (offset: number, revision: string) => string }) {
  const window = windows.get(key);
  if (!window || window.expires < Date.now()) {
    windows.delete(key);
    return { status: "stale" } as const;
  }
  const { data, revision } = window;
  const { rows } = data;
  const offset = page.cursor ? Number(page.cursor.split(".", 1)[0]) : 0;
  const cursor = (index: number) => `${index}.${page.sign(index, revision)}`;
  if (page.cursor && (offset >= rows.length || page.cursor !== cursor(offset))) {
    return { status: "stale" } as const;
  }
  // Page starts are greedy from zero: at most PAGE_ROWS rows and at most the
  // row budget, so every page fits the browser transfer bound. A signed
  // offset that is not a greedy start is stale.
  let start = 0;
  let previous: number | undefined;
  while (start < offset) {
    const end = pageEnd(rows, start);
    if (end <= start) return { status: "stale" } as const;
    const next = end;
    if (next > offset) return { status: "stale" } as const;
    previous = start;
    start = next;
  }
  const end = pageEnd(rows, offset);
  return { ...data, rows: rows.slice(offset, end),
    previous: previous === undefined ? undefined : cursor(previous),
    next: end < rows.length ? cursor(end) : undefined } as const;
}
