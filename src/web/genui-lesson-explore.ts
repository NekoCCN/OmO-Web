import { button, el, field } from "./dom.ts";
import { lesson, lessonSequence } from "./genui-lesson-controls.ts";
import type { GenuiV2Block } from "./genui-schema.ts";
import type { GenuiState } from "./genui-state.ts";
import { tr } from "./locale.ts";

type Exploration = Extract<GenuiV2Block, { type: "sequence" | "snapshot" | "experiment" }>;

export function genuiExplore(block: Exploration, path: string, state: GenuiState): HTMLElement {
  const root = lesson(block.type, block.title);
  const range = el("input");
  range.type = "range";
  range.min = "0";
  const labels = block.type === "experiment" ? block.samples.map(s => `${block.parameter}: ${s.input}`)
    : block.type === "snapshot" ? block.frames.map(f => f.label) : block.steps.map(s => s.label);
  range.max = String(labels.length - 1);
  range.disabled = labels.length === 1;
  const panel = el("div", "genui-lesson-work stack stack--tight");
  const explanation = el("p", "plain genui-lesson-detail");
  explanation.setAttribute("aria-live", "polite");
  const choices = el("div", "genui-explore-options");
  const values = el("dl", "genui-explore-values");
  const pick = (index: number) => {
    range.value = String(index);
    range.dispatchEvent(new Event("input"));
  };
  if (block.type === "sequence") {
    choices.classList.add("genui-messages");
    for (const [i, step] of block.steps.entries()) {
      const row = button("", () => pick(i));
      row.append(el("span", "numerical", String(i + 1)),
        el("strong", "plain", `${step.from} → ${step.to}`), el("span", "plain", step.label));
      choices.append(row);
    }
  } else if (block.type === "experiment") {
    for (const [i, sample] of block.samples.entries()) {
      choices.append(button(String(sample.input), () => pick(i), "numerical"));
    }
  }
  if (choices.childElementCount) panel.append(choices);
  if (block.type !== "sequence") panel.append(values);
  panel.append(explanation);
  const controls = lessonSequence({ path, state, labels, control: range, paint(index) {
    for (const [i, option] of [...choices.children].entries()) option.setAttribute("aria-pressed", String(i === index));
    if (block.type === "sequence") {
      explanation.textContent = block.steps[index].explanation;
      return;
    }
    const snapshot = block.type === "snapshot";
    const frames = snapshot ? block.frames : block.samples;
    const frame = frames[index];
    const keys = snapshot ? block.labels : block.outputs;
    explanation.textContent = frame.explanation;
    values.replaceChildren(...keys.map((key, i) => {
      const cell = el("div");
      const active = snapshot && block.frames[index].active.includes(i);
      const title = el("dt", "plain", key);
      if (active) {
        cell.classList.add("genui-cell-active");
        const marker = el("span", "", " ◆");
        marker.setAttribute("aria-label", tr("当前关注", "Active"));
        title.append(marker);
      }
      const value = el("dd", "numerical");
      const previous = frames[index - 1]?.values[i];
      if (snapshot && previous !== undefined && previous !== frame.values[i]) {
        value.append(el("span", "muted small", `${previous} → `));
      }
      value.append(el("strong", "plain", String(frame.values[i])));
      cell.append(title, value);
      return cell;
    }));
  } });
  const label = block.type === "experiment" ? block.parameter : block.type === "snapshot"
    ? tr("状态快照", "State snapshot") : tr("消息顺序", "Message order");
  root.append(field(label, range), controls, panel);
  return root;
}
