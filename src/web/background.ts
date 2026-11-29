import { RequestError } from "./api.ts";
import type { Api } from "./api.ts";
import { executionTime, runtimeKey } from "./dag-graph.ts";
import { executionState, taskMeta } from "./dag-readout.ts";
import { button, el, field, list, notice, num, object, str } from "./dom.ts";
import type { Wire } from "./dom.ts";
import { tr, uiLocale } from "./locale.ts";
import { timeText } from "./native-activity.ts";
import { runtimeMessage, taskRosterRows } from "./runtime-summary.ts";

const numbers = new Intl.NumberFormat(uiLocale);
const mutableStatuses = new Set(["pending", "running", "paused"]);
type Kind = "send" | "cancel";
type TaskAction = { readonly action: "send"; readonly key: string; readonly message: string }
  | { readonly action: "cancel"; readonly key: string };
const receipts = new Map([
  ["steered", tr("消息已送达", "Message delivered")], ["queued", tr("消息已排队", "Message queued")],
  ["held", tr("消息待恢复后送达", "Message held")], ["revived", tr("任务已恢复", "Task resumed")],
  ["cancelled", tr("任务已取消", "Task canceled")], ["cancel_pending", tr("已请求取消", "Cancel requested")],
  ["released", tr("任务已释放", "Task released")], ["noop", tr("无变化", "No change")],
]);
const outcomes: Record<Kind, ReadonlySet<string>> = {
  send: new Set(["steered", "queued", "held", "revived"]),
  cancel: new Set(["cancelled", "cancel_pending", "released", "noop"]),
};
const unavailable = () => tr("不可用", "Unavailable");

function section(title: string) {
  const root = el("section", "subpanel stack stack--tight execution-section");
  const count = el("span", "small muted numerical");
  const status = el("p", "small muted");
  status.setAttribute("role", "status");
  const rows = el("ul", "execution-roster");
  root.append(el("header", "row row--between"), status, rows);
  root.querySelector("header")?.append(el("h3", "", title), count);
  return { root, count, status, rows };
}

function renderMonitors(target: ReturnType<typeof section>, data?: Wire): void {
  const { count, status, rows } = target;
  const total = num(data?.activeCount);
  const entries = list(data?.monitors).map(object);
  rows.replaceChildren();
  count.textContent = "";
  status.hidden = false;
  if (!data) status.textContent = tr("读取中…", "Loading…");
  else if (data.status !== "ok" || total === undefined || !Number.isSafeInteger(total) || total < 0 ||
      !Array.isArray(data.monitors) || entries.length > 256 || entries.length > total) {
    status.textContent = tr("监控状态不可用", "Monitor status unavailable");
  } else if (total === 0) {
    status.textContent = tr("无监控", "No monitors");
  } else {
    count.textContent = numbers.format(total);
    status.textContent = entries.length < total || data.truncated === true
      ? tr(`显示 ${numbers.format(entries.length)} 项 · 只读`, `${numbers.format(entries.length)} shown · Read-only`)
      : tr("只读", "Read-only");
    for (const entry of entries) {
      const started = executionTime(entry.startedAtMs);
      if (!str(entry.description) || typeof entry.paused !== "boolean" || started === undefined) continue;
      const row = el("li", "execution-roster-row stack stack--tight");
      const heading = el("div", "execution-heading");
      heading.append(el("strong", "", str(entry.description)), executionState(entry.paused ? "paused" : "running"));
      const time = el("time", "small muted numerical", timeText(started));
      time.dateTime = new Date(started).toISOString();
      row.append(heading, time);
      rows.append(row);
    }
  }
}

