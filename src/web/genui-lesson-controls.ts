import { button, el } from "./dom.ts";
import { tr } from "./locale.ts";
import type { GenuiState } from "./genui-state.ts";

export function lesson(type: string, title: string): HTMLElement {
  const root = el("section", "genui-lesson stack stack--tight");
  root.dataset.lesson = type;
  root.append(el("h4", "plain", title));
  return root;
}

export function lessonSequence(config: {
  readonly path: string;
  readonly state: GenuiState;
  readonly labels: readonly string[];
  readonly control: HTMLSelectElement | HTMLInputElement;
  readonly paint: (index: number) => void;
}): HTMLElement {
  const { path, state, labels, control, paint } = config;
  const stored = state.local(path);
  let index = typeof stored === "number" ? stored : 0;
  const nav = el("div", "genui-lesson-controls");
  const previous = button(tr("上一步", "Previous"), () => activate(index - 1), "genui-lesson-previous");
  const next = button(tr("下一步", "Next"), () => activate(index + 1), "genui-lesson-next");
  const readout = el("span", "genui-lesson-readout numerical");
  readout.setAttribute("role", "status");
  const refresh = () => {
    control.value = String(index);
    if (control instanceof HTMLInputElement) control.setAttribute("aria-valuetext", `${index + 1} / ${labels.length} · ${labels[index]}`);
    previous.setAttribute("aria-disabled", String(index === 0));
    next.setAttribute("aria-disabled", String(index === labels.length - 1));
    readout.textContent = `${index + 1} / ${labels.length} · ${labels[index]}`;
    paint(index);
  };
  function activate(target: number): void {
    if (target === index || target < 0 || target >= labels.length) return;
    index = target;
    state.edit(path, index);
    refresh();
  }
  control.addEventListener(control instanceof HTMLInputElement ? "input" : "change", () => activate(Number(control.value)));
  nav.append(previous, next, readout);
  refresh();
  return nav;
}
