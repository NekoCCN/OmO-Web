import { genuiSvg as svg } from "./genui-data.ts";
import type { GenuiV2Block } from "./genui-schema.ts";

type Flowchart = Extract<GenuiV2Block, { type: "flowchart" }>;
const width = 320, middle = width / 2, row = 88, top = 32;
const halfWidth = 72, halfHeight = 20, decisionHeight = 32, arrow = 7;

function short(text: string, limit: number): string {
  // Bound the visible labels in SVG; the parallel text list keeps the original strings.
  let result = "", used = 0;
  for (const glyph of text) {
    used += /^[ -~]$/u.test(glyph) ? 1 : 2;
    if (used > limit) return `${result}…`;
    result += glyph;
  }
  return result;
}

export function genuiFlowDiagram({ nodes, edges }: Flowchart) {
  const byId = new Map(nodes.map((node, index) => [node.id, { node, number: index + 1 }]));
  const next = new Map(nodes.map(node => [node.id, edges.filter(edge => edge.from === node.id).map(edge => edge.to)]));
  const order = new Map<string, number>();
  const start = nodes.find(node => node.kind === "start");
  const pending = start ? [start.id] : [];
  for (const id of pending) {
    if (order.has(id)) continue;
    order.set(id, order.size);
    for (const node of nodes) if (next.get(id)?.includes(node.id)) pending.push(node.id);
  }
  function reaches(from: string, to: string): boolean {
    const pending = [from], seen = new Set<string>();
    for (const id of pending) {
      if (id === to) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      pending.push(...(next.get(id) ?? []));
    }
    return false;
  }
  const diagram = svg("svg", { class: "genui-flow-diagram", viewBox: `0 0 ${width} ${top * 2 + (order.size - 1) * row}`,
    "aria-hidden": "true", focusable: "false" });
  const labels: SVGTextElement[] = [];
  const shapes = new Map<string, SVGGElement>();
  const forward = edges.filter(edge => (order.get(edge.from) ?? 0) < (order.get(edge.to) ?? 0));
  const left = edges.length - forward.length;
  let laneLeft = 0, laneRight = 0;
  const dense = edges.length > 8;
  for (const [index, edge] of edges.entries()) {
    const from = order.get(edge.from), to = order.get(edge.to);
    if (from === undefined || to === undefined) continue;
    const same = edges.filter(link => link.from === edge.from && link.to === edge.to);
    const direct = to === from + 1 && same.length === 1;
    const loop = to <= from && reaches(edge.to, edge.from);
    const y1 = top + from * row, y2 = top + to * row;
    const right = to > from;
    const side = right ? 1 : -1;
    const offset = same.length > 1 ? (same.indexOf(edge) / (same.length - 1) - .5) * halfHeight : 0;
    const height = (id: string) => byId.get(id)?.node.kind === "decision" ? decisionHeight : halfHeight;
    const xPort = (id: string, offset: number) => middle + side * (byId.get(id)?.node.kind === "decision"
      ? halfWidth * (1 - Math.abs(offset) / decisionHeight) : halfWidth);
    const sourceOffset = offset + (from === to ? -5 : 0);
    const targetOffset = offset + (from === to ? 5 : 0);
    const x1 = xPort(edge.from, sourceOffset), x2 = xPort(edge.to, targetOffset);
    const lane = right ? width - 22 - ++laneRight / (forward.length + 1) * 48 : 22 + ++laneLeft / (left + 1) * 48;
    const end = direct ? y2 - height(edge.to) : y2 + targetOffset;
    const d = direct ? `M${middle} ${y1 + height(edge.from)} V${end}` : `M${x1} ${y1 + sourceOffset} H${lane} V${end} H${x2}`;
    const points = direct ? `${middle},${end} ${middle - 4},${end - arrow} ${middle + 4},${end - arrow}` :
      `${x2},${end} ${x2 + side * arrow},${end - 4} ${x2 + side * arrow},${end + 4}`;
    const group = svg("g", { class: "genui-flow-link", "data-from": edge.from, "data-to": edge.to, "data-loop": String(loop) });
    group.append(svg("path", { d }), svg("polygon", { points }));
    diagram.append(group);
    if (edge.label || loop || dense) {
      const x = direct ? middle + 12 : right ? width - 5 : 5;
      const y = direct ? (y1 + y2) / 2 : y1 + (from === to ? halfHeight + 10 : right ? 24 : -22) + offset;
      const text = svg("text", { class: "genui-flow-edge-label", x, y, "text-anchor": !direct && right ? "end" : "start" });
      text.textContent = `${loop ? "↺ " : ""}${dense ? `E${index + 1}` : short(edge.label ?? "", 9)}`;
      labels.push(text);
    }
  }
  for (const [id, index] of order) {
    const entry = byId.get(id);
    if (!entry) continue;
    const { node, number } = entry;
    const y = top + index * row;
    const group = svg("g", { class: "genui-flow-shape", "data-node": id, "data-kind": node.kind });
    const outline = node.kind === "decision" ? svg("polygon", { points: `${middle},${-decisionHeight} ${middle + halfWidth},0 ${middle},${decisionHeight} ${middle - halfWidth},0` }) :
      svg("rect", { x: middle - halfWidth, y: -halfHeight, width: 2 * halfWidth, height: 2 * halfHeight,
        rx: node.kind === "process" ? 4 : halfHeight });
    const label = svg("text", { x: middle, y: 1, "text-anchor": "middle", "dominant-baseline": "middle" });
    const name = `${number} · ${node.label}`;
    label.textContent = short(name, 20);
    const selected = svg("text", { class: "genui-flow-selection", x: middle + halfWidth - 5, y: -halfHeight + 3, "text-anchor": "end" });
    selected.textContent = "✓";
    const tip = svg("title", {});
    tip.textContent = name;
    group.setAttribute("transform", `translate(0 ${y})`);
    group.append(tip, outline, label, selected);
    shapes.set(id, group);
    diagram.append(group);
  }
  diagram.append(...labels);
  return { diagram, dense, select(id: string) {
    for (const [candidate, shape] of shapes) shape.dataset.selected = String(candidate === id);
  } };
}
