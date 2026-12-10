import { el, fold } from "./dom.ts";
import { tr, uiLocale } from "./locale.ts";
import type { GenuiV2Block } from "./genui-schema.ts";
import type { GenuiState } from "./genui-state.ts";

type Structured = Extract<GenuiV2Block, { type: "facts" | "ranked-list" | "stepper" | "checklist" | "kanban" | "schedule" }>;
const numbers = new Intl.NumberFormat(uiLocale, { maximumSignificantDigits: 15 });
const date = new Intl.DateTimeFormat(uiLocale, { dateStyle: "medium", timeZone: "UTC" });
const time = new Intl.DateTimeFormat(uiLocale, { hour: "numeric", minute: "2-digit", timeZone: "UTC" });

function body(item: { readonly label: string; readonly detail?: string }): HTMLElement {
  const node = el("span", "genui-entry-body");
  node.append(el("strong", "plain", item.label));
  if (item.detail) node.append(el("span", "plain muted small", item.detail));
  return node;
}

function checklist(block: Extract<Structured, { type: "checklist" }>, path: string, state: GenuiState): HTMLElement {
  const group = el("fieldset", "genui-task-list");
  group.append(el("legend", "plain genui-chart-title", block.title));
  const progress = el("span", "genui-check-progress numerical small");
  progress.setAttribute("role", "status");
  const inputs = block.items.map(item => {
    const itemPath = `${path}/check/${item.id}`;
    const input = el("input");
    input.type = "checkbox";
    input.checked = state.local(itemPath) === true || (state.local(itemPath) === undefined && item.checked === true);
    input.addEventListener("change", () => { state.edit(itemPath, input.checked); refresh(); });
    const label = el("label", "genui-check");
    label.append(input, body(item));
    group.append(label);
    return input;
  });
  function refresh(): void {
    const done = inputs.filter(input => input.checked).length;
    progress.textContent = tr(`${done} / ${inputs.length} 项完成`, `${done} / ${inputs.length} complete`);
  }
  group.insertBefore(progress, group.children[1]);
  refresh();
  return group;
}

export function genuiStructured(block: Structured, path: string, state: GenuiState): HTMLElement {
  if (block.type === "checklist") return checklist(block, path, state);
  const section = el("section", "genui-content stack stack--tight");
  section.append(el("h4", "plain", block.title));
  switch (block.type) {
    case "facts": {
      const list = el("dl", "genui-chart-list");
      for (const item of block.items) {
        const row = el("div", "genui-data-row");
        row.append(el("dt", "plain muted", item.label), el("dd", "plain numerical", typeof item.value === "number" ? numbers.format(item.value) : item.value));
        list.append(row);
      }
      section.append(list);
      break;
    }
    case "ranked-list": {
      const list = el("ol", "genui-item-list");
      for (const [index, item] of block.items.entries()) {
        const li = el("li", "genui-ranked-row");
        const rank = el("span", "numerical genui-rank", String(index + 1).padStart(2, "0"));
        rank.setAttribute("aria-hidden", "true");
        const title = el("span", "genui-data-row");
        title.append(el("strong", "plain", item.label));
        if (item.score !== undefined) title.append(el("span", "genui-rank-score numerical", numbers.format(item.score)));
        const note = item.detail ? fold("", el("p", "plain", item.detail)) : undefined;
        if (note) note.querySelector("summary")?.append(title);
        li.append(rank, note ?? title);
        list.append(li);
      }
      section.append(list);
      break;
    }
    case "stepper": {
      const list = el("ol", "genui-item-list genui-steps");
      for (const [index, item] of block.steps.entries()) {
        const row = el("li", "genui-stepper-entry");
        const done = index < block.current;
        const active = index === block.current;
        if (active) row.setAttribute("aria-current", "step");
        row.dataset.stage = done ? "done" : active ? "current" : "upcoming";
        const mark = el("span", "genui-stepper-mark numerical", done ? "✓" : String(index + 1));
        mark.setAttribute("aria-hidden", "true");
        const content = body(item);
        content.append(el("span", "small genui-step-caption", done ? tr("已完成", "Complete") :
          active ? tr("当前步骤", "Current step") : tr("待开始", "Upcoming")));
        row.append(mark, content);
        list.append(row);
      }
      section.append(list);
      break;
    }
    case "kanban": {
      const lanes = el("div", "genui-columns genui-kanban");
      for (const lane of block.lanes) {
        const column = el("section", "genui-lane stack stack--tight");
        const heading = el("h5", "genui-data-row");
        heading.append(el("span", "plain", lane.title), el("span", "numerical muted", String(lane.items.length)));
        const list = el("ul", "genui-item-list");
        for (const item of lane.items) {
          const row = el("li");
          row.append(body(item));
          list.append(row);
        }
        column.append(heading, lane.items.length ? list : el("p", "small muted", tr("暂无事项", "No items")));
        lanes.append(column);
      }
      section.append(lanes);
      break;
    }
    case "schedule": {
      const list = el("ol", "genui-item-list genui-agenda");
      const items = [...block.items].sort((a, b) => `${a.date}T${a.time ?? ""}`.localeCompare(`${b.date}T${b.time ?? ""}`));
      for (const item of items) {
        const row = el("li", "genui-agenda-row");
        const stamp = el("time", "genui-agenda-stamp numerical");
        const day = new Date(`${item.date}T${item.time ?? "00:00"}:00Z`);
        stamp.dateTime = item.time ? `${item.date}T${item.time}` : item.date;
        stamp.append(el("strong", "plain", date.format(day)), el("span", "small muted", item.time ? time.format(day) : tr("全天", "All day")));
        row.append(stamp, body(item));
        list.append(row);
      }
      section.append(list);
      break;
    }
  }
  return section;
}
