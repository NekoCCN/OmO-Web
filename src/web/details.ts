import { branchPath, parseSession, RequestError } from "./api.ts";
import type { Api, BranchChoice, BranchSource, Session } from "./api.ts";
import { byId, button, el, errorText, fold, list, notice, num, object, option, str } from "./dom.ts";
import type { Wire } from "./dom.ts";
import { renderNativeActivity } from "./native-activity.ts";
import { projectCacheRates, projectContextUsage } from "../runtime-metrics.ts";
import type { ContextView } from "../runtime-metrics.ts";
import { thinkingLabels } from "./session-sidebar.ts";
import type { GenerationSpeed } from "../stream-speed.ts";
import { tr, uiLocale } from "./locale.ts";
import { motionTime } from "./motion.ts";

export type DetailsReadKind =
  | "stats"
  | "branch"
  | "memory"
  | "runtime"
  | "activity"
  | "capabilities"
  | "todoHistory"
  | "dagHistory";

export type DetailsScopeKind = "dag" | "dagHistoryRows";
export type DetailsHandleKind = DetailsReadKind | DetailsScopeKind;

export type DetailsRead = {
  readonly signal: AbortSignal;
  readonly timed: (timeoutMs: number) => AbortSignal;
  readonly isCurrent: () => boolean;
  readonly finish: () => boolean;
};

export type DetailsScope = {
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
};

export type DetailsLifecycle = {
  readonly open: () => number;
  readonly close: (cleanup?: () => void) => void;
  readonly generation: () => number;
  readonly active: (kind: DetailsHandleKind) => boolean;
  readonly read: (kind: DetailsReadKind, isVisible: () => boolean) => DetailsRead;
  readonly scope: (kind: DetailsScopeKind, isVisible?: () => boolean) => DetailsScope;
  readonly cancel: (...kinds: readonly DetailsHandleKind[]) => void;
  readonly cancelAll: () => void;
};

export function createDetailsLifecycle(isOpen: () => boolean): DetailsLifecycle {
  let generation = 0;
  const handles = new Map<DetailsHandleKind, AbortController>();

  const cancel = (...kinds: readonly DetailsHandleKind[]): void => {
    for (const kind of kinds) {
      const controller = handles.get(kind);
      if (!controller) continue;
      handles.delete(kind);
      controller.abort();
    }
  };

  const cancelAll = (): void => {
    for (const kind of [...handles.keys()]) cancel(kind);
  };

  const begin = (kind: DetailsHandleKind, isVisible: () => boolean) => {
    cancel(kind);
    const controller = new AbortController();
    const token = generation;
    handles.set(kind, controller);
    const isCurrent = () => token === generation && handles.get(kind) === controller &&
      !controller.signal.aborted && isOpen() && isVisible();
    return { controller, isCurrent };
  };

  return {
    open() {
      cancelAll();
      return ++generation;
    },
    close(cleanup) {
      generation++;
      cancelAll();
      cleanup?.();
    },
    generation: () => generation,
    active: kind => handles.has(kind),
    read(kind, isVisible) {
      const { controller, isCurrent } = begin(kind, isVisible);
      return {
        signal: controller.signal,
        timed: timeoutMs => AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]),
        isCurrent,
        finish() {
          if (handles.get(kind) !== controller) return false;
          handles.delete(kind);
          return true;
        },
      };
    },
    scope(kind, isVisible = () => true) {
      const { controller, isCurrent } = begin(kind, isVisible);
      return { signal: controller.signal, isCurrent };
    },
    cancel,
    cancelAll,
  };
}

export function bindDetailsTabMarker(inspector: HTMLDialogElement, tablist: HTMLElement) {
  let positioned = false;
  let clearTimer = 0;

  const stopMoving = (): void => {
    clearTimeout(clearTimer);
    clearTimer = 0;
    if (tablist.dataset.tabTrack === "move") tablist.dataset.tabTrack = "ready";
  };

  const sync = (animate = false): void => {
    const selected = tablist.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (!inspector.open || !selected || !selected.offsetWidth || !selected.offsetHeight) {
      stopMoving();
      delete tablist.dataset.tabTrack;
      positioned = false;
      return;
    }
    const motion = animate && positioned &&
      matchMedia("(prefers-reduced-motion: no-preference)").matches &&
      !matchMedia("(forced-colors: active)").matches;
    if (motion) {
      tablist.dataset.tabTrack = "move";
      clearTimeout(clearTimer);
      clearTimer = window.setTimeout(stopMoving, motionTime(180) + 80);
    } else {
      stopMoving();
      tablist.dataset.tabTrack = "ready";
    }
    tablist.style.setProperty("--tab-x", `${selected.offsetLeft}px`);
    tablist.style.setProperty("--tab-y", `${selected.offsetTop}px`);
    tablist.style.setProperty("--tab-w", `${selected.offsetWidth}px`);
    tablist.style.setProperty("--tab-h", `${selected.offsetHeight}px`);
    positioned = true;
  };

  const reset = (): void => {
    stopMoving();
    delete tablist.dataset.tabTrack;
    positioned = false;
  };

  const sizes = new ResizeObserver(() => sync(false));
  sizes.observe(tablist);
  for (const tab of tablist.querySelectorAll('[role="tab"]')) sizes.observe(tab);
  new MutationObserver(() => sync(false)).observe(inspector, { attributes: true, attributeFilter: ["data-dag-wide"] });
  return { sync, reset };
}

