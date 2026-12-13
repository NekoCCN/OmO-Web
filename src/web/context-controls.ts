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
  ["user", tr("用户消息", "User messages"), "user"], ["assistant", tr("助手消息", "Assistant messages"), "assistant"],
  ["toolResult", tr("工具结果", "Tool results"), "tool"], ["compactionSummary", tr("压缩摘要", "Compaction summaries"), "summary"],
  ["branchSummary", tr("分支摘要", "Branch summaries"), "summary"], ["custom", tr("扩展消息", "Extension messages"), "other"],
  ["bashExecution", tr("终端输出", "Terminal output"), "other"],
] as const satisfies readonly [keyof WebContextSnapshot["messages"], string, string][];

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

function contextGauge() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.classList.add("context-gauge");
  svg.setAttribute("viewBox", "0 0 100 1");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-hidden", "true");
  return svg;
}

export function mountContextControls(host: HTMLElement, { request }: {
  readonly request: (path: string, body: WebExtraRequest, signal: AbortSignal) => Promise<Wire>;
}): { sync: (context?: ContextControlsContext) => void; refreshComposition: () => void } {
  const usagePanel = el("section", "context-usage stack stack--tight");
  const usageHead = el("header", "row row--between");
  const usagePercent = el("span", "context-percent numerical");
  const usageState = el("span", "context-usage-state small");
  usageHead.append(el("h3", "", tr("上下文", "Context")), usageState);
  const meter = el("meter", "sr-only");
  meter.max = 100;
  meter.setAttribute("aria-label", tr("原生上下文使用率", "Native context usage"));
  const gauge = contextGauge();
  const fill = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  fill.setAttribute("height", "1");
  const compositionBar = document.createElementNS("http://www.w3.org/2000/svg", "g");
  compositionBar.classList.add("context-composition-bar");
  const marker = document.createElementNS("http://www.w3.org/2000/svg", "line");
  marker.setAttribute("y2", "1");
  marker.setAttribute("vector-effect", "non-scaling-stroke");
  gauge.append(fill, compositionBar, marker);
  const tokenCount = el("span", "small muted numerical");
  const readings = el("div", "row row--between context-usage-readings");
  readings.append(usagePercent, tokenCount);
  const legend = el("div", "context-legend small muted numerical");
  usagePanel.append(usageHead, meter, gauge, readings, legend);

  const composition = el("details", "context-composition");
  const compositionBody = el("div", "fold-body stack stack--tight");
  const compositionHead = el("div", "row row--between");
  const compositionRefresh = button(tr("刷新", "Refresh"), () => void loadComposition(), "button--quiet small");
  compositionRefresh.setAttribute("aria-label", tr("刷新上下文组成", "Refresh context composition"));
  const compositionStatus = el("p", "small muted");
  compositionStatus.setAttribute("role", "status");
  const compositionRows = el("dl", "context-readings");
  compositionHead.append(compositionStatus, compositionRefresh);
  compositionBody.append(compositionHead, compositionRows);
  composition.append(el("summary", "", tr("上下文组成", "Context composition")), compositionBody);

  const editor = el("details", "context-compaction");
  const form = el("form", "fold-body stack stack--tight");
  const active = el("span", "context-compaction-state small muted numerical");
  const formHead = el("summary");
  formHead.append(tr("自动压缩", "Auto-compaction"), active);
  editor.append(formHead, form);
  const model = el("p", "small muted break");
  const input = el("input", "numerical");
  input.type = "number";
  input.min = String(MIN_PERCENT);
  input.step = "1";
  input.inputMode = "numeric";
  input.setAttribute("aria-describedby", "context-current context-status");
  const slider = el("input", "context-slider");
  slider.type = "range";
  slider.min = input.min;
  slider.step = input.step;
  slider.setAttribute("aria-label", tr("压缩阈值 (%)", "Threshold (%)"));
  slider.setAttribute("aria-describedby", "context-current context-status");
  const limits = el("div", "row row--between small muted numerical context-slider-limits");
  const upperLimit = el("span");
  limits.append(el("span", "", percent(MIN_PERCENT)), upperLimit);
  const scale = el("div", "context-scale");
  scale.append(slider, limits);
  const current = el("p", "context-current small muted numerical");
  current.id = "context-current";
  const candidate = el("div", "context-candidate");
  const preview = button(tr("预览", "Preview"), () => submit("preview"), "button--quiet small");
  preview.dataset.contextPreview = "";
  candidate.append(scale, field(tr("阈值 (%)", "Threshold (%)"), input));
  const save = el("button", "button button--primary small", tr("保存阈值", "Save threshold"));
  save.type = "submit";
  const reset = button(tr("恢复默认", "Reset"), () => submit("reset"), "button--quiet small");
  reset.setAttribute("aria-label", tr("恢复默认", "Reset to default"));
  reset.dataset.contextReset = "";
  const actions = el("div", "context-actions");
  actions.append(save, preview, reset);
  const status = el("p", "context-status small muted");
  status.id = "context-status";
  status.setAttribute("role", "status");
  const retry = button(tr("重新读取", "Read again"), () => { input.focus(); void run({ action: "show" }); }, "button--quiet small");
  form.append(model, current, candidate, actions, status, retry);
  host.classList.add("subpanel", "stack", "context-controls");
  host.replaceChildren(usagePanel, composition, editor);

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

  function clearComposition(text: string): void {
    compositionRows.replaceChildren();
    compositionBar.replaceChildren();
    legend.replaceChildren();
    compositionStatus.textContent = text;
  }

  async function loadComposition(): Promise<void> {
    if (!context || !canReadComposition() || compositionRequest) return;
    const owner = context;
    const controller = compositionRequest = new AbortController();
    compositionAttempted = true;
    compositionRefresh.disabled = true;
    compositionStatus.textContent = tr("正在读取…", "Reading…");
    try {
      const reply = await request(`${sessionPath(owner.sessionId)}/extra`, { surface: "context", input: { action: "show" } },
        AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]));
      if (compositionRequest !== controller) return;
      if (reply.ok !== true) {
        if (reply.code === "unsupported") return clearComposition(tr("当前 Native 不提供上下文组成。", "This Native runtime does not report context composition."));
        throw new RequestError("", 502, str(reply.code));
      }
      const snapshot = object(reply.result).snapshot as WebContextSnapshot | null;
      if (snapshot === null) return clearComposition(tr("此分支尚未记录上下文。", "No context recorded for this branch yet."));
      const model = snapshot.model;
      const modelKey = model && `${model.provider}/${model.id}`;
      if (owner.modelKey && modelKey && owner.modelKey !== modelKey) {
        return clearComposition(tr("等待当前模型的上下文。", "Waiting for this model’s context."));
      }
      const rows: HTMLElement[] = [];
      const segments: { readonly label: string; readonly size: number; readonly color: string }[] = [];
      const add = (label: string, value: string, color?: string, size = 0) => {
        const [row, cell] = reading(label);
        cell.textContent = value;
        if (color) {
          row.dataset.contextTone = color;
          if (size > 0) segments.push({ label, size, color });
        }
        rows.push(row);
      };
      add(tr("系统提示", "System prompt"), bytes(snapshot.systemPrompt.textBytes), "system", snapshot.systemPrompt.textBytes);
      for (const [role, label, color] of contextRoles) {
        const value = snapshot.messages[role];
        if (value && (value.entries || value.textBytes)) add(label, `${count(value.entries)} · ${bytes(value.textBytes)}`, color, value.textBytes);
      }
      if (snapshot.activeTools !== null) add(tr("可用工具", "Active tools"), count(snapshot.activeTools));
      compositionRows.replaceChildren(...rows);
      const total = segments.reduce((sum, segment) => sum + segment.size, 0);
      legend.replaceChildren();
      if (total) legend.append(el("span", "", tr("按文本体积分色，非 token 占比", "Text size, not token share")));
      let offset = 0;
      compositionBar.replaceChildren(...segments.map(({ label, size, color }) => {
        const key = el("span", "", `${label} ${bytes(size)}`);
        key.dataset.contextTone = color;
        legend.append(key);
        const segment = document.createElementNS("http://www.w3.org/2000/svg", "rect");
        const width = 100 * size / total;
        segment.setAttribute("x", String(offset));
        segment.setAttribute("width", String(width));
        segment.setAttribute("height", "1");
        segment.dataset.contextTone = color;
        offset += width;
        return segment;
      }));
      const time = new Date(snapshot.capturedAt).toLocaleTimeString(uiLocale, { hour12: false });
      compositionStatus.textContent = tr(`最近采样 ${time} · 文本体积，不是 token`, `Last sampled ${time} · Text size, not tokens`);
    } catch {
      if (compositionRequest === controller) clearComposition(tr("无法读取上下文组成。", "Couldn't read context composition."));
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
    const trigger = settings ? 100 * settings.trigger / settings.window : undefined;
    usagePercent.textContent = reportedPercent === undefined ? notReported : percent(reportedPercent);
    meter.hidden = reportedPercent === undefined;
    const tone = reportedPercent === undefined ? "unknown" : reportedPercent >= 100 ? "full"
      : trigger !== undefined && context?.autoCompactionEnabled === true && reportedPercent >= trigger ? "threshold" : "used";
    usagePanel.dataset.tone = tone;
    usageState.textContent = tone === "full" ? tr("窗口已满", "Window full")
      : tone === "threshold" ? tr("达到阈值", "At threshold") : "";
    if (reportedPercent !== undefined) {
      meter.value = Math.min(reportedPercent, 100);
      fill.setAttribute("width", String(meter.value));
      // Byte shares partition only the used portion; the threshold stays in window coordinates.
      compositionBar.setAttribute("transform", `scale(${meter.value / 100} 1)`);
    }
    if (trigger !== undefined) {
      marker.setAttribute("x1", String(trigger));
      marker.setAttribute("x2", String(trigger));
    }
    marker.toggleAttribute("hidden", trigger === undefined || context?.autoCompactionEnabled !== true);
    tokenCount.textContent = usage?.status === "ok" ? `${count(usage.tokens)} / ${count(usage.window)} ${tr("token", "tokens")}` : "";
    const enabled = context?.autoCompactionEnabled;
    const switchState = enabled === undefined ? "" : enabled ? tr("已开启", "On") : tr("已关闭", "Off");
    active.textContent = [switchState, settings ? percent(savedPercent(settings)) : ""].filter(Boolean).join(" · ");
    model.textContent = settings ? tr(`${settings.model} · 用户配置`, `${settings.model} · User settings`) : "—";
    current.textContent = settings ? tr(`${settings.override === null ? "默认" : "自定义"} ${percent(savedPercent(settings))} · 触发 ${tokens(settings.trigger)}`,
      `${settings.override === null ? "Default" : "Override"} ${percent(savedPercent(settings))} · Trigger at ${tokens(settings.trigger)}`) : "—";
    const ready = availability === "ready" && !pending;
    input.readOnly = !ready || !settings || retryRead;
    input.max = settings ? String(settings.baseline) : "";
    const candidate = input.valueAsNumber;
    const valid = Boolean(settings && Number.isInteger(candidate) && input.validity.valid);
    slider.disabled = input.readOnly || !settings || settings.baseline === MIN_PERCENT;
    slider.max = String(settings?.baseline ?? 100);
    slider.value = String(valid ? candidate : settings ? Math.round(savedPercent(settings)) : MIN_PERCENT);
    upperLimit.textContent = settings ? percent(settings.baseline) : "";
    scale.hidden = !settings;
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
  slider.addEventListener("input", () => {
    input.value = slider.value;
    input.dispatchEvent(new Event("input"));
  });
  form.addEventListener("submit", event => { event.preventDefault(); submit("set"); });
  return { refreshComposition: () => { void loadComposition(); }, sync(next) {
    const changed = context?.sessionId !== next?.sessionId || context?.viewKey !== next?.viewKey || context?.modelKey !== next?.modelKey;
    const ended = context?.availability === "busy" && next?.availability === "ready";
    if (changed || context?.composition !== next?.composition) {
      compositionRequest?.abort();
      compositionRequest = undefined;
      compositionAttempted = false;
      clearComposition("");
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
