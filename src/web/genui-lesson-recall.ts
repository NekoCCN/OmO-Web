import { button, el, fold } from "./dom.ts";
import { tr } from "./locale.ts";
import type { GenuiV2Block } from "./genui-schema.ts";
import type { GenuiState } from "./genui-state.ts";
import { lesson } from "./genui-lesson-controls.ts";

export function genuiQuiz(block: Extract<GenuiV2Block, { type: "quiz" }>, path: string, state: GenuiState): HTMLElement {
  const root = lesson(block.type, block.title);
  const options = el("fieldset", "genui-quiz-options");
  options.append(el("legend", "plain", block.question));
  const result = el("p", "plain genui-lesson-detail genui-quiz-result");
  result.setAttribute("role", "status");
  const choices = block.options.map(option => {
    const pick = button(option.label, () => {
      state.edit(path, option.id);
      refresh(option.id);
    }, "genui-quiz-choice");
    pick.dataset.answer = option.id;
    options.append(pick);
    return pick;
  });
  function refresh(selected: string): void {
    for (const pick of choices) pick.setAttribute("aria-pressed", String(pick.dataset.answer === selected));
    if (!selected) return;
    const correct = selected === block.answerId;
    const answer = block.options.find(option => option.id === block.answerId)?.label;
    result.dataset.result = correct ? "correct" : "incorrect";
    result.textContent = (correct ? tr("答对了。", "Correct. ") : tr(`还差一点。答案：${answer}。`, `Not quite. Answer: ${answer}. `)) + block.explanation;
  }
  const stored = state.local(path);
  refresh(typeof stored === "string" ? stored : "");
  root.append(options, result);
  return root;
}

export function genuiFlashcard(block: Extract<GenuiV2Block, { type: "flashcard" }>, path: string, state: GenuiState): HTMLElement {
  const root = lesson(block.type, block.title);
  const detail = fold(tr("显示答案", "Show answer"), el("p", "plain genui-lesson-detail", block.answer));
  detail.classList.add("genui-flash-answer");
  detail.open = state.local(path) === true;
  const summary = detail.querySelector("summary");
  const refresh = () => { if (summary) summary.textContent = detail.open ? tr("隐藏答案", "Hide answer") : tr("显示答案", "Show answer"); };
  detail.addEventListener("toggle", () => { refresh(); state.edit(path, detail.open); });
  refresh();
  root.append(el("p", "plain genui-lesson-detail", block.prompt), detail);
  return root;
}