type Controls = {
  readonly insertCommand: (value: string) => void;
};

const number = new Intl.NumberFormat(uiLocale, { maximumFractionDigits: 2 });
const dollars = new Intl.NumberFormat(uiLocale, { style: "currency", currency: "USD", maximumFractionDigits: 5 });
const format = (value: unknown): string => {
  const n = num(value);
  return n === undefined ? "" : number.format(n);
};
const bool = (value: unknown): string => typeof value === "boolean" ? value ? tr("开启", "On") : tr("关闭", "Off") : "";

function appendUnreported(cell: HTMLElement): void {
  const dash = el("span", "", "—");
  dash.setAttribute("aria-hidden", "true");
  cell.append(dash, el("span", "sr-only", NO_SIGNAL));
}

function values(pairs: readonly (readonly [string, string])[], sharedUnavailable = false, metricGroupKey?: string): HTMLElement {
  const result = el("dl", "details-list small numerical");
  for (const [label, value] of pairs) if (value) {
    const unreported = value === NO_SIGNAL || value === NOT_REPORTED || value === NO_NUMBER;
    const cell = el("dd", unreported ? "metric-unreported" : "");
    if (sharedUnavailable && value === NO_SIGNAL) appendUnreported(cell);
    else cell.textContent = value;
    if (metricGroupKey) {
      cell.dataset.metric = `${metricGroupKey}:${label}`;
      cell.dataset.metricValue = unreported || value === NOT_MEASURED ? "" : value;
    }
    result.append(el("dt", "", label), cell);
  }
  return result.childElementCount ? result : el("p", "small muted", tr("暂无数据。", "No data available."));
}

function part(title: string, ...children: Node[]): HTMLElement {
  const section = el("section", "subpanel stack stack--tight");
  section.append(el("h3", "", title), ...children);
  return section;
}

function overviewFold(key: string, label: string, ...children: Node[]): HTMLDetailsElement {
  const details = fold(label, ...children);
  details.dataset.overviewDisclosure = key;
  details.querySelector("summary")?.setAttribute("data-overview-focus", key);
  return details;
}

function metricGroup(title: string, rows: readonly (readonly [string, string])[], metricGroupKey?: string): HTMLElement {
  const group = el("div", "metric-group stack");
  group.append(el("p", "metric-label small", title), values(rows, true, metricGroupKey));
  return group;
}

const NO_SIGNAL = tr("尚无数据（原生未报告）", "Not reported by the native host");
const NOT_REPORTED = tr("未报告", "Not reported");
const NO_NUMBER = tr("已报告，无数值", "Reported without a value");
const NOT_MEASURED = tr("未测得", "Not measured");
const NO_SIGNAL_KEY = tr("— 表示原生未报告", "— means the native host did not report a value");
const MAX_METRIC_FLASHES = 6;
const METRIC_FLASH_CLEANUP_MS = 900;

function readMetricReadings(section: Element): Map<string, string> {
  const readings = new Map<string, string>();
  for (const node of section.querySelectorAll<HTMLElement>("[data-metric]")) {
    const key = node.dataset.metric;
    if (key) readings.set(key, node.dataset.metricValue ?? "");
  }
  return readings;
}

function flashChangedMetrics(section: HTMLElement, previous: ReadonlyMap<string, string>): void {
  if (!section.isConnected || section.closest("[hidden]")) return;
  if (!matchMedia("(prefers-reduced-motion: no-preference)").matches ||
      matchMedia("(forced-colors: active)").matches) return;
  let flashed = 0;
  for (const node of section.querySelectorAll<HTMLElement>("[data-metric]")) {
    if (flashed >= MAX_METRIC_FLASHES) break;
    if (node.closest("details:not([open])")) continue;
    const key = node.dataset.metric;
    const nextValue = node.dataset.metricValue ?? "";
    if (!key || !nextValue) continue;
    const prevValue = previous.get(key) ?? "";
    if (prevValue === nextValue) continue;
    node.dataset.metricChanged = "";
    flashed++;
    const clear = () => {
      clearTimeout(timer);
      node.removeEventListener("animationend", onDone);
      node.removeEventListener("animationcancel", onDone);
      delete node.dataset.metricChanged;
    };
    const onDone = (event: AnimationEvent) => {
      if (event.target === node && event.animationName === "metric-reading-flash") clear();
    };
    const timer = window.setTimeout(clear, METRIC_FLASH_CLEANUP_MS);
    node.addEventListener("animationend", onDone);
    node.addEventListener("animationcancel", onDone);
  }
}

function formatBytes(value: unknown): string {
  const n = num(value);
  if (n === undefined) return "";
  if (n >= 1048576) return `${number.format(n / 1048576)} MB`;
  if (n >= 1024) return `${number.format(n / 1024)} KB`;
  return `${number.format(n)} B`;
}

function formatRate(value: number | undefined): string {
  return value === undefined ? "" : `${number.format(value * 100)}%`;
}

function formatTime(value: unknown): string {
  const timestamp = num(value);
  if (timestamp === undefined) return "";
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString(uiLocale, { hour12: false });
}

