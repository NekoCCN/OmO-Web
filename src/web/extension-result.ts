import { button, codeBlock, el, field, fold, list, notice, object, pretty, str } from "./dom.ts";
import { SESSION_MODES, sessionModeById } from "./extra-extension-actions.ts";
import type { Wire } from "./dom.ts";
import { tr } from "./locale.ts";

const PAGE_ROWS = 24;
const PREVIEW_TEXT = 1200;
const REASONING_PREVIEW = 8;
const PREVIEW_ROWS = PAGE_ROWS * 4;
const scalar = (value: unknown): boolean => value === null || ["string", "number", "boolean"].includes(typeof value);
const preview = (text: string) => text.length > PREVIEW_TEXT ? `${text.slice(0, PREVIEW_TEXT)}…` : text;

function facts(entries: readonly (readonly [string, unknown])[]) {
  const rows = el("dl", "details-list small extension-facts");
  for (const [key, value] of entries) {
    const display = value === true ? tr("是", "Yes") : value === false ? tr("否", "No") : value === null ? "—" : pretty(value);
    rows.append(el("dt", "", key), el("dd", "", preview(display)));
  }
  return rows;
}

function structured(value: unknown) {
  const section = el("div", "stack stack--tight");
  if (scalar(value)) {
    section.append(el("p", "plain", preview(pretty(value))));
    return section;
  }
  const entries = Array.isArray(value) ? [[tr("条目", "Items"), value] as const] : Object.entries(object(value));
  const simple = entries.filter(([, item]) => scalar(item));
  let remaining = PREVIEW_ROWS;
  let partial = simple.length > PAGE_ROWS;
  if (simple.length) {
    const rows = simple.slice(0, PAGE_ROWS);
    remaining -= rows.length;
    section.append(facts(rows));
  }
  for (const [key, item] of entries.filter(([, item]) => !scalar(item)).slice(0, PAGE_ROWS)) {
    if (!remaining) { partial = true; break; }
    const group = el("section", "stack stack--tight extension-data-group");
    const isList = Array.isArray(item);
    const items = isList ? item : [item];
    group.append(el("h4", "", isList ? `${key} · ${items.length}` : key));
    partial ||= items.length > PAGE_ROWS;
    for (const row of items.slice(0, PAGE_ROWS)) {
      if (!remaining) { partial = true; break; }
      const columns = Object.entries(object(row));
      if (columns.length) {
        const visible = columns.slice(0, Math.min(PAGE_ROWS, remaining));
        partial ||= visible.length < columns.length;
        remaining -= visible.length;
        group.append(facts(visible));
      } else {
        remaining--;
        group.append(el("p", "plain small", preview(pretty(row))));
      }
    }
    section.append(group);
  }
  if (!entries.length) section.append(el("p", "small muted", tr("没有条目。", "No entries.")));
  if (partial || entries.length - simple.length > PAGE_ROWS) {
    section.append(el("p", "small muted", tr("其余条目见完整回执。", "See the full result for the remaining entries.")));
  }
  return section;
}

