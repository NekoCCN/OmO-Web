import { stripVTControlCharacters } from "node:util";
import { createHash } from "node:crypto";
import { z } from "zod";
import { effectiveModel, identity, taskStatus } from "./native-runtime-projection.ts";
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
const structure = /[<>]|^\s*(?:```|~~~|[{[]|(?:system|developer|user|thinking|tool(?:_result)?|error):)|\b(?:BEGIN [A-Z ]*PRIVATE KEY|(?:authorization|bearer|api[_ -]?key|password|(?:access[_ -]?)?token|secret)\s*[:=])|\b(?:Bearer\s+[\w.-]+|(?:sk-(?:proj-)?|gh[pousr]_|github_pat_|AKIA)[\w-]{12,})|(?:^|[\s"'`(=])(?:~?\/(?!\s|$)|[a-z]:[\\/]|\\\\|local:\/\/)/iu;
const clean = (value: string) =>
  stripVTControlCharacters(value).replace(/[\p{Cf}\p{Cs}]|[^\S\r\n ]/gu, "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/gu, "");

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
    const text = clean(source).trim();
    if (!text) return;
    if (structure.test(text) || /\[team message\b/u.test(text)) { filtered = true; return; }
    const chars = Array.from(text);
    const rows: Row[] = [];
    for (let start = 0; start < chars.length; start += 240) {
      // Only a genuine allowlisted tool failure carries the marker; assistant
      // and final rows never do, and no arguments, results, or timestamps ride along.
      const text = chars.slice(start, start + 240).join("");
      if (kind === "tool") rows.push(failed === true ? { kind, text, failed: true } : { kind, text });
      else rows.push({ kind, text });
    }
    records.push(rows);
  };
  if (final_response && expected.mode === "full") {
    // A structured field is allowed only for the final answer itself, not its
    // adjacent diagnostics, directives, credentials, or code/data dumps.
    const lines = clean(final_response).split(/\r\n?|\n/u);
    const unsafe = lines.findIndex(line => structure.test(line) || /\[team message\b/u.test(line));
    filtered = unsafe !== -1;
    add("final", lines.slice(0, unsafe === -1 ? undefined : unsafe).join("\n"));
  }
  if (data.kind === "transcript" && data.source !== "none") {
    // Native flattens records using these prefixes; it has no escaping for
    // multiline payloads. Keep assistant continuations; after an error/team record or
    // elision we cannot authenticate any apparent record prefix.
    let rendered = clean(data.transcript);
    const elision = /\r?\n\.\.\.\[elided \d+ chars\]\.\.\.\r?\n/u.exec(rendered);
    if (elision) rendered = rendered.slice(0, Math.max(0, rendered.lastIndexOf("\n", elision.index - 1)));
    if (elision) filtered = true;
    let assistant: string[] | undefined;
    const flush = () => {
      if (assistant) add("assistant", assistant.join("\n"));
      assistant = undefined;
    };
    for (const line of rendered.split(/\r\n?|\n/u)) {
      if (/^(?:error:|assistant: \[team message\b)/u.test(line)) { filtered = true; break; }
      if (line.startsWith("assistant: ")) {
        flush();
        const text = line.slice("assistant: ".length);
        if (structure.test(text)) { filtered = true; break; }
        assistant = [text];
        continue;
      }
      const match = data.source === "event-log" ? /^tool(\[error\])?: ([a-z][a-z\d_.-]{0,63})$/iu.exec(line) : undefined;
      const tool = match?.[2];
      if (tool) {
        flush();
        // A genuine Native failure marker is the literal `tool[error]:` prefix on an
        // allowlisted tool name. Anything else (unknown names, bare `error:` lines)
        // stays filtered without inventing a marker.
        if (tools.has(tool)) add("tool", tool, match?.[1] === "[error]" ? true : undefined);
        else filtered = true;
      } else {
        // A continued instruction or structured/wire block may contain
        // lookalike prefixes. Do not read beyond those boundaries.
        if (structure.test(line) || /\[team message\b/u.test(line)) { filtered = true; break; }
        if (assistant) assistant.push(line);
        else if (line.trim() && line !== "(no transcript recorded for this task)") filtered = true;
      }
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
  const size = 6;
  if (page.cursor && (offset >= rows.length || offset % size !== 0 || page.cursor !== cursor(offset))) {
    return { status: "stale" } as const;
  }
  return { ...data, rows: rows.slice(offset, offset + size),
    previous: offset >= size ? cursor(offset - size) : undefined,
    next: offset + size < rows.length ? cursor(offset + size) : undefined } as const;
}
