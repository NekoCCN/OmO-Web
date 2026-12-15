import { button, el } from "./dom.ts";
import { genuiSvg as svg } from "./genui-data.ts";
import { lesson } from "./genui-lesson-controls.ts";
import type { GenuiV2Block } from "./genui-schema.ts";
import type { GenuiState } from "./genui-state.ts";
import { tr } from "./locale.ts";

type Diagram = Extract<GenuiV2Block, { type: "number-line" | "fraction" | "coordinate" | "bitfield" | "waveform" | "balance" }>;
type Block<T extends Diagram["type"]> = Extract<Diagram, { type: T }>;

function plot(width: number, height: number) {
  return svg("svg", { viewBox: `0 0 ${width} ${height}`, "aria-hidden": "true", focusable: "false" });
}

function text(x: number, y: number, value: string) {
  const label = svg("text", { x, y, "text-anchor": "middle", "dominant-baseline": "central" });
  label.textContent = value;
  return label;
}

function numberLine(root: HTMLElement, { min, max, points }: Block<"number-line">) {
  // Only the numbered callouts change lanes. Every tick stays at its exact position.
  const ends: number[] = [];
  const marks = [...points].sort((a, b) => a.value - b.value).map(point => {
    const x = 16 + 288 * ((point.value - min) / (max - min));
    let lane = 0;
    while (x - ends[lane] < 28) lane++;
    ends[lane] = x;
    return { ...point, x, lane };
  });
  const baseline = 24 * ends.length + 12;
  const graph = plot(320, baseline + 12);
  graph.append(svg("path", { d: `M16 ${baseline}h288 M16 ${baseline - 8}v16 M304 ${baseline - 8}v16` }));
  const bounds = el("div", "diagram-row numerical muted small");
  bounds.append(el("span", "", String(min)), el("span", "", String(max)));
  const legend = el("div", "diagram-key numerical small");
  for (const [i, { x, lane, label, value }] of marks.entries()) {
    const y = 12 + 24 * lane;
    graph.append(svg("path", { class: "diagram-guide", d: `M${x} ${y}V${baseline}` }),
      svg("circle", { cx: x, cy: baseline, r: 4 }));
    const key = el("span", "plain", `${i + 1} · ${label}: ${value}`);
    legend.append(key);
  }
  marks.forEach(({ x, lane }, i) => graph.append(text(x, 12 + 24 * lane, String(i + 1))));
  root.append(graph, bounds, legend);
}

function fraction(root: HTMLElement, { numerator, denominator, caption }: Block<"fraction">) {
  const strip = el("div", "diagram-fraction");
  strip.setAttribute("aria-hidden", "true");
  for (let i = 0; i < denominator; i++) strip.append(el("span", i < numerator ? "diagram-filled" : ""));
  root.append(el("strong", "diagram-total numerical", `${numerator} / ${denominator}`), strip, el("p", "plain", caption));
}

function selector(path: string, state: GenuiState, labels: string[], paint: (index: number) => void) {
  const options = el("div", "genui-explore-options numerical");
  const buttons = labels.map((label, i) => button(label, () => {
    state.edit(path, i);
    select(i);
  }));
  function select(index: number) {
    buttons.forEach((pick, i) => pick.setAttribute("aria-pressed", String(i === index)));
    paint(index);
  }
  options.append(...buttons);
  const saved = state.local(path);
  select(typeof saved === "number" && buttons[saved] ? saved : 0);
  return options;
}

function coordinate(root: HTMLElement, { points }: Block<"coordinate">, path: string, state: GenuiState) {
  const graph = plot(320, 208);
  function axis(values: number[], start: number, end: number) {
    const low = Math.min(0, ...values), high = Math.max(0, ...values);
    return (value: number) => low === high ? (start + end) / 2 : start + (end - start) * ((value - low) / (high - low));
  }
  const x = axis(points.map(p => p.x), 28, 292), y = axis(points.map(p => p.y), 180, 28);
  graph.append(svg("path", { d: `M12 ${y(0)}H308 M${x(0)} 12V196` }),
    text(310, y(0) - 12, "x"), text(x(0) + 12, 10, "y"), text(x(0) - 12, y(0) + 12, "0"));
  const guide = svg("path", { class: "diagram-guide" });
  const ring = svg("circle", { class: "diagram-ring", r: 10 });
  graph.append(guide, ...points.map(p => svg("circle", { cx: x(p.x), cy: y(p.y), r: 5 })), ring);
  const options = selector(path, state, points.map(p => `${p.label} (${p.x}, ${p.y})`), index => {
    const point = points[index];
    const cx = x(point.x), cy = y(point.y);
    ring.setAttribute("cx", String(cx));
    ring.setAttribute("cy", String(cy));
    guide.setAttribute("d", `M${x(0)} ${cy}H${cx}V${y(0)}`);
  });
  root.append(graph, options);
}

