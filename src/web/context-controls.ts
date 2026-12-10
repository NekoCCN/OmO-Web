import { RequestError, sessionPath } from "./api.ts";
import { button, el, field, num, object, str } from "./dom.ts";
import type { Wire } from "./dom.ts";
import { tr, uiLocale } from "./locale.ts";
import type { OverviewContext } from "./details.ts";
import type { WebContextSnapshot, WebExtraRequest } from "../web-extra-management.ts";

export type ContextControlsContext = OverviewContext & {
  readonly sessionId: string;
  readonly viewKey: object | string;
  readonly availability: "ready" | "busy" | "connecting" | "offline" | "unavailable" | "unsupported";
  readonly extraManagement?: boolean;
  readonly composition?: boolean;
};

type Input = Extract<WebExtraRequest, { surface: "auto-compact" }>["input"];
type Settings = { readonly model: string; readonly window: number; readonly baseline: number;
  readonly trigger: number; readonly override: number | null };
const MIN_PERCENT = 40;
const notReported = tr("未报告", "Not reported");
const number = new Intl.NumberFormat(uiLocale, { maximumFractionDigits: 2 });
const count = (value: number | undefined) => value === undefined ? "—" : number.format(value);
const percent = (value: number) => `${number.format(value)}%`;
const tokens = (value: number) => `${number.format(value)} ${tr("token", "tokens")}`;
const bytes = (value: number) => value < 1024 ? `${number.format(value)} B` : `${number.format(value / 1024)} KiB`;
const contextRoles = [
  ["user", tr("用户消息", "User messages")], ["assistant", tr("助手消息", "Assistant messages")],
  ["toolResult", tr("工具结果", "Tool results")], ["compactionSummary", tr("压缩摘要", "Compaction summaries")],
  ["branchSummary", tr("分支摘要", "Branch summaries")], ["custom", tr("扩展消息", "Extension messages")],
  ["bashExecution", tr("终端输出", "Terminal output")],
] as const satisfies readonly [keyof WebContextSnapshot["messages"], string][];

function readSettings(value: unknown): Settings | undefined {
  const raw = object(value);
  const model = str(raw.model), window = num(raw.window), baseline = num(raw.baseline);
  const trigger = num(raw.trigger), override = raw.override === null ? null : num(raw.override);
  if (!model || window === undefined || window <= 0 || baseline === undefined || !Number.isInteger(baseline) ||
      baseline < MIN_PERCENT || baseline > 100 || trigger === undefined || trigger < 0 || trigger > window ||
      override === undefined || (override !== null && override < 0)) return;
  return { model, window, baseline, trigger, override };
}

function savedPercent(settings: Settings): number {
  return settings.override === null ? settings.baseline : Math.max(0, (1 - settings.override / settings.window) * 100);
}
const thresholdInput = (settings: Settings) => String(Math.round(savedPercent(settings)));
const setsSameThreshold = (settings: Settings, candidate: number) =>
  settings.override === settings.window - Math.floor(settings.window * candidate / 100);

function reading(label: string): [HTMLElement, HTMLElement] {
  const item = el("div");
  const value = el("dd", "numerical");
  item.append(el("dt", "small muted", label), value);
  return [item, value];
}

