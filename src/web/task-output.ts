import { button, el, list, object, str } from "./dom.ts";
import { RequestError } from "./api.ts";
import type { Wire } from "./dom.ts";
import { tr } from "./locale.ts";
import { prose } from "./markdown.ts";
import { knownActivityState } from "./native-activity.ts";
import { Transcript } from "./transcript.ts";
import type { TranscriptEntry } from "./transcript.ts";

type Read = (key: string, cursor: string | undefined, signal: AbortSignal) => Promise<Wire>;
export type BindTaskOutput = (detail: HTMLDetailsElement, host: HTMLElement, actions: HTMLElement, setModel: (effective?: Wire) => void) => void;
type SetFacts = (effective?: Wire, status?: string) => void;
const labels = new Map([
  ["assistant", tr("助手", "Assistant")], ["tool", tr("工具", "Tool")], ["final", tr("最终答复", "Final answer")],
]);
const encoder = new TextEncoder();
const rowBytes = 2048; // Native task-output projection limit, not a UTF-16 character count.
const cursorPattern = /^(?:0|[1-9]\d{0,3})\.[a-f0-9]{64}$/u;
const transcriptCursor = /^(?:0|[1-9]\d{0,9})\.[a-f0-9]{64}$/u;

function renderRow(row: Wire): HTMLElement {
  const item = el("li", "task-output-row");
  const kind = str(row.kind);
  const text = str(row.text);
  item.dataset.kind = kind;
  const body = kind === "tool" ? el("code", "plain", text) : prose(text);
  body.dir = "auto";
  item.append(el("span", "small metric-label", labels.get(kind)), body);
  if (kind === "tool" && row.failed === true) {
    item.dataset.toolFailed = "";
    item.append(el("span", "small task-output-tool-state", tr("执行失败", "Failed")));
  }
  return item;
}

