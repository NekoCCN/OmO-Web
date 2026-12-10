import { button, el } from "./dom.ts";
import { tr } from "./locale.ts";
import type { GenuiV2Block } from "./genui-schema.ts";
import type { GenuiState } from "./genui-state.ts";
import { lesson } from "./genui-lesson-controls.ts";
import { genuiFlowDiagram } from "./genui-flow-diagram.ts";

const kind = { start: tr("起点", "Start"), process: tr("操作", "Process"), decision: tr("判断", "Decision"), end: tr("终点", "End") };

export function genuiFlowchart(block: Extract<GenuiV2Block, { type: "flowchart" }>, path: string, state: GenuiState): HTMLElement {
  const root = lesson(block.type, block.title);
  const map = el("ol", "genui-flow-map");
  const detail = el("div", "genui-lesson-work stack stack--tight");
  const title = el("strong", "genui-flow-current");
  title.setAttribute("role", "status");
  const note = el("p", "plain genui-lesson-detail");
  const branches = el("ul", "genui-flow-branches");
  const graph = genuiFlowDiagram(block);
  map.setAttribute("aria-label", tr("流程节点及连线", "Flowchart nodes and connections"));
  const nodes = new Map(block.nodes.map((node, index) => [node.id, { ...node, number: index + 1 }]));
  const links = new Map(block.nodes.map(node => [node.id, block.edges.flatMap((edge, index) => {
    const to = nodes.get(edge.to);
    return edge.from === node.id && to ? [{ ...edge, number: index + 1, target: `${to.number}. ${to.label}` }] : [];
  })]));
  const controls = new Map(block.nodes.map((node, index) => {
    const row = el("li", "genui-flow-node");
    const pick = button("", () => select(node.id), "genui-flow-pick");
    pick.dataset.node = node.id;
    const selected = el("span", "genui-flow-selected", " ✓");
    selected.setAttribute("aria-hidden", "true");
    const type = el("span", "genui-flow-kind", kind[node.kind]);
    type.append(selected);
    pick.append(el("span", "genui-flow-index numerical", String(index + 1)), el("span", "plain", node.label),
      type);
    const exits = el("ul", "genui-flow-exits");
    for (const edge of links.get(node.id) ?? []) {
      const edgeLabel = edge.label ? `${edge.label} → ${edge.target}` : `→ ${edge.target}`;
      exits.append(el("li", "plain", graph.dense ? `E${edge.number} · ${edgeLabel}` : edgeLabel));
    }
    row.append(pick);
    if (exits.childElementCount) row.append(exits);
    map.append(row);
    return [node.id, pick];
  }));
  function select(id: string, follow = false, save = true): void {
    const node = nodes.get(id);
    if (!node) return;
    for (const [candidate, pick] of controls) pick.setAttribute("aria-pressed", String(candidate === id));
    graph.select(id);
    title.textContent = `${node.number}. ${node.label}`;
    note.hidden = !node.detail;
    note.textContent = node.detail ?? "";
    branches.replaceChildren(...(links.get(id) ?? []).map(edge => {
      const row = el("li");
      const branch = button(edge.label ? `${edge.label} → ${edge.target}` : `${tr("前往", "Go to")} ${edge.target}`,
        () => select(edge.to, true), "genui-flow-branch");
      branch.dataset.edge = edge.to;
      row.append(branch);
      return row;
    }));
    branches.hidden = !branches.childElementCount;
    if (save) state.edit(path, id);
    if (follow) controls.get(id)?.focus();
  }
  const stored = state.local(path);
  const start = block.nodes.find(node => node.kind === "start");
  if (start) select(typeof stored === "string" ? stored : start.id, false, false);
  detail.append(title, note, branches);
  root.append(graph.diagram, map, detail);
  return root;
}
