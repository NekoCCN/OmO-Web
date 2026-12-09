import { RequestError, cliHistoryPath } from "./api.ts";
import type { Api, BranchSource, Session } from "./api.ts";
import { cliHistoryTree, historyTime } from "./cli-history-tree.ts";
import type { HistoryRow } from "./cli-history-tree.ts";
import { showNativeActivity } from "./details.ts";
import { byId, button, el, errorText, list, notice, num, object, str } from "./dom.ts";
import { roleOf, Transcript } from "./transcript.ts";
import { tr } from "./locale.ts";

type Picker = {
  readonly scope: () => { readonly paths: readonly string[]; readonly browse: boolean };
  readonly directoryLabel: (cwd: string) => string;
  readonly bookmarks: () => Iterable<Session>;
  readonly isOpened: (webId: string) => boolean;
  readonly onDirectory: (cwd: string) => void;
  readonly browse: (onDismiss: () => void) => boolean;
  readonly onClose: () => void;
  readonly openBookmark: (session: Session) => void;
  readonly openBranch: (source: BranchSource) => void;
  readonly resumeUnavailable: () => string;
  readonly onResumed: (session: Session, show: boolean) => void;
};

const box = (id: string) => byId(id, HTMLElement);
const btn = (id: string) => byId(id, HTMLButtonElement);

