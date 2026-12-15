import { button, codeBlock, el, fold } from "./dom.ts";
import { tr, uiLocale } from "./locale.ts";
import { genuiAnalytic } from "./genui-analytics.ts";
import { genuiChart, genuiComparison, genuiTable } from "./genui-data.ts";
import { genuiFieldLabel, genuiForm } from "./genui-form.ts";
import { matchesGenuiV2Condition } from "./genui-schema.ts";
import type { GenuiV2Block, GenuiV2Surface } from "./genui-schema.ts";
import { genuiState } from "./genui-state.ts";
import type { GenuiIdentity } from "./genui-state.ts";
import { genuiStructured } from "./genui-structured.ts";
import { genuiDerivation, genuiMath } from "./genui-lesson-math.ts";
import { genuiFlowchart } from "./genui-lesson-flow.ts";
import { genuiTrace } from "./genui-lesson-trace.ts";
import { genuiExplore } from "./genui-lesson-explore.ts";
import { genuiRelations } from "./genui-relations.ts";
import { genuiStudio } from "./genui-studio.ts";
import { genuiPractice } from "./genui-practice.ts";
import { genuiDiagrams } from "./genui-diagrams.ts";
import { genuiFlashcard, genuiQuiz } from "./genui-lesson-recall.ts";

const numbers = new Intl.NumberFormat(uiLocale, { maximumSignificantDigits: 15 });
const labels = {
  pending: tr("待处理", "Pending"), active: tr("进行中", "In progress"),
  done: tr("已完成", "Complete"), error: tr("有错误", "Error"),
} as const;

