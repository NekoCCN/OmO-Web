import type { Api } from "./api.ts";
import { RequestError } from "./api.ts";
import { historyMarquee } from "./cli-history-marquee.ts";
import { historyTime } from "./cli-history-tree.ts";
import { byId, button, el, list, notice, object, str } from "./dom.ts";
import { tr } from "./locale.ts";
import { messageKey, roleOf, Transcript } from "./transcript.ts";
import type { TranscriptEntry } from "./transcript.ts";
import { readPage, readTranscriptStatus, TranscriptHistory } from "./transcript-history.ts";

const base = "/api/session-overview";
const idPattern = /^[a-f0-9]{64}$/u;
const limit = 32;
const box = (id: string) => byId(id, HTMLElement);
const btn = (id: string) => byId(id, HTMLButtonElement);

function deletionReason(status?: string) {
  switch (status) {
    case "in_use": return tr("使用中，未删除", "In use — not deleted");
    case "stale": return tr("记录已变，请刷新", "Record changed. Refresh.");
    case "unsafe": return tr("记录未通过校验，未删除", "Record failed validation — not deleted");
    case "unverified": return tr("无法校验删除条件，未删除", "Could not verify deletion conditions — not deleted");
    case "failed": return tr("移除失败，未删除", "Could not move the record — not deleted");
    default: return tr("删除结果未知，请刷新", "Deletion outcome unknown. Refresh.");
  }
}