function activityContext(current: Wire, detail: Wire, stats: Wire) {
  const live = projectContextUsage(current.contextUsage);
  if (live.status === "ok" && (live.tokens !== undefined || live.window !== undefined || live.percent === 0)) return live;
  if (live.status !== "ok" && Object.hasOwn(current, "contextUsage")) return live;
  const read = projectContextUsage(detail.contextUsage);
  if (read.status === "ok") return read;
  const fallback = projectContextUsage(stats.contextUsage);
  // Older details can report a complete reading while state only carries a rounded percentage.
  // Keep that reading together rather than pairing numbers from different samples.
  if (fallback.status === "ok" && (!Object.hasOwn(current, "contextUsage") ||
    (live.status === "ok" && fallback.tokens !== undefined && fallback.window !== undefined))) return fallback;
  return live;
}

export type OverviewContext = {
  readonly usage: ContextView;
  readonly userMessages?: number;
  readonly assistantMessages?: number;
  readonly toolCalls?: number;
  readonly modelKey?: string;
  readonly autoCompactionEnabled?: boolean;
};

export function projectOverviewContext(data: Wire | undefined, state: Wire): OverviewContext {
  const stats = object(data?.stats);
  const detailState = object(data?.state);
  const settings = { ...detailState, ...state };
  const model = object(settings.model);
  const provider = str(model.provider), modelId = str(model.id);
  const sessionCount = (value: unknown) => {
    const n = num(value);
    return n !== undefined && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
  };
  return {
    usage: activityContext(state, detailState, stats),
    userMessages: sessionCount(stats.userMessages),
    assistantMessages: sessionCount(stats.assistantMessages),
    toolCalls: sessionCount(stats.toolCalls),
    modelKey: provider && modelId ? `${provider}/${modelId}` : undefined,
    autoCompactionEnabled: typeof settings.autoCompactionEnabled === "boolean" ? settings.autoCompactionEnabled : undefined,
  };
}

function activity(data: Wire, state: Wire, speed?: GenerationSpeed): HTMLElement {
  const stats = object(data.stats);
  const detailState = object(data.state);
  const settings = { ...detailState, ...state };
  const memory = object(data.sessionMemory);
  const model = object(settings.model);
  const tokens = object(stats.tokens ?? settings.usageTotals);
  const cache = projectCacheRates(settings.usageTotals);
  const latest = cache.status === "ok" ? cache.latest : undefined;
  const cumulative = cache.status === "ok" ? cache.cumulative : undefined;
  const input = num(tokens.input);
  const cacheRead = num(tokens.cacheRead);
  const cacheWrite = num(tokens.cacheWrite);
  const nonNegative = (n: number | undefined): n is number => n !== undefined && n >= 0;
  const splitInput = nonNegative(input) && nonNegative(cacheRead) && nonNegative(cacheWrite);
  const cost = num(stats.cost);
  const failures = object(stats.failures);
  const mainHeap = num(memory.mainHeapBytes);
  const kernelHeap = num(memory.kernelHeapBytes);
  const kernelCount = num(memory.kernelCount);
  const memoryKnown = mainHeap !== undefined || kernelHeap !== undefined || kernelCount !== undefined;
  const cacheText = formatRate(latest);
  const toolCalls = format(stats.toolCalls);
  const costText = cost === undefined ? "" : dollars.format(cost);
  const highlights = el("dl", "metric-highlights numerical");
  for (const [tone, label, value] of [
    ["cache", tr("最新缓存命中率", "Latest cache hit rate"), cacheText],
    ["tools", tr("工具调用", "Tool calls"), toolCalls],
    ["cost", tr("估算费用", "Estimated cost"), costText],
  ] as const) {
    const tile = el("div", "metric-tile");
    tile.dataset.tone = tone;
    tile.dataset.metric = `tile:${tone}`;
    tile.dataset.metricValue = value;
    const reading = el("dd", value ? "" : "metric-unreported", value);
    if (!value) appendUnreported(reading);
    const fraction = tone === "cache" ? latest : undefined;
    if (fraction !== undefined) {
      const marker = el("meter", "metric-gauge");
      marker.value = Math.min(fraction, 1);
      marker.inert = true;
      reading.append(marker);
    }
    tile.append(el("dt", "", label), reading);
    highlights.append(tile);
  }
  const level = str(settings.thinkingLevel);
  const heading = el("div", "row row--between");
  const resources = el("button", "button button--quiet small", tr("规则与记忆", "Rules and memory"));
  resources.type = "button";
  resources.id = "runtime-open-resources";
  resources.dataset.overviewFocus = "resources";
  resources.setAttribute("aria-controls", "runtime-resources");
  heading.append(el("h3", "", tr("运行状态与用量", "Runtime and usage")), resources);
  const section = el("section", "subpanel stack stack--tight runtime-metrics");
  section.append(heading, highlights, metricGroup(tr("会话设置", "Session settings"), [
    [tr("模型", "Model"), [str(model.provider), str(model.name) || str(model.id)].filter(Boolean).join(" · ") || NO_SIGNAL],
    [tr("生效思考档", "Active thinking level"), (Object.hasOwn(thinkingLabels, level) ? thinkingLabels[level] : level) || NO_SIGNAL],
    [tr("快速模式", "Fast mode"), bool(settings.fastMode) || NO_SIGNAL],
    [tr("最近流式 · Web 观测", "Latest streaming speed (Web)"), speed ? `${speed.tokensPerSecond < .01 ? `<${number.format(.01)}` : number.format(speed.tokensPerSecond)} token/s` : NOT_MEASURED],
  ], "settings"));
  const breakdown = overviewFold("metrics", tr("完整运行明细", "Full runtime details"),
    metricGroup(tr("缓存", "Cache"), [
      [tr("缓存命中率（原生最新）", "Latest cache hit rate (native)"), cacheText || (cache.status === "ok" ? NO_NUMBER : NO_SIGNAL)],
      [tr("缓存累计命中率", "Cumulative cache hit rate"), formatRate(cumulative) || (cache.status === "ok" ? NO_NUMBER : NO_SIGNAL)],
    ], "cache"),
    metricGroup(tr("流量与费用", "Usage and cost"), [
      [tr("用户消息", "User messages"), format(stats.userMessages)],
      [tr("助手消息", "Assistant messages"), format(stats.assistantMessages)],
      [tr("工具调用", "Tool calls"), toolCalls],
      [tr("输入 token（含缓存）", "Input tokens (including cache)"), splitInput ? format(input + cacheRead + cacheWrite) : NO_SIGNAL],
      [tr("未缓存输入 token", "Uncached input tokens"), splitInput ? format(input + cacheWrite) : format(input)],
      [tr("输出 token", "Output tokens"), format(tokens.output)],
      [tr("缓存读取 token", "Cache read tokens"), format(tokens.cacheRead)],
      [tr("缓存写入 token", "Cache write tokens"), format(tokens.cacheWrite)],
      [tr("总 token", "Total tokens"), format(tokens.total ?? tokens.totalTokens)],
      [tr("估算费用", "Estimated cost"), costText],
      [tr("失败请求", "Failed requests"), format(failures.erroredRequests)],
    ], "usage"),
    metricGroup(tr("原生内存", "Native memory"), [
      [tr("OmO 宿主主堆（引擎共享）", "OmO host heap (shared by the engine)"), mainHeap !== undefined ? formatBytes(mainHeap) : NO_SIGNAL],
      [tr("本会话内核堆", "Session kernel heap"), kernelHeap !== undefined ? formatBytes(kernelHeap) : (memoryKnown ? NOT_REPORTED : NO_SIGNAL)],
      [tr("本会话内核数", "Session kernel count"), kernelCount !== undefined ? format(kernelCount) : (memoryKnown ? NOT_REPORTED : NO_SIGNAL)],
    ], "memory"));
  breakdown.classList.add("metric-breakdown");
  section.append(breakdown);
  if (highlights.querySelector(".metric-unreported")) {
    highlights.after(el("p", "metric-key small", NO_SIGNAL_KEY));
  } else if (breakdown.querySelector(".metric-unreported [aria-hidden='true']")) {
    breakdown.querySelector(".fold-body")?.append(el("p", "metric-key small", NO_SIGNAL_KEY));
  }
  return section;
}

