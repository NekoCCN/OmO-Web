import { button, el } from "./dom.ts";
import { lesson } from "./genui-lesson-controls.ts";
import type { GenuiV2Block } from "./genui-schema.ts";
import type { GenuiState } from "./genui-state.ts";
import { tr } from "./locale.ts";

type Practice = Extract<GenuiV2Block, {
  type: "cloze" | "ordering" | "matching" | "misconception" | "worked-example" | "glossary";
}>;

function selector(path: string, state: GenuiState, labels: string[], paint: (index: number) => void): HTMLElement {
  const row = el("div", "row practice-options");
  const choices = labels.map((label, index) => button(label, () => {
    state.edit(path, index);
    select(index);
  }, "plain"));
  function select(index: number): void {
    choices.forEach((choice, i) => choice.setAttribute("aria-pressed", String(i === index)));
    paint(index);
  }
  row.append(...choices);
  const saved = state.local(path);
  select(typeof saved === "number" ? saved : 0);
  return row;
}

// Swapping with a strictly earlier slot puts every item out of place, even on reset.
function shuffled(count: number): number[] {
  const order = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(i / 2);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

function challenge(root: HTMLElement, count: number, explanation: string, score: () => number, reset: () => void) {
  const actions = el("div", "row");
  const result = el("p", "plain genui-quiz-result");
  result.setAttribute("role", "status");
  const clear = () => { result.textContent = ""; delete result.dataset.result; };
  actions.append(button(tr("检查答案", "Check"), () => {
    const correct = score();
    result.dataset.result = correct === count ? "correct" : "incorrect";
    result.textContent = correct === count ? tr("全部正确。", "All correct. ") + explanation
      : tr(`答对 ${correct} / ${count}，再试一次。`, `${correct} / ${count} correct. Try again.`);
  }, "button--primary"), button(tr("重置", "Reset"), () => { reset(); clear(); }));
  root.append(actions, result);
  return clear;
}

function ordering(root: HTMLElement, { items, explanation }: Extract<Practice, { type: "ordering" }>): void {
  const list = el("ol", "practice-order");
  root.append(list);
  let order = shuffled(items.length);
  const clear = challenge(root, items.length, explanation,
    () => order.filter((id, i) => items[id] === items[i]).length,
    () => { order = shuffled(items.length); render(); });

  function render(): void {
    list.replaceChildren(...order.map((id, i) => {
      const row = el("li");
      const item = el("div", "practice-item");
      item.append(el("span", "plain", items[id]));
      for (const delta of [-1, 1]) {
        const target = i + delta;
        const move = button(delta < 0 ? "↑" : "↓", () => {
          [order[i], order[target]] = [order[target], order[i]];
          clear();
          render();
          const buttons = list.children[target].querySelectorAll("button");
          const next = buttons[delta < 0 ? 0 : 1];
          (next.disabled ? buttons[delta < 0 ? 1 : 0] : next).focus();
        });
        move.disabled = target < 0 || target >= items.length;
        move.setAttribute("aria-label", `${delta < 0 ? tr("上移", "Move up") : tr("下移", "Move down")} · ${items[id]}`);
        item.append(move);
      }
      row.append(item);
      return row;
    }));
  }
  render();
}

function matching(root: HTMLElement, { pairs, explanation }: Extract<Practice, { type: "matching" }>): void {
  const board = el("div", "practice-board");
  const left = el("div");
  const right = el("div");
  board.append(left, right);
  root.append(el("p", "muted small", tr("先选左栏，再选右栏。相同编号表示一对。", "Choose left, then right. Pairs share a number.")), board);
  let active = 0;
  const matches = new Map<number, number>();
  const clear = challenge(root, pairs.length, explanation,
    () => pairs.filter((pair, i) => pairs[matches.get(i) ?? -1]?.right === pair.right).length,
    () => { matches.clear(); active = 0; paint(); });

  const prompts = pairs.map(({ left }, i) => button(`${i + 1} · ${left}`, () => { active = i; paint(); }, "plain"));
  const answers = pairs.map((pair, i) => button(pair.right, () => {
    for (const [key, value] of matches) if (value === i) matches.delete(key);
    matches.set(active, i);
    const next = pairs.findIndex((_, k) => !matches.has(k));
    if (next !== -1) active = next;
    clear();
    paint();
  }, "plain"));
  function paint(): void {
    prompts.forEach((prompt, i) => prompt.setAttribute("aria-pressed", String(active === i)));
    answers.forEach((answer, i) => {
      const owner = pairs.findIndex((_, k) => matches.get(k) === i);
      answer.textContent = `${owner === -1 ? "–" : owner + 1} · ${pairs[i].right}`;
      answer.setAttribute("aria-pressed", String(owner === active));
    });
  }
  left.append(...prompts);
  right.append(...shuffled(pairs.length).map(i => answers[i]));
  paint();
}

export function genuiPractice(block: Practice, path: string, state: GenuiState): HTMLElement {
  const root = lesson(block.type, block.title);
  root.dataset.atlas = block.type;
  root.classList.add("genui-practice");
  const detail = el("div", "practice-detail stack stack--tight plain");
  detail.setAttribute("role", "status");
  switch (block.type) {
    case "cloze": {
      const sentence = el("p", "plain");
      const blank = el("strong", "practice-blank");
      sentence.append(block.before, blank, block.after);
      root.append(sentence, selector(path, state, [tr("自测", "Recall"), tr("提示", "Hint"), tr("答案", "Answer")], i => {
        blank.textContent = i === 2 ? block.answer : tr("？", "?");
        detail.textContent = i === 2 ? block.explanation : i === 1 ? block.hint : "";
      }), detail);
      break;
    }
    case "ordering": ordering(root, block); break;
    case "matching": matching(root, block); break;
    case "misconception":
      root.append(el("p", "plain", block.claim), selector(path, state, [tr("原说法", "Claim"), tr("查看纠正", "Correction")], i => {
        detail.replaceChildren();
        if (i === 1) detail.append(el("strong", "", block.correction), block.reason);
      }), detail);
      break;
    case "worked-example":
      root.append(el("p", "plain", block.problem), selector(path, state, block.steps.map((step, i) => `${i + 1} · ${step.label}`), i => {
        detail.textContent = block.steps[i].detail;
        if (i === block.steps.length - 1) detail.append(el("strong", "", tr("答案：", "Answer: ") + block.result));
      }), detail);
      break;
    case "glossary":
      root.append(selector(path, state, block.items.map(item => item.label), i => {
        const item = block.items[i];
        detail.replaceChildren(item.detail, el("p", "small muted", tr("例：", "Example: ") + item.example));
      }), detail);
      break;
  }
  return root;
}
