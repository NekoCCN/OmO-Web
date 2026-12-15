import { expect, test } from "bun:test";
import { genuiV2Fallback } from "../native/web-genui-v2-fallback.mjs";
import { parseGenuiV2Surface } from "../native/web-genui-v2.mjs";
import { parseGenuiSurface } from "../src/web/genui-schema.ts";

const sequence = {
  type: "sequence",
  id: "tls-handshake",
  title: "TLS 1.3 handshake",
  participants: ["Client", "Server", "CA"],
  steps: [
    { from: "Client", to: "Server", label: "ClientHello", explanation: "Client proposes cipher suites and a key share." },
    { from: "Server", to: "Client", label: "ServerHello + Certificate", explanation: "Server selects parameters and sends its certificate." },
    { from: "Client", to: "CA", label: "Verify chain", explanation: "Client checks the certificate against trusted roots." },
    { from: "Client", to: "Client", label: "Derive session keys", explanation: "Client computes traffic keys locally." },
  ],
} as const;

const snapshot = {
  type: "snapshot",
  id: "ring-buffer",
  title: "Ring buffer slots",
  labels: ["slot0", "slot1", "slot2", "slot3"],
  frames: [
    { label: "Initial empty buffer", values: ["", "", "", ""], active: [], explanation: "All four slots start empty." },
    { label: "Push A and B", values: ["A", "B", "", ""], active: [0, 1], explanation: "Write head advances across slots 0 and 1." },
    { label: "Pop A, push C", values: ["", "B", "C", ""], active: [2], explanation: "Slot 0 is freed and slot 2 receives C." },
  ],
} as const;

const experiment = {
  type: "experiment",
  id: "cooling-curve",
  title: "Discrete cooling measurements",
  parameter: "Elapsed minutes",
  outputs: ["Core °C", "Ambient °C"],
  samples: [
    { input: -2.5, values: [92.4, 21.0], explanation: "Pre-test baseline before timer zero." },
    { input: 0, values: [88.0, 21.0], explanation: "Initial sample at timer start." },
    { input: 5, values: [71.5, 21.2], explanation: "Rapid heat loss during the first five minutes." },
    { input: 10, values: [59.1, 21.3], explanation: "Cooling rate slows as the temperature gap narrows." },
  ],
} as const;

const packet = (blocks: readonly unknown[]) => ({
  version: 2,
  title: "Interactive exploration",
  summary: "Trace messages, inspect state frames, and compare discrete samples.",
  blocks,
});

test("accepts sequence, snapshot, and experiment in both Native and Web", () => {
  for (const block of [sequence, snapshot, experiment]) {
    expect<unknown>(parseGenuiV2Surface(packet([block]))).toEqual(packet([block]));
    expect<unknown>(parseGenuiSurface(packet([block]))).toEqual(packet([block]));
  }
  const combined = packet([
    sequence,
    snapshot,
    experiment,
    {
      type: "form",
      id: "controls",
      title: "View controls",
      previewOnly: true,
      fields: [{ type: "toggle", id: "showNotes", label: "Show notes", default: true }],
    },
    {
      type: "section",
      id: "extra",
      title: "Nested sequence",
      visibleWhen: { fieldId: "showNotes", op: "eq", value: true },
      blocks: [{ ...sequence, id: "nested-sequence" }],
    },
  ]);
  expect<unknown>(parseGenuiV2Surface(combined)).toEqual(combined);
  expect<unknown>(parseGenuiSurface(combined)).toEqual(combined);
});

test("accepts boundary sizes and valid edge shapes for exploration blocks", () => {
  const maxSequence = {
    type: "sequence",
    id: "max-seq",
    title: "Max sequence",
    participants: ["P1", "P2", "P3", "P4", "P5", "P6"],
    steps: Array.from({ length: 24 }, (_, i) => ({
      from: `P${(i % 6) + 1}`,
      to: `P${((i + 1) % 6) + 1}`,
      label: `Step ${i + 1}`,
      explanation: `Explanation ${i + 1}`,
    })),
  };
  const minMaxSnapshot = {
    type: "snapshot",
    id: "max-snap",
    title: "Wide snapshot",
    labels: Array.from({ length: 16 }, (_, i) => `c${i}`),
    frames: Array.from({ length: 24 }, (_, f) => ({
      label: `Frame ${f + 1}`,
      values: Array.from({ length: 16 }, (_, c) => (c === f % 16 ? "hit" : "")),
      active: f % 2 === 0 ? [] : [f % 16, (f + 3) % 16],
      explanation: `Frame explanation ${f + 1}`,
    })),
  };
  const maxExperiment = {
    type: "experiment",
    id: "max-exp",
    title: "Wide experiment",
    parameter: "Step",
    outputs: ["O1", "O2", "O3", "O4", "O5", "O6"],
    samples: Array.from({ length: 24 }, (_, i) => ({
      input: i - 10,
      values: [i, i + 1, i + 2, i + 3, i + 4, i + 5],
      explanation: `Sample ${i + 1}`,
    })),
  };

  for (const block of [maxSequence, minMaxSnapshot, maxExperiment]) {
    expect<unknown>(parseGenuiV2Surface(packet([block]))).toEqual(packet([block]));
  }
});