export function bindSessionOverview(api: Api) {
  const dialog = byId("session-overview-dialog", HTMLDialogElement);
  const confirmation = byId("session-overview-confirm", HTMLDialogElement);
  const preview = byId("session-overview-preview", HTMLDialogElement);
  const previewTitle = box("session-overview-preview-title");
  const previewStatus = box("session-overview-preview-status");
  const previewClose = btn("session-overview-preview-close");
  const previewRetry = btn("session-overview-preview-retry");
  const previewEmpty = box("session-overview-preview-empty");
  const transcript = new Transcript(box("session-overview-preview-messages"), preview, previewEmpty, false);
  const launcher = btn("session-overview-button");
  const dismiss = btn("session-overview-close");
  const tree = box("session-overview-tree");
  const toolbar = box("session-overview-toolbar");
  const status = box("session-overview-status");
  const results = box("session-overview-results");
  const more = btn("session-overview-more");
  const remove = btn("session-overview-delete");
  const clear = btn("session-overview-clear");
  const refresh = btn("session-overview-refresh");
  const cancel = btn("session-overview-cancel");
  const apply = btn("session-overview-apply");
  const spell = box("session-overview-confirm-title");
  let run = new AbortController();
  let next: string | undefined;
  let supported = false;
  let writing = false;
  let selected = new Set<string>();
  let requested: string[] = [];
  const rows = new Map<string, { check: HTMLInputElement; open: HTMLButtonElement; node: HTMLElement; name: string; removed: () => void }>();
  const deleted = new Set<string>();
  let reading: AbortController | undefined;
  let history: TranscriptHistory | undefined;
  let opened: { id: string; opener: HTMLButtonElement } | undefined;

  function clearPreview() {
    reading?.abort();
    reading = undefined;
    history?.invalidate();
    history = undefined;
    transcript.reset();
    previewEmpty.hidden = true;
    previewRetry.hidden = true;
    notice(previewStatus);
  }

  async function loadPreview() {
    const row = opened;
    if (!row || !preview.open) return;
    clearPreview();
    const request = reading = new AbortController();
    const current = () => preview.open && opened === row && reading === request && !request.signal.aborted;
    const endpoint = `${base}/sessions/${row.id}`;
    notice(previewStatus, tr("读取会话…", "Loading conversation…"));
    try {
      const data = await api.request(endpoint, undefined, AbortSignal.any([request.signal, AbortSignal.timeout(20_000)]));
      if (!current()) return;
      const page = readPage(data.page);
      if (!page || !Array.isArray(data.messages)) throw new Error("Invalid transcript page");
      const tail: TranscriptEntry[] = list(data.messages).map(object).filter(roleOf)
        .map((message, i) => {
          const key = messageKey(message);
          return { key: key.startsWith("id:") || key.startsWith("result:") ? key : `preview:${i}`, message };
        });
      const changed = (added?: number) => {
        if (!current() || !history) return;
        if (history.status === "unavailable") {
          notice(previewStatus, tr("会话内容不可用。", "Conversation unavailable."));
          return;
        }
        notice(previewStatus, history.status === "truncated"
          ? tr("部分内容超出预览上限。", "Some content exceeds the preview limit.") : "");
        transcript.render([...history.entries, ...tail], "", new Map(), false, history.render(), added);
      };
      history = new TranscriptHistory(page, api, row.id, current, current, () => tail, changed, () => {
        previewClose.focus();
        void loadPreview();
      }, endpoint);
      history.status = readTranscriptStatus(data.transcript);
      changed();
    } catch {
      if (!current()) return;
      previewRetry.hidden = false;
      notice(previewStatus, tr("无法预览。重载或返回刷新列表。", "Preview unavailable. Reload or refresh the list."));
    }
  }

  previewClose.addEventListener("click", () => preview.close());
  previewRetry.addEventListener("click", () => { previewClose.focus(); void loadPreview(); });
  preview.addEventListener("close", () => {
    if (preview.open) return;
    const row = opened;
    opened = undefined;
    clearPreview();
    if (dialog.open) (row?.opener.isConnected ? row.opener : refresh).focus({ preventScroll: true });
  });

  function select(ids: Set<string>) {
    selected = new Set([...ids].filter(id => rows.has(id)).slice(0, limit));
    for (const [id, row] of rows) {
      row.check.checked = selected.has(id);
      row.check.disabled = !supported || writing || (selected.size >= limit && !row.check.checked);
      row.open.disabled = writing;
      row.node.toggleAttribute("data-selected", row.check.checked);
    }
    box("session-overview-count").textContent = tr(`已选 ${selected.size} 项`, `${selected.size} selected`);
    remove.disabled = !supported || writing || !selected.size;
    clear.disabled = writing || !selected.size;
    refresh.disabled = writing;
  }
  const cancelSelection = historyMarquee({ list: tree, modal: dialog, marker: box("session-overview-marquee"), toolbar }, {
    read: () => selected, write: select, enabled: () => supported && !writing,
  });
  const query = (cursor?: string) => cursor ? `?${new URLSearchParams({ cursor })}` : "";

  function addGroup(id: string, cwd: string, count: number) {
    const group = el("li", "session-overview-group");
    const branch = el("details", "session-overview-branch");
    const heading = el("summary", "session-overview-folder", `${cwd} · ${count}`);
    const removed = () => { heading.textContent = `${cwd} · ${--count}`; };
    const children = el("ul", "command-list");
    const hint = el("p", "small muted");
    let cursor: string | undefined;
    let loaded = false;
    let pending = false;
    const extra = button(tr("加载更多", "Load more"), () => void fill(cursor));
    extra.hidden = true;
    async function fill(page?: string) {
      if (pending) return;
      pending = true;
      extra.disabled = true;
      const { signal } = run;
      notice(hint, tr("读取会话…", "Loading sessions…"));
      try {
        const data = await api.request(`${base}/groups/${id}/sessions${query(page)}`, undefined, signal);
        if (signal.aborted) return;
        loaded = true;
        for (const item of list(data.sessions).map(object)) {
          const key = str(item.id), name = str(item.name);
          if (!idPattern.test(key) || !name || rows.has(key) || deleted.has(key)) continue;
          const node = el("li", "cli-history-row");
          node.dataset.cliHistoryRow = key;
          const label = el("label", "cli-history-checkbox");
          const check = el("input");
          check.type = "checkbox";
          check.setAttribute("aria-label", name);
          check.addEventListener("change", () => {
            const ids = new Set(selected);
            if (check.checked) ids.add(key); else ids.delete(key);
            select(ids);
          });
          label.append(check);
          const updated = typeof item.updatedAt === "number" ? historyTime(item.updatedAt) : "";
          const open = button(tr("预览", "Preview"), () => {
            opened = { id: key, opener: open };
            previewTitle.textContent = name;
            preview.showModal();
            preview.scrollTop = 0;
            void loadPreview();
          }, "button--quiet session-overview-preview-button");
          open.setAttribute("aria-label", tr(`预览：${name}`, `Preview: ${name}`));
          open.setAttribute("aria-haspopup", "dialog");
          node.append(label, el("span", "session-overview-name", name),
            el("span", "session-overview-date small muted", updated), open);
          rows.set(key, { node, check, open, name, removed });
          children.append(node);
        }
        cursor = idPattern.test(str(data.nextCursor)) ? str(data.nextCursor) : undefined;
        extra.hidden = !cursor;
        notice(hint, !children.childElementCount && !cursor ? tr("暂无记录", "No records") : "");
        select(selected);
      } catch {
        if (!signal.aborted) notice(hint, tr("读取失败，请刷新。", "Read failed. Refresh."));
      } finally { pending = false; extra.disabled = false; }
    }
    branch.addEventListener("toggle", () => { if (branch.open && !loaded) void fill(); });
    branch.append(heading, hint, children, extra);
    group.append(branch);
    tree.append(group);
  }

  async function groups(page?: string) {
    more.disabled = true;
    const { signal } = run;
    notice(status, tr("读取目录…", "Loading folders…"));
    try {
      const data = await api.request(`${base}/groups${query(page)}`, undefined, signal);
      if (signal.aborted) return;
      supported = data.removalSupported === true;
      for (const row of list(data.groups).map(object)) {
        const id = str(row.id), cwd = str(row.cwd);
        if (idPattern.test(id) && cwd && typeof row.sessionCount === "number") addGroup(id, cwd, row.sessionCount);
      }
      next = idPattern.test(str(data.nextCursor)) ? str(data.nextCursor) : undefined;
      more.hidden = !next;
      notice(status, !tree.childElementCount ? tr("暂无 CLI 会话", "No CLI sessions")
        : !supported ? tr("此主机仅可查看。", "This host is read-only.")
          : data.truncated === true ? tr("仅列出部分记录。", "Showing some records.") : "");
    } catch {
      if (!signal.aborted) notice(status, tr("读取失败，请刷新。", "Read failed. Refresh."));
    } finally {
      if (!signal.aborted) { more.disabled = false; select(selected); }
    }
  }

  function reset() {
    if (preview.open) preview.close();
    clearPreview();
    cancelSelection();
    run.abort();
    run = new AbortController();
    rows.clear();
    deleted.clear();
    tree.replaceChildren();
    results.replaceChildren();
    results.hidden = true;
    more.hidden = true;
    next = undefined;
    supported = false;
    select(new Set());
  }
  launcher.addEventListener("click", () => {
    reset();
    dialog.showModal();
    dismiss.focus();
    void groups();
  });
  dialog.addEventListener("close", () => { reset(); launcher.focus(); });
  dismiss.addEventListener("click", () => { if (!writing) dialog.close(); });
  dialog.addEventListener("cancel", event => { if (writing) event.preventDefault(); });
  refresh.addEventListener("click", () => { reset(); void groups(); });
  more.addEventListener("click", () => { if (next) void groups(next); });
  clear.addEventListener("click", () => select(new Set()));
  remove.addEventListener("click", () => {
    requested = [...selected];
    spell.textContent = tr(`删除 ${requested.length} 项 CLI 会话？`, `Delete ${requested.length} CLI sessions?`);
    confirmation.showModal();
    cancel.focus();
  });
  cancel.addEventListener("click", () => confirmation.close());
  confirmation.addEventListener("close", () => { if (!writing) remove.focus(); });
  apply.addEventListener("click", () => {
    if (!requested.length || writing) return;
    const ids = [...requested];
    writing = true;
    confirmation.close();
    select(selected);
    results.replaceChildren();
    results.hidden = true;
    notice(status, tr("正在删除…", "Deleting…"));
    void api.request(`${base}/delete`, { ids, confirm: true }).then(data => {
      let removed = 0;
      const receipts = new Map(list(data.results).map(object).map(entry => [str(entry.id), str(entry.status)]));
      for (const id of ids) {
        const row = rows.get(id);
        if (!row) continue;
        if (receipts.get(id) === "deleted") {
          deleted.add(id);
          row.node.remove(); rows.delete(id); row.removed(); removed++;
        } else {
          results.append(el("li", "", `${row.name} · ${deletionReason(receipts.get(id))}`));
        }
      }
      results.hidden = !results.childElementCount;
      notice(status, tr(`已删除 ${removed} 项`, `Deleted ${removed}`));
    }).catch(error => notice(status, error instanceof RequestError && error.code === "history_delete_busy"
      ? tr("另一批正在删除，本次未执行。", "Another batch is deleting. This batch did not run.") : deletionReason()))
      .finally(() => { writing = false; select(new Set()); refresh.focus(); });
  });
}
