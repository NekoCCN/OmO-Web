import { genuiV2Block, genuiV2FieldValues, genuiV2Limits, genuiV2Parameters } from "./web-genui-v2-schema.mjs";

const encoder = new TextEncoder();
const unsafeText = [
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u,
  /<(?:\/?[a-z][\w:-]*(?=[\s/>])|[!?])/iu,
  /\b(?:[a-z][a-z0-9+.-]*:\/\/|(?:https?|s?ftp|wss?|javascript|vbscript|data|blob|file|filesystem|mailto|tel):|www\.)|(?:^|[\s('"=])\/\/(?:[\w.-]+|\[[\da-f:]+\])(?=[:/]|\s|$)/imu,
  /\]\s*\(\s*[^\s)]|^\s*\[[^\]\n]+\]:\s*\S/mu,
];
const L = genuiV2Limits;
const activeTex = /\\(?:href|url|includegraphics|htmlClass|htmlId|htmlStyle|htmlData|def|gdef|edef|xdef|let|futurelet|global|newcommand|renewcommand|providecommand|csname|endcsname)\b/u;

function record(value) {
  if (!value || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function field(value, key) {
  const desc = Object.getOwnPropertyDescriptor(value, key);
  return desc?.enumerable && "value" in desc ? desc.value : undefined;
}

function fits(value) {
  return encoder.encode(JSON.stringify(value)).length <= L.bytes;
}

// Parses the small schema vocabulary above. A block reference is the only recursive edge.
function parse(schema, value, budget) {
  if (schema.$ref) {
    if (budget.depth === L.depth || ++budget.count > L.blocks) return;
    budget.depth++;
    const result = parse(genuiV2Block, value, budget);
    budget.depth--;
    return result;
  }
  if (schema.anyOf) {
    for (const choice of schema.anyOf) {
      const result = parse(choice, value, budget);
      if (result !== undefined) return result;
    }
    return;
  }
  if ("const" in schema) return value === schema.const ? value : undefined;
  switch (schema.type) {
    case "string": {
      if (typeof value !== "string" || value.length > schema.maxLength || unsafeText.some(pattern => pattern.test(value))) return;
      if (schema.pattern && !new RegExp(schema.pattern, "u").test(value)) return;
      const text = value.trim();
      if (text.length >= (schema.minLength ?? 1) && (!schema.enum || schema.enum.includes(value))) return text;
      break;
    }
    case "number":
    case "integer":
      if (typeof value === "number" && Number.isFinite(value) && value <= schema.maximum &&
          (schema.minimum === undefined || value >= schema.minimum) &&
          (schema.exclusiveMinimum === undefined || value > schema.exclusiveMinimum) &&
          (schema.type !== "integer" || Number.isInteger(value))) return value === 0 ? 0 : value;
      break;
    case "boolean":
      if (typeof value === "boolean") return value;
      break;
    case "array": {
      if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length < schema.minItems ||
          value.length > schema.maxItems || Reflect.ownKeys(value).length !== value.length + 1) return;
      const items = [];
      for (let i = 0; i < value.length; i++) {
        const item = parse(schema.items, field(value, i), budget);
        if (item === undefined) return;
        items.push(item);
      }
      return Object.freeze(items);
    }
    case "object": {
      if (!record(value)) return;
      const keys = Reflect.ownKeys(value);
      if (keys.length < schema.required.length || keys.some(key => !Object.hasOwn(schema.properties, key))) return;
      const data = {};
      for (const [key, property] of Object.entries(schema.properties)) {
        if (!Object.hasOwn(value, key) && !schema.required.includes(key)) continue;
        const item = parse(property, field(value, key), budget);
        if (item === undefined) return;
        data[key] = item;
      }
      return Object.freeze(data);
    }
  }
}

function unique(items) {
  return new Set(items).size === items.length;
}

function realDate(value) {
  const time = Date.parse(`${value}T00:00:00.000Z`);
  return !value.startsWith("0000") && Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function within(value, { min, max }) {
  return (min === undefined || value >= min) && (max === undefined || value <= max);
}

function parseFieldValue(field, raw) {
  const value = parse(genuiV2FieldValues[field.type], raw);
  if (value === undefined) return;
  switch (field.type) {
    case "date": return realDate(value) && within(value, field) ? value : undefined;
    case "time":
    case "rating": return within(value, field) ? value : undefined;
    case "radio":
    case "select": return field.options.some(option => option.value === value) ? value : undefined;
    case "multiselect":
      return unique(value) && value.every(item => field.options.some(option => option.value === item)) ? value : undefined;
    case "number":
    case "slider": {
      if (!within(value, field)) return;
      if (field.step === undefined) return value;
      const ticks = (value - (field.min ?? 0)) / field.step;
      if (Math.abs(ticks) <= Number.MAX_SAFE_INTEGER && Math.abs(ticks - Math.round(ticks)) <= 1e-9) return value;
      break;
    }
    default: return value;
  }
}

function validField(field) {
  if (field.options && !unique(field.options.map(option => option.value))) return false;
  if (field.min !== undefined && field.max !== undefined && field.min > field.max) return false;
  if (field.type === "slider" && (field.min === field.max || (field.step !== undefined && field.step > field.max - field.min))) return false;
  if (field.type === "date" && [field.min, field.max].some(value => value !== undefined && !realDate(value))) return false;
  return field.default === undefined || parseFieldValue(field, field.default) !== undefined;
}

function validCondition(condition, fields) {
  const field = fields.get(condition.fieldId);
  if (!field || field.type === "multiselect") return false;
  const { op, value } = condition;
  const ordered = op !== "eq" && op !== "ne";
  if (field.type === "number" || field.type === "slider") return typeof value === "number";
  if (field.type === "date") return typeof value === "string" && realDate(value);
  if (field.type === "time" || field.type === "rating") return parseFieldValue(field, value) !== undefined;
  return !ordered && parseFieldValue(field, value) !== undefined;
}

function validFlowchart({ nodes, edges }) {
  const outgoing = new Map(nodes.map(node => [node.id, []]));
  const starts = nodes.filter(node => node.kind === "start");
  if (outgoing.size !== nodes.length || starts.length !== 1 ||
      !unique(edges.map(edge => JSON.stringify([edge.from, edge.to, edge.label])))) return false;
  for (const edge of edges) {
    if (!outgoing.has(edge.from) || !outgoing.has(edge.to)) return false;
    outgoing.get(edge.from).push(edge);
  }
  for (const node of nodes) {
    const branches = outgoing.get(node.id);
    if (node.kind === "end" ? branches.length !== 0 : branches.length === 0) return false;
    if (node.kind === "decision" && (branches.length < 2 || branches.some(edge => !edge.label) ||
        !unique(branches.map(edge => edge.label.normalize("NFKC").toLowerCase())))) return false;
  }
  const pending = [starts[0].id];
  const visited = new Set();
  for (const id of pending) {
    if (visited.has(id)) continue;
    visited.add(id);
    for (const edge of outgoing.get(id)) pending.push(edge.to);
  }
  return visited.size === nodes.length;
}

function validBlock(block, fields) {
  if (block.visibleWhen && !validCondition(block.visibleWhen, fields)) return false;
  switch (block.type) {
    case "tree": return block.nodes.every((node, i) => i === 0 ? node.depth === 0 : node.depth > 0 && node.depth <= block.nodes[i - 1].depth + 1);
    case "venn": return block.left !== block.right && unique([...block.leftOnly, ...block.both, ...block.rightOnly]);
    case "ordering": return unique(block.items);
    case "matching": return unique(block.pairs.map(pair => pair.left)) && unique(block.pairs.map(pair => pair.right));
    case "cloze": return Boolean(block.before || block.after);
    case "glossary": return unique(block.items.map(item => item.label));
    case "number-line": return block.min < block.max && block.points.every(point => within(point.value, block));
    case "fraction": return block.numerator <= block.denominator;
    case "bitfield": return block.fields.reduce((n, f) => n + f.bits.length, 0) <= 64;
    case "waveform": return unique(block.signals.map(s => s.label)) && block.signals.every(s => s.bits.length === block.signals[0].bits.length);
    case "table": {
      const { columns, rows, rowDetails, filter } = block;
      if (rows.some(row => row.length !== columns.length) || (rowDetails && rowDetails.length !== rows.length)) return false;
      if (!filter) return true;
      const field = fields.get(filter.fieldId);
      return filter.column < columns.length && (field?.type === "text" || field?.type === "select" || field?.type === "radio");
    }
    case "progress": return block.value <= block.max;
    case "comparison": return block.features.every(feature => feature.values.length === block.options.length);
    case "chart": return block.chart === "scatter" || block.series.every(series => series.values.length === block.categories.length);
    case "heatmap": return block.rows.every(row => row.values.length === block.columns.length);
    case "score-matrix": return block.rows.every(row => row.values.length === block.columns.length && row.values.every(value => value <= block.max));
    case "histogram": return block.bins.every((bin, i) => bin.from < bin.to && (i === 0 || block.bins[i - 1].to === bin.from));
    case "range": return block.items.every(item => item.low <= item.value && item.value <= item.high);
    case "gauge": return block.min < block.max && within(block.value, block);
    case "stepper": return block.current < block.steps.length;
    case "checklist": return unique(block.items.map(item => item.id));
    case "schedule": return block.items.every(item => realDate(item.date));
    case "preview": return fields.has(block.fieldId);
    case "tabs": return unique(block.tabs.map(tab => tab.id)) &&
      (block.defaultTab === undefined || block.tabs.some(tab => tab.id === block.defaultTab));
    case "math": return !activeTex.test(block.latex);
    case "derivation": return block.steps.every(step => !activeTex.test(step.latex));
    case "flowchart": return validFlowchart(block);
    case "algorithm-trace": return block.frames.every(frame => frame.line <= block.pseudocode.length && unique(frame.state.map(value => value.label)));
    case "quiz": return unique(block.options.map(option => option.id)) && unique(block.options.map(option => option.label)) &&
      block.options.some(option => option.id === block.answerId);
    case "sequence": {
      const participants = new Set(block.participants);
      return participants.size === block.participants.length &&
        block.steps.every(step => participants.has(step.from) && participants.has(step.to));
    }
    case "snapshot":
      return unique(block.labels) && block.frames.every(frame =>
        frame.values.length === block.labels.length && unique(frame.active) &&
        frame.active.every(index => index < block.labels.length));
    case "experiment":
      return unique(block.outputs) && block.samples.every((sample, index) =>
        sample.values.length === block.outputs.length && (index === 0 || block.samples[index - 1].input < sample.input));
    default: return true;
  }
}

function* walk(blocks, ancestorConditional = false) {
  for (const block of blocks) {
    const conditional = ancestorConditional || Boolean(block.visibleWhen);
    yield { block, conditional };
    if (block.blocks) yield* walk(block.blocks, conditional);
    if (block.type === "tabs") for (const tab of block.tabs) yield* walk(tab.blocks, conditional);
    if (block.type === "columns") for (const column of block.columns) yield* walk(column.blocks, conditional);
  }
}

export function parseGenuiV2Surface(input) {
  const surface = parse(genuiV2Parameters, input, { depth: 0, count: 0 });
  if (!surface || !fits(input)) return;
  const flat = [...walk(surface.blocks)];
  const ids = new Set();
  const fields = new Map();
  for (const { block, conditional } of flat) {
    if (block.id) {
      if (ids.has(block.id)) return;
      ids.add(block.id);
    }
    if (block.type === "form") {
      if (conditional) return;
      for (const field of block.fields) {
        if (fields.size === L.fields || fields.has(field.id) || !validField(field)) return;
        fields.set(field.id, field);
      }
    }
  }
  if (flat.every(({ block }) => validBlock(block, fields))) return surface;
}

export function genuiV2InitialFormState(surface) {
  const entries = [];
  for (const { block } of walk(surface.blocks)) {
    if (block.type === "form") for (const field of block.fields) {
      if (field.default !== undefined) entries.push([field.id, field.default]);
    }
  }
  return Object.freeze(Object.assign(Object.create(null), Object.fromEntries(entries)));
}

export function parseGenuiV2FormState(surface, input) {
  if (!record(input)) return;
  const keys = Reflect.ownKeys(input);
  if (keys.length > L.fields) return;
  const fields = new Map();
  for (const { block } of walk(surface.blocks)) {
    if (block.type === "form") for (const field of block.fields) fields.set(field.id, field);
  }
  const state = Object.create(null);
  for (const key of keys) {
    const spec = fields.get(key);
    if (!spec) return;
    const value = parseFieldValue(spec, field(input, key));
    if (value === undefined) return;
    state[key] = value;
  }
  if (fits(input)) return Object.freeze(state);
}

export function matchesGenuiV2Condition(condition, state) {
  const value = Object.hasOwn(state, condition.fieldId) ? state[condition.fieldId] : undefined;
  if (value === undefined || typeof value !== typeof condition.value) return false;
  switch (condition.op) {
    case "eq": return value === condition.value;
    case "ne": return value !== condition.value;
    case "lt": return value < condition.value;
    case "lte": return value <= condition.value;
    case "gt": return value > condition.value;
    case "gte": return value >= condition.value;
    default: return false;
  }
}