export function genuiRich(card: HTMLElement, surface: GenuiV2Surface, identity: GenuiIdentity,
  submit?: (value: string) => boolean): void {
  const state = genuiState(surface, identity);
  let serial = 0;
  const render = (blocks: readonly GenuiV2Block[], parent: string) => blocks.map((block, i) => {
    const path = `${parent}/${i}`;
    const node = blockView(block, path);
    if (block.visibleWhen) {
      const condition = block.visibleWhen;
      node.classList.add("genui-conditional");
      state.watch(() => { node.hidden = !matchesGenuiV2Condition(condition, state.values); });
    }
    return node;
  });

  function blockView(block: GenuiV2Block, path: string): HTMLElement {
    switch (block.type) {
      case "tree": case "layers": case "cycle": case "cause-effect": case "analogy": case "venn":
        return genuiRelations(block, path, state);
      case "cover": case "palette": case "specimen": case "poster": case "gallery": case "verse":
        return genuiStudio(block, path, state);
      case "cloze": case "ordering": case "matching": case "misconception": case "worked-example": case "glossary":
        return genuiPractice(block, path, state);
      case "number-line": case "fraction": case "coordinate": case "bitfield": case "waveform": case "balance":
        return genuiDiagrams(block, path, state);
      case "text": return el("p", "plain", block.text);
      case "callout": {
        const note = el("aside", "genui-callout");
        note.dataset.tone = block.tone;
        const titles = { info: tr("提示", "Note"), success: tr("通过", "Success"),
          warning: tr("注意", "Warning"), error: tr("错误", "Error") };
        const marks = { info: "i", success: "✓", warning: "!", error: "×" };
        const mark = el("span", "genui-callout-mark", marks[block.tone]);
        mark.setAttribute("aria-hidden", "true");
        const content = el("div", "stack stack--tight");
        content.append(el("h4", "plain", `${titles[block.tone]} · ${block.title}`), el("p", "plain", block.text));
        note.append(mark, content);
        return note;
      }
      case "table": return genuiTable(block, path, state);
      case "chart": return genuiChart(block);
      case "math": return genuiMath(block);
      case "derivation": return genuiDerivation(block, path, state);
      case "flowchart": return genuiFlowchart(block, path, state);
      case "algorithm-trace": return genuiTrace(block, path, state);
      case "sequence":
      case "snapshot":
      case "experiment": return genuiExplore(block, path, state);
      case "quiz": return genuiQuiz(block, path, state);
      case "flashcard": return genuiFlashcard(block, path, state);
      case "donut":
      case "heatmap":
      case "histogram":
      case "range":
      case "score-matrix":
      case "gauge": return genuiAnalytic(block);
      case "facts":
      case "ranked-list":
      case "stepper":
      case "checklist":
      case "kanban":
      case "schedule": return genuiStructured(block, path, state);
      case "columns": {
        const row = el("div", "genui-columns");
        for (const [index, column] of block.columns.entries()) {
          const section = el("div", "genui-column stack stack--tight");
          if (column.title) section.append(el("h4", "plain genui-column-title", column.title));
          section.append(...render(column.blocks, `${path}:${index}`));
          row.append(section);
        }
        return row;
      }
      case "quote": {
        const figure = el("figure", "genui-quote stack stack--tight");
        figure.append(el("blockquote", "plain", block.text));
        if (block.attribution) figure.append(el("figcaption", "plain muted small", block.attribution));
        return figure;
      }
      case "comparison": return genuiComparison(block);
      case "form": return genuiForm(block, state, `${card.id}-form-${++serial}`, submit);
      case "metrics": {
        const list = el("dl", "genui-metrics");
        for (const item of block.items) {
          const metric = el("div", "genui-metric");
          metric.append(el("dt", "plain", item.label), el("dd", "plain numerical", typeof item.value === "number" ? numbers.format(item.value) : item.value));
          if (item.detail) metric.append(el("dd", "plain genui-metric-detail", item.detail));
          list.append(metric);
        }
        return list;
      }
      case "timeline": {
        const section = el("section", "genui-group stack stack--tight");
        const timeline = el("ol", "genui-timeline");
        for (const item of block.items) {
          const entry = el("li", "genui-step stack stack--tight");
          const heading = el("div", "row");
          heading.append(el("strong", "plain", item.label));
          if (item.status) {
            const status = el("span", "genui-step-status", labels[item.status]);
            entry.dataset.status = item.status;
            heading.append(status);
          }
          entry.append(heading);
          if (item.detail) entry.append(el("p", "plain muted small", item.detail));
          timeline.append(entry);
        }
        section.append(el("h4", "plain", block.title), timeline);
        return section;
      }
      case "group": {
        const section = el("section", "genui-group stack stack--tight");
        section.append(el("h4", "plain", block.title), ...render(block.blocks, path));
        return section;
      }
      case "section": {
        const details = fold(block.title, ...render(block.blocks, path));
        details.classList.add("genui-section");
        details.open = Boolean(state.local(path) ?? block.defaultOpen);
        details.addEventListener("toggle", () => {
          if (details.open !== Boolean(state.local(path) ?? block.defaultOpen)) state.edit(path, details.open);
        });
        return details;
      }
      case "tabs": {
        const root = el("div", "genui-tabs stack stack--tight");
        const list = el("div", "genui-tab-list row");
        list.setAttribute("role", "tablist");
        list.setAttribute("aria-label", tr("可用视图", "Available views"));
        const id = `${card.id}-tabs-${++serial}`;
        const tabs = block.tabs.map((tab, index) => {
          const entry = button(tab.label, () => activate(index), "button--quiet genui-tab");
          entry.id = `${id}-tab-${index}`;
          entry.setAttribute("role", "tab");
          const panel = el("div", "genui-tab-panel stack stack--tight");
          panel.id = `${id}-panel-${index}`;
          panel.setAttribute("role", "tabpanel");
          panel.setAttribute("aria-labelledby", entry.id);
          panel.tabIndex = 0;
          panel.append(...render(tab.blocks, `${path}:${index}`));
          entry.setAttribute("aria-controls", panel.id);
          entry.addEventListener("keydown", event => {
            const end = block.tabs.length - 1;
            const targets: Readonly<Record<string, number>> = { ArrowLeft: index > 0 ? index - 1 : end,
              ArrowRight: index < end ? index + 1 : 0, Home: 0, End: end };
            if (!Object.hasOwn(targets, event.key)) return;
            event.preventDefault();
            activate(targets[event.key], true);
          });
          return { tab, entry, panel };
        });
        function activate(index: number, focus = false, store = true): void {
          for (const [i, { entry, panel }] of tabs.entries()) {
            entry.setAttribute("aria-selected", String(i === index));
            entry.tabIndex = i === index ? 0 : -1;
            panel.hidden = i !== index;
          }
          if (store) state.edit(path, tabs[index].tab.id);
          if (focus) tabs[index].entry.focus();
        }
        list.append(...tabs.map(({ entry }) => entry));
        root.append(list, ...tabs.map(({ panel }) => panel));
        const choice = state.local(path) ?? block.defaultTab;
        activate(Math.max(0, tabs.findIndex(({ tab }) => tab.id === choice)), false, false);
        return root;
      }
      case "code":
      case "diff": {
        const root = el("div", "genui-code stack stack--tight");
        if (block.title) root.append(el("h4", "plain", block.title));
        const pre = codeBlock(block.text);
        pre.setAttribute("aria-label", block.title ?? (block.type === "diff" ? tr("差异", "Diff") : tr("代码", "Code")));
        if (block.type === "diff") {
          const code = pre.firstElementChild;
          code?.replaceChildren(...block.text.split(/(\r?\n)/u).map((line, index) => index % 2 ? document.createTextNode(line) :
            el("span", line.startsWith("+") ? "genui-diff-add" : line.startsWith("-") ? "genui-diff-remove" : "", line)));
        }
        root.append(pre);
        return root;
      }
      case "preview": {
        const root = el("dl", "genui-preview row");
        const value = el("dd", "plain");
        root.append(el("dt", "plain muted", block.label), value);
        const spec = state.fields.get(block.fieldId);
        if (spec) state.watch(() => { value.textContent = genuiFieldLabel(spec, state.values[spec.id]); });
        return root;
      }
      case "progress": {
        const frame = el("label", "genui-progress stack stack--tight");
        const meter = el("progress");
        meter.value = block.value;
        meter.max = block.max;
        const count = el("span", "genui-count numerical", `${numbers.format(block.value)} / ${numbers.format(block.max)}`);
        count.setAttribute("aria-hidden", "true");
        const caption = el("span", "row row--between small");
        caption.append(el("span", "plain", block.label), count);
        frame.append(caption, meter);
        return frame;
      }
      case "choices": {
        const group = el("fieldset", "genui-options stack stack--tight");
        const options = el("div", "row");
        const choices = [...new Set(block.options)].map(option => {
          const choice = button("", () => {
            state.edit(path, option);
            for (const item of choices) item.setAttribute("aria-pressed", String(item === choice));
          }, "genui-choice");
          const mark = el("span", "genui-choice-mark");
          mark.setAttribute("aria-hidden", "true");
          choice.append(el("span", "plain", option), mark);
          choice.setAttribute("aria-pressed", String(state.local(path) === option));
          return choice;
        });
        options.append(...choices);
        group.append(el("legend", "plain", block.label), options);
        return group;
      }
    }
  }

  card.classList.add("genui-card--rich");
  card.append(...render(surface.blocks, ""));
}