function catalogue(roles: readonly Wire[], copy: (text: string) => void) {
  const catalogue = el("div", "stack stack--tight extension-catalogue");
  const search = el("input");
  search.type = "search";
  search.id = "extension-result-search";
  search.autocomplete = "off";
  const count = el("p", "small muted");
  count.setAttribute("role", "status");
  const results = el("div", "stack stack--tight");
  const more = button(tr("显示更多", "Show more"), () => {
    limit += PAGE_ROWS;
    render(true);
  });
  let limit = PAGE_ROWS;
  const cards = roles.flatMap(role => {
    const rows = list(role.models).map(object);
    const thinking = list(role.reasoning).map(object).map(row => str(row.id)).filter(Boolean);
    return (rows.length ? rows : [undefined]).map(model => ({ role, model,
      searchText: [role.role, role.status, model?.label, model?.id, model?.ref, ...thinking].map(str).join(" ").toLowerCase() }));
  });

  function render(keepFocus = false) {
    const query = search.value.trim().toLowerCase();
    const matches = cards.filter(row => row.searchText.includes(query));
    const groups = new Map<Wire, HTMLElement>();
    const shown = matches.slice(0, limit);
    let firstAdded: HTMLElement | undefined;
    for (const [index, { role, model }] of shown.entries()) {
      let group = groups.get(role);
      if (!group) {
        group = el("section", "extension-backend");
        const name = el("h4", "path", str(role.role));
        const status = el("span", "small muted", [str(role.status), str(role.errorCode)].filter(Boolean).join(" · "));
        const header = el("header", "row row--between extension-backend-header");
        header.append(name, status);
        const roleId = str(role.role);
        if (roleId) header.append(button(tr("复制角色", "Copy role"), () => copy(roleId), "button--quiet small"));
        group.append(header);
        const reasoning = list(role.reasoning).map(object).map(row => str(row.id)).filter(Boolean);
        if (reasoning.length) {
          const efforts = el("div", "row extension-reasoning");
          efforts.append(el("span", "small muted", tr("思考档位", "Thinking")));
          for (const id of reasoning.slice(0, REASONING_PREVIEW)) {
            const effort = button(id, () => copy(id), "button--quiet small extension-exact");
            effort.setAttribute("aria-label", tr(`复制档位 ${id}`, `Copy Thinking ID ${id}`));
            efforts.append(effort);
          }
          if (reasoning.length > REASONING_PREVIEW) efforts.append(el("span", "small muted", `+${reasoning.length - REASONING_PREVIEW}`));
          group.append(efforts);
        }
        groups.set(role, group);
      }
      const row = el("div", "stack stack--tight extension-model");
      if (model) {
        const id = str(model.id), ref = str(model.ref);
        const name = str(model.label) || id || ref;
        const heading = el("div", "row row--between");
        heading.append(el("strong", "", name));
        const detail = [model.selectable === false ? tr("不可选", "Not selectable") : "",
          role.selected === id ? tr("当前模型", "Current model") : ""].filter(Boolean).join(" · ");
        if (detail) heading.append(el("span", "small muted", detail));
        if (id) {
          const modelId = button(tr("复制 ID", "Copy ID"), () => copy(id), "button--quiet small");
          modelId.setAttribute("aria-label", tr(`复制模型 ID ${id}`, `Copy model ID ${id}`));
          heading.append(modelId);
        }
        row.append(heading);
        if (ref) {
          const line = el("div", "row extension-ref");
          const code = el("code", "small", ref);
          code.dir = "ltr";
          code.dataset.extensionRef = ref;
          const copyRef = button(tr("复制引用", "Copy ref"), () => copy(ref), "button--quiet small");
          copyRef.setAttribute("aria-label", tr(`复制引用 ${ref}`, `Copy ref ${ref}`));
          line.append(code, copyRef);
          row.append(line);
        }
      } else row.append(el("p", "small muted", tr("此后端未返回模型。", "No models returned by this backend.")));
      group.append(row);
      if (keepFocus && index === limit - PAGE_ROWS) firstAdded = row;
    }
    results.replaceChildren(...groups.values());
    notice(count, !matches.length ? (query ? tr("没有匹配的模型或后端。", "No matching models or backends.") : tr("没有模型。", "No models."))
      : tr(`显示 ${shown.length} / ${matches.length} 条`, `Showing ${shown.length} of ${matches.length}`));
    more.hidden = shown.length === matches.length;
    if (firstAdded) { firstAdded.tabIndex = -1; firstAdded.focus(); }
  }
  search.addEventListener("input", () => { limit = PAGE_ROWS; render(); });
  catalogue.append(field(tr("搜索模型、后端或引用", "Search models, backends, or refs"), search), count, results, more);
  render();
  return catalogue;
}

function modeSummary(result: Wire) {
  const current = sessionModeById(str(result.mode));
  if (!current) return undefined;
  const section = el("section", "stack stack--tight session-mode-summary");
  const header = el("div", "row row--between");
  header.append(el("strong", "", current.id), el("span", "small muted", tr(...current.label)));
  const previous = str(result.previous);
  const status = result.restartRequired === true ? tr("需重启后生效", "Restart required")
    : result.changed === true ? tr("已实时切换", "Switched live") : tr("当前模式", "Current mode");
  const line = el("p", "small muted", previous && previous !== current.id ? `${previous} → ${current.id} · ${status}` : status);
  const grid = el("div", "session-mode-summary-cards");
  for (const mode of SESSION_MODES) {
    const active = mode.id === current.id;
    const card = el("div", active ? "session-mode-mini-card session-mode-mini-card--active" : "session-mode-mini-card");
    if (active) card.setAttribute("aria-current", "true");
    card.append(el("strong", "", mode.id), el("span", "small muted", tr(...mode.detail)));
    grid.append(card);
  }
  section.append(header, line, grid);
  if (result.restartRequired === true) {
    const requested = str(result.requestedMode);
    section.append(el("p", "notice small", requested
      ? tr(`仍为 ${current.id}；请普通重开后切换到 ${requested}。`, `${current.id} unchanged. Reopen normally, then switch to ${requested}.`)
      : tr("仍为当前模式；请普通重开后再切换。", "Current mode unchanged. Reopen normally, then switch.")));
  }
  return section;
}

export function renderExtensionResult(host: HTMLElement, value: unknown) {
  const heading = el("h3", "", tr("结果", "Result"));
  heading.tabIndex = -1;
  const bar = el("div", "row row--between");
  const copyStatus = el("p", "small muted");
  copyStatus.setAttribute("role", "status");
  copyStatus.hidden = true;
  const copy = async (text: string) => {
    let message = tr("已复制。", "Copied.");
    try { await navigator.clipboard.writeText(text); }
    catch { message = tr("剪贴板不可用，可选中文字手动复制。", "Clipboard unavailable. Select the text to copy it."); }
    if (host.contains(copyStatus)) notice(copyStatus, message);
  };
  const raw = () => pretty(value);
  bar.append(heading, button(tr("复制结果", "Copy result"), () => void copy(raw()), "button--quiet"));
  const evidence = fold(tr("完整回执", "Full result"));
  evidence.addEventListener("toggle", () => {
    const body = evidence.querySelector(".fold-body");
    if (evidence.open && body && !body.childElementCount) body.append(codeBlock(raw()));
  });
  const result = object(value);
  const roles = Array.isArray(result.roles) ? result.roles.map(object) :
    typeof result.role === "string" && Array.isArray(result.models) ? [result] : undefined;
  const summary = modeSummary(result);
  const data = roles ? catalogue(roles, text => void copy(text)) : summary ?? structured(value);
  host.replaceChildren(bar, data, evidence, copyStatus);
}