export function cliHistory(api: Api, picker: Picker) {
  const modal = byId("cli-history-dialog", HTMLDialogElement);
  const browse = btn("cli-history-browse");
  const index = box("cli-history-index");
  const record = box("cli-history-record");
  const title = box("cli-history-record-title");
  const activity = box("cli-history-activity");
  const refreshActivity = btn("cli-history-refresh-activity");
  const branch = btn("cli-history-branch");
  const resume = btn("cli-history-resume");
  const resumeStatus = box("cli-history-resume-status");
  const resumeError = box("cli-history-resume-error");
  const transcript = new Transcript(box("cli-history-messages"), modal, box("cli-history-empty"), true, "history");
  const tree = cliHistoryTree(api, { ...picker, renderBookmarks }, openRecord);
  let selected: HistoryRow | undefined;
  let reading: AbortController | undefined;
  let snapshot: AbortController | undefined;
  let readable = false;
  let suspended = false;
  let listScroll = 0;
  const opening = new Set<string>();

  function renderBookmarks(): void {
    if (!modal.open || index.hidden) return;
    const query = tree.query();
    const matches = [...picker.bookmarks()].filter(row => row.cwd === tree.cwd)
      .map(row => ({ ...row, name: tree.titleFor(row.id) ?? row.name }))
      .filter(row => row.name.toLocaleLowerCase().includes(query))
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const host = box("cli-history-web-list");
    const signature = JSON.stringify(matches.map(({ id, name, archived }) => [id, name, archived, picker.isOpened(id)]));
    if (host.dataset.rows === signature) return;
    host.dataset.rows = signature;
    const focus = document.activeElement instanceof HTMLButtonElement && host.contains(document.activeElement) ? document.activeElement.dataset.session : undefined;
    host.replaceChildren(...matches.map(row => {
      const li = el("li");
      const open = button("", () => picker.openBookmark(row), "button--quiet session-link");
      open.dataset.session = row.id;
      open.append(el("span", "", row.name));
      if (picker.isOpened(row.id)) open.append(el("small", "cli-history-linked", tr("已在 Web 打开", "Opened in Web")));
      if (row.archived) open.append(el("small", "", tr("已归档", "Archived")));
      li.append(open);
      return li;
    }));
    box("cli-history-bookmarks").hidden = !matches.length;
    if (focus) ([...host.querySelectorAll("button")].find(row => row.dataset.session === focus) ?? box("cli-history-search")).focus({ preventScroll: true });
  }

  function update(): void {
    const reason = picker.resumeUnavailable();
    const pending = selected !== undefined && opening.has(selected.id);
    branch.disabled = !readable || pending;
    resume.disabled = !selected || pending || Boolean(reason);
    refreshActivity.disabled = !readable || snapshot !== undefined;
    notice(resumeStatus, pending ? tr("正在尝试打开同一会话…", "Opening the same session in Web…") : selected ? reason : "");
  }

  function scopeChanged(reset = false): void {
    if (!modal.open && !suspended) return;
    if (tree.scopeChanged(reset)) {
      stopRecord();
      record.hidden = true;
      index.hidden = false;
      if (modal.open) tree.entry().focus();
    }
  }

  const recordPath = (row: HistoryRow) => cliHistoryPath(row.id);

  async function loadActivity(row: HistoryRow): Promise<void> {
    snapshot?.abort();
    const request = snapshot = new AbortController();
    update();
    const previousStatus = activity.querySelector("[data-activity-status]");
    previousStatus?.remove();
    const status = el("p", "small muted", tr("正在读取原生快照…", "Loading native snapshot…"));
    status.dataset.activityStatus = "";
    status.setAttribute("role", "status");
    activity.append(status);
    try {
      const data = await api.request(`${recordPath(row)}/activity`, undefined,
        AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]));
      if (request.signal.aborted || !modal.open || selected !== row) return;
      showNativeActivity(activity, data);
    } catch (error) {
      if (!request.signal.aborted && modal.open && selected === row) {
        status.textContent = tr(`无法读取原生快照：${errorText(error)}`, `Could not load the native snapshot: ${errorText(error)}`);
        status.className = "notice error small";
        status.setAttribute("role", "alert");
      }
    } finally {
      if (snapshot === request) {
        snapshot = undefined;
        update();
      }
    }
  }

  async function loadRecord(row: HistoryRow): Promise<void> {
    reading?.abort();
    const request = reading = new AbortController();
    const status = box("cli-history-record-status");
    notice(status, tr("正在读取对话记录…", "Loading conversation…"));
    notice(box("cli-history-record-error"));
    try {
      const data = await api.request(recordPath(row), undefined,
        AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]));
      if (request.signal.aborted || !modal.open || selected !== row) return;
      const session = object(data.session);
      title.textContent = str(session.name) || row.name;
      readable = true;
      update();
      const modified = historyTime(num(session.updatedAt) ?? row.updatedAt);
      notice(box("cli-history-record-updated"), modified && tr(`记录更新：${modified}`, `Record updated: ${modified}`));
      const entries = list(data.messages).map(object).map((message, i) => {
        const toolId = roleOf(message) === "toolResult" && str(message.toolCallId);
        return { key: toolId ? `result:${toolId}` : `history-${i}`, message };
      });
      transcript.render(entries, "", new Map(), false, undefined, undefined, row.id);
      requestAnimationFrame(() => { if (!request.signal.aborted && modal.open && selected === row) modal.scrollTop = 0; });
    } catch (error) {
      if (request.signal.aborted || !modal.open || selected !== row) return;
      if (error instanceof RequestError && (error.code === "history_too_large" || error.code === "history_preview_too_large")) {
        notice(box("cli-history-record-error"),
          tr("这条 CLI 记录过大，无法预览。仍可尝试在 Web 继续。",
            "This CLI record is too large to preview. You can still try to continue in Web."));
        return;
      }
      notice(box("cli-history-record-error"),
        tr("会话不可用。返回并刷新列表。", "Session unavailable. Go back and refresh the list."));
    } finally {
      if (reading === request) {
        reading = undefined;
        notice(status);
      }
    }
  }

  function stopRecord(): void {
    reading?.abort();
    reading = undefined;
    snapshot?.abort();
    snapshot = undefined;
    selected = undefined;
    readable = false;
    notice(resumeError);
    update();
    transcript.reset();
    activity.replaceChildren();
  }

  function openRecord(item: HistoryRow): void {
    if (tree.cwd !== item.cwd) return;
    listScroll = modal.scrollTop;
    stopRecord();
    const row = selected = { ...item };
    index.hidden = true;
    record.hidden = false;
    title.textContent = row.name;
    box("cli-history-record-meta").textContent = row.cwd;
    notice(box("cli-history-record-updated"));
    box("cli-history-empty").hidden = true;
    title.focus({ preventScroll: true });
    modal.scrollTop = 0;
    update();
    void loadRecord(row);
  }

  browse.addEventListener("click", () => {
    suspended = true;
    modal.close();
    if (!picker.browse(() => { open(); browse.focus(); })) open();
  });
  refreshActivity.addEventListener("click", () => { if (selected && readable) void loadActivity(selected); });
  branch.addEventListener("click", () => {
    if (selected && readable) picker.openBranch({ kind: "history", id: selected.id, name: selected.name });
  });
  resume.addEventListener("click", async () => {
    const row = selected;
    if (!row || resume.disabled) return;
    const token = api.token;
    opening.add(row.id);
    const stillSelected = () => modal.open && selected === row;
    notice(resumeError);
    update();
    resumeStatus.focus();
    try {
      // Leave the HTTP mutation to finish if the user dismisses the record. A
      // late response must not navigate away from the user's new selection.
      const session = await api.resumeHistory(row.id);
      if (token !== api.token) return;
      if (session.cwd !== row.cwd) throw new Error(tr("返回的会话不属于所选目录。", "The returned session does not belong to the selected directory."));
      tree.adopted(row, session.id);
      picker.onResumed(session, stillSelected());
      renderBookmarks();
    } catch (error) {
      if (stillSelected()) {
        notice(resumeError, error instanceof RequestError && error.code === "session_held"
          ? tr("会话正在另一端打开，请关闭 CLI 后再试。", "This session is open in CLI. Close it and try again.")
          : tr("恢复失败。请刷新列表后重试。", "Resume failed. Refresh the list and try again."));
        if (document.activeElement === resumeStatus) resumeError.focus();
      }
    } finally {
      opening.delete(row.id);
      update();
    }
  });
  btn("cli-history-back").addEventListener("click", () => {
    const id = selected?.id;
    stopRecord();
    record.hidden = true;
    index.hidden = false;
    renderBookmarks();
    tree.focusRecord(id);
    modal.scrollTop = listScroll;
  });
  modal.querySelector("[data-close]")?.addEventListener("click", () => modal.close());
  modal.addEventListener("close", () => {
    if (modal.open || suspended) return;
    stopRecord();
    tree.reset();
    picker.onClose();
  });
  function open(cwd?: string): void {
    if (modal.open) return;
    if (!suspended) {
      stopRecord();
      record.hidden = true;
      index.hidden = false;
      tree.reset();
    }
    scopeChanged();
    modal.showModal();
    scopeChanged();
    suspended = false;
    if (cwd && picker.scope().paths.includes(cwd)) tree.setDirectory(cwd);
    else renderBookmarks();
    tree.entry().focus();
  }
  return { open, update, scopeChanged, renderBookmarks, refreshMembership: () => {
    if (modal.open && !index.hidden) tree.refreshMembership();
  } };
}