function bitfield(root: HTMLElement, { fields }: Block<"bitfield">, path: string, state: GenuiState) {
  const detail = el("p", "plain genui-lesson-work");
  detail.setAttribute("role", "status");
  let position = fields.reduce((sum, field) => sum + field.bits.length, 0);
  const ranges = fields.map(({ bits }) => {
    const high = position - 1;
    position -= bits.length;
    return bits.length === 1 ? String(high) : `${high}…${position}`;
  });
  const options = selector(path, state, fields.map(field => field.label), index => {
    detail.textContent = fields[index].detail;
  });
  fields.forEach(({ bits }, i) => {
    const pick = options.children[i];
    pick.prepend(el("span", "small", tr(`位 ${ranges[i]}`, `Bits ${ranges[i]}`)));
    pick.append(el("strong", "diagram-bits", bits));
  });
  root.append(options, detail);
}

function waveform(root: HTMLElement, { signals }: Block<"waveform">, path: string, state: GenuiState) {
  const count = signals[0].bits.length;
  const stack = el("div", "genui-lesson-work stack stack--tight");
  const cursors = signals.map(({ label, bits }) => {
    const graph = plot(count, 4);
    graph.setAttribute("preserveAspectRatio", "none");
    const cursor = svg("rect", { width: 1, height: 4 });
    const wave = [...bits].map((bit, i) => `${i ? "V" : "M0 "}${bit === "1" ? 1 : 3}h1`).join("");
    graph.append(cursor, svg("path", { d: wave }));
    const row = el("div", "diagram-row small");
    row.append(el("strong", "plain", label), el("span", "diagram-bits", bits));
    stack.append(row, graph);
    return cursor;
  });
  const detail = el("p", "plain numerical small");
  detail.setAttribute("role", "status");
  const labels = Array.from({ length: count }, (_, i) => `t${i}`);
  const options = selector(path, state, labels, index => {
    cursors.forEach(cursor => cursor.setAttribute("x", String(index)));
    detail.textContent = `${labels[index]} · ${signals.map(s => `${s.label} = ${s.bits[index]}`).join(" · ")}`;
  });
  root.append(stack, options, detail);
}

function balance(root: HTMLElement, { left, right, caption }: Block<"balance">) {
  const total = (items: typeof left) => items.reduce((sum, item) => sum + item.value, 0);
  const a = total(left), b = total(right);
  const operator = a === b ? "=" : a > b ? ">" : "<";
  root.append(el("strong", "diagram-total numerical", `${a} ${operator} ${b}`));
  for (const [side, items, sum] of [[tr("左侧", "Left"), left, a], [tr("右侧", "Right"), right, b]] as const) {
    const track = plot(100, 1);
    track.setAttribute("preserveAspectRatio", "none");
    track.append(svg("rect", { width: 100 * (sum / Math.max(a, b)), height: 1 }));
    const row = el("div", "diagram-row small numerical");
    row.append(el("span", "plain", `${side} · ${items.map(item => `${item.label} ${item.value}`).join(" + ")}`),
      el("strong", "", String(sum)));
    root.append(row, track);
  }
  root.append(el("p", "plain", caption));
}

export function genuiDiagrams(block: Diagram, path: string, state: GenuiState): HTMLElement {
  const root = lesson(block.type, block.title);
  root.dataset.atlas = block.type;
  root.classList.add("genui-diagram");
  switch (block.type) {
    case "number-line": numberLine(root, block); break;
    case "fraction": fraction(root, block); break;
    case "coordinate": coordinate(root, block, path, state); break;
    case "bitfield": bitfield(root, block, path, state); break;
    case "waveform": waveform(root, block, path, state); break;
    case "balance": balance(root, block); break;
  }
  return root;
}