function queueItems(inputs: readonly unknown[]): HTMLElement {
  const items = el("ul", "inline-list");
  for (const value of inputs) {
    const input = object(value);
    const mode = str(input.requestedMode);
    const state = ({ queued: tr("排队中", "Queued"), sending: tr("正在发送", "Sending"), held: tr("等待中", "Waiting"),
      pending: tr("等待中", "Waiting"), accepted: tr("已接收", "Accepted") })[str(input.state)] || "";
    const label = [mode === "steer" ? tr("引导", "Steer") : mode === "followUp" || mode === "follow_up" ? tr("后续", "Follow-up") : "", state].filter(Boolean).join(" · ");
    const entry = el("li", "stack stack--tight");
    if (label) entry.append(el("span", "small muted", label));
    entry.append(el("p", "plain", str(input.text) || tr("（无文本）", "(No text)")));
    items.append(entry);
  }
  return items;
}

export function createDetailsQueue(api: Api, path: string, visible: () => boolean, canWrite: () => boolean, clearQueue: () => void) {
  const count = el("p", "small muted");
  const status = el("p", "small muted");
  status.setAttribute("role", "status");
  const content = el("div", "stack stack--tight");
  const preview = overviewFold("queue", tr("预览待处理输入", "Preview pending inputs"), status, content);
  const clear = button(tr("清空队列", "Clear queue"), clearQueue, "button--danger");
  clear.dataset.overviewFocus = "queue:clear";
  clear.dataset.write = "";
  const actions = el("div", "row");
  actions.append(clear);
  const root = part(tr("输入队列", "Input queue"), count, actions, preview);
  let pendingCount: number | undefined;
  let request: AbortController | undefined;
  let attempted = false;
  let hasInputs = false;
  const syncClear = () => {
    const unavailable = !(pendingCount !== undefined && pendingCount > 0) && !hasInputs;
    clear.toggleAttribute("data-unavailable", unavailable);
    clear.disabled = unavailable || !canWrite();
  };
  const replace = (message = "", ...children: Node[]) => {
    if (content.contains(document.activeElement)) preview.querySelector("summary")?.focus({ preventScroll: true });
    notice(status, message);
    content.replaceChildren(...children);
  };
  const deactivate = () => {
    if (!attempted) return;
    request?.abort();
    request = undefined;
    attempted = hasInputs = false;
    replace();
    syncClear();
  };
  const shown = () => root.isConnected && preview.open && visible();
  const activate = (refresh = false) => {
    if (!shown()) return;
    if (attempted && !refresh) return;
    request?.abort();
    const read = request = new AbortController();
    attempted = true;
    hasInputs = false;
    syncClear();
    replace(tr("正在读取待处理输入…", "Loading pending inputs…"));
    const current = () => request === read && shown();
    const failed = (tooLarge = false) => {
      replace(tooLarge
        ? tr("队列响应超出读取上限。", "The queue response exceeded the read limit.")
        : tr("无法读取待处理输入。", "Couldn't load pending inputs."),
      button(tr("重试队列预览", "Retry queue preview"), () => activate(true), "button--quiet"));
    };
    void api.request(`${path}/queue`, undefined, read.signal).then(data => {
      if (!current()) return;
      if (!Array.isArray(data.inputs)) { failed(); return; }
      hasInputs = data.inputs.length > 0;
      syncClear();
      replace(data.truncated === true
        ? tr("预览已截断，仅显示部分队列内容。", "Preview truncated. Only part of the queue is shown.")
        : hasInputs ? "" : tr("没有可预览的待处理输入。", "No pending inputs."),
      ...(hasInputs ? [queueItems(data.inputs)] : []));
    }, (error: unknown) => {
      if (current()) failed(error instanceof RequestError && error.code === "queue_too_large");
    }).finally(() => {
      if (request === read) request = undefined;
    });
  };
  preview.addEventListener("toggle", () => { if (preview.open) activate(); else deactivate(); });
  return { root, activate, deactivate, update(value: number | undefined) {
    pendingCount = value;
    count.textContent = value === undefined
      ? tr("待处理输入数量未知。", "Pending input count unknown.")
      : value > 0
        ? tr(`${number.format(value)} 条待处理输入`, `${number.format(value)} pending ${value === 1 ? "input" : "inputs"}`)
        : tr("没有排队的输入。", "No queued inputs.");
    syncClear();
  } };
}

