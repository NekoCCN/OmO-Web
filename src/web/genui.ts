import { button, el } from "./dom.ts";
import { tr, uiLocale } from "./locale.ts";
import type { GenuiSurface } from "./genui-schema.ts";
import { genuiRich } from "./genui-rich.ts";
import type { GenuiIdentity } from "./genui-state.ts";

export type GenuiSelection = (sessionId: string, visibleSelection: string, kind?: "form") => boolean;

let surfaceSerial = 0;

export function renderGenui(surface: GenuiSurface, identity: GenuiIdentity, select?: (value: string) => boolean): HTMLElement {
  const card = el("section", "genui-card panel stack");
  const title = el("h3", "genui-title plain", surface.title);
  card.id = `genui-${++surfaceSerial}`;
  title.id = `${card.id}-title`;
  card.setAttribute("aria-labelledby", title.id);
  const heading = el("div", "genui-heading stack stack--tight");
  heading.append(title, el("p", "plain muted", surface.summary));
  card.append(heading);
  if (surface.version === 2) {
    genuiRich(card, surface, identity, select);
    return card;
  }
  for (const block of surface.blocks) {
    switch (block.type) {
      case "text":
        card.append(el("p", "plain", block.text));
        break;
      case "table": {
        const region = el("div", "markdown-table");
        region.setAttribute("role", "region");
        region.setAttribute("aria-label", tr("结果表格", "Result table"));
        region.tabIndex = 0;
        const table = el("table");
        const headings = table.createTHead().insertRow();
        for (const column of block.columns) {
          const cell = el("th", "plain", column);
          cell.scope = "col";
          headings.append(cell);
        }
        const rows = table.createTBody();
        for (const row of block.rows) rows.insertRow().append(...row.map(cell => el("td", "plain", cell)));
        region.append(table);
        card.append(region);
        break;
      }
      case "progress": {
        const label = el("label", "genui-progress stack stack--tight");
        const readout = el("span", "row row--between small");
        const number = (value: number) => value.toLocaleString(uiLocale, { maximumSignificantDigits: 15 });
        const count = el("span", "genui-count numerical", `${number(block.value)} / ${number(block.max)}`);
        count.setAttribute("aria-hidden", "true");
        readout.append(el("span", "plain", block.label), count);
        const meter = el("progress");
        meter.max = block.max;
        meter.value = block.value;
        label.append(readout, meter);
        card.append(label);
        break;
      }
      case "choices": {
        const group = el("fieldset", "genui-options stack stack--tight");
        group.append(el("legend", "plain", block.label));
        const options = el("div", "row");
        let selected: HTMLButtonElement | undefined;
        const status = el("p", "small muted genui-draft-status",
          select ? tr("填入草稿", "Insert into draft") : tr("草稿不可用", "Draft unavailable"));
        status.setAttribute("role", "status");
        for (const option of block.options) {
          const choice = button("", () => {
            if (!select?.(option)) {
              status.textContent = tr("未填入草稿", "Not added to draft");
              return;
            }
            selected?.setAttribute("aria-pressed", "false");
            selected = choice;
            choice.setAttribute("aria-pressed", "true");
            status.textContent = tr("已填入草稿", "Added to draft");
          }, "genui-choice");
          const mark = el("span", "genui-choice-mark");
          mark.setAttribute("aria-hidden", "true");
          choice.append(el("span", "plain", option), mark);
          choice.setAttribute("aria-pressed", "false");
          choice.disabled = !select;
          options.append(choice);
        }
        group.append(options, status);
        card.append(group);
        break;
      }
    }
  }
  return card;
}
