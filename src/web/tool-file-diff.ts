import { object, str } from "./dom.ts";

type LineKind = "add" | "remove" | "mark" | "text";
type Line = readonly [kind: LineKind, text: string];
type Source = "native" | "excerpts" | "patch" | "text" | "delete";
export type FileChange = {
  readonly source?: Source;
  readonly lines?: readonly Line[];
  readonly shortened?: boolean;
  readonly tooLarge?: boolean;
  readonly missingReceipt?: boolean;
  readonly deletedContentsMissing?: boolean;
};

const inputLimit = 32 * 1024;
const lineLimit = 160;
const lineWidth = 2048;
const byteLength = (value: string): number => new TextEncoder().encode(value).length;
const fits = (value: string): boolean => value.length <= inputLimit && byteLength(value) <= inputLimit;
const linesOf = (value: string): string[] => {
  const lines = value.replace(/\r\n?/gu, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
};
const polarity = (line: string): LineKind => line.startsWith("+") ? "add" : line.startsWith("-") ? "remove" : "text";
const blank = {};
const tooLarge = { tooLarge: true };

function preview(source: Source, rows: readonly Line[]): FileChange {
  let end = 0;
  let units = 0;
  while (end < lineLimit && end < rows.length) {
    const length = rows[end]?.[1].length ?? 0;
    units += length + 1;
    if (length > lineWidth || units > inputLimit) break;
    end++;
  }
  return { source, lines: rows.slice(0, end), shortened: end < rows.length };
}

export function submittedPatch(args: unknown): string {
  const input = object(args);
  return str(args) || str(input.input) || str(input.patch) || str(input.patchText);
}

function parsePatch(value: string): FileChange {
  if (!fits(value)) return tooLarge;
  const lines = linesOf(value.trim());
  if (lines.shift() !== "*** Begin Patch" || lines.pop() !== "*** End Patch") return blank;
  const rows: Line[] = [];
  let action = "";
  let updateComplete = true;
  let canMove = false;
  let afterEof = false;
  let inHunk = false;
  let emptyHunk = false;
  let deletedContentsMissing = false;
  for (const line of lines) {
    const file = /^\*\*\* (Add|Update|Delete) File: (\S.*)$/u.exec(action === "Update" && !afterEof ? line.trimEnd() : line.trim());
    if (file) {
      if (!updateComplete || emptyHunk) return blank;
      action = file[1] ?? "";
      updateComplete = action !== "Update";
      canMove = action === "Update";
      inHunk = afterEof = false;
      if (action === "Delete") deletedContentsMissing = true;
      rows.push(["mark", line]);
      continue;
    }
    if (canMove && /^\*\*\* Move to: \S/u.test(line)) {
      rows.push(["mark", line]);
      canMove = false;
      updateComplete = true;
      continue;
    }
    canMove = false;
    if (action === "Add" && line.startsWith("+")) rows.push(["add", line]);
    else if (action === "Update" && /^@@(?: |$)/u.test(line)) {
      rows.push(["mark", line]);
      afterEof = false;
      emptyHunk = true;
      inHunk = false;
    } else if (action === "Update" && line === "*** End of File" && inHunk && !afterEof) {
      rows.push(["mark", line]);
      afterEof = true;
    } else if (action === "Update" && !afterEof && /^[ +\-]/u.test(line)) {
      rows.push([polarity(line), line]);
      inHunk = updateComplete = true;
      emptyHunk = false;
    } else if (line !== "") return blank;
    else if (action === "Update" && inHunk && !afterEof) rows.push(["text", " "]);
  }
  return rows.length && updateComplete && !emptyHunk ? { ...preview("patch", rows), deletedContentsMissing } : blank;
}

function receiptLines(patch: string, diff: string): FileChange {
  const value = patch || diff;
  if (!value || !fits(value)) return blank;
  const lines = linesOf(value);
  if (patch) {
    if (!lines[0]?.startsWith("--- ") || !lines[1]?.startsWith("+++ ") ||
        !lines[2]?.startsWith("@@ ") || lines.slice(2).some(line => !/^(?:@@ |[ +\-]|\\ No newline at end of file$)/u.test(line))) return blank;
    return preview("native", lines.map((line, index) => [index < 2 || /^(?:@@ |\\)/u.test(line) ? "mark" : polarity(line), line]));
  }
  if (!lines.every(line => /^(?:[ +\-]\s*\d+ | +\.\.\.$)/u.test(line)) ||
      !lines.some(line => polarity(line) !== "text")) return blank;
  return preview("native", lines.map(line => [polarity(line), line]));
}

function excerptLines(value: string): string[] {
  return value.replace(/\r\n?/gu, "\n").match(/[^\n]*\n|[^\n]+$/gu) ?? [];
}

function compareExcerpts(before: string, after: string): Line[] | undefined {
  const a = excerptLines(before);
  const b = excerptLines(after);
  if (a.length + b.length > lineLimit * 2) return;
  const grid = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    const row = grid[i];
    const next = grid[i + 1];
    if (!row || !next) continue;
    for (let j = b.length - 1; j >= 0; j--) {
      row[j] = a[i] === b[j] ? (next[j + 1] ?? 0) + 1 : Math.max(next[j] ?? 0, row[j + 1] ?? 0);
    }
  }
  const rows: Line[] = [];
  const push = (mark: " " | "+" | "-", value: string) => {
    rows.push([polarity(mark), mark + value.replace(/\n$/u, "")]);
    if (mark !== " " && !value.endsWith("\n")) rows.push(["mark", "\\ No newline at end of excerpt"]);
  };
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    const oldLine = a[i];
    const newLine = b[j];
    if (oldLine !== undefined && oldLine === newLine) { push(" ", oldLine); i++; j++; }
    else if (oldLine !== undefined && (newLine === undefined || (grid[i + 1]?.[j] ?? 0) >= (grid[i]?.[j + 1] ?? 0))) {
      push("-", oldLine); i++;
    } else if (newLine !== undefined) { push("+", newLine); j++; }
  }
  return rows;
}