const dedicatedOverviewCommands = new Set(["/acp-model", "/subagent-model", "/mode", "/prompts", "/auto-compact"]);
const overviewCommands = new WeakMap<HTMLElement, { panel: HTMLElement; key: string; controls: Controls }>();

function commandPanel(commands: readonly (readonly [string, string])[], insertCommand: Controls["insertCommand"]): HTMLElement {
  const section = part(tr("可用命令", "Available commands"));
  if (!commands.length) {
    section.append(el("p", "muted small", tr("未读取到命令。", "No commands returned.")));
    return section;
  }
  const result = el("ul", "command-list");
  for (const [syntax, description] of commands) {
    const action = button(syntax, () => insertCommand(syntax), "button--quiet path");
    action.title = tr("插入输入框，不发送", "Insert without sending");
    action.setAttribute("aria-label", tr(`插入命令：${syntax}`, `Insert command: ${syntax}`));
    action.dataset.overviewFocus = `command:${syntax}`;
    const item = el("li", "stack stack--tight");
    item.append(action);
    if (description) item.append(el("p", "small muted break", description));
    result.append(item);
  }
  section.append(overviewFold("commands", tr(`${number.format(commands.length)} 项 · 展开后可插入输入框`,
    `${number.format(commands.length)} ${commands.length === 1 ? "command" : "commands"} · Expand to insert`), result));
  return section;
}

function syncOverviewCommands(metrics: HTMLElement, queue: HTMLElement, options: Wire, controls: Controls): void {
  const commands = list(options.commands).map(object).flatMap(command => {
    const invocation = str(command.invocation);
    return invocation && !dedicatedOverviewCommands.has(invocation) ? [[invocation, str(command.description)] as const] : [];
  });
  const key = JSON.stringify(commands);
  const previous = overviewCommands.get(metrics);
  if (previous?.key === key && previous.panel.parentElement === metrics) {
    previous.controls = controls;
    return;
  }
  const panel = commandPanel(commands, command => overviewCommands.get(metrics)?.controls.insertCommand(command));
  const disclosure = panel.querySelector("details");
  if (disclosure && previous?.panel.parentElement === metrics && previous.panel.querySelector("details")?.open) disclosure.open = true;
  previous?.panel.remove();
  queue.after(panel);
  overviewCommands.set(metrics, { panel, key, controls });
}

const todoStatusText: Readonly<Record<string, string>> = {
  pending: tr("待办", "Pending"),
  in_progress: tr("进行中", "In progress"),
  completed: tr("已完成", "Completed"),
  abandoned: tr("已放弃", "Abandoned"),
};

const runtimeInvalidReason: Readonly<Record<string, string>> = {
  "missing-tree": tr("快照缺少会话树", "The snapshot has no session tree."),
  "invalid-leaf": tr("活动分支标识无效", "The active branch ID is invalid."),
  "unknown-leaf": tr("活动分支不在会话树中", "The active branch is not in the session tree."),
  "duplicate-id": tr("会话树有重复标识", "The session tree contains duplicate IDs."),
  "broken-ancestry": tr("分支链断裂或指向其他分支", "The branch chain is broken or points to another branch."),
  "tree-budget": tr("会话树超出读取上限，可能不完整", "The session tree exceeds the read limit and may be incomplete."),
  "incomplete": tr("分支记录超出读取上限", "The branch records exceed the read limit."),
  "ownership_changed": tr("会话或活动分支已变化", "The session or active branch changed."),
  "binding_unverified": tr("无法确认会话归属", "The session binding could not be verified."),
  "unsupported": tr("当前宿主不支持有界分支读取", "The current host does not support bounded branch reads."),
  "malformed": tr("原生返回的分支数据格式无效", "The native host returned invalid branch data."),
};

