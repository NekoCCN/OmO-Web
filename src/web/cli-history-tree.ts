import type { Api } from "./api.ts";
import { byId, button, el, list, notice, num, object, str } from "./dom.ts";
import { historyMarquee } from "./cli-history-marquee.ts";
import { historyBulk, removeCliJournals } from "./cli-history-removal.ts";
import { tr, uiLocale } from "./locale.ts";

export type HistoryRow = {
  readonly id: string; readonly name: string; readonly cwd: string; readonly updatedAt: number; readonly adopted: boolean;
  readonly webSessionId?: string;
};
type DirectoryPicker = {
  readonly scope: () => { readonly paths: readonly string[]; readonly browse: boolean };
  readonly directoryLabel: (cwd: string) => string;
  readonly onDirectory: (cwd: string) => void;
  readonly renderBookmarks: () => void;
  readonly isOpened: (webId: string) => boolean;
};
const box = (id: string) => byId(id, HTMLElement);
const btn = (id: string) => byId(id, HTMLButtonElement);
const pageSize = 40;
const date = new Intl.DateTimeFormat(uiLocale, { dateStyle: "medium", timeStyle: "short" });
export const historyTime = (updatedAt: number) => Number.isFinite(new Date(updatedAt).getTime()) ? date.format(updatedAt) : "";

