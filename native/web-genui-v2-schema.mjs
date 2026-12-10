export const genuiV2Limits = Object.freeze({
  bytes: 16 * 1024, depth: 4, blocks: 24, siblings: 12, fields: 24,
  title: 120, summary: 1000, text: 2000, cell: 256, columns: 8, rows: 24,
  options: 12, categories: 32, series: 4, points: 32, magnitude: 1e12,
  formula: 1024, derivationSteps: 12, flowNodes: 12, flowEdges: 24, traceLines: 16, traceFrames: 16, traceValues: 8, traceArray: 16,
});

const L = genuiV2Limits;
const string = (maxLength, minLength = 1) => ({ type: "string", minLength, maxLength });
const label = string(L.title);
const detail = string(L.cell);
const id = { ...string(48), pattern: "^(?!(?:constructor|prototype)(?![\\s\\S]))[A-Za-z][A-Za-z0-9_-]{0,47}(?![\\s\\S])" };
const date = { ...string(10), pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}(?![\\s\\S])" };
const time = { ...string(5), pattern: "^(?:[01][0-9]|2[0-3]):[0-5][0-9]$" };
const number = { type: "number", minimum: -L.magnitude, maximum: L.magnitude };
const positive = { type: "number", exclusiveMinimum: 0, maximum: L.magnitude };
const nonnegative = { ...number, minimum: 0 };
const integer = (minimum, maximum) => ({ type: "integer", minimum, maximum });
const flag = { type: "boolean" };
const literal = value => ({ type: typeof value === "number" ? "integer" : "string", const: value });
const oneOf = (...anyOf) => ({ anyOf });
const enumeration = (...values) => ({ type: "string", enum: values });
const array = (items, maxItems, minItems = 1) => ({ type: "array", items, minItems, maxItems });
const object = (required, optional = {}) => ({ type: "object", properties: { ...required, ...optional },
  required: Object.keys(required), additionalProperties: false });

export const genuiV2FieldValues = Object.freeze({
  text: string(L.cell, 0), textarea: string(L.text, 0), number, slider: number, date, time, select: string(L.title),
  radio: string(L.title), rating: integer(1, 10),
  multiselect: array(string(L.title), L.options, 0), toggle: flag,
});
const V = genuiV2FieldValues;
const field = (type, required = {}, optional = {}) => object({ type: literal(type), id, label, ...required },
  { required: flag, default: V[type], ...optional });
const choices = array(object({ value: V.select, label }), L.options);
const bounds = { min: number, max: number, step: positive };
const fields = array(oneOf(
  field("text"), field("textarea"), field("number", {}, bounds), field("date", {}, { min: date, max: date }),
  field("time", {}, { min: time, max: time }), field("radio", { options: choices }), field("rating", { max: integer(2, 10) }),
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
const numericGrid = maximum => ({ title: label, columns: array(label, L.columns),
  rows: array(object({ label, values: array(maximum, L.columns) }), 12) });
const entry = (required = {}, optional = {}) => object({ label, ...required }, { detail, ...optional });
const latex = string(L.formula);
const traceState = object({ label, value: oneOf(scalar, array(scalar, L.traceArray, 0)) });

export const genuiV2Block = oneOf(
  block("text", { text: string(L.text) }),
  block("callout", { title: label, text: string(L.text), tone: enumeration("info", "success", "warning", "error") }),
  block("facts", { title: label, items: array(object({ label, value: oneOf(detail, number) }), 12) }),
  block("ranked-list", { title: label, items: array(entry({}, { score: number }), 12) }),
  block("stepper", { title: label, current: integer(0, 11), steps: array(entry(), 12) }),
  block("checklist", { title: label, items: array(entry({ id }, { checked: flag }), 12) }),
  block("kanban", { title: label, lanes: array(object({ title: label, items: array(entry(), 8, 0) }), 4) }),
  block("schedule", { title: label, items: array(entry({ date }, { time }), 12) }),
  block("columns", { columns: array(object({ blocks }, { title: label }), 3, 2) }),
  block("quote", { text: string(L.text) }, { attribution: label }),
  block("table", { columns: array(label, L.columns), rows: array(array(V.text, L.columns), L.rows, 0) }, {
    rowDetails: array(V.text, L.rows, 0), searchable: flag, sortable: flag,
    filter: object({ fieldId: id, column: { type: "integer", minimum: 0, maximum: L.columns - 1 } }),
  }),
  block("progress", { label, value: { type: "number", minimum: 0, maximum: L.magnitude }, max: positive }),
  block("choices", { label, options: array(label, 8) }),
  block("metrics", { items: array(object({ label, value: oneOf(detail, number) }, { detail }), 8) }),
  chart(enumeration("bar", "line", "area"), number, { categories: array(label, L.categories) }),
  chart(literal("stacked-bar"), nonnegative, { categories: array(label, L.categories) }),
  chart(literal("scatter"), array(number, 2, 2), {}),
  block("donut", { title: label, items: array(object({ label, value: positive }), 8, 2) }),
  block("heatmap", numericGrid(number)),
  block("score-matrix", { ...numericGrid(nonnegative), max: positive }),
  block("histogram", { title: label, bins: array(object({ from: number, to: number,
    count: integer(0, L.magnitude) }), L.points) }),
  block("range", { title: label, items: array(object({ label, low: number, value: number, high: number }), 12) }),
  block("gauge", { title: label, min: number, max: number, value: number }, { unit: string(16) }),
  block("comparison", { title: label, options: array(label, 6, 2),
    features: array(object({ label, values: array(V.text, 6, 2) }), 12) }),
  block("timeline", { title: label, items: array(object({ label }, {
    detail, status: enumeration("pending", "active", "done", "error"),
  }), 12) }),
  block("group", { title: label, blocks }),
  block("section", { id, title: label, blocks }, { defaultOpen: flag }),
  block("tabs", { id, tabs: array(object({ id, label, blocks }), 6) }, { defaultTab: id }),
  block("math", { title: label, latex }, { explanation: detail }),
  block("derivation", { id, title: label, steps: array(object({ label, latex, explanation: detail }), L.derivationSteps) }),
  block("flowchart", { id, title: label,
    nodes: array(object({ id, label, kind: enumeration("start", "process", "decision", "end") }, { detail }), L.flowNodes),
    edges: array(object({ from: id, to: id }, { label }), L.flowEdges, 0) }),
  block("algorithm-trace", { id, title: label, pseudocode: array({ ...detail, pattern: "^[^\\r\\n]+(?![\\s\\S])" }, L.traceLines),
    frames: array(object({ label, line: integer(1, L.traceLines), state: array(traceState, L.traceValues), explanation: detail }), L.traceFrames) }),
  block("quiz", { id, title: label, question: detail, options: array(object({ id, label }), 8, 2), answerId: id, explanation: detail }),
  block("flashcard", { id, title: label, prompt: detail, answer: detail }),
  block("code", { text: string(L.text) }, { title: label }),
  block("diff", { text: string(L.text) }, { title: label }),
  block("form", { id, title: label, submitLabel: label, fields }),
  block("form", { id, title: label, previewOnly: literal(true), fields }),
  block("preview", { fieldId: id, label }),
);

export const genuiV2Parameters = object({ version: literal(2), title: label, summary: string(L.summary), blocks });