function runtimeBranchPanel(runtime: Wire): HTMLElement {
  const section = el("section", "subpanel stack stack--tight");
  section.append(el("h3", "", tr("当前待办", "Current Todo")));
  if (runtime.status === "loading") {
    const status = el("p", "small muted", tr("正在读取当前分支…", "Loading active branch…"));
    status.setAttribute("role", "status");
    section.append(status);
    return section;
  }
  if (str(runtime.status) === "invalid") {
    const reason = runtimeInvalidReason[str(runtime.reason)] ?? tr("未知原因", "Unknown reason.");
    section.append(el("p", "small muted", tr(`当前分支未确认 · ${reason}`, `Current branch unverified · ${reason}`)));
    return section;
  }
  if (str(runtime.status) !== "ok") {
    const reason = runtimeInvalidReason[str(runtime.reason)];
    section.append(el("p", "small muted", reason
      ? tr(`分支不可用 · ${reason}`, `Branch unavailable · ${reason}`)
      : tr("分支不可用。可刷新重试。", "Branch unavailable. Refresh to retry.")));
    return section;
  }
  const todo = object(runtime.todo);
  if (str(todo.status) === "ok") {
    const items = todoPhases(todo);
    const tasks = [...items.querySelectorAll<HTMLElement>("[data-todo-status]")];
    if (tasks.length) {
      const counts = el("div", "todo-counts");
      for (const status of ["in_progress", "pending", "completed", "abandoned"] as const) {
        const total = tasks.filter(task => task.dataset.todoStatus === status).length;
        if (!total) continue;
        const chip = el("span", "todo-state", `${todoStatusText[status]} ${number.format(total)}`);
        chip.dataset.state = status;
        counts.append(chip);
      }
      const total = number.format(tasks.length);
      const checklist = fold(tr(`任务清单 · ${total} 项`, `Checklist · ${total} ${tasks.length === 1 ? "task" : "tasks"}`), items);
      checklist.open = true;
      section.append(counts, checklist);
    } else section.append(el("p", "small muted", tr("没有待办。", "No tasks.")));
  } else if (todo.status === "none") {
    section.append(el("p", "small muted", tr("暂无待办。", "No active or pending tasks.")));
  } else {
    const reason = runtimeInvalidReason[str(todo.reason)] ?? "";
    section.append(el("p", "small muted", [tr("当前待办不可用，数量未知。可刷新重试。",
      "Current Todo is unavailable. The task count is unknown. Refresh to try again."), reason].filter(Boolean).join(" ")));
  }
  return section;
}

function todoPhases(data: Wire): HTMLElement {
  const items = el("ul", "todo-phases");
  for (const phase of list(data.phases).map(object)) {
    const entry = el("li", "todo-phase");
    const tasks = el("ul", "todo-phase-tasks");
    for (const task of list(phase.tasks).map(object)) {
      const content = str(task.content);
      if (!content) continue;
      const status = str(task.status);
      const known = Object.hasOwn(todoStatusText, status);
      const line = el("li", "todo-task");
      line.dataset.todoStatus = known ? status : "unknown";
      const label = el("span", "todo-state", known ? todoStatusText[status] : tr("未知状态", "Unknown status"));
      label.dataset.state = line.dataset.todoStatus;
      line.append(el("span", "break", content), label);
      tasks.append(line);
    }
    if (!tasks.childElementCount) continue;
    entry.append(el("p", "todo-phase-name break", str(phase.name) || tr("待办", "Todo")), tasks);
    items.append(entry);
  }
  return items;
}

export function renderTodoHistory(data?: Wire): HTMLElement[] {
  const status = el("p", "small muted");
  status.setAttribute("role", "status");
  if (!data) {
    status.textContent = tr("读取待办历史…", "Loading todo history…");
    return [status];
  }
  if (data.status !== "ok" || !Array.isArray(data.snapshots) || typeof data.limitReached !== "boolean") {
    status.textContent = data.status === "ownership_changed"
      ? tr("分支未核验，请刷新。", "Branch unverified. Refresh.")
      : tr("读取待办历史失败，请刷新。", "Couldn't load todo history. Refresh.");
    return [status];
  }
  const snapshots = list(data.snapshots).map(object);
  status.textContent = snapshots.length ? tr("最新记录在前。", "Newest first.") : data.limitReached
    ? tr("近期无待办记录。", "No recent todo history.")
    : tr("此分支无待办历史。", "No todo history on this branch.");
  const items = el("ol", "inline-list");
  for (const [index, snapshot] of snapshots.entries()) {
    const item = el("li", "stack stack--tight");
    item.append(el("h4", "", tr(`记录 ${number.format(index + 1)}`, `Recorded list ${number.format(index + 1)}`)), todoPhases(snapshot));
    items.append(item);
  }
  return [status, ...(snapshots.length ? [items] : []), ...(snapshots.length && data.limitReached ? [
    el("p", "small muted", tr("已达读取上限。", "Read limit reached.")),
  ] : [])];
}

