import { button, el } from "./dom.ts";
import type { GenuiV2Block } from "./genui-schema.ts";
import type { GenuiState } from "./genui-state.ts";
import { tr } from "./locale.ts";

type Relation = Extract<GenuiV2Block, { type: "tree" | "layers" | "cycle" | "cause-effect" | "analogy" | "venn" }>;

function entry(label: string, detail: string): HTMLElement {
  const body = el("div", "genui-entry-body");
  body.append(el("strong", "plain", label), el("p", "plain muted small", detail));
  return body;
}

function tree({ nodes }: Extract<Relation, { type: "tree" }>): HTMLElement {
  let cursor = 0;
  function branch(depth: number): HTMLElement {
    const list = el("ul", "relation-tree");
    while (cursor < nodes.length && nodes[cursor].depth >= depth) {
      const node = nodes[cursor++];
      const row = el("li");
      row.append(entry(node.label, node.detail));
      if (nodes[cursor]?.depth > node.depth) row.append(branch(nodes[cursor].depth));
      list.append(row);
    }
    return list;
  }
  return branch(0);
}

function inspect(block: Extract<Relation, { type: "layers" | "cycle" }>, path: string, state: GenuiState): HTMLElement {
  const panel = el("div", "relation-inspect stack stack--tight");
  const list = el("ol", "relation-steps");
  const detail = el("div", "genui-lesson-work");
  detail.setAttribute("role", "status");
  const loop = block.type === "cycle";
  list.setAttribute("aria-label", loop ? tr("循环步骤，末步回到起点", "Cycle returning to the first step") : tr("从上到下选择架构层", "Select a layer, top to bottom"));
  const picks = block.items.map(({ label }, index) => {
    const row = el("li");
    const pick = button("", () => {
      state.edit(path, index);
      select(index);
    }, "relation-pick");
    pick.append(el("span", "numerical", String(index + 1).padStart(2, "0")), el("span", "plain", label));
    row.append(pick);
    list.append(row);
    return pick;
  });
  function select(index: number): void {
    picks.forEach((pick, i) => pick.setAttribute("aria-pressed", String(i === index)));
    const { label, detail: text } = block.items[index];
    detail.replaceChildren(entry(label, text));
  }
  const saved = state.local(path);
  select(typeof saved === "number" && block.items[saved] ? saved : 0);
  panel.append(list, detail);
  return panel;
}

function venn(block: Extract<Relation, { type: "venn" }>): HTMLElement {
  const panel = el("div", "stack stack--tight");
  const ns = "http://www.w3.org/2000/svg";
  const diagram = document.createElementNS(ns, "svg");
  diagram.setAttribute("viewBox", "0 0 248 168");
  diagram.setAttribute("aria-hidden", "true");
  for (const cx of [84, 164]) {
    const circle = document.createElementNS(ns, "circle");
    circle.setAttribute("cx", String(cx));
    circle.setAttribute("cy", "84");
    circle.setAttribute("r", "80");
    diagram.append(circle);
  }
  const groups = el("div", "relation-sets");
  const sets = [
    [tr(`仅${block.left}`, `${block.left} only`), block.leftOnly],
    [tr("两者共有", "Both"), block.both],
    [tr(`仅${block.right}`, `${block.right} only`), block.rightOnly],
  ] as const;
  for (const [i, [label, values]] of sets.entries()) {
    const count = document.createElementNS(ns, "text");
    count.setAttribute("x", String(44 + i * 80));
    count.setAttribute("y", "84");
    count.textContent = String(values.length);
    diagram.append(count);
    const group = el("div");
    const list = el("ul");
    for (const value of values) list.append(el("li", "plain", value));
    group.append(el("strong", "plain", `${label} · ${values.length}`), values.length ? list : el("p", "muted", tr("无", "None")));
    groups.append(group);
  }
  panel.append(diagram, groups);
  return panel;
}

export function genuiRelations(block: Relation, path: string, state: GenuiState): HTMLElement {
  const root = el("section", "genui-lesson genui-relations stack stack--tight");
  root.dataset.atlas = block.type;
  root.append(el("h4", "plain", block.title));
  switch (block.type) {
    case "tree": root.append(tree(block)); break;
    case "layers":
    case "cycle": root.append(inspect(block, path, state)); break;
    case "cause-effect": {
      const causes = el("ul", "relation-causes");
      for (const cause of block.causes) {
        const row = el("li");
        row.append(entry(cause.label, cause.detail));
        causes.append(row);
      }
      const effect = el("div", "relation-effect");
      effect.append(el("span", "small", tr("结果", "Effect")), el("strong", "plain", block.effect));
      root.append(causes, effect);
      break;
    }
    case "analogy": {
      const table = el("table", "relation-pairs");
      const header = table.createTHead().insertRow();
      for (const label of [block.source, block.target]) {
        const column = el("th", "plain", label);
        column.scope = "col";
        header.append(column);
      }
      const body = table.createTBody();
      for (const pair of block.pairs) body.insertRow().append(el("td", "plain", pair.left), el("td", "plain", pair.right));
      root.append(table, entry(tr("类比的局限", "Where the analogy breaks"), block.limit));
      break;
    }
    case "venn": root.append(venn(block)); break;
  }
  return root;
}
