import { el, field } from "./dom.ts";
import { tr } from "./locale.ts";
import type { GenuiV2Block, GenuiV2Scalar } from "./genui-schema.ts";
import type { GenuiState } from "./genui-state.ts";
import { lesson, lessonSequence } from "./genui-lesson-controls.ts";

const showValue = (value: GenuiV2Scalar) => typeof value === "string" ? JSON.stringify(value) : String(value);

export function genuiTrace(block: Extract<GenuiV2Block, { type: "algorithm-trace" }>, path: string, state: GenuiState): HTMLElement {
  const root = lesson(block.type, block.title);
  const range = el("input");
  range.type = "range";
  range.min = "0";
  range.max = String(block.frames.length - 1);
  range.disabled = block.frames.length === 1;
  const lines = el("ol", "genui-trace-lines");
  lines.setAttribute("role", "list");
  lines.setAttribute("aria-label", tr("伪代码", "Pseudocode"));
  for (const [index, code] of block.pseudocode.entries()) {
    const row = el("li", "genui-trace-line");
    row.append(el("span", "numerical genui-trace-line-number", String(index + 1)), el("code", "", code));
    lines.append(row);
  }
  const panel = el("div", "genui-lesson-work stack stack--tight");
  const current = el("strong", "genui-trace-current numerical");
  const description = el("p", "plain genui-lesson-detail");
  const values = el("dl", "genui-trace-values");
  panel.append(current, values, description);
  const controls = lessonSequence({ path, state, labels: block.frames.map(frame => frame.label), control: range, paint(index) {
    const frame = block.frames[index];
    for (const [index, row] of [...lines.children].entries()) {
      if (index + 1 === frame.line) row.setAttribute("aria-current", "step");
      else row.removeAttribute("aria-current");
    }
    current.textContent = tr(`正在查看第 ${frame.line} 行`, `Active line ${frame.line}`);
    description.textContent = frame.explanation;
    values.replaceChildren(...frame.state.map(item => {
      const row = el("div");
      const value = el("dd", "plain");
      const raw = item.value;
      if (typeof raw !== "object") value.textContent = showValue(raw);
      else {
        const array = el("ul", "genui-trace-array");
        array.setAttribute("role", "list");
        array.append(...raw.map(cell => el("li", "numerical", showValue(cell))));
        value.append(raw.length ? array : document.createTextNode("[]"));
      }
      row.append(el("dt", "plain", item.label), value);
      return row;
    }));
  } });
  const work = el("div", "genui-trace-work");
  work.append(lines, panel);
  root.append(field(tr("轨迹帧", "Trace frame"), range), controls, work);
  return root;
}