function branchMemory(runtime: Wire): Node[] {
  if (runtime.status === "loading") return [el("p", "small muted", tr("读取当前分支…", "Loading active branch…"))];
  if (runtime.status !== "ok") return [el("p", "small muted", tr("当前分支未确认", "Current branch unverified"))];
  const memory = object(runtime.memory);
  if (str(memory.status) !== "ok") {
    return [el("p", "small muted", tr("此分支无召回记录。", "No recalls on this branch."))];
  }
  const recalled = num(memory.recalledCount);
  const recent = formatTime(memory.recentRecalledAt);
  const gate = object(memory.gate);
  const unavailable = object(memory.unavailable);
  const gateText = gate.status === "failed" || gate.status === "skipped"
    ? tr(`${gate.status === "failed" ? "失败" : "跳过"} · 连续 ${format(gate.consecutiveFailures)} 次 · 候选 ${format(gate.candidateCount)}${formatTime(gate.at) ? ` · ${formatTime(gate.at)}` : ""}`,
      `${gate.status === "failed" ? "Failed" : "Skipped"} · Consecutive failures: ${format(gate.consecutiveFailures)} · Candidates: ${format(gate.candidateCount)}${formatTime(gate.at) ? ` · ${formatTime(gate.at)}` : ""}`) : "";
  const unavailableCount = num(unavailable.count);
  const rows = [
    [tr("总召回数", "Total recalls"), recalled !== undefined ? format(recalled) : ""],
    [tr("最近召回", "Last recall"), recent],
    [tr("召回门控", "Recall gate"), gateText],
    [tr("记忆不可用次数", "Memory outages"), unavailableCount !== undefined ? `${format(unavailableCount)}${formatTime(unavailable.at) ? ` · ${formatTime(unavailable.at)}` : ""}` : ""],
  ] as const;
  const filled = rows.filter(([, value]) => Boolean(value));
  return [
    el("p", "small muted", tr("当前分支 · 召回计数与状态", "Current branch · Recall counts and status")),
    filled.length ? values(filled) : el("p", "small muted", tr("暂无统计。", "No statistics yet.")),
  ];
}

