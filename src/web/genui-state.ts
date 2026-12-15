import { genuiV2InitialFormState, genuiV2Limits, parseGenuiV2FormState } from "./genui-schema.ts";
import type { GenuiV2Block, GenuiV2Field, GenuiV2FieldValue, GenuiV2FormState, GenuiV2Surface } from "./genui-schema.ts";

export type GenuiIdentity = { readonly sessionId: string; readonly callId: string; readonly payload: string };
type LocalValue = string | boolean | number | readonly [number, boolean];
type Rule = (value: unknown) => value is LocalValue;
type Data = { values: GenuiV2FormState; local: Record<string, LocalValue> };

const prefix = "omo-web-genui:v2:";
const ttl = 7 * 24 * 60 * 60 * 1000;
const limit = 32;
const maxStored = genuiV2Limits.bytes * 4;
export const searchLimit = genuiV2Limits.cell;

const indexRule = (count: number): Rule => (value): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value < count;

function identityKey({ sessionId, callId, payload }: GenuiIdentity): string {
  let hash = 2166136261;
  for (let i = 0; i < payload.length; i++) hash = Math.imul(hash ^ payload.charCodeAt(i), 16777619);
  return prefix + JSON.stringify([sessionId, callId, payload.length, (hash >>> 0).toString(36)]);
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function read(key: string, now: number): Record<string, unknown> | undefined {
  const raw = localStorage.getItem(key);
  if (raw === null) return;
  let stored: unknown;
  if (raw.length <= maxStored) {
    try { stored = JSON.parse(raw); }
    catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  }
  if (record(stored) && typeof stored.savedAt === "number" && stored.savedAt <= now && now - stored.savedAt < ttl) return stored;
  localStorage.removeItem(key);
}

function save(key: string, payload: string, data: Data): void {
  try {
    const now = Date.now();
    const raw = JSON.stringify({ savedAt: now, payload, ...data });
    if (raw.length > maxStored) return;
    if (localStorage.getItem(key) === null) {
      const existing = Object.keys(localStorage).filter(item => item.startsWith(prefix)).flatMap(item => {
        const row = read(item, now);
        return row ? [{ key: item, at: Number(row.savedAt) }] : [];
      });
      existing.sort((a, b) => b.at - a.at);
      for (const old of existing.slice(limit - 1)) localStorage.removeItem(old.key);
    }
    localStorage.setItem(key, raw);
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
  }
}

function* blocks(items: readonly GenuiV2Block[], parent = ""): IterableIterator<readonly [GenuiV2Block, string]> {
  for (const [index, block] of items.entries()) {
    const path = `${parent}/${index}`;
    yield [block, path];
    if ("blocks" in block) yield* blocks(block.blocks, path);
    if (block.type === "tabs") for (const [i, tab] of block.tabs.entries()) yield* blocks(tab.blocks, `${path}:${i}`);
    if (block.type === "columns") for (const [i, column] of block.columns.entries()) yield* blocks(column.blocks, `${path}:${i}`);
  }
}

export function genuiState(surface: GenuiV2Surface, identity: GenuiIdentity) {
  const fields = new Map<string, GenuiV2Field>();
  const rules = new Map<string, Rule>();
  const defaults: Record<string, GenuiV2FieldValue> = Object.assign(Object.create(null), genuiV2InitialFormState(surface));
  for (const [block, path] of blocks(surface.blocks)) {
    switch (block.type) {
      case "form":
        for (const field of block.fields) {
          fields.set(field.id, field);
          if (defaults[field.id] !== undefined) continue;
          if (field.type === "toggle") defaults[field.id] = false;
          if (field.type === "multiselect") defaults[field.id] = [];
          if (field.type === "slider") defaults[field.id] = field.min;
        }
        break;
      case "tabs": rules.set(path, (value): value is string => block.tabs.some(tab => tab.id === value)); break;
      case "layers": case "cycle": case "gallery": case "glossary": rules.set(path, indexRule(block.items.length)); break;
      case "cloze": rules.set(path, indexRule(3)); break;
      case "misconception": rules.set(path, indexRule(2)); break;
      case "coordinate": rules.set(path, indexRule(block.points.length)); break;
      case "bitfield": rules.set(path, indexRule(block.fields.length)); break;
      case "waveform": rules.set(path, indexRule(block.signals[0].bits.length)); break;
      case "worked-example":
      case "sequence":
      case "derivation": rules.set(path, indexRule(block.steps.length)); break;
      case "flowchart": rules.set(path, (value): value is string => block.nodes.some(node => node.id === value)); break;
      case "snapshot":
      case "algorithm-trace": rules.set(path, indexRule(block.frames.length)); break;
      case "experiment": rules.set(path, indexRule(block.samples.length)); break;
      case "quiz": rules.set(path, (value): value is string => block.options.some(option => option.id === value)); break;
      case "flashcard":
      case "section": rules.set(path, (value): value is boolean => typeof value === "boolean"); break;
      case "choices": rules.set(path, (value): value is string => typeof value === "string" && block.options.includes(value)); break;
      case "checklist":
        for (const item of block.items) rules.set(`${path}/check/${item.id}`, (value): value is boolean => typeof value === "boolean");
        break;
      case "table":
        if (block.searchable) rules.set(`${path}/search`, (value): value is string => typeof value === "string" && value.length <= searchLimit);
        if (block.sortable) rules.set(`${path}/sort`, (value): value is readonly [number, boolean] =>
          Array.isArray(value) && value.length === 2 && Number.isInteger(value[0]) && value[0] >= 0 &&
          value[0] < block.columns.length && typeof value[1] === "boolean");
        break;
    }
  }

  const key = identityKey(identity);
  const local: Record<string, LocalValue> = Object.create(null);
  let values: GenuiV2FormState = defaults;
  try {
    const stored = read(key, Date.now());
    // The exact payload comparison makes a storage-key hash collision fail closed.
    if (stored?.payload === identity.payload) {
      const restored = parseGenuiV2FormState(surface, stored.values);
      if (restored) values = restored;
      if (record(stored.local) && Object.keys(stored.local).length <= rules.size) {
        for (const [path, value] of Object.entries(stored.local)) if (rules.get(path)?.(value)) local[path] = value;
      }
    }
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
  }

  const changes = new Set<() => void>();
  const persist = () => save(key, identity.payload, { values, local });
  return {
    fields,
    get values() { return values; },
    check(input: unknown) { return parseGenuiV2FormState(surface, input); },
    watch(update: () => void) { changes.add(update); update(); },
    field(id: string, raw: GenuiV2FieldValue | undefined): void {
      if (raw === values[id] || (Array.isArray(raw) && JSON.stringify(raw) === JSON.stringify(values[id]))) return;
      const next: Record<string, GenuiV2FieldValue> = Object.assign(Object.create(null), values);
      if (raw === undefined) delete next[id];
      else next[id] = raw;
      const checked = parseGenuiV2FormState(surface, next);
      if (checked) {
        values = checked;
        persist();
      } else if (Object.hasOwn(values, id)) {
        delete next[id];
        values = next;
        persist();
      }
      for (const update of changes) update();
    },
    local(path: string): LocalValue | undefined { return local[path]; },
    edit(path: string, raw: LocalValue): void {
      if (local[path] === raw || !rules.get(path)?.(raw)) return;
      local[path] = raw;
      persist();
    },
  };
}

export type GenuiState = ReturnType<typeof genuiState>;