function submittedChange(name: string, args: unknown): FileChange {
  const input = object(args);
  if (name === "apply_patch") return parsePatch(submittedPatch(args));
  if (name === "delete" || name === "delete_file") return { source: "delete", deletedContentsMissing: true };
  if (name === "write" || name === "write_file") {
    return typeof input.content !== "string" ? blank : fits(input.content)
      ? preview("text", linesOf(input.content).map(line => ["text", line])) : tooLarge;
  }

  let edits = input.edits;
  if (typeof edits === "string") {
    if (!fits(edits)) return tooLarge;
    try { edits = JSON.parse(edits); } catch (error) {
      if (error instanceof SyntaxError) return blank;
      throw error;
    }
  }
  const pairs = Array.isArray(edits) ? edits : edits === undefined ? [] : [edits];
  if (pairs.length > 24) return tooLarge;
  const legacy = typeof (input.oldText ?? input.old_string) === "string" || typeof (input.newText ?? input.new_string) === "string";
  const excerpts = legacy ? [...pairs, input] : pairs;
  if (!excerpts.length) return blank;
  let remaining = inputLimit;
  const rows: Line[] = [];
  for (const [index, raw] of excerpts.entries()) {
    const pair = object(raw);
    const before = pair.oldText ?? pair.old_string;
    const after = pair.newText ?? pair.new_string;
    if (typeof before !== "string" || typeof after !== "string") return blank;
    if (before.length + after.length > remaining) return tooLarge;
    remaining -= byteLength(before) + byteLength(after);
    if (remaining < 0) return tooLarge;
    const excerpt = compareExcerpts(before, after);
    if (!excerpt) return tooLarge;
    if (excerpts.length > 1) rows.push(["mark", `@@ ${index + 1} @@`]);
    rows.push(...excerpt);
  }
  return preview("excerpts", rows);
}

export function fileChange(name: string, args: unknown, evidence: unknown): FileChange {
  const native = object(evidence);
  const patch = str(native.patch);
  const diff = str(native.diff);
  const receipt = receiptLines(patch, diff);
  if (receipt.source) return receipt;
  return { ...submittedChange(name.toLowerCase(), args), missingReceipt: native.omitted === true || !fits(patch || diff) };
}

// Preserve admitted raw data verbatim; don't stringify oversized argument trees just to truncate them.
export function boundedRaw(value: unknown): string | undefined {
  if (typeof value === "string") return fits(value) ? value : undefined;
  let remaining = inputLimit;
  const withinBudget = (child: unknown, depth: number): boolean => {
    remaining -= (typeof child === "string" ? child.length : 0) + depth * 2 + 4;
    if (remaining < 0 || depth > 24) return false;
    if (Array.isArray(child)) return child.length <= remaining / 4 && child.every(item => withinBudget(item, depth + 1));
    const record = object(child);
    for (const key in record) if (Object.hasOwn(record, key)) {
      remaining -= key.length;
      if (!withinBudget(record[key], depth + 1)) return false;
    }
    return true;
  };
  if (!withinBudget(value, 0)) return;
  const text = JSON.stringify(value, null, 2) ?? "";
  return fits(text) ? text : undefined;
}
