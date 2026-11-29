import { button, el, list, object, str } from "./dom.ts";
import type { Wire } from "./dom.ts";
import { tr } from "./locale.ts";
import { knownActivityState } from "./native-activity.ts";

type Read = (key: string, cursor: string | undefined, signal: AbortSignal) => Promise<Wire>;
export type BindTaskOutput = (detail: HTMLDetailsElement, host: HTMLElement, actions: HTMLElement, setModel: (effective?: Wire) => void) => void;
const labels = new Map([
  ["assistant", tr("助手", "Assistant")], ["tool", tr("工具", "Tool")], ["final", tr("最终答复", "Final answer")],
]);
const cursorPattern = /^(?:0|[1-9]\d{0,3})\.[a-f0-9]{64}$/u;

export function createTaskOutput() {
  let selected: { key: string; host: HTMLElement; root: HTMLElement; opener: HTMLButtonElement; model?: Wire; setModel: (effective?: Wire) => void;
    cancel: () => void; refresh: () => void } | undefined;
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
    bind(key: string, detail: HTMLDetailsElement, host: HTMLElement, actions: HTMLElement, setModel: (effective?: Wire) => void, read: Read) {
      const opener = button("", () => {
        if (selected?.host === host) reset();
        else openOutput();
      }, "button--primary task-output-open");
      host.id = `task-output-${key}`;
      opener.setAttribute("aria-controls", host.id);
      actions.append(opener);
      syncOpener(opener, selected?.key === key);
      if (selected?.key === key) {
        host.append(selected.root);
        selected.host = host;
        selected.opener = opener;
        selected.setModel = setModel;
        setModel(selected.model);
      }
      detail.addEventListener("toggle", () => {
        if (!detail.isConnected || detail.closest("[hidden]")) return;
        if (!detail.open && selected?.host === host) reset();
      });
      function openOutput() {
        if (!detail.open || !detail.isConnected || detail.closest("[hidden]")) return;
        reset();
        const root = el("section", "task-output stack stack--tight");
        const status = el("p", "small muted break");
        status.setAttribute("role", "status");
        const rows = el("ol", "task-output-rows");
        rows.tabIndex = 0;
        rows.setAttribute("aria-label", tr("子代理可见输出", "Visible subagent output"));
        rows.hidden = true;
        const actions = el("div", "task-output-actions");
        actions.setAttribute("role", "group");
        actions.setAttribute("aria-label", tr("输出操作", "Output actions"));
        let next: string | undefined;
        let previous: string | undefined;
        let pending: AbortController | undefined;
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
        root.append(el("h4", "", tr("可见输出", "Visible output")), status, rows, actions);
        function load(cursor?: string) {
          const request = pending = new AbortController();
          root.removeAttribute("data-failed");
          status.classList.remove("notice", "error");
          status.textContent = tr("读取中…", "Loading…");
          rows.replaceChildren();
          rows.hidden = true;
          next = previous = undefined;
          controls();
          const live = () => selected?.root === root && pending === request && !request.signal.aborted &&
            root.isConnected && !root.closest("[hidden]") && root.closest("details")?.open === true;
          const fail = (message = tr("无法读取任务输出。", "Could not read task output.")) => {
            const focus = document.activeElement;
            root.setAttribute("data-failed", "");
            status.classList.add("notice", "error");
            status.textContent = message;
            if (focus === back || focus === more) refresh.focus({ preventScroll: true });
            if (focus === selected?.opener || root.contains(focus)) {
              root.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
            }
          };
          void read(key, cursor, request.signal).then(data => {
            if (!live()) return;
            if (data.status === "stale") return fail(tr("输出已更新。刷新后从第一页查看。", "Output changed. Refresh to start from the first page."));
            if (data.status === "ownership_changed" || data.status === "not_found") {
              if (selected) { selected.model = undefined; selected.setModel(); }
              return fail(tr("任务归属未确认。", "Task ownership unverified."));
            }
            if (data.status === "unavailable" && data.reason === "unsupported") {
              return fail(tr("宿主不支持读取任务输出。", "The host does not support task output."));
            }
            const taskStatus = knownActivityState(str(data.taskStatus));
            const content = list(data.rows).map(object);
            if (data.status !== "ok" || !taskStatus || (data.coverage !== "recent" && data.coverage !== "full") ||
              !Array.isArray(data.rows) || content.length > 6 ||
              !content.every(row => labels.has(str(row.kind)) && typeof row.text === "string" && row.text.length <= 480)) return fail();
            if (selected) {
              selected.model = data.effectiveModel === undefined ? undefined : object(data.effectiveModel);
              selected.setModel(selected.model);
            }
            status.textContent = [taskStatus,
              data.coverage === "recent" && tr("近期输出", "Recent output"),
              !content.length && tr("无可见输出", "No visible output"),
              data.hostTruncated === true && tr("宿主已截断", "Host truncated output"),
              data.filtered === true && tr("部分内容已省略", "Some content omitted"),
            ].filter(Boolean).join(" · ");
            rows.replaceChildren(...content.map(row => {
              const item = el("li", "task-output-row");
              item.append(el("span", "small metric-label", labels.get(str(row.kind))), el("p", "small", str(row.text)));
              return item;
            }));
            rows.hidden = !content.length;
            next = cursorPattern.test(str(data.next)) ? str(data.next) : undefined;
            previous = cursorPattern.test(str(data.previous)) ? str(data.previous) : undefined;
            rows.scrollTop = 0;
          }, () => { if (live()) fail(); }).finally(() => {
            if (pending === request) { pending = undefined; controls(); }
          });
        }
        selected = { key, host, root, opener, setModel, cancel: () => pending?.abort(), refresh: () => { if (!pending) load(); } };
        host.append(root);
        syncOpener(opener, true);
        load();
      }
    },
  };
}
