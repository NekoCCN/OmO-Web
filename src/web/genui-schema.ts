import { parseGenuiV2Surface } from "../../native/web-genui-v2.mjs";
import type { GenuiV2Surface } from "../../native/web-genui-v2.mjs";

export { genuiV2Limits } from "../../native/web-genui-v2-schema.mjs";
export { genuiV2InitialFormState, matchesGenuiV2Condition, parseGenuiV2FormState } from "../../native/web-genui-v2.mjs";
export type {
  GenuiV2Block, GenuiV2Condition, GenuiV2Field, GenuiV2FieldValue, GenuiV2FormState, GenuiV2Scalar, GenuiV2Surface,
} from "../../native/web-genui-v2.mjs";

// Keep the v1 behavior in step with the private runtime's native/web-genui-schema.mjs.
type GenuiBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "table"; readonly columns: readonly string[]; readonly rows: readonly (readonly string[])[] }
  | { readonly type: "progress"; readonly label: string; readonly value: number; readonly max: number }
  | { readonly type: "choices"; readonly label: string; readonly options: readonly string[] };

export type GenuiV1Surface = {
  readonly version: 1;
  readonly title: string;
  readonly summary: string;
  readonly blocks: readonly GenuiBlock[];
};
export type GenuiSurface = GenuiV1Surface | GenuiV2Surface;

const limits = {
  bytes: 16 * 1024, title: 120, summary: 1000, blocks: 12, text: 2000,
  columns: 8, rows: 24, cell: 256, options: 8, option: 120, progress: 1e12,
} as const;
const encoder = new TextEncoder();
const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u;

function plainRecord(value: unknown): value is object {
  if (!value || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function field(value: object, key: PropertyKey): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor?.enumerable && "value" in descriptor ? descriptor.value : undefined;
}

function text(value: unknown, max: number, allowEmpty = false): string | undefined {
  if (typeof value !== "string" || value.length > max || controls.test(value)) return;
  return value.trim() || (allowEmpty ? "" : undefined);
}

function array<T>(value: unknown, min: number, max: number, parse: (input: unknown) => T | undefined): readonly T[] | undefined {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length < min ||
      value.length > max || Reflect.ownKeys(value).length !== value.length + 1) return;
  const normalized: T[] = [];
  for (let index = 0; index < value.length; index++) {
    const item = parse(field(value, index));
    if (item === undefined) return;
    normalized.push(item);
  }
  return normalized;
}

function parseBlock(input: unknown): GenuiBlock | undefined {
  if (!plainRecord(input)) return;
  const size = Reflect.ownKeys(input).length;
  const type = field(input, "type");
  switch (type) {
    case "text": {
      const value = text(field(input, "text"), limits.text);
      if (size === 2 && value !== undefined) return { type, text: value };
      break;
    }
    case "table": {
      if (size !== 3) return;
      const columns = array(field(input, "columns"), 1, limits.columns, item => text(item, limits.title));
      if (!columns) return;
      const rows = array(field(input, "rows"), 0, limits.rows,
        row => array(row, columns.length, columns.length, item => text(item, limits.cell, true)));
      if (rows) return { type, columns, rows };
      break;
    }
    case "progress": {
      if (size !== 4) return;
      const label = text(field(input, "label"), limits.title);
      const value = field(input, "value"), max = field(input, "max");
      if (!label || typeof value !== "number" || typeof max !== "number" || !Number.isFinite(value) ||
          !Number.isFinite(max) || max <= 0 || max > limits.progress || value < 0 || value > max) return;
      return { type, label, value: value === 0 ? 0 : value, max };
    }
    case "choices": {
      if (size !== 3) return;
      const label = text(field(input, "label"), limits.title);
      const options = array(field(input, "options"), 1, limits.options, item => text(item, limits.option));
      if (label && options) return { type, label, options };
    }
  }
}

export function parseGenuiSurface(value: unknown): GenuiSurface | undefined {
  if (!plainRecord(value) || Reflect.ownKeys(value).length !== 4) return;
  const version = field(value, "version");
  if (version === 2) return parseGenuiV2Surface(value);
  if (version !== 1) return;
  const title = text(field(value, "title"), limits.title);
  const summary = text(field(value, "summary"), limits.summary);
  const blocks = array(field(value, "blocks"), 1, limits.blocks, parseBlock);
  if (!title || !summary || !blocks || encoder.encode(JSON.stringify(value)).length > limits.bytes) return;
  return { version: 1, title, summary, blocks };
}

export const genuiToolName = "render_genui";

export function isGenuiCallId(value: unknown): value is string {
  return typeof value === "string" && value.length <= 256 && Boolean(value.trim()) && !controls.test(value);
}

export function hasGenuiFallback(content: unknown): boolean {
  if (!Array.isArray(content) || content.length !== 1 || !plainRecord(content[0]) || field(content[0], "type") !== "text") return false;
  const fallback = field(content[0], "text");
  return typeof fallback === "string" && fallback.length > 0 && fallback.length <= limits.bytes &&
    encoder.encode(fallback).length <= limits.bytes;
}