test("fallback preserves every participant, step, frame, active state, sample, and explanation", () => {
  const surface = parseGenuiV2Surface(packet([sequence, snapshot, experiment]));
  expect(surface).toBeDefined();
  if (!surface) throw new Error("Exploration blocks did not parse");
  const text = genuiV2Fallback(surface);
  const inventory = [
    sequence.title,
    ...sequence.participants,
    ...sequence.steps.flatMap(step => [step.from, step.to, step.label, step.explanation]),
    "Client → Server: ClientHello",
    snapshot.title,
    ...snapshot.labels,
    ...snapshot.frames.flatMap(frame => [frame.label, frame.explanation, ...frame.values.filter(Boolean)]),
    "[active]",
    experiment.title,
    experiment.parameter,
    ...experiment.outputs,
    ...experiment.samples.flatMap(sample => [String(sample.input), ...sample.values.map(String), sample.explanation]),
  ];
  for (const item of inventory) expect(text).toContain(item);
});

test("exploration blocks retain all meaningful text instead of truncating when paired with large charts", () => {
  const categories = Array.from({ length: 32 }, (_, i) => `District ${i} ${"区".repeat(38)}`);
  const chart = {
    type: "chart",
    chart: "line",
    title: "Scores",
    categories,
    series: ["A", "B", "C", "D"].map(label => ({ label, values: categories.map((_, i) => i) })),
  };
  const encoder = new TextEncoder();
  for (const [block, needle] of [
    [sequence, sequence.steps[3].explanation],
    [snapshot, snapshot.frames[2].explanation],
    [experiment, experiment.samples[3].explanation],
  ] as const) {
    const surface = parseGenuiV2Surface(packet([chart, block]));
    expect(surface).toBeDefined();
    if (!surface) throw new Error("Expected mixed exploration packet to parse");
    const result = genuiV2Fallback(surface);
    expect(result).not.toContain("[More data in the GenUI card]");
    expect(result).toContain(needle);
    expect(encoder.encode(result).length).toBeLessThanOrEqual(16 * 1024);
  }
});

test("rejects invalid sequence contracts and unsafe text", () => {
  const invalidBlocks: unknown[] = [
    { ...sequence, id: undefined },
    { ...sequence, id: "constructor" },
    { ...sequence, title: "   " },
    { ...sequence, participants: ["Client"] },
    { ...sequence, participants: ["P1", "P2", "P3", "P4", "P5", "P6", "P7"] },
    { ...sequence, participants: ["Client", "Client"] },
    { ...sequence, participants: ["Client", " Client "] },
    { ...sequence, steps: [] },
    { ...sequence, steps: Array(25).fill(sequence.steps[0]) },
    { ...sequence, steps: [{ ...sequence.steps[0], from: "Proxy" }] },
    { ...sequence, steps: [{ ...sequence.steps[0], to: "Database" }] },
    { ...sequence, steps: [{ from: "Client", to: "Server", label: "Ping" }] },
    { ...sequence, steps: [{ ...sequence.steps[0], explanation: "<script>alert(1)</script>" }] },
    { ...sequence, steps: [{ ...sequence.steps[0], label: "[click](relative)" }] },
    { ...sequence, participants: ["Client", "https://example.org"] },
    { ...sequence, extra: true },
  ];
  for (const block of invalidBlocks) {
    expect(parseGenuiV2Surface(packet([block])), JSON.stringify(block)).toBeUndefined();
    expect(parseGenuiSurface(packet([block])), JSON.stringify(block)).toBeUndefined();
  }
  expect(parseGenuiV2Surface(packet([sequence, { ...sequence }]))).toBeUndefined();
});

