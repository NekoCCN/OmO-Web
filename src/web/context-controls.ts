import { RequestError, sessionPath } from "./api.ts";
import { button, el, field, num, object, str } from "./dom.ts";
import type { Wire } from "./dom.ts";
import { tr, uiLocale } from "./locale.ts";
import type { OverviewContext } from "./details.ts";
import type { WebExtraRequest } from "../web-extra-management.ts";

export type ContextControlsContext = OverviewContext & {
  readonly sessionId: string;
  readonly viewKey: object | string;
  readonly availability: "ready" | "busy" | "connecting" | "offline" | "unavailable" | "unsupported";
  readonly extraManagement?: boolean;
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
}): { sync: (context?: ContextControlsContext) => void } {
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

  const counts = el("dl", "context-readings");
  const [user, userValue] = reading(tr("用户消息", "User messages"));
  const [assistant, assistantValue] = reading(tr("助手消息", "Assistant messages"));
  const [tools, toolsValue] = reading(tr("工具调用", "Tool calls"));
  counts.append(user, assistant, tools);
  const composition = el("div", "context-composition stack stack--tight");
  composition.append(el("h4", "small", tr("会话计数", "Session counts")), counts,
    el("p", "small muted", tr("原生未报告 token 分类。", "Token breakdown not reported.")));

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
  const canRequest = (scope: ContextControlsContext | undefined) => scope?.availability === "ready" && scope.extraManagement !== false;

  function render(): void {
    const availability = context?.extraManagement === false ? "unsupported" : context?.availability;
    const usage = context?.usage;
    host.hidden = !context;
    const reportedPercent = usage?.status === "ok" ? usage.percent : undefined;
    usagePercent.textContent = reportedPercent === undefined ? notReported : percent(reportedPercent);
    meter.hidden = reportedPercent === undefined;
    if (reportedPercent !== undefined) {
      meter.value = Math.min(reportedPercent, 100);
      fill.setAttribute("width", String(meter.value));
    }
    usedValue.textContent = count(usage?.status === "ok" ? usage.tokens : undefined);
    windowValue.textContent = count(usage?.status === "ok" ? usage.window : undefined);
    userValue.textContent = count(context?.userMessages);
    assistantValue.textContent = count(context?.assistantMessages);
    toolsValue.textContent = count(context?.toolCalls);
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
    retry.disabled = !ready;
    status.classList.toggle("error", error && ready);
    const availabilityMessage = availability === "busy" ? tr("会话忙碌。", "Session busy.")
      : availability === "offline" ? tr("已离线。", "Offline.")
      : availability === "connecting" ? tr("正在连接…", "Connecting…")
      : availability === "unsupported" || availability === "unavailable" ? tr("阈值设置不可用。", "Threshold settings unavailable.") : "";
    const nextStatus = availabilityMessage || message;
    if (status.textContent !== nextStatus) status.textContent = nextStatus;
  }

  async function run(operation: Input): Promise<void> {
    if (!context || !canRequest(context) || pending) return;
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
    const action = operation.action;
    const write = action === "set" || action === "reset";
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
  return { sync(next) {
    if (context?.sessionId !== next?.sessionId || context?.viewKey !== next?.viewKey || context?.modelKey !== next?.modelKey ||
        (context?.extraManagement === false) !== (next?.extraManagement === false)) {
      pending?.abort();
      pending = settings = undefined;
      input.value = message = "";
      attempted = retryRead = error = false;
    }
    context = next;
    render();
    if (canRequest(next) && !attempted) void run({ action: "show" });
  } };
}
