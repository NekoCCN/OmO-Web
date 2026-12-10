import katex from "katex";
import { el, field, option } from "./dom.ts";
import { tr } from "./locale.ts";
import type { GenuiV2Block } from "./genui-schema.ts";
import type { GenuiState } from "./genui-state.ts";
import { lesson, lessonSequence } from "./genui-lesson-controls.ts";

function equation(latex: string): HTMLElement {
  const region = el("div", "genui-equation");
  try {
    // Only KaTeX-generated MathML enters this template; the input never does.
    const formula = el("template");
    formula.innerHTML = katex.renderToString(latex, { displayMode: true, output: "mathml", trust: false, maxExpand: 128, maxSize: 20 });
    region.append(formula.content);
    region.tabIndex = 0;
    region.setAttribute("role", "region");
    region.setAttribute("aria-label", tr("公式", "Equation"));
  } catch (error) {
    if (!(error instanceof katex.ParseError)) throw error;
    region.append(el("code", "genui-math-source", latex));
  }
  return region;
}

export function genuiMath(block: Extract<GenuiV2Block, { type: "math" }>): HTMLElement {
  const root = lesson(block.type, block.title);
  root.append(equation(block.latex));
  if (block.explanation) root.append(el("p", "plain genui-lesson-detail", block.explanation));
  return root;
}

export function genuiDerivation(block: Extract<GenuiV2Block, { type: "derivation" }>, path: string, state: GenuiState): HTMLElement {
  const root = lesson(block.type, block.title);
  const picker = el("select");
  const detail = el("div", "genui-lesson-work stack stack--tight");
  const labels = block.steps.map(step => step.label);
  picker.append(...labels.map((label, index) => option(`${index + 1}. ${label}`, String(index))));
  const controls = lessonSequence({ path, state, labels, control: picker, paint(index) {
    const step = block.steps[index];
    detail.replaceChildren(equation(step.latex), el("p", "plain genui-lesson-detail", step.explanation));
  } });
  root.append(field(tr("推导步骤", "Derivation step"), picker), controls, detail);
  return root;
}