test("rejects invalid snapshot contracts and unsafe text", () => {
  const invalidBlocks: unknown[] = [
    { ...snapshot, id: undefined },
    { ...snapshot, title: "" },
    { ...snapshot, labels: [] },
    { ...snapshot, labels: Array.from({ length: 17 }, (_, i) => `s${i}`) },
    { ...snapshot, labels: ["slot0", "slot0"] },
    { ...snapshot, labels: ["slot0", " slot0 "] },
    { ...snapshot, frames: [] },
    { ...snapshot, frames: Array(25).fill(snapshot.frames[0]) },
    { ...snapshot, frames: [{ ...snapshot.frames[0], values: ["A", "B", "C"] }] },
    { ...snapshot, frames: [{ ...snapshot.frames[0], values: ["A", "B", "C", "D", "E"] }] },
    { ...snapshot, frames: [{ ...snapshot.frames[0], active: [1, 1] }] },
    { ...snapshot, frames: [{ ...snapshot.frames[0], active: [-1] }] },
    { ...snapshot, frames: [{ ...snapshot.frames[0], active: [0.5] }] },
    { ...snapshot, frames: [{ ...snapshot.frames[0], active: [4] }] },
    { ...snapshot, frames: [{ ...snapshot.frames[0], values: ["<img src=x>", "", "", ""] }] },
    { ...snapshot, frames: [{ ...snapshot.frames[0], explanation: "Read //localhost/secret" }] },
    { ...snapshot, labels: ["slot0", "\u202eslot1"] },
    { ...snapshot, extra: "nope" },
  ];
  for (const block of invalidBlocks) {
    expect(parseGenuiV2Surface(packet([block])), JSON.stringify(block)).toBeUndefined();
    expect(parseGenuiSurface(packet([block])), JSON.stringify(block)).toBeUndefined();
  }
});

test("rejects invalid experiment contracts, interpolation fields, and unsafe text", () => {
  const invalidBlocks: unknown[] = [
    { ...experiment, id: undefined },
    { ...experiment, title: "\t" },
    { ...experiment, parameter: "" },
    { ...experiment, outputs: [] },
    { ...experiment, outputs: ["O1", "O2", "O3", "O4", "O5", "O6", "O7"] },
    { ...experiment, outputs: ["Core °C", "Core °C"] },
    { ...experiment, outputs: ["Core °C", " Core °C "] },
    { ...experiment, samples: [] },
    { ...experiment, samples: [experiment.samples[0]] },
    { ...experiment, samples: Array.from({ length: 25 }, (_, i) => ({ input: i, values: [i, i], explanation: `S${i}` })) },
    { ...experiment, samples: [{ input: 0, values: [1, 2], explanation: "First" }, { input: 0, values: [3, 4], explanation: "Equal" }] },
    { ...experiment, samples: [{ input: -0, values: [1, 2], explanation: "Neg zero" }, { input: 0, values: [3, 4], explanation: "Zero" }] },
    { ...experiment, samples: [{ input: 5, values: [1, 2], explanation: "High" }, { input: 2, values: [3, 4], explanation: "Lower" }] },
    { ...experiment, samples: [{ input: 0, values: [1], explanation: "Too narrow" }, { input: 1, values: [2, 3], explanation: "Ok" }] },
    { ...experiment, samples: [{ input: 0, values: [1, 2, 3], explanation: "Too wide" }, { input: 1, values: [2, 3], explanation: "Ok" }] },
    { ...experiment, samples: [{ input: Number.NaN, values: [1, 2], explanation: "NaN" }, { input: 1, values: [2, 3], explanation: "Ok" }] },
    { ...experiment, samples: [{ input: 0, values: [1, 1e13], explanation: "Too big" }, { input: 1, values: [2, 3], explanation: "Ok" }] },
    { ...experiment, interpolate: true },
    { ...experiment, expression: "90 - 2 * x" },
    { ...experiment, samples: [{ ...experiment.samples[0], formula: "x^2" }, experiment.samples[1]] },
    { ...experiment, parameter: "https://example.org" },
    { ...experiment, samples: [{ ...experiment.samples[0], explanation: "<svg onload=alert(1)>" }, experiment.samples[1]] },
  ];
  for (const block of invalidBlocks) {
    expect(parseGenuiV2Surface(packet([block])), JSON.stringify(block)).toBeUndefined();
    expect(parseGenuiSurface(packet([block])), JSON.stringify(block)).toBeUndefined();
  }
});
