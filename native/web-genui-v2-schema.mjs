export const genuiV2Limits = Object.freeze({
  bytes: 16 * 1024, depth: 4, blocks: 24, siblings: 12, fields: 24,
  title: 120, summary: 1000, text: 2000, cell: 256, columns: 8, rows: 24,
  options: 12, categories: 32, series: 4, points: 32, magnitude: 1e12,
});

const L = genuiV2Limits;
const string = (maxLength, minLength = 1) => ({ type: "string", minLength, maxLength });
const label = string(L.title);
const detail = string(L.cell);
const id = { ...string(48), pattern: "^[A-Za-z][A-Za-z0-9_-]{0,47}(?![\\s\\S])" };
const date = { ...string(10), pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}(?![\\s\\S])" };
const number = { type: "number", minimum: -L.magnitude, maximum: L.magnitude };
const positive = { type: "number", exclusiveMinimum: 0, maximum: L.magnitude };
const flag = { type: "boolean" };
const literal = value => ({ type: typeof value === "number" ? "integer" : "string", const: value });
const oneOf = (...anyOf) => ({ anyOf });
const enumeration = (...values) => ({ type: "string", enum: values });
const array = (items, maxItems, minItems = 1) => ({ type: "array", items, minItems, maxItems });
const object = (required, optional = {}) => ({ type: "object", properties: { ...required, ...optional },
  required: Object.keys(required), additionalProperties: false });

export const genuiV2FieldValues = Object.freeze({
  text: string(L.cell, 0), number, slider: number, date, select: string(L.title),
  multiselect: array(string(L.title), L.options, 0), toggle: flag,
});
const V = genuiV2FieldValues;
const field = (type, required = {}, optional = {}) => object({ type: literal(type), id, label, ...required },
  { required: flag, default: V[type], ...optional });
const choices = array(object({ value: V.select, label }), L.options);
const bounds = { min: number, max: number, step: positive };
const fields = array(oneOf(
  field("text"), field("number", {}, bounds), field("date", {}, { min: date, max: date }),
  field("select", { options: choices }), field("multiselect", { options: choices }), field("toggle"),
  field("slider", { min: number, max: number }, { step: positive }),
), 12);

const scalar = oneOf(V.text, number, flag);
const visibleWhen = object({ fieldId: id, op: enumeration("eq", "ne", "lt", "lte", "gt", "gte"), value: scalar });
const blocks = array({ $ref: "#/definitions/genuiBlock" }, L.siblings);
const block = (type, required, optional) => object({ type: literal(type), ...required }, { id, visibleWhen, ...optional });
const chart = (kinds, values, withCategories) => block("chart", {
  chart: kinds, title: label, ...withCategories,
  series: array(object({ label, values: array(values, L.points) }), L.series),
});

export const genuiV2Block = oneOf(
  block("text", { text: string(L.text) }),
  block("table", { columns: array(label, L.columns), rows: array(array(V.text, L.columns), L.rows, 0) }, {
    rowDetails: array(V.text, L.rows, 0), searchable: flag, sortable: flag,
    filter: object({ fieldId: id, column: { type: "integer", minimum: 0, maximum: L.columns - 1 } }),
  }),
  block("progress", { label, value: { type: "number", minimum: 0, maximum: L.magnitude }, max: positive }),
  block("choices", { label, options: array(label, 8) }),
  block("metrics", { items: array(object({ label, value: oneOf(detail, number) }, { detail }), 8) }),
  chart(enumeration("bar", "line"), number, { categories: array(label, L.categories) }),
  chart(literal("scatter"), array(number, 2, 2), {}),
  block("comparison", { title: label, options: array(label, 6, 2),
    features: array(object({ label, values: array(V.text, 6, 2) }), 12) }),
  block("timeline", { title: label, items: array(object({ label }, {
    detail, status: enumeration("pending", "active", "done", "error"),
  }), 12) }),
  block("group", { title: label, blocks }),
  block("section", { id, title: label, blocks }, { defaultOpen: flag }),
  block("tabs", { id, tabs: array(object({ id, label, blocks }), 6) }, { defaultTab: id }),
  block("code", { text: string(L.text) }, { title: label }),
  block("diff", { text: string(L.text) }, { title: label }),
  block("form", { id, title: label, submitLabel: label, fields }),
  block("preview", { fieldId: id, label }),
);

export const genuiV2Parameters = object({ version: literal(2), title: label, summary: string(L.summary), blocks });