export function createTaskOutput() {
  let selected: { key: string; host: HTMLElement; root: HTMLElement; opener: HTMLButtonElement; model?: Wire; setModel: SetFacts;
    visible: () => boolean; cancel: () => void; refresh: () => void } | undefined;
  function reset() {
    const previous = selected;
    selected = undefined;
    previous?.cancel();
    previous?.setModel();
    previous?.root.remove();
    if (previous) syncOpener(previous.opener, false);
  }
  function syncOpener(opener: HTMLButtonElement, open: boolean): void {
    opener.textContent = open ? tr("收起输出", "Hide output") : tr("查看输出", "View output");
    opener.setAttribute("aria-expanded", String(open));
  }
  return {
    reset,
    keep: (has: (key: string) => boolean) => { if (selected && !has(selected.key)) reset(); },
    refresh: () => selected?.refresh(),
    bind(key: string, detail: HTMLElement, host: HTMLElement, actions: HTMLElement | undefined,
      setModel: SetFacts, read: Read, openReader?: (trigger: HTMLButtonElement, keyboard: boolean) => void,
      readTranscript?: Read) {
      const inTask = detail instanceof HTMLDetailsElement;
      const visible = () => (!inTask || detail.open) && detail.isConnected && !detail.closest("[hidden]");
      const opener = button("", () => {
        if (selected?.host === host) reset();
        else openOutput();
      }, "button--primary task-output-open");
      if (actions) {
        host.id = `task-output-${key}`;
        opener.setAttribute("aria-controls", host.id);
        // The effective-model report immediately precedes the task actions.
        const before = actions.previousElementSibling ?? actions;
        if (openReader) {
          const controls = el("div", "row task-reading-entries");
          const reader = el("button", "button button--quiet task-reader-open", tr("悬浮阅读", "Floating reader"));
          reader.type = "button";
          reader.addEventListener("click", event => openReader(reader, event.detail === 0));
          reader.setAttribute("aria-haspopup", "dialog");
          reader.setAttribute("aria-controls", "task-reader-dialog");
          controls.append(opener, reader);
          before.before(controls);
        } else before.before(opener);
        actions.before(host);
      }
      syncOpener(opener, selected?.key === key);
      if (selected?.key === key) {
        host.append(selected.root);
        selected.host = host;
        selected.opener = opener;
        selected.setModel = setModel;
        selected.visible = visible;
        setModel(selected.model);
      }
      detail.addEventListener("toggle", () => {
        if (!detail.isConnected || detail.closest("[hidden]")) return;
        if (inTask && !detail.open && selected?.host === host) reset();
      });
      if (!inTask) openOutput();
      function openOutput() {
        if (!visible()) return;
        reset();
        const root = el("section", "task-output stack stack--tight");
        const heading = el("h4", "task-output-heading", tr("活动记录", "Activity"));
        const status = el("p", "small muted break");
        status.setAttribute("role", "status");
        const rows = el("ol", "task-output-rows");
        rows.tabIndex = 0;
        rows.setAttribute("role", "list");
        rows.setAttribute("aria-label", tr("子代理活动记录", "Subagent activity"));
        rows.hidden = true;
        const conversation = el("div", "messages task-transcript");
        conversation.setAttribute("aria-label", tr("子代理会话", "Subagent conversation"));
        const empty = el("p", "small muted", tr("暂无消息", "No messages yet"));
        let transcript: Transcript | undefined;
        let entries: TranscriptEntry[] = [];
        let structured = false;
        let omitted = false;
        let truncated = false;
        const actions = el("div", "task-output-actions");
        actions.setAttribute("role", "group");
        actions.setAttribute("aria-label", tr("输出操作", "Output actions"));
        let next: string | undefined;
        let previous: string | undefined;
        let displayedCursor: string | undefined;
        let displayedRows: readonly Wire[] = [];
        let pending: AbortController | undefined;
        let timer: number | undefined;
        function follow(cursor: string | undefined, delay: number) {
          clearTimeout(timer);
          timer = window.setTimeout(() => {
            if (selected?.root !== root || !selected.visible()) return;
            if (document.hidden || !navigator.onLine) return follow(cursor, 1500);
            if (!pending) load(cursor, true);
          }, delay);
        }
        const refresh = button(tr("刷新输出", "Refresh output"), () => { if (!pending) load(); }, "button--quiet");
        const back = button(tr("上一页", "Previous"), () => { if (!pending && previous) load(previous); }, "button--quiet");
        const more = button(tr("下一页", "Next"), () => { if (!pending && next) load(next); }, "button--quiet");
        back.setAttribute("aria-label", tr("上一页", "Previous page"));
        more.setAttribute("aria-label", tr("下一页", "Next page"));
        const controls = () => {
          refresh.setAttribute("aria-disabled", String(Boolean(pending)));
          back.setAttribute("aria-disabled", String(Boolean(pending) || !previous));
          more.setAttribute("aria-disabled", String(Boolean(pending) || !next));
        };
        actions.append(refresh, back, more);
        root.append(...(inTask ? [heading] : []), status, actions, rows);
        const clearRows = () => {
          rows.replaceChildren();
          rows.hidden = true;
          displayedRows = [];
        };
        function load(cursor?: string, automatic = false) {
          clearTimeout(timer);
          const request = pending = new AbortController();
          root.removeAttribute("data-failed");
          status.classList.remove("notice", "error");
          if (!automatic) status.textContent = tr("读取中…", "Loading…");
          if (!structured && cursor !== displayedCursor) clearRows();
          next = previous = undefined;
          controls();
          // The roster can replace the detail element while this exact task's output is pending.
          const live = () => selected?.root === root && pending === request && !request.signal.aborted &&
            root.isConnected && selected.visible();
          const fail = (message = tr("无法读取任务输出。", "Could not read task output.")) => {
            actions.hidden = false;
            const focus = document.activeElement;
            root.setAttribute("data-failed", "");
            status.classList.add("notice", "error");
            status.textContent = message;
            if (focus === back || focus === more || rows.contains(focus)) refresh.focus({ preventScroll: true });
            clearRows();
            if (message === changed || message === ownership) {
              transcript?.reset();
              conversation.remove();
              empty.remove();
              entries = [];
              structured = false;
            }
            if (focus === selected?.opener || root.contains(focus)) {
              root.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
            }
          };
          const changed = tr("输出已更新，请刷新。", "Output changed. Refresh.");
          const ownership = tr("任务归属未确认。", "Task ownership unverified.");
          const result = async () => {
            if (readTranscript && (structured || cursor === undefined)) {
              const page = await readTranscript(key, cursor, request.signal);
              if (!live() || page.status !== "unavailable" || page.reason !== "structured_absent" || cursor !== undefined) return page;
            }
            return read(key, cursor, request.signal);
          };
          void result().then(data => {
            if (!live()) return;
            if (data.status === "stale") {
              if (structured && cursor) follow(undefined, 1000);
              return fail(changed);
            }
            if (data.status === "ownership_changed" || data.status === "not_found") {
              if (selected) { selected.model = undefined; selected.setModel(); }
              return fail(ownership);
            }
            if (data.status === "unavailable" && data.reason === "unsupported") {
              return fail(tr("宿主不支持读取任务输出。", "The host does not support task output."));
            }
            const taskStatus = knownActivityState(str(data.taskStatus));
            const active = data.taskStatus === "pending" || data.taskStatus === "running" || data.taskStatus === "paused";
            if (data.status === "ok" && data.source === "journal") {
              const content = list(data.messages).map(object);
              if (!taskStatus || !Array.isArray(data.messages) || content.length > 40 ||
                !content.every(row => ["assistant", "user", "toolResult", "bashExecution"].includes(str(row.role)))) return fail();
              structured = true;
              actions.hidden = true;
              if (!cursor) { entries = []; omitted = false; truncated = false; }
              omitted ||= data.filtered === true;
              truncated ||= data.truncated === true;
              const offset = entries.length;
              entries.push(...content.map((message, index) => ({ key: `task:${offset + index}`, message })));
              if (!conversation.isConnected) {
                root.append(empty, conversation);
                const scroller = root.closest<HTMLElement>("#details-scroll, .task-reader-scroll") ?? root;
                transcript = new Transcript(conversation, scroller, empty, false);
              }
              if (selected) selected.setModel(undefined, taskStatus);
              status.textContent = [
                truncated && tr("部分记录过长或未写完", "Some records are too long or incomplete"),
                omitted && tr("已隐藏部分内容", "Some content hidden"),
              ].filter(Boolean).join(" · ");
              rows.hidden = true;
              back.hidden = true;
              const tail = transcriptCursor.test(str(data.tail)) ? str(data.tail) : undefined;
              const page = str(data.next);
              if (transcriptCursor.test(page) && parseInt(page, 10) > (cursor ? parseInt(cursor, 10) : 0)) {
                follow(page, 0);
              } else if (active) follow(tail, 1500);
              if (!cursor || content.length) transcript?.render(entries, "", new Map());
              return;
            }
            actions.hidden = false;
            if (structured) {
              transcript?.reset();
              empty.remove();
              conversation.remove();
              transcript = undefined;
              entries = [];
              structured = false;
              back.hidden = false;
              more.textContent = tr("下一页", "Next");
              more.setAttribute("aria-label", tr("下一页", "Next page"));
            }
            const content = list(data.rows).map(object);
            if (data.status !== "ok" || !taskStatus || (data.coverage !== "recent" && data.coverage !== "full") ||
              !Array.isArray(data.rows) || content.length > 6 ||
              !content.every(row => labels.has(str(row.kind)) && typeof row.text === "string" &&
                row.text.length <= rowBytes && encoder.encode(row.text).byteLength <= rowBytes)) return fail();
            if (selected) {
              selected.model = data.effectiveModel === undefined ? undefined : object(data.effectiveModel);
              selected.setModel(selected.model, taskStatus);
            }
            status.textContent = [inTask && taskStatus,
              data.coverage === "recent"
                ? tr("近期输出", "Recent output")
                : tr("输出记录", "Recorded output"),
              !content.length && tr("无可见输出", "No visible output"),
              data.hostTruncated === true && tr("宿主已截断", "Host truncated output"),
              data.filtered === true && tr("部分内容已省略", "Some content omitted"),
            ].filter(Boolean).join(" · ");
            const focus = document.activeElement;
            for (const [index, row] of content.entries()) {
              const before = displayedRows[index];
              if (before && before.kind === row.kind && before.text === row.text && before.failed === row.failed) continue;
              const node = renderRow(row);
              const current = rows.children[index];
              if (current) {
                if (current.contains(focus)) rows.focus({ preventScroll: true });
                current.replaceWith(node);
              } else {
                rows.append(node);
              }
            }
            while (rows.childElementCount > content.length) {
              const last = rows.lastElementChild;
              if (last?.contains(focus)) (content.length ? rows : refresh).focus({ preventScroll: true });
              last?.remove();
            }
            displayedRows = content;
            displayedCursor = cursor;
            rows.hidden = !content.length;
            next = cursorPattern.test(str(data.next)) ? str(data.next) : undefined;
            previous = cursorPattern.test(str(data.previous)) ? str(data.previous) : undefined;
            if (active && !previous) follow(undefined, 1500);
            if (automatic) return;
            const focused = document.activeElement;
            const anchor = actions.contains(focused) ? (inTask ? heading : status)
              : focused === selected?.opener ? selected.opener : undefined;
            const pane = root.closest("#details-scroll, .task-reader-scroll")?.getBoundingClientRect();
            const control = focused?.getBoundingClientRect();
            const firstRow = rows.firstElementChild?.getBoundingClientRect();
            if (anchor && pane && control && firstRow && control.top >= pane.top && control.bottom <= pane.bottom &&
                firstRow.bottom > pane.bottom) {
              anchor.scrollIntoView({ block: "start", inline: "nearest", behavior: "instant" });
            }
          }, (error: unknown) => {
            if (!live()) return;
            if (automatic && (!(error instanceof RequestError) || error.status >= 500 || error.status === 429)) {
              status.textContent = tr("连接中断，正在重试…", "Connection interrupted. Retrying…");
              follow(cursor, 4000);
            } else fail();
          }).finally(() => {
            if (pending === request) { pending = undefined; controls(); }
          });
        }
        selected = { key, host, root, opener, setModel, visible, cancel: () => {
          clearTimeout(timer);
          pending?.abort();
          transcript?.reset();
        },
          refresh: () => { if (!pending) load(); } };
        host.append(root);
        syncOpener(opener, true);
        load();
        if (inTask) root.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      }
    },
  };
}