export function mountContextControls(host: HTMLElement, { request }: {
  readonly request: (path: string, body: WebExtraRequest, signal: AbortSignal) => Promise<Wire>;
}): { sync: (context?: ContextControlsContext) => void; refreshComposition: () => void } {
  const usage = el("section", "context-usage stack stack--tight");
  const usageHead = el("header", "row row--between");
  const usagePercent = el("span", "context-percent numerical");
  usageHead.append(el("h3", "", tr("上下文", "Context")), usagePercent);
  const meter = el("meter", "sr-only");
  meter.max = 100;
  meter.setAttribute("aria-label", tr("原生上下文使用率", "Native context usage"));
  const gauge = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  gauge.classList.add("context-gauge");
  gauge.setAttribute("viewBox", "0 0 100 1");
  gauge.setAttribute("preserveAspectRatio", "none");
  gauge.setAttribute("aria-hidden", "true");
  const fill = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  fill.setAttribute("height", "1");
  gauge.append(fill);
  const readings = el("dl", "context-readings");
  const [used, usedValue] = reading(tr("已用 token", "Tokens used"));
  const [windowSize, windowValue] = reading(tr("窗口 token", "Window tokens"));
  readings.append(used, windowSize);
  usage.append(usageHead, meter, gauge, readings);

  const composition = el("div", "context-composition stack stack--tight");
  const compositionHead = el("header", "row row--between");
  const compositionRefresh = button(tr("刷新", "Refresh"), () => void loadComposition(), "button--quiet small");
  compositionRefresh.setAttribute("aria-label", tr("刷新上下文组成", "Refresh context composition"));
  const compositionStatus = el("p", "small muted");
  compositionStatus.setAttribute("role", "status");
  const compositionRows = el("dl", "context-readings");
  compositionHead.append(el("h3", "", tr("上下文组成", "Context composition")), compositionRefresh);
  composition.append(compositionHead, compositionStatus, compositionRows);

  const form = el("form", "context-compaction stack stack--tight");
  const active = el("span", "small muted");
  const formHead = el("header", "row row--between");
  formHead.append(el("h3", "", tr("自动压缩", "Auto-compaction")), active);
  const model = el("p", "small muted break");
  const input = el("input", "numerical");
  input.type = "number";
  input.min = String(MIN_PERCENT);
  input.step = "1";
  input.inputMode = "numeric";
  input.setAttribute("aria-describedby", "context-current context-status");
  const current = el("p", "context-current small muted numerical");
  current.id = "context-current";
  const candidate = el("div", "context-candidate");
  const preview = button(tr("预览", "Preview"), () => submit("preview"), "button--quiet small");
  preview.dataset.contextPreview = "";
  candidate.append(field(tr("压缩阈值 (%)", "Threshold (%)"), input), preview);
  const save = el("button", "button button--primary small", tr("保存阈值", "Save threshold"));
  save.type = "submit";
  const reset = button(tr("恢复默认", "Reset to default"), () => submit("reset"), "button--quiet small");
  reset.dataset.contextReset = "";
  const actions = el("div", "context-actions");
  actions.append(save, reset);
  const status = el("p", "context-status small muted");
  status.id = "context-status";
  status.setAttribute("role", "status");
  const retry = button(tr("重新读取", "Read again"), () => { input.focus(); void run({ action: "show" }); }, "button--quiet small");
  form.append(formHead, model, current, candidate, actions, status, retry);
  host.classList.add("subpanel", "stack", "context-controls");
  host.replaceChildren(usage, composition, form);

  let context: ContextControlsContext | undefined;
  let settings: Settings | undefined;
  let pending: AbortController | undefined;
  let attempted = false;
  let retryRead = false;
  let message = "";
  let error = false;
  let compositionRequest: AbortController | undefined;
  let compositionAttempted = false;
  const canRead = (scope: ContextControlsContext | undefined) => scope?.extraManagement !== false &&
    (scope?.availability === "ready" || scope?.availability === "busy");
  const canReadComposition = () => context?.composition === true &&
    (context.availability === "ready" || context.availability === "busy" || context.availability === "unsupported");

  async function loadComposition(): Promise<void> {
    if (!context || !canReadComposition() || compositionRequest) return;
    const owner = context;
    const controller = compositionRequest = new AbortController();
    compositionAttempted = true;
    compositionRefresh.disabled = true;
    compositionStatus.textContent = tr("正在读取…", "Reading…");
    const note = (text: string) => { compositionRows.replaceChildren(); compositionStatus.textContent = text; };
    try {
      const reply = await request(`${sessionPath(owner.sessionId)}/extra`, { surface: "context", input: { action: "show" } },
        AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]));
      if (compositionRequest !== controller) return;
      if (reply.ok !== true) {
        if (reply.code === "unsupported") return note(tr("当前 Native 不提供上下文组成。", "This Native runtime does not report context composition."));
        throw new RequestError("", 502, str(reply.code));
      }
      const snapshot = object(reply.result).snapshot as WebContextSnapshot | null;
      if (snapshot === null) return note(tr("此分支尚未记录上下文。", "No context recorded for this branch yet."));
      const model = snapshot.model;
      const modelKey = model && `${model.provider}/${model.id}`;
      if (owner.modelKey && modelKey && owner.modelKey !== modelKey) {
        return note(tr("等待当前模型的上下文。", "Waiting for this model’s context."));
      }
      const rows: HTMLElement[] = [];
      const add = (label: string, value: string) => {
        const [row, cell] = reading(label);
        cell.textContent = value;
        rows.push(row);
      };
      add(tr("系统提示", "System prompt"), bytes(snapshot.systemPrompt.textBytes));
      for (const [role, label] of contextRoles) {
        const value = snapshot.messages[role];
        if (value && (value.entries || value.textBytes)) add(label, `${count(value.entries)} · ${bytes(value.textBytes)}`);
      }
      if (snapshot.activeTools !== null) add(tr("可用工具", "Active tools"), count(snapshot.activeTools));
      compositionRows.replaceChildren(...rows);
      const time = new Date(snapshot.capturedAt).toLocaleTimeString(uiLocale, { hour12: false });
      compositionStatus.textContent = tr(`最近采样 ${time} · 文本体积，不是 token`, `Last sampled ${time} · Text size, not tokens`);
    } catch {
      if (compositionRequest === controller) note(tr("无法读取上下文组成。", "Couldn't read context composition."));
    } finally {
      if (compositionRequest === controller) { compositionRequest = undefined; render(); }
    }
  }

  function render(): void {
    const availability = context?.extraManagement === false ? "unsupported" : context?.availability;
    const usage = context?.usage;
    host.hidden = !context;
    composition.hidden = context?.composition !== true;
    compositionRefresh.disabled = !canReadComposition() || Boolean(compositionRequest);
    const reportedPercent = usage?.status === "ok" ? usage.percent : undefined;
    usagePercent.textContent = reportedPercent === undefined ? notReported : percent(reportedPercent);
    meter.hidden = reportedPercent === undefined;
    if (reportedPercent !== undefined) {
      meter.value = Math.min(reportedPercent, 100);
      fill.setAttribute("width", String(meter.value));
    }
    usedValue.textContent = count(usage?.status === "ok" ? usage.tokens : undefined);
    windowValue.textContent = count(usage?.status === "ok" ? usage.window : undefined);
    active.textContent = context?.autoCompactionEnabled === undefined ? "" : context.autoCompactionEnabled
      ? tr("已开启", "On") : tr("已关闭", "Off");
    model.textContent = settings ? tr(`${settings.model} · 用户配置`, `${settings.model} · User settings`) : "—";
    current.textContent = settings ? tr(`${settings.override === null ? "默认" : "自定义"} ${percent(savedPercent(settings))} · 触发 ${tokens(settings.trigger)}`,
      `${settings.override === null ? "Default" : "Override"} ${percent(savedPercent(settings))} · Trigger at ${tokens(settings.trigger)}`) : "—";
    const ready = availability === "ready" && !pending;
    input.readOnly = !ready || !settings || retryRead;
    input.max = settings ? String(settings.baseline) : "";
    const candidate = input.valueAsNumber;
    const valid = Boolean(settings && Number.isInteger(candidate) && input.validity.valid);
    preview.disabled = input.readOnly || !valid;
    save.disabled = input.readOnly || !valid || Boolean(settings && setsSameThreshold(settings, candidate));
    reset.disabled = input.readOnly || settings?.override == null;
    retry.hidden = !retryRead;
    retry.disabled = !canRead(context) || Boolean(pending);
    status.classList.toggle("error", error);
    const availabilityMessage = availability === "busy" && settings ? tr("本轮结束后可修改。", "Editable after this turn.")
      : availability === "offline" ? tr("已离线。", "Offline.")
      : availability === "connecting" ? tr("正在连接…", "Connecting…")
      : availability === "unsupported" || availability === "unavailable" ? tr("阈值设置不可用。", "Threshold settings unavailable.") : "";
    const nextStatus = message || availabilityMessage;
    if (status.textContent !== nextStatus) status.textContent = nextStatus;
  }

  async function run(operation: Input): Promise<void> {
    const action = operation.action;
    const write = action === "set" || action === "reset";
    if (!context || !canRead(context) || (write && context.availability !== "ready") || pending) return;
    const controller = pending = new AbortController();
    const path = `${sessionPath(context.sessionId)}/extra`;
    const expectedModel = context.modelKey;
    const isCurrent = () => pending === controller && !controller.signal.aborted;
    const send = async (input: Input) => {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
      const reply = await request(path, { surface: "auto-compact", input }, signal);
      if (reply.ok !== true) throw new RequestError("", 422, str(reply.code));
      return object(reply.result);
    };
    attempted = true;
    retryRead = false;
    error = false;
    message = write ? tr("正在保存…", "Saving…") : tr("正在读取…", "Reading…");
    render();
    try {
      const result = await send(operation);
      if (!isCurrent()) return;
      const confirmed = write ? await send({ action: "show" }) : result;
      if (!isCurrent()) return;
      const next = readSettings(action === "preview" ? confirmed.proposed : confirmed);
      if (!next || confirmed.action !== (write ? "show" : action) || (expectedModel && next.model !== expectedModel) ||
          (action === "set" && !setsSameThreshold(next, operation.percent)) ||
          (action === "reset" && next.override !== null)) throw new RequestError("", 502, "extra_result_unconfirmed");
      if (action === "preview") {
        message = tr(`预览：触发 ${tokens(next.trigger)}`, `Preview: trigger at ${tokens(next.trigger)}`);
      } else {
        const previouslyEdited = !write && settings && input.value !== thresholdInput(settings);
        settings = next;
        if (!previouslyEdited) input.value = thresholdInput(next);
        message = action === "set" ? tr("阈值已保存。", "Threshold saved.")
          : action === "reset" ? tr("已恢复默认。", "Default restored.") : "";
      }
    } catch (failure) {
      if (!isCurrent()) return;
      const code = failure instanceof RequestError ? failure.code : "";
      error = true;
      retryRead = action === "show" || write;
      message = code === "unsupported" ? tr("当前模型不支持阈值设置。", "Threshold settings unavailable for this model.")
        : code === "session_busy" ? tr("会话忙碌。", "Session busy.")
        : write ? tr("未确认更改，请重新读取。", "Change not confirmed. Read again.")
        : tr("读取失败。", "Couldn't read threshold.");
    } finally {
      if (isCurrent()) { pending = undefined; render(); }
    }
  }

  function submit(action: "preview" | "set" | "reset"): void {
    if (action === "reset") {
      if (!reset.disabled) void run({ action, confirm: true });
    } else if (!(action === "set" ? save : preview).disabled) {
      void run(action === "set" ? { action, percent: input.valueAsNumber, confirm: true } : { action, percent: input.valueAsNumber });
    }
  }

  input.addEventListener("input", () => { if (!retryRead) { message = ""; error = false; } render(); });
  form.addEventListener("submit", event => { event.preventDefault(); submit("set"); });
  return { refreshComposition: () => { void loadComposition(); }, sync(next) {
    const changed = context?.sessionId !== next?.sessionId || context?.viewKey !== next?.viewKey || context?.modelKey !== next?.modelKey;
    const ended = context?.availability === "busy" && next?.availability === "ready";
    if (changed || context?.composition !== next?.composition) {
      compositionRequest?.abort();
      compositionRequest = undefined;
      compositionAttempted = false;
      compositionRows.replaceChildren();
      compositionStatus.textContent = "";
    }
    if (changed ||
        (context?.extraManagement === false) !== (next?.extraManagement === false)) {
      pending?.abort();
      pending = settings = undefined;
      input.value = message = "";
      attempted = retryRead = error = false;
    }
    context = next;
    render();
    if (canRead(next) && !attempted) void run({ action: "show" });
    if (canReadComposition() && (!compositionAttempted || ended)) void loadComposition();
  } };
}
