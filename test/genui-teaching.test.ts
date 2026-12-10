import { expect, test } from "bun:test";
import { genuiV2Fallback } from "../native/web-genui-v2-fallback.mjs";
import { parseGenuiV2Surface } from "../native/web-genui-v2.mjs";
import { parseGenuiSurface } from "../src/web/genui-schema.ts";
import { teachingCatalog } from "./genui-teaching-fixture.ts";

const [math, derivation, flowchart, trace, quiz, flashcard] = teachingCatalog.blocks;
const packet = (block: unknown) => ({ ...teachingCatalog, blocks: [block] });

test.each(teachingCatalog.blocks.map(block => [block.type, block] as const))("accepts %s in both Native and Web", (_type, block) => {
  expect<unknown>(parseGenuiV2Surface(packet(block))).toEqual(packet(block));
  expect<unknown>(parseGenuiSurface(packet(block))).toEqual(packet(block));
});

test("the standalone teaching fixture leaves room for the Native smoke note form and preview", () => {
  const combined = { ...teachingCatalog, blocks: [...teachingCatalog.blocks,
    { type: "form", id: "smoke-notes", title: "Course notes", previewOnly: true,
      fields: [{ type: "textarea", id: "note", label: "Note" }] },
    { type: "preview", fieldId: "note", label: "Note preview" },
  ] } as const;
  expect(combined.blocks).toHaveLength(8);
  expect<unknown>(parseGenuiV2Surface(combined)).toEqual(combined);
  expect<unknown>(parseGenuiSurface(combined)).toEqual(combined);
});

test("fallback contains every derivation, node, directed branch, pseudocode line, frame and answer", () => {
  const surface = parseGenuiV2Surface(teachingCatalog);
  expect(surface).toBeDefined();
  if (!surface) throw new Error("Teaching Lab did not parse");
  const text = genuiV2Fallback(surface);
  const inventory = [math.latex, math.explanation, ...derivation.steps.flatMap(({ label, latex, explanation }) => [label, latex, explanation]),
    ...flowchart.nodes.flatMap(node => [node.id, node.label, node.kind, ...("detail" in node ? [node.detail] : [])]),
    "opened → check", "check → merge (Pass)", "check → fix (Fail)", "fix → check (Rerun)", ...trace.pseudocode,
    ...trace.frames.flatMap(frame => [frame.label, `line ${frame.line}`, frame.explanation, ...frame.state.map(item => item.label)]),
    "[2, 5, 7, 11, 19]", "mid: 3", "a[mid]: 11", quiz.question, "Answer: 6", quiz.explanation, flashcard.prompt, flashcard.answer];
  for (const item of inventory) expect(text).toContain(item);
});

test("a teaching packet keeps its final answer even if readable fallback formatting crosses the byte ceiling", () => {
  const categories = Array.from({ length: 32 }, (_, i) => `District ${i} ${"区".repeat(38)}`);
  const chart = { type: "chart", chart: "line", title: "Scores", categories,
    series: ["A", "B", "C", "D"].map(label => ({ label, values: categories.map((_, i) => i) })) };
  const payload = { ...teachingCatalog, blocks: [chart, flashcard] };
  const encoder = new TextEncoder();
  const surface = parseGenuiV2Surface(payload);
  if (!surface) throw new Error("Expected mixed teaching packet to parse");
  const result = genuiV2Fallback(surface);
  expect(result).not.toContain("[More data in the GenUI card]");
  expect(result).toContain(flashcard.answer);
  expect(encoder.encode(result).length).toBeLessThanOrEqual(16 * 1024);
});

test("validates directed endpoints, node kinds and labelled decision choices without banning loops", () => {
  expect(parseGenuiV2Surface(packet(flowchart))).toBeDefined();
  for (const changed of [
    { nodes: [...flowchart.nodes, flowchart.nodes[0]] },
    { nodes: [...flowchart.nodes, { id: "unused", label: "Unreachable", kind: "end" }] },
    { nodes: [...flowchart.nodes, { id: "start2", label: "Duplicate start", kind: "start" }] },
    { edges: [...flowchart.edges.slice(0, 3), { from: "fix", to: "missing" }] },
    { edges: [...flowchart.edges, flowchart.edges[1]] },
    { edges: [...flowchart.edges, { from: "merge", to: "opened" }] },
    { edges: [flowchart.edges[0], { from: "check", to: "merge" }, ...flowchart.edges.slice(2)] },
    { edges: [flowchart.edges[0], { from: "check", to: "merge", label: "FAIL" }, ...flowchart.edges.slice(2)] },
  ]) expect(parseGenuiV2Surface(packet({ ...flowchart, ...changed }))).toBeUndefined();
});

test("rejects invalid teaching bounds, active content and out-of-schema execution fields", () => {
  expect(parseGenuiV2Surface(packet({ ...math, latex: "\\notALaTeXCommand{" }))).toBeDefined();
  expect(parseGenuiV2Surface(packet({ ...math, latex: "x".repeat(1024) }))).toBeDefined();
  for (const block of [
    { ...math, latex: "x".repeat(1025) },
    ...[String.raw`\href{/relative}{Click}`, String.raw`\includegraphics{picture.png}`, String.raw`\url{www.example.com}`,
      String.raw`\def\x{\x}\x`, String.raw`\htmlId{made-up}{x}`, "<img src=x>", "\u202e12"].map(latex => ({ ...math, latex })),
    { ...derivation, steps: Array(13).fill(derivation.steps[0]) },
    { ...derivation, steps: [{ ...derivation.steps[0], latex: String.raw`\htmlClass{custom}{x}` }] },
    { ...flowchart, nodes: Array(13).fill(flowchart.nodes[0]) },
    { ...flowchart, edges: Array(25).fill(flowchart.edges[0]) },
    { ...flowchart, nodes: [{ ...flowchart.nodes[0], detail: "[click](relative)" }, ...flowchart.nodes.slice(1)] },
    { ...trace, pseudocode: ["let i = 0\nreturn i"] },
    { ...trace, pseudocode: Array(17).fill(trace.pseudocode[0]) },
    { ...trace, frames: Array(17).fill(trace.frames[0]) },
    { ...trace, frames: [{ ...trace.frames[0], line: 5 }] },
    { ...trace, frames: [{ ...trace.frames[0], state: [{ label: "a", value: Array(17).fill(0) }] }] },
    { ...trace, frames: [{ ...trace.frames[0], state: [{ label: "a", value: 0 }, { label: "a", value: 1 }] }] },
    { ...trace, execute: "eval" }, { ...quiz, answerId: "missing" }, { ...quiz, options: [quiz.options[0], quiz.options[0]] },
    { ...flashcard, answer: "https://example.org" },
  ]) expect(parseGenuiSurface(packet(block))).toBeUndefined();
});
