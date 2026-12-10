import { genuiV2Block, genuiV2Limits, genuiV2Parameters } from "./web-genui-v2-schema.mjs";
import { parseGenuiV2Surface } from "./web-genui-v2.mjs";

const limits = Object.freeze({
  bytes: 16 * 1024, title: 120, summary: 1000, blocks: 12, text: 2000,
  columns: 8, rows: 24, cell: 256, options: 8, option: 120, progress: 1e12,
});
const encoder = new TextEncoder();
const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u;

const string = (maxLength, minLength = 1) => ({ type: "string", minLength, maxLength });
const list = (items, maxItems, minItems = 1) => ({ type: "array", items, minItems, maxItems });
const object = properties => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const block = (type, properties) => object({ type: { type: "string", const: type }, ...properties });

const genuiV1Parameters = object({
  version: { type: "integer", const: 1 },
  title: string(limits.title),
  summary: string(limits.summary),
  blocks: list({ anyOf: [
    block("text", { text: string(limits.text) }),
    block("table", {
      columns: list(string(limits.title), limits.columns),
      rows: list(list(string(limits.cell, 0), limits.columns), limits.rows, 0),
    }),
    block("progress", {
      label: string(limits.title),
      value: { type: "number", minimum: 0, maximum: limits.progress },
      max: { type: "number", exclusiveMinimum: 0, maximum: limits.progress },
    }),
    block("choices", { label: string(limits.title), options: list(string(limits.option), limits.options) }),
  ] }, limits.blocks),
});

export const genuiParameters = {
  ...genuiV1Parameters,
  properties: {
    ...genuiV1Parameters.properties,
    version: { type: "integer", enum: [1, 2] },
    blocks: list({ $ref: "#/definitions/genuiBlock" }, genuiV2Limits.siblings),
  },
  anyOf: [genuiV1Parameters, genuiV2Parameters],
  definitions: { genuiBlock: genuiV2Block },
};

function record(value) {
  if (!value || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function field(value, key) {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor?.enumerable && "value" in descriptor ? descriptor.value : undefined;
}

function text(value, max, allowEmpty = false) {
  if (typeof value !== "string" || value.length > max || controls.test(value)) return undefined;
  const normalized = value.trim();
  return normalized || (allowEmpty ? "" : undefined);
}

function array(value, min, max, parse) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
    value.length < min || value.length > max || Reflect.ownKeys(value).length !== value.length + 1) return undefined;
  const normalized = [];
  for (let index = 0; index < value.length; index++) {
    const item = parse(field(value, index));
    if (item === undefined) return undefined;
    normalized.push(item);
  }
  return Object.freeze(normalized);
}

function parseBlock(input) {
  if (!record(input)) return undefined;
  const size = Reflect.ownKeys(input).length;
  const type = field(input, "type");
  switch (type) {
    case "text": {
      const value = text(field(input, "text"), limits.text);
      return size === 2 && value !== undefined ? Object.freeze({ type, text: value }) : undefined;
    }
    case "table": {
      if (size !== 3) return undefined;
      const columns = array(field(input, "columns"), 1, limits.columns, item => text(item, limits.title));
      if (!columns) return undefined;
      const rows = array(field(input, "rows"), 0, limits.rows,
        row => array(row, columns.length, columns.length, item => text(item, limits.cell, true)));
      return rows && Object.freeze({ type, columns, rows });
    }
    case "progress": {
      if (size !== 4) return undefined;
      const label = text(field(input, "label"), limits.title);
      const value = field(input, "value"), max = field(input, "max");
      if (!label || !Number.isFinite(value) || !Number.isFinite(max) ||
        max <= 0 || max > limits.progress || value < 0 || value > max) return undefined;
      return Object.freeze({ type, label, value: value === 0 ? 0 : value, max });
    }
    case "choices": {
      if (size !== 3) return undefined;
      const label = text(field(input, "label"), limits.title);
      const options = array(field(input, "options"), 1, limits.options, item => text(item, limits.option));
      return label && options ? Object.freeze({ type, label, options }) : undefined;
    }
    default: return undefined;
  }
}

export function parseGenuiSurface(value) {
  if (!record(value) || Reflect.ownKeys(value).length !== 4) return undefined;
  const version = field(value, "version");
  if (version === 2) return parseGenuiV2Surface(value);
  if (version !== 1) return undefined;
  const title = text(field(value, "title"), limits.title);
  const summary = text(field(value, "summary"), limits.summary);
  const blocks = array(field(value, "blocks"), 1, limits.blocks, parseBlock);
  if (!title || !summary || !blocks) return undefined;
  // Check the original size after the shape is known to contain only bounded JSON data.
  if (encoder.encode(JSON.stringify(value)).length > limits.bytes) return undefined;
  return Object.freeze({ version: 1, title, summary, blocks });
}
