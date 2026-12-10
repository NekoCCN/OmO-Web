import { expect, test } from "bun:test";
import { genuiV2InitialFormState, matchesGenuiV2Condition, parseGenuiSurface, parseGenuiV2FormState } from "../src/web/genui-schema.ts";

const fields = [
  { type: "select", id: "region", label: "Region", options: [{ value: "east", label: "East" }], default: "east" },
  { type: "slider", id: "score", label: "Minimum score", min: 0, max: 10, step: 2, default: 4 },
  { type: "toggle", id: "compare", label: "Compare", default: false },
];
const form = { type: "form", id: "filters", title: "Filters", submitLabel: "Add filters to draft", fields };
const table = { type: "table", columns: ["Region", "Score"], rows: [["east", "8"]], rowDetails: ["Eight checks passed"],
  searchable: true, sortable: true, filter: { fieldId: "region", column: 0 } };
const visibleWhen = { fieldId: "score", op: "gte", value: 4 };
const surface = (blocks: readonly unknown[]) => ({ version: 2, title: "Release status", summary: "Regional scorecard", blocks });
const dashboard = surface([
  { type: "metrics", items: [{ label: "Approved", value: 8, detail: "Of ten" }] },
  { type: "chart", chart: "bar", title: "Scores", categories: ["East", "West"], series: [{ label: "Passed", values: [8, 6] }] },
  { type: "code", text: "if (count < total && ready) proceed();" },
  { type: "tabs", id: "views", tabs: [{ id: "detail", label: "Details", blocks: [table] },
    { id: "summary", label: "Summary", blocks: [{ type: "preview", fieldId: "score", label: "Current minimum", visibleWhen }] }] },
  form,
]);

test("accepts a v2 dashboard with nested blocks, forward field references and typed data", () => {
  expect<unknown>(parseGenuiSurface(dashboard)).toEqual(dashboard);
});

test("v2 rejects unsafe text, active properties and invalid field/shape relationships", () => {
  for (const [reason, blocks] of Object.entries({
    html: [{ type: "text", text: "Look <img src=x>" }],
    script: [{ type: "code", text: "<script>run()</script>" }],
    markdownUrl: [{ type: "text", text: "Open [details](/local/path)" }],
    downloadUrl: [{ type: "text", text: "Download //example.invalid/file" }],
    internalUrl: [{ type: "text", text: "Download //localhost/file" }],
    url: [{ type: "text", text: "Use HTTPS://example.invalid/path" }],
    urlScheme: [{ type: "text", text: "JaVaScRiPt:alert(1)" }],
    unknown: [{ ...table, onSelect: "submit" }],
    shape: [{ ...table, rowDetails: [] }],
    missingField: [{ ...table, filter: { fieldId: "unknown", column: 0 } }, form],
    filterColumn: [{ ...table, filter: { fieldId: "region", column: 2 } }, form],
    filterType: [{ ...table, filter: { fieldId: "score", column: 0 } }, form],
    operator: [{ type: "text", text: "Status", visibleWhen: { ...visibleWhen, op: "eval" } }, form],
    comparison: [{ type: "text", text: "Status", visibleWhen: { ...visibleWhen, value: "4" } }, form],
    conditionalForm: [{ type: "group", title: "Hidden", blocks: [form], visibleWhen }],
    repeatedField: [form, { ...form, id: "other" }],
    repeatedBlock: [form, { type: "text", id: "filters", text: "Status" }],
    badDefault: [{ ...form, fields: [{ ...fields[0], default: "west" }] }],
    badStep: [{ ...form, fields: [{ ...fields[1], default: 3 }] }],
    reversedRange: [{ ...form, fields: [{ ...fields[1], min: 10, max: 0 }] }],
    invalidDate: [{ ...form, fields: [{ type: "date", id: "day", label: "Day", default: "2025-02-29" }] }],
    chartLength: [{ type: "chart", chart: "line", title: "Scores", categories: ["East", "West"], series: [{ label: "Score", values: [8] }] }],
    chartPoints: [{ type: "chart", chart: "scatter", title: "Scores", categories: ["East"], series: [{ label: "Score", values: [[8, 4]] }] }],
    duplicateTabs: [{ type: "tabs", id: "tabs", tabs: Array(2).fill({ id: "pane", label: "Pane", blocks: [{ type: "text", text: "Valid" }] }) }],
  })) expect(parseGenuiSurface(surface(blocks)), reason).toBeUndefined();
});

test("v2 enforces raw UTF-8 bytes, total blocks and nested depth before projection", () => {
  const leaf = { type: "text", text: "A check" };
  const group = (blocks: unknown[]) => ({ type: "group", title: "Checks", blocks });
  const encoder = new TextEncoder();
  const blocks = Array.from({ length: 3 }, () => ({ ...leaf, text: "界".repeat(1700) }));
  const tail = { ...leaf, text: "" };
  const input = surface([...blocks, tail]);
  tail.text = "x".repeat(16 * 1024 - encoder.encode(JSON.stringify(input)).length);
  expect<unknown>(parseGenuiSurface(input)).toEqual(input);
  tail.text += "x";
  expect(parseGenuiSurface(input), "raw UTF-8 bytes").toBeUndefined();
  expect<unknown>(parseGenuiSurface(surface([group(Array(11).fill(leaf)), group(Array(11).fill(leaf))]))).toEqual(
    surface([group(Array(11).fill(leaf)), group(Array(11).fill(leaf))]));
  expect(parseGenuiSurface(surface([group(Array(11).fill(leaf)), group(Array(12).fill(leaf))])), "total blocks").toBeUndefined();
  const depthFour = group([group([group([leaf])])]);
  expect<unknown>(parseGenuiSurface(surface([depthFour]))).toEqual(surface([depthFour]));
  expect(parseGenuiSurface(surface([group([depthFour])])), "depth").toBeUndefined();
  const manyFields = (id: string, count: number) => ({ ...form, id,
    fields: Array.from({ length: count }, (_, i) => ({ type: "text", id: `${id}_${i}`, label: "Note" })) });
  expect(parseGenuiSurface(surface([manyFields("a", 12), manyFields("b", 12)]))?.version).toBe(2);
  expect(parseGenuiSurface(surface([manyFields("a", 12), manyFields("b", 12), manyFields("c", 1)])), "total fields").toBeUndefined();
});

test("restores only declared typed form values and evaluates visibility without coercion", () => {
  const parsed = parseGenuiSurface(dashboard);
  if (parsed?.version !== 2) throw new Error("dashboard did not parse");
  const condition = { fieldId: "score", op: "gte", value: 4 } as const;
  const defaults = genuiV2InitialFormState(parsed);
  expect(Object.entries(defaults)).toEqual([["region", "east"], ["score", 4], ["compare", false]]);
  expect(matchesGenuiV2Condition(condition, defaults)).toBe(true);
  const edits = parseGenuiV2FormState(parsed, { score: 2 });
  if (!edits) throw new Error("valid score edit failed to restore");
  expect(matchesGenuiV2Condition(condition, edits)).toBe(false);
  expect(matchesGenuiV2Condition({ ...condition, op: "ne" }, {})).toBe(false);
  expect(matchesGenuiV2Condition(condition, { score: "10" })).toBe(false);
  for (const bad of [{ region: "west" }, { score: "4" }, { score: 3 }, { score: 12 }, { compare: 0 }, { undeclared: "x" }])
    expect(parseGenuiV2FormState(parsed, bad), JSON.stringify(bad)).toBeUndefined();
});