export function cliHistoryTree(api: Api, picker: DirectoryPicker, openRecord: (row: HistoryRow) => void) {
  const modal = byId("cli-history-dialog", HTMLDialogElement);
  const tree = box("cli-history-tree");
  const index = box("cli-history-index");
  const results = box("cli-history-results");
  const browse = btn("cli-history-browse");
  const filter = byId("cli-history-search", HTMLInputElement);
  const rows = box("cli-history-list");
  const listStatus = box("cli-history-list-status");
  const listError = box("cli-history-list-error");
  const refresh = btn("cli-history-refresh");
  const more = btn("cli-history-more");
  const folders = new Map<string, HTMLButtonElement>();
  const rowControls = new Map<string, { row: HTMLElement; open: HTMLButtonElement; check: HTMLInputElement }>();
  let failures: ReadonlyMap<string, string> = new Map();
  let cwd = "";
  let items: readonly HistoryRow[] = [];
  let selection = new Set<string>();
  let available: boolean | undefined;
  let listing: AbortController | undefined;
  let visible = pageSize;

  const ready = () => available === true && !listing && !bulk.busy;
  const bulk = historyBulk({
    remove(directory, targets, onRefusal) {
      const generation = api.authGeneration;
      return removeCliJournals({ cwd: directory, ids: targets.map(row => row.id) }, {
        current: () => generation === api.authGeneration && picker.scope().paths.includes(directory),
        request: (path, body, signal) => api.request(path, body, signal, 200),
        onRefusal,
      });
    },
    changed: renderSelection,
    removed(directory, ids, failedRows) {
      if (directory !== cwd) return;
      failures = failedRows;
      selection.clear();
      items = items.filter(item => !ids.has(item.id));
      listing?.abort();
      listing = undefined;
      renderList();
      if (modal.open) void loadList();
    },
  });
  const cancelMarquee = historyMarquee({ list: rows, modal, marker: box("cli-history-marquee"), toolbar: box("cli-history-bulk") }, {
    enabled: ready, read: () => selection,
    write(ids) { selection = ids; renderSelection(); },
  });
  const entry = () => folders.get(cwd) ?? folders.values().next().value ?? (!browse.hidden ? browse : btn("cli-history-title-close"));
  const query = () => filter.value.trim().toLocaleLowerCase();

  function renderSelection() {
    let shown = 0;
    const enabled = ready();
    for (const [id, { row, check, open }] of rowControls) {
      check.checked = selection.has(id);
      check.disabled = !enabled;
      open.disabled = bulk.busy && check.checked;
      row.classList.toggle("cli-history-selected", check.checked);
      if (check.checked) ++shown;
    }
    if (listing || bulk.busy) refresh.setAttribute("aria-disabled", "true");
    else refresh.removeAttribute("aria-disabled");
    bulk.render({ cwd, targets: items.filter(item => selection.has(item.id)), hidden: selection.size - shown, ready: enabled });
  }

  function makeRow(item: HistoryRow): HTMLElement {
    const row = el("li", "cli-history-row");
    row.dataset.cliHistoryRow = item.id;
    const label = el("label", "cli-history-checkbox");
    const check = el("input");
    check.type = "checkbox";
    check.setAttribute("aria-label", tr(`选择：${item.name}`, `Select: ${item.name}`));
    check.addEventListener("change", () => {
      if (check.checked) selection.add(item.id);
      else selection.delete(item.id);
      renderSelection();
    });
    label.append(check);
    const open = button("", () => openRecord(item), "button--quiet session-link");
    open.dataset.history = item.id;
    const name = el("span", "cli-history-name", item.name);
    if (item.webSessionId && picker.isOpened(item.webSessionId)) {
      name.append(el("small", "cli-history-linked", tr("已在 Web 打开", "Opened in Web")));
    }
    open.append(name, el("small", "numerical cli-history-time", historyTime(item.updatedAt)));
    row.append(label, open);
    const failure = failures.get(item.id);
    if (failure) {
      row.dataset.deleteFailed = "";
      const reason = el("p", "session-overview-failure small", failure);
      reason.id = `cli-history-refusal-${item.id}`;
      open.setAttribute("aria-describedby", reason.id);
      check.setAttribute("aria-describedby", reason.id);
      row.append(reason);
    }
    rowControls.set(item.id, { row, open, check });
    return row;
  }

  function renderList(): void {
    cancelMarquee();
    const matched = items.filter(row => row.name.toLocaleLowerCase().includes(query()));
    const active = document.activeElement;
    const id = active?.closest<HTMLElement>("[data-cli-history-row]")?.dataset.cliHistoryRow;
    rowControls.clear();
    rows.replaceChildren(...matched.slice(0, visible).map(makeRow));
    rows.hidden = !rowControls.size;
    more.hidden = visible >= matched.length;
    renderSelection();
    if (id) {
      const row = rowControls.get(id);
      const target = (active instanceof HTMLInputElement ? row?.check : row?.open) ?? filter;
      (target.disabled ? filter : target).focus({ preventScroll: true });
    }
    notice(listStatus, listing ? tr("正在读取会话…", "Loading sessions…") : available === false
      ? tr("CLI 历史不可用。", "CLI history unavailable.") : available && !matched.length
        ? query() ? tr("没有匹配的会话。", "No matching sessions.") : tr("此目录没有 CLI 会话。", "No CLI sessions in this directory.") : "");
    picker.renderBookmarks();
  }

  async function loadList(): Promise<void> {
    const directory = cwd;
    if (!directory || listing) return;
    const request = listing = new AbortController();
    notice(listError);
    notice(listStatus, tr("正在读取会话…", "Loading sessions…"));
    renderSelection();
    try {
      const data = await api.request(`/api/cli-history?${new URLSearchParams({ cwd: directory })}`, undefined,
        AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]));
      if (listing !== request) return;
      if (typeof data.available !== "boolean" || !Array.isArray(data.sessions)) throw new Error("Invalid history list");
      available = data.available;
      items = list(data.sessions).map(object).flatMap(row => {
        const id = str(row.id);
        return available && /^[a-f0-9]{64}$/u.test(id) && row.cwd === directory && typeof row.adopted === "boolean"
          ? [{ id, name: str(row.name) || tr("未命名 CLI 会话", "Untitled CLI session"), cwd: directory,
            updatedAt: num(row.updatedAt) ?? 0, adopted: row.adopted, webSessionId: str(row.webSessionId) || undefined }] : [];
      });
      const present = new Set(items.map(item => item.id));
      selection = new Set([...selection].filter(id => present.has(id)));
    } catch {
      if (listing !== request) return;
      available = undefined;
      notice(listError, tr("目录不可用。请刷新。", "Directory unavailable. Refresh the list."));
    } finally {
      if (listing === request) {
        listing = undefined;
        renderList();
      }
    }
  }

  function setDirectory(directory: string): void {
    cancelMarquee();
    bulk.dismiss();
    listing?.abort();
    listing = undefined;
    cwd = directory;
    failures = new Map();
    filter.value = "";
    items = [];
    selection.clear();
    visible = pageSize;
    available = undefined;
    notice(listError);
    mount();
    renderList();
    if (directory) {
      picker.onDirectory(directory);
      void loadList();
    }
  }

  function mount() {
    for (const [path, node] of folders) node.setAttribute("aria-expanded", String(cwd === path));
    const parent = folders.get(cwd)?.parentElement ?? index;
    if (results.parentElement !== parent) parent.append(results);
    results.hidden = !cwd;
  }

  function scopeChanged(reset = false): boolean {
    const { paths, browse: supported } = picker.scope();
    browse.hidden = !supported;
    const signature = JSON.stringify(paths);
    if (tree.dataset.paths !== signature) {
      tree.dataset.paths = signature;
      const focused = document.activeElement instanceof HTMLButtonElement ? document.activeElement.dataset.directory : undefined;
      folders.clear();
      tree.replaceChildren(...paths.map(path => {
        const li = el("li", "cli-history-folder");
        const node = button("", () => setDirectory(cwd === path ? "" : path), "button--quiet session-group-toggle");
        node.dataset.directory = path;
        node.setAttribute("aria-controls", "cli-history-results");
        const labels = el("span", "cli-history-folder-label");
        const fullPath = el("span", "path small muted workspace-full-path", path);
        fullPath.dir = "ltr";
        labels.append(el("strong", "session-group-label", picker.directoryLabel(path)), fullPath);
        const ns = "http://www.w3.org/2000/svg";
        const icon = document.createElementNS(ns, "svg");
        icon.setAttribute("aria-hidden", "true");
        icon.setAttribute("fill", "currentColor");
        icon.setAttribute("viewBox", "0 0 24 24");
        icon.setAttribute("focusable", "false");
        const use = document.createElementNS(ns, "use");
        use.setAttribute("href", "/icons.svg#browse");
        icon.append(use);
        const indicator = el("span", "session-group-chevron");
        indicator.setAttribute("aria-hidden", "true");
        node.append(icon, labels, indicator);
        folders.set(path, node);
        li.append(node);
        return li;
      }));
      mount();
      if (focused && modal.open) (folders.get(focused) ?? entry()).focus({ preventScroll: true });
    }
    notice(box("cli-history-directory-hint"), !paths.length ? tr("没有目录。", "No directories.") : "");
    if (reset || (cwd && !folders.has(cwd))) {
      bulk.reset();
      setDirectory("");
      return true;
    }
    return false;
  }

  filter.addEventListener("input", () => { visible = pageSize; renderList(); });
  btn("cli-history-clear").addEventListener("click", () => {
    selection.clear();
    renderSelection();
    byId("cli-history-count", HTMLElement).focus({ preventScroll: true });
  });
  refresh.addEventListener("click", () => { if (!bulk.busy) void loadList(); });
  more.addEventListener("click", () => {
    const previous = visible;
    visible += pageSize;
    renderList();
    [...rowControls.values()][previous]?.open.focus();
  });
  return {
    titleFor: (id: string) => items.find(item => item.webSessionId === id)?.name,
    refreshMembership: () => {
      for (const item of items) {
        if (!item.webSessionId) continue;
        const name = rowControls.get(item.id)?.open.querySelector(".cli-history-name");
        if (!name) continue;
        const badge = name.querySelector(".cli-history-linked");
        if (picker.isOpened(item.webSessionId)) {
          if (!badge) name.append(el("small", "cli-history-linked", tr("已在 Web 打开", "Opened in Web")));
        } else badge?.remove();
      }
      picker.renderBookmarks();
    },
    entry, scopeChanged, setDirectory, query,
    get cwd() { return cwd; },
    reset: () => { bulk.dismiss(); setDirectory(""); },
    adopted(item: HistoryRow, webSessionId: string) {
      if (cwd !== item.cwd) return;
      items = items.map(row => row.id === item.id ? { ...row, adopted: true, webSessionId } : row);
      if (modal.open && !index.hidden) renderList();
    },
    focusRecord(id?: string) { ((id && rowControls.get(id)?.open) || filter).focus({ preventScroll: true }); },
  };
}