export function refreshDetailsActivity(data: Wire, state: Wire, speed?: GenerationSpeed): void {
  const metrics = byId("runtime-metrics", HTMLElement);
  const previous = metrics.querySelector(".runtime-metrics");
  if (!previous) return;
  const previousReadings = readMetricReadings(previous);
  const next = activity(data, state, speed);
  const fold = previous.querySelector("details");
  const nextFold = next.querySelector("details");
  const focused = document.activeElement;
  const focusKey = focused instanceof HTMLElement && previous.contains(focused) ? focused.dataset.overviewFocus : undefined;
  if (fold && nextFold) nextFold.open = fold.open;
  previous.replaceWith(next);
  flashChangedMetrics(next, previousReadings);
  if (focusKey) next.querySelector<HTMLElement>(`[data-overview-focus="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
}

export function renderDetails(data: Wire, state: Wire, options: Wire, controls: Controls, tree: HTMLElement, queue: HTMLElement, speed?: GenerationSpeed): void {
  const metrics = byId("runtime-metrics", HTMLElement);
  const contextControls = metrics.querySelector(":scope > #runtime-context-controls");
  const previous = metrics.querySelector(".runtime-metrics");
  const previousReadings = previous ? readMetricReadings(previous) : undefined;
  const focused = document.activeElement;
  const focusKey = focused instanceof HTMLElement && metrics.contains(focused) ? focused.dataset.overviewFocus : undefined;
  const next = activity(data, state, speed);
  const breakdown = next.querySelector("details");
  if (breakdown && previous?.querySelector("details")?.open) breakdown.open = true;
  if (previous) previous.replaceWith(next);
  else {
    metrics.querySelector(":scope > p")?.remove();
    metrics.prepend(next);
  }
  if (contextControls && next.nextElementSibling !== contextControls) contextControls.before(next);
  const beforeQueue = contextControls ?? next;
  if (beforeQueue.nextElementSibling !== queue) beforeQueue.after(queue);
  syncOverviewCommands(metrics, queue, options, controls);
  if (tree.parentElement !== metrics) metrics.append(tree);
  if (previousReadings) flashChangedMetrics(next, previousReadings);
  if (focusKey !== undefined && document.activeElement !== focused) {
    const target = metrics.querySelector<HTMLElement>(`[data-overview-focus="${CSS.escape(focusKey)}"]:not(:disabled)`);
    (target?.getClientRects().length ? target : metrics).focus({ preventScroll: true });
  }
}

export function renderDetailsBranch(runtime: Wire): void {
  const todo = byId("runtime-todo", HTMLElement);
  const focused = document.activeElement;
  const branch = runtimeBranchPanel(runtime);
  const oldBranch = todo.querySelector("[data-runtime-branch]");
  const previousTodo = oldBranch?.querySelector("details");
  const nextTodo = branch.querySelector("details");
  if (previousTodo && nextTodo) nextTodo.open = previousTodo.open;
  const focusTodo = previousTodo?.querySelector("summary") === focused;
  branch.dataset.runtimeBranch = "";
  if (oldBranch) oldBranch.replaceWith(branch);
  else todo.prepend(branch);
  if (focusTodo) (nextTodo?.querySelector("summary") ?? todo).focus({ preventScroll: true });
}

export function renderDetailsBranchMemory(runtime: Wire): void {
  byId("runtime-memory-branch-content", HTMLElement).replaceChildren(...branchMemory(runtime));
}

export function showNativeActivity(host: HTMLElement, data: Wire): void {
  const opened = new Set([...host.querySelectorAll("details[open]")].map(node => node.firstElementChild?.textContent));
  const snapshot = renderNativeActivity(data);
  snapshot.querySelectorAll("details").forEach(node => { node.open = opened.has(node.firstElementChild?.textContent); });
  const panels = host.querySelectorAll('[role="tabpanel"]');
  if (!panels.length) {
    for (const section of snapshot.children) section.removeAttribute("id");
    host.replaceChildren(snapshot);
  }
  for (const panel of panels) {
    const section = [...snapshot.children].find(child => child.id === panel.id);
    if (!section) continue;
    section.removeAttribute("id");
    section.removeAttribute("tabindex");
    panel.replaceChildren(section);
  }
}

export function branchDialog(api: Api, enter: (session: Session, editorText: string, source: BranchSource) => void) {
  const modal = byId("branch-dialog", HTMLDialogElement);
  const message = byId("branch-message", HTMLSelectElement);
  const box = (id: string) => byId(id, HTMLElement);
  const btn = (id: string) => byId(id, HTMLButtonElement);
  const context = {
    web: tr("来源：Web 会话", "Source: Web session"),
    history: tr("来源：CLI 已保存上下文", "Source: Saved CLI context"),
    live: tr("来源：CLI 当前上下文", "Source: Live CLI context"),
  } satisfies Record<BranchSource["kind"], string>;
  let selected: BranchSource | undefined;
  let request: AbortController | undefined;
  let pending = false;
  let canClone = false;
  let messages = new Map<string, string>();

  function render(): void {
    const disabled = pending || Boolean(request);
    const preview = messages.get(message.value);
    message.disabled = disabled || !messages.size;
    btn("branch-fork").disabled = disabled || preview === undefined;
    btn("branch-clone").disabled = disabled || !canClone;
    btn("branch-refresh").disabled = disabled;
    btn("branch-close").disabled = pending;
    notice(box("branch-message-preview"), preview);
  }

  async function load(source: BranchSource): Promise<void> {
    if (pending || request) return;
    const run = request = new AbortController();
    const status = box("branch-status");
    notice(status, tr("读取分支选项…", "Loading branch options…"));
    notice(box("branch-error"));
    render();
    try {
      const data = await api.request(`${branchPath(source)}/branch-options`, undefined, run.signal);
      if (run.signal.aborted || !modal.open || selected !== source) return;
      canClone = data.canClone === true;
      messages = new Map(list(data.forkMessages).map(object).flatMap(row => {
        const id = str(row.entryId);
        return id && typeof row.text === "string" ? [[id, row.text] as const] : [];
      }));
      const previous = message.value;
      message.replaceChildren(option(tr("选择用户消息", "Choose a user message"), ""), ...Array.from(messages, ([id, text], i) => {
        const label = text.trim().replace(/\s+/g, " ");
        return option(`${number.format(i + 1)} · ${label.slice(0, 100)}${label.length > 100 ? "…" : ""}`, id);
      }));
      if (messages.has(previous)) message.value = previous;
      notice(status, !canClone && !messages.size ? tr("此来源没有可分支或复制的上下文。", "This source has no context to branch or clone.") : "");
    } catch (error) {
      if (!run.signal.aborted && modal.open && selected === source) {
        canClone = false;
        messages.clear();
        message.replaceChildren(option(tr("未读取到选项", "No options loaded"), ""));
        notice(status);
        notice(box("branch-error"), tr(`无法读取分支选项：${errorText(error)}`, `Could not load branch options: ${errorText(error)}`));
      }
    } finally {
      if (request === run) request = undefined;
      render();
    }
  }

  async function submit(choice: BranchChoice): Promise<void> {
    const source = selected;
    if (!source || pending || request) return;
    pending = true;
    notice(box("branch-error"));
    notice(box("branch-status"), tr("创建 Web 会话…", "Creating Web session…"));
    render();
    try {
      const result = await api.request(`${branchPath(source)}/branches`, choice);
      if (result.cancelled === true) {
        notice(box("branch-status"), tr("已取消。", "Canceled."));
        return;
      }
      const session = parseSession(result.session);
      if (!session?.active) throw new RequestError(tr("没有收到可继续的 Web 会话。请检查会话列表。", "No active Web session was returned. Check the session list."), 502, "");
      modal.close();
      enter(session, str(result.editorText), source);
    } catch (error) {
      notice(box("branch-status"));
      notice(box("branch-error"), tr(`无法确认新会话：${errorText(error)}`, `Could not confirm the new session: ${errorText(error)}`));
    } finally {
      pending = false;
      render();
    }
  }

  message.addEventListener("change", render);
  byId("branch-form", HTMLFormElement).addEventListener("submit", event => {
    event.preventDefault();
    if (!btn("branch-fork").disabled) void submit({ kind: "fork", entryId: message.value });
  });
  btn("branch-clone").addEventListener("click", () => void submit({ kind: "clone" }));
  btn("branch-close").addEventListener("click", () => modal.close());
  btn("branch-refresh").addEventListener("click", () => { if (selected) void load(selected); });
  modal.addEventListener("cancel", event => { if (pending) event.preventDefault(); });
  modal.addEventListener("close", () => {
    if (modal.open) return;
    request?.abort();
    request = undefined;
    selected = undefined;
  });
  return (source: BranchSource): void => {
    if (modal.open) return;
    selected = source;
    canClone = false;
    messages.clear();
    message.replaceChildren(option(tr("选择用户消息", "Choose a user message"), ""));
    box("branch-source").textContent = source.name;
    box("branch-context").textContent = context[source.kind];
    modal.showModal();
    void load(source);
  };
}