export function createBackground(host: HTMLElement, api: Api, canWrite: (path: string) => boolean) {
  const tasks = section(tr("任务", "Tasks"));
  const monitors = section(tr("监控", "Monitors"));
  const feedback = el("p", "notice small");
  feedback.setAttribute("role", "status");
  feedback.hidden = true;
  tasks.root.append(feedback);
  host.append(tasks.root, monitors.root);
  let path = "";
  let visible = false;
  let read: AbortController | undefined;
  let posting: AbortController | undefined;
  let taskData: Wire | undefined;
  let monitorData: Wire | undefined;
  let eventRevision = 0;
  let edit: { readonly key: string; readonly kind: Kind; readonly root: HTMLElement } | undefined;
  const controls = new Map<string, { slot: HTMLElement; send: HTMLButtonElement; cancel: HTMLButtonElement }>();
  const allowed = (row: Wire) => mutableStatuses.has(str(row.status)) && canWrite(path);

  function focus(control?: HTMLElement): void {
    if (visible) (control?.getClientRects().length ? control : host).focus({ preventScroll: true });
  }
  function syncButtons(): void {
    for (const [key, { send, cancel }] of controls) {
      send.setAttribute("aria-disabled", String(Boolean(posting) || edit?.key === key && edit.kind === "send"));
      cancel.setAttribute("aria-disabled", String(Boolean(posting) || edit?.key === key && edit.kind === "cancel"));
    }
  }
  function dismiss(returnFocus = false): void {
    const previous = edit;
    previous?.root.remove();
    edit = undefined;
    syncButtons();
    if (returnFocus && previous) focus(controls.get(previous.key)?.[previous.kind]);
  }
  function message(text?: string, error = false): void {
    feedback.classList.toggle("error", error);
    notice(feedback, text);
  }

  function refreshRows(): void {
    const active = document.activeElement;
    const focused = active instanceof HTMLElement && tasks.rows.contains(active);
    const targetKey = focused ? active.closest<HTMLElement>("[data-background-key]")?.dataset.backgroundKey : undefined;
    const focusKind = focused && active.matches(".background-cancel") ? "cancel" : "send";
    const rows = taskData && taskRosterRows(taskData);
    const { count, status } = tasks;
    count.textContent = rows?.length ? numbers.format(rows.length) : "";
    status.hidden = Boolean(rows);
    status.textContent = !taskData ? tr("读取中…", "Loading…") : taskData.status === "empty"
      ? tr("无任务", "No tasks") : runtimeMessage(taskData);
    controls.clear();
    tasks.rows.replaceChildren();
    const editable = new Set<string>();
    const seen = new Set<string>();
    const duplicate = new Set<string>();
    for (const row of rows ?? []) {
      const key = runtimeKey(row.key);
      if (seen.has(key)) duplicate.add(key);
      seen.add(key);
    }
    for (const [index, row] of (rows ?? []).entries()) {
      const key = runtimeKey(row.key);
      const title = str(row.title) || `${tr("任务", "Task")} ${numbers.format(index + 1)}`;
      const item = el("li", "execution-roster-row stack stack--tight");
      item.dataset.backgroundKey = key;
      const heading = el("div", "execution-heading");
      heading.append(el("strong", "", title), executionState(str(row.status)));
      item.append(heading, taskMeta(row));
      if (key && !duplicate.has(key) && allowed(row)) {
        editable.add(key);
        const actions = el("div", "row execution-actions");
        const send = button(tr("发消息", "Message"), () => openEditor(key, title, "send"), "background-send");
        const cancel = button(tr("取消任务", "Cancel task"), () => openEditor(key, title, "cancel"), "button--danger background-cancel");
        send.setAttribute("aria-label", tr(`发消息：${title}`, `Message: ${title}`));
        cancel.setAttribute("aria-label", tr(`取消任务：${title}`, `Cancel task: ${title}`));
        const slot = el("div", "background-editor-slot");
        actions.append(send, cancel);
        item.append(actions, slot);
        controls.set(key, { slot, send, cancel });
        if (edit?.key === key) slot.append(edit.root);
      }
      tasks.rows.append(item);
    }
    const omitted = num(taskData?.omittedCount);
    if (rows && omitted) {
      status.hidden = false;
      status.textContent = tr(`另有 ${numbers.format(omitted)} 项未显示`, `${numbers.format(omitted)} omitted`);
    }
    if (edit && !editable.has(edit.key)) dismiss();
    syncButtons();
    if (focused && document.activeElement === document.body) {
      focus(active.isConnected ? active : targetKey ? controls.get(targetKey)?.[focusKind] : undefined);
    }
  }

  async function submit(action: TaskAction): Promise<void> {
    if (!visible || posting || !canWrite(path) || !controls.has(action.key) || !edit) return;
    const request = posting = new AbortController();
    const target = edit;
    const input = target.root.querySelector("textarea");
    const buttons = [...target.root.querySelectorAll("button")];
    if (input) input.readOnly = true;
    for (const control of buttons) control.setAttribute("aria-disabled", "true");
    syncButtons();
    message(tr("提交中…", "Submitting…"));
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(28_000)]);
    try {
      const receipt = await api.request(`${path}/background/actions`, action, signal, 200);
      if (posting !== request) return;
      const kind = str(receipt.kind);
      if (receipt.status !== "ok" || receipt.key !== action.key || receipt.action !== action.action) {
        message(tr("未确认操作结果", "Outcome unconfirmed"), true);
      } else if (outcomes[action.action].has(kind)) {
        message(receipts.get(kind));
        dismiss(target.root.contains(document.activeElement));
      } else message(tr("操作未执行", "Action not applied"), true);
    } catch (error) {
      if (posting !== request) return;
      if (error instanceof RequestError && error.code === "background_delivery_uncertain") {
        message(tr("送达未确认，勿重复发送", "Delivery unconfirmed. Don’t resend."), true);
        dismiss(target.root.contains(document.activeElement));
      } else if (error instanceof RequestError && ["task_not_found", "session_changed", "session_not_open",
        "unsupported", "background_unavailable", "engine_unavailable"].includes(error.code)) {
        message(tr("任务不可用", "Task unavailable"), true);
        dismiss(target.root.contains(document.activeElement));
        taskData = { status: "unavailable" };
        refreshRows();
      } else {
        message(tr("未确认操作结果", "Outcome unconfirmed"), true);
      }
    } finally {
      if (posting === request) {
        posting = undefined;
        if (input) input.readOnly = false;
        for (const control of buttons) control.removeAttribute("aria-disabled");
        syncButtons();
        if (visible) {
          read?.abort();
          read = undefined;
          load(path, true);
        }
        else taskData = undefined;
      }
    }
  }

  function openEditor(key: string, title: string, kind: Kind): void {
    const slot = controls.get(key)?.slot;
    if (!slot || posting || !canWrite(path) || (edit?.key === key && edit.kind === kind)) return;
    dismiss();
    message();
    const root = el("form", `background-editor background-${kind === "send" ? "message" : "confirmation"} stack stack--tight`);
    const input = kind === "send" ? el("textarea") : undefined;
    const back = button(tr("返回", "Back"), () => { if (!posting) dismiss(true); }, "button--quiet");
    const confirm = el("button", kind === "send" ? "button button--primary" : "button button--danger background-confirm",
      kind === "send" ? tr("发送", "Send") : tr("确认取消", "Confirm cancel"));
    confirm.type = "submit";
    if (input) {
      input.rows = 2;
      input.maxLength = 32_000;
      input.required = true;
      root.append(field(tr(`发给 ${title}`, `To ${title}`), input));
    } else root.append(el("p", "small", tr(`取消「${title}」？`, `Cancel “${title}”?`)));
    const footer = el("div", "row execution-actions");
    footer.append(back, confirm);
    root.append(footer);
    root.addEventListener("submit", event => {
      event.preventDefault();
      if (input && !input.value.trim()) { input.focus(); return; }
      void submit(input ? { action: "send", key, message: input.value } : { action: "cancel", key });
    });
    edit = { key, kind, root };
    slot.append(root);
    syncButtons();
    (input ?? back).focus();
  }

  function reset(): void {
    read?.abort();
    posting?.abort();
    read = posting = undefined;
    visible = false;
    path = "";
    taskData = monitorData = undefined;
    dismiss();
    message();
    refreshRows();
    renderMonitors(monitors);
  }
  function load(session: string, refresh = false): void {
    if (path && path !== session) reset();
    path = session;
    visible = true;
    if (read || (!refresh && taskData)) return;
    const request = read = new AbortController();
    const revision = eventRevision;
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(20_000)]);
    void api.request(`${path}/background`, undefined, signal).then(data => {
      if (read !== request) return;
      taskData = object(data.tasks);
      if (revision === eventRevision) monitorData = object(data.monitors);
    }, () => {
      if (read !== request) return;
      taskData = { status: "unavailable", reason: "read_failed" };
      if (revision === eventRevision) monitorData = { status: "unavailable" };
    }).finally(() => {
      if (read !== request) return;
      read = undefined;
      refreshRows();
      renderMonitors(monitors, monitorData);
    });
  }
  return {
    load,
    leave() { visible = false; read?.abort(); read = undefined; taskData = undefined; },
    reset,
    unavailable() {
      const focused = host.contains(document.activeElement);
      reset();
      visible = !host.hidden;
      tasks.status.textContent = unavailable();
      renderMonitors(monitors, { status: "unavailable" });
      if (focused && document.activeElement === document.body) focus();
    },
    monitor(data: Wire) {
      eventRevision++;
      monitorData = { ...data, status: "ok" };
      if (visible) renderMonitors(monitors, monitorData);
    },
  };
}
