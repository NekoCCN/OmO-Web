import { button, el, fold, list, num, object, str } from "./dom.ts";
import type { Wire } from "./dom.ts";
import { MAX_DAG_NODES, dagNodeLabel, elapsedText, executionText, executionTime, executionTimeFacts, executionTimes, readDagWaves, renderDagGraph } from "./dag-graph.ts";
import type { DagNode, DagStateTransition } from "./dag-graph.ts";
import { knownActivityState, timeText } from "./native-activity.ts";
import { tr, uiLocale } from "./locale.ts";
import type { BindTaskOutput } from "./task-output.ts";

const counts = new Intl.NumberFormat(uiLocale);
const stateLabels = [
  ["pending", tr("等待", "Pending")], ["scheduled", tr("已调度", "Scheduled")],
  ["running", tr("运行中", "Running")], ["paused", tr("已暂停", "Paused")],
  ["blocked", tr("阻塞", "Blocked")], ["completed", tr("已完成", "Completed")],
  ["failed", tr("失败", "Failed")], ["cancelled", tr("已取消", "Canceled")],
  ["skipped", tr("已跳过", "Skipped")],
] as const;
const stateLabel = (state: string) => knownActivityState(state) ?? tr("状态未知", "Unknown status");
export type TaskExecution = {
  readonly title: string;
  readonly description: string;
  readonly configuredModel: string;
  readonly effectiveModel: string;
  readonly reasoning: string;
};
type Fact = readonly [label: string, value: string | HTMLElement, direction?: "ltr"];
export type TaskDagLink = { readonly label: string; readonly open: () => void };
export type DagTaskLinks = {
  readonly task: (key: string) => TaskExecution | undefined;
  readonly openTask: (key: string) => void;
};

function executionFacts(items: readonly Fact[]): HTMLElement {
  const facts = el("dl", "capability-list small numerical break");
  for (const [label, value, direction] of items) {
    const row = el("div");
    const cell = el("dd", value ? "" : "muted");
    cell.append(typeof value === "string" && value && direction ? executionText(value, direction)
      : value || tr("未报告", "Not reported"));
    row.append(el("dt", "", label), cell);
    facts.append(row);
  }
  return facts;
}

function modelFacts(task?: TaskExecution): readonly Fact[] {
  return [[tr("生效模型", "Effective model"), task?.effectiveModel ?? "", "ltr"],
    ...(task?.reasoning ? [[tr("推理档位", "Reasoning"), task.reasoning, "ltr"] as const] : [])];
}

export function taskExecution(row: Wire): TaskExecution {
  const effective = object(row.effectiveModel);
  const provider = str(effective.provider);
  const model = str(effective.modelId);
  return { title: str(row.title), description: str(row.description), configuredModel: str(row.configuredModel),
    effectiveModel: provider && model ? `${provider}/${model}` : "", reasoning: provider && model ? str(effective.reasoning) : "" };
}

export function executionState(state: string, label = stateLabel(state)): HTMLElement {
  const chip = el("span", "execution-state", label);
  chip.dataset.state = state;
  return chip;
}

function routeMeta(agent: string, category: string, labels: boolean): HTMLElement | "" {
  if (!agent && !category) return "";
  const route = el("span");
  for (const [id, label] of [[agent, tr("代理：", "Agent: ")], [category, tr("类别：", "Category: ")]] as const) {
    if (!id) continue;
    if (route.hasChildNodes()) route.append(" · ");
    if (labels) route.append(label);
    route.append(executionText(id, "ltr"));
  }
  return route;
}

function taskElapsed(row: Wire): string {
  return elapsedText(executionTime(row.createdAt), executionTime(row.updatedAt));
}

export function taskMeta(row: Wire): HTMLElement {
  const route = routeMeta(str(row.agent), str(row.category), false);
  const elapsed = taskElapsed(row);
  const meta = el("p", "execution-meta small muted numerical");
  if (route) meta.append(route);
  if (elapsed) meta.append(route ? ` · ${elapsed}` : elapsed);
  meta.hidden = !route && !elapsed;
  return meta;
}

const rosterScrolls = new WeakMap<HTMLDetailsElement, number>();
export function taskDetail(row: Wire, heading: readonly [string, string], link?: {
  readonly key: string;
  readonly dag?: TaskDagLink;
  readonly bindOutput?: BindTaskOutput;
}): HTMLDetailsElement {
  const task = taskExecution(row);
  const action = link?.dag ? button(tr("DAG 节点", "DAG node"), link.dag.open, "task-dag-jump") : undefined;
  if (action && link?.dag) action.setAttribute("aria-label", tr(`DAG 节点：${link.dag.label}`, `DAG node: ${link.dag.label}`));
  const description = task.description ? el("p", "task-description break", task.description) : undefined;
  if (description) description.dir = "auto";
  const model = (observed: TaskExecution) => executionFacts(modelFacts(observed));
  let report = model(task);
  const metadata = fold(tr("执行明细", "Execution metadata"), executionFacts([
    [tr("路由", "Route"), routeMeta(str(row.agent), str(row.category), true)],
    [tr("执行方式", "Execution mode"), str(row.executionMode), "ltr"],
    [tr("请求模型", "Requested model"), task.configuredModel, "ltr"],
    [tr("创建", "Created"), timeText(row.createdAt)], [tr("更新", "Updated"), timeText(row.updatedAt)],
    [tr("记录时长", "Recorded span"), taskElapsed(row)], ...(!link?.dag ? [[tr("DAG 节点", "DAG node"), tr("未核验", "Unverified")] as const] : []),
  ]));
  metadata.className = "task-metadata";
  const output = link?.bindOutput ? el("div", "task-output-host") : undefined;
  const actions = el("div", "row execution-actions");
  const navigation = el("div", "row row--between task-reader-navigation");
  const back = button(tr("返回名册", "Back to agents"), closeReader, "button--quiet task-back");
  navigation.append(back, ...(action ? [action] : []));
  const detail = fold("", navigation, ...(description ? [description] : []), report, actions, ...(output ? [output] : []), metadata);
  const label = el("span", "execution-heading");
  const name = el("strong");
  name.append(executionText(heading[0]));
  label.append(name, executionState(str(row.status), heading[1]));
  const summary = detail.querySelector("summary")!;
  summary.append(label, taskMeta(row));
  detail.className = "task-run";
  detail.name = "native-subagent-task";
  if (link) detail.dataset.taskKey = link.key;
  const scroller = () => detail.closest<HTMLElement>("#details-scroll");
  summary.addEventListener("click", event => {
    if (detail.open) {
      event.preventDefault();
      closeReader();
    } else {
      const top = scroller()?.scrollTop;
      if (top !== undefined) rosterScrolls.set(detail, top);
      detail.open = true;
      event.preventDefault();
      focusExecution(summary);
    }
  });
  detail.addEventListener("keydown", event => {
    if (!detail.open || event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    event.preventDefault();
    closeReader();
  });
  function closeReader() {
    detail.open = false;
    const scroll = scroller();
    const rosterScroll = rosterScrolls.get(detail);
    if (scroll && rosterScroll !== undefined) scroll.scrollTop = rosterScroll;
    summary.focus({ preventScroll: true });
    summary.scrollIntoView({ block: "nearest" });
  }
  const old = link && document.querySelector<HTMLDetailsElement>(`#runtime-subagent .task-run[open][data-task-key="${link.key}"]`);
  if (old) {
    const rosterScroll = rosterScrolls.get(old);
    if (rosterScroll !== undefined) rosterScrolls.set(detail, rosterScroll);
    metadata.open = old.querySelector<HTMLDetailsElement>(".task-metadata")?.open === true;
    const focused = document.activeElement;
    const control = old.contains(focused) && (focused?.matches(".task-back") ? back
      : focused?.matches(".task-metadata > summary") ? metadata.querySelector("summary") : undefined);
    if (control) queueMicrotask(() => {
      if (detail.open && document.activeElement === summary && control.getClientRects().length) control.focus({ preventScroll: true });
    });
  }
  if (output) link?.bindOutput?.(detail, output, actions, effectiveModel => {
    const observed = taskExecution({ effectiveModel });
    const next = model(observed.effectiveModel ? observed : task);
    report.replaceWith(next);
    report = next;
  });
  return detail;
}

export function focusExecution(summary: HTMLElement, anchor = summary): void {
  summary.focus({ preventScroll: true });
  anchor.scrollIntoView({ block: "start", inline: "nearest" });
}

type DagActivation = { readonly origin: HTMLElement; readonly pointer: boolean };
const dagSelections = new WeakMap<HTMLElement, {
  select: (id: number, focus: boolean, activation?: DagActivation) => void;
  clear: () => void;
}>();

type CanvasRun = {
  readonly run: HTMLDetailsElement;
  readonly opener: HTMLButtonElement;
  readonly map: HTMLElement;
  readonly setWide: (wide: boolean) => void;
  readonly onPointerExpand?: () => void;
};
const dagMotionAllowed = () => matchMedia("(prefers-reduced-motion: no-preference) and (forced-colors: none)").matches;

type ObservedDagRun = ReadonlyMap<number, string>;
const terminalNodeStates = new Set(["completed", "failed", "error", "cancelled", "skipped"]);

function diffDagTransitions(previous: ObservedDagRun, nodes: readonly DagNode[]): DagStateTransition[] {
  const transitions: DagStateTransition[] = [];
  for (const node of nodes) {
    const before = previous.get(node.id);
    if (!before || before === node.state) continue;
    if ((before === "queued" || before === "pending") && node.state === "running") {
      transitions.push({ id: node.id, kind: "running" });
    } else if (before === "running" && node.state === "completed") {
      transitions.push({ id: node.id, kind: "completed" });
    } else if ((node.state === "failed" || node.state === "error") && !terminalNodeStates.has(before)) {
      transitions.push({ id: node.id, kind: "failed" });
    } else if (node.state === "blocked" && before !== "blocked" && !terminalNodeStates.has(before)) {
      transitions.push({ id: node.id, kind: "blocked" });
    }
  }
  return transitions;
}

function currentDagObserver(inspector: HTMLDialogElement, panel: HTMLElement, currentHost: HTMLElement) {
  const observed = new Map<string, ObservedDagRun>();
  const isRunVisible = (key: string) => {
    if (!inspector.open || panel.hidden) return false;
    const run = currentHost.querySelector<HTMLDetailsElement>(`.dag-run[data-dag-key="${key}"][open]`);
    if (!run || run.querySelector(".dag-content > .dag-readout, .dag-graph-view:not(:has(.dag-graph-map))")) return false;
    const wideRun = panel.querySelector<HTMLDetailsElement>(".dag-run[data-dag-wide-run]");
    return !wideRun || wideRun === run;
  };
  const reconcile = (records: readonly MutationRecord[] = []) => {
    for (const record of records) {
      if (record.type !== "attributes") continue;
      if (record.target === inspector && record.attributeName === "open") {
        observed.clear();
        return;
      }
      if (record.target === panel && record.attributeName === "hidden") {
        observed.clear();
        return;
      }
      if (record.attributeName === "open" && record.oldValue !== null &&
          record.target instanceof HTMLDetailsElement && record.target.matches(".dag-run")) {
        const key = record.target.dataset.dagKey;
        if (key) observed.delete(key);
      }
    }
    if (!inspector.open || panel.hidden) {
      observed.clear();
      return;
    }
    for (const key of [...observed.keys()]) {
      if (!isRunVisible(key)) observed.delete(key);
    }
  };
  const observer = new MutationObserver(records => reconcile(records));
  observer.observe(inspector, { attributes: true, attributeFilter: ["open", "data-dag-wide"], attributeOldValue: true });
  observer.observe(panel, { attributes: true, attributeFilter: ["hidden"], attributeOldValue: true });
  observer.observe(currentHost, {
    subtree: true, childList: true, attributes: true,
    attributeFilter: ["open", "data-dag-wide-run"], attributeOldValue: true,
  });
  return {
    observe(run: HTMLDetailsElement, nodes: readonly DagNode[]): DagStateTransition[] {
      reconcile(observer.takeRecords());
      const key = run.dataset.dagKey;
      if (!key) return [];
      const wideRun = panel.querySelector<HTMLDetailsElement>(".dag-run[data-dag-wide-run]");
      if (!inspector.open || panel.hidden || !run.open || (wideRun && wideRun !== run)) {
        observed.delete(key);
        return [];
      }
      const previous = observed.get(key);
      observed.set(key, new Map(nodes.map(node => [node.id, node.state])));
      if (!previous || document.visibilityState === "hidden" || !dagMotionAllowed()) return [];
      return diffDagTransitions(previous, nodes);
    },
    forget(run: HTMLDetailsElement) {
      reconcile(observer.takeRecords());
      const key = run.dataset.dagKey;
      if (key) observed.delete(key);
    },
  };
}

const currentDagObservers = new WeakMap<HTMLElement, ReturnType<typeof currentDagObserver>>();
function currentDagTracker(run: HTMLDetailsElement) {
  const currentHost = run.closest<HTMLElement>("#runtime-dag-current");
  const panel = currentHost?.closest<HTMLElement>("#runtime-dag");
  const inspector = panel?.closest<HTMLDialogElement>("dialog");
  if (!currentHost || !panel || !inspector) return undefined;
  let tracker = currentDagObservers.get(currentHost);
  if (!tracker) {
    tracker = currentDagObserver(inspector, panel, currentHost);
    currentDagObservers.set(currentHost, tracker);
  }
  return tracker;
}

function compactCanvasAnchor(map: HTMLElement): HTMLElement | undefined {
  const selected = map.querySelector<HTMLElement>('.dag-graph-node[aria-pressed="true"]');
  if (selected) return selected;
  if (!map.scrollLeft && !map.scrollTop) return;
  const { left, top } = map.getBoundingClientRect();
  const right = left + map.clientWidth, bottom = top + map.clientHeight;
  let partial: HTMLElement | undefined;
  for (const card of map.querySelectorAll<HTMLElement>(".dag-graph-node")) {
    const bounds = card.getBoundingClientRect();
    if (bounds.left >= left && bounds.right <= right && bounds.top >= top && bounds.bottom <= bottom) return card;
    if (!partial && bounds.right > left && bounds.left < right && bounds.bottom > top && bounds.top < bottom) partial = card;
  }
  return partial;
}

function frameExpandedCanvas(map: HTMLElement, anchor?: HTMLElement) {
  let left = 0, top = 0;
  if (anchor) {
    const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = anchor;
    if (offsetLeft + offsetWidth > map.clientWidth) left = offsetLeft;
    if (offsetTop + offsetHeight > map.clientHeight) top = offsetTop + offsetHeight - map.clientHeight;
  }
  map.scrollTo({ left, top, behavior: "instant" });
}

function canvasPresentation(inspector: HTMLDialogElement, panel: HTMLElement, back: HTMLButtonElement,
  title: HTMLElement, scroll: HTMLElement) {
  let active: { key: string; scope: HTMLElement; view: CanvasRun; top: number; mapLeft: number; mapTop: number } | undefined;
  const same = (run: HTMLDetailsElement) => active?.key === run.dataset.dagKey &&
    active?.scope === run.closest("#runtime-dag-current, #runtime-dag-history");
  function close(restore: boolean) {
    const previous = active;
    if (!previous) return;
    active = undefined;
    const { run, opener, map, setWide } = previous.view;
    const focus = document.activeElement;
    inspector.removeAttribute("data-dag-wide");
    run.removeAttribute("data-dag-wide-run");
    back.hidden = true;
    title.textContent = tr("运行详情", "Run details");
    setWide(false);
    if (inspector.open && (restore || focus === back)) {
      const tab = inspector.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      (opener.getClientRects().length ? opener : tab)?.focus({ preventScroll: true });
      scroll.scrollTop = previous.top;
      map.scrollTo(previous.mapLeft, previous.mapTop);
    }
  }
  back.addEventListener("click", () => close(true));
  inspector.addEventListener("keydown", event => {
    if (!active || event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    event.preventDefault();
    close(true);
  });
  const reconcile = () => {
    if (!active) return;
    const run = active.scope.querySelector<HTMLDetailsElement>(`.dag-run[data-dag-key="${active.key}"]`);
    if (!inspector.open || panel.hidden || run?.open !== true ||
      active.scope.matches("details:not([open])") ||
      run.querySelector(".dag-content > .dag-readout, .dag-graph-view:not(:has(.dag-graph-map))")) close(false);
    else if (!run.hasAttribute("data-dag-wide-run")) run.setAttribute("data-dag-wide-run", "");
  };
  // The inspector replaces run rows on a scoped refresh; its tabs and scope roots stay mounted.
  const observer = new MutationObserver(reconcile);
  observer.observe(inspector, { attributes: true, attributeFilter: ["open"] });
  observer.observe(panel, { subtree: true, childList: true, attributes: true, attributeFilter: ["open", "hidden"] });
  return {
    bind(view: CanvasRun) {
      const { run, opener, map, setWide } = view;
      if (active && same(run)) {
        active.view = view;
        run.setAttribute("data-dag-wide-run", "");
        setWide(true);
      }
      opener.addEventListener("click", event => {
        const key = run.dataset.dagKey;
        const scope = run.closest<HTMLElement>("#runtime-dag-current, #runtime-dag-history");
        if (!key || !scope || !inspector.open || panel.hidden || !run.open) return;
        if (active && same(run)) return close(true);
        close(false);
        const anchor = compactCanvasAnchor(map);
        active = { key, scope, view, top: scroll.scrollTop, mapLeft: map.scrollLeft, mapTop: map.scrollTop };
        run.setAttribute("data-dag-wide-run", "");
        inspector.setAttribute("data-dag-wide", "");
        back.hidden = false;
        title.textContent = tr("DAG 画布", "DAG canvas");
        setWide(true);
        scroll.scrollTop = 0;
        frameExpandedCanvas(map, anchor);
        if (event.detail > 0 && dagMotionAllowed()) view.onPointerExpand?.();
        back.focus({ preventScroll: true });
      });
    },
  };
}

const canvasPresentations = new WeakMap<HTMLDialogElement, ReturnType<typeof canvasPresentation>>();
function bindCanvas(view: CanvasRun) {
  const panel = view.run.closest<HTMLElement>("#runtime-dag");
  const inspector = panel?.closest<HTMLDialogElement>("dialog");
  const back = inspector?.querySelector<HTMLButtonElement>("#dag-canvas-back");
  const title = inspector?.querySelector<HTMLElement>("#details-title");
  const scroll = inspector?.querySelector<HTMLElement>("#details-scroll");
  if (!inspector || !panel || !back || !title || !scroll) { view.opener.hidden = true; return; }
  let presentation = canvasPresentations.get(inspector);
  if (!presentation) {
    presentation = canvasPresentation(inspector, panel, back, title, scroll);
    canvasPresentations.set(inspector, presentation);
  }
  presentation.bind(view);
}

export function revealDagNode(root: HTMLElement, id: number, focus: boolean): void {
  const view = root.querySelector<HTMLElement>(".dag-graph-view");
  if (view) dagSelections.get(view)?.select(id, focus);
}

function count(value: unknown): number | undefined {
  const n = num(value);
  return n !== undefined && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

function completedText(completed: number, total: number): string {
  return tr(`已完成 ${counts.format(completed)} / ${counts.format(total)} 个节点`,
    `${counts.format(completed)} of ${counts.format(total)} completed`);
}

function stateBreakdown(read: (state: string) => number | undefined): string[] {
  return stateLabels.flatMap(([state, label]) => {
    const value = read(state);
    return value === undefined ? [] : [`${label} ${counts.format(value)}`];
  });
}

export function dagRoster(total: number, reported: Wire): HTMLElement[] {
  const read = (state: string) => {
    const value = count(reported[state]);
    return value !== undefined && value <= total ? value : undefined;
  };
  const completed = read("completed");
  const breakdown = stateBreakdown(state => state === "completed" ? undefined : read(state) || undefined);
  return [
    ...(completed === undefined ? [] : [el("span", "dag-roster-progress", completedText(completed, total))]),
    ...(breakdown.length ? [el("span", "dag-roster-counts", breakdown.join(" · "))] : []),
  ];
}

function nodeStates(nodes: readonly DagNode[]): ReadonlyMap<string, number> {
  const result = new Map<string, number>();
  for (const node of nodes) result.set(node.state, (result.get(node.state) ?? 0) + 1);
  return result;
}

function waveTitle(index: number): string {
  return tr(`第 ${counts.format(index + 1)} 波`, `Wave ${counts.format(index + 1)}`);
}

function waveSection(index: number): HTMLElement {
  const section = el("section", "dag-wave stack stack--tight");
  section.append(el("h4", "", waveTitle(index)));
  return section;
}

function nodeDetail(node: DagNode, lookup: ReadonlyMap<number, DagNode>, links?: DagTaskLinks): HTMLDetailsElement {
  const route = routeMeta(node.agent, node.category, true);
  const attempt = node.attempt === undefined ? "" : tr(`尝试次数：${counts.format(node.attempt)}`, `Attempts: ${counts.format(node.attempt)}`);
  const meta = el("p", "small muted break numerical dag-detail-route");
  if (route) meta.append(route);
  if (attempt) meta.append(route ? ` · ${attempt}` : attempt);
  const upstream = node.upstream.flatMap(id => {
    const parent = lookup.get(id);
    return parent ? [parent] : [];
  });
  const downstream = [...lookup.values()].filter(child => child.upstream.includes(node.id));
  const dependency = (nodes: readonly DagNode[], label: string) => {
    const row = el("p", "small break");
    row.append(el("strong", "", label));
    if (!nodes.length) row.append(tr("无", "None"));
    for (const [index, related] of nodes.entries()) {
      if (index) row.append(tr("、", ", "));
      row.append(executionText(dagNodeLabel(related)));
    }
    return row;
  };
  const dependencies = el("div", "dag-detail-links");
  dependencies.append(dependency(upstream, tr("依赖：", "Depends on: ")), dependency(downstream, tr("后续：", "Feeds: ")));
  const task = node.taskKey ? links?.task(node.taskKey) : undefined;
  const report = executionFacts([
    [tr("配置模型", "Configured model"), node.configuredModel, "ltr"],
    ...(task?.configuredModel ? [[tr("任务请求模型", "Task requested model"), task.configuredModel, "ltr"] as const] : []),
    ...modelFacts(task), ...executionTimeFacts(node.times),
  ]);
  const action = task && links ? button(tr("打开子代理", "Open agent"), () => links.openTask(node.taskKey), "node-task-jump")
    : el("p", "small muted", tr("未核验子代理关联", "Agent link unverified"));
  if (task?.title && links) action.setAttribute("aria-label", tr(`打开子代理：${task.title}`, `Open agent: ${task.title}`));
  const description = task?.description ? el("p", "dag-node-description small break", task.description) : undefined;
  if (description) description.dir = "auto";
  const detail = fold("", dependencies, ...(meta.hasChildNodes() ? [meta] : []), ...(description ? [description] : []), report, action);
  const heading = el("span", "execution-heading");
  const name = el("strong");
  name.append(executionText(dagNodeLabel(node)));
  heading.append(name, executionState(node.state));
  detail.querySelector("summary")?.append(heading);
  detail.className = "runtime-execution";
  detail.dataset.selectedNode = String(node.id);
  detail.open = true;
  return detail;
}

function unverifiedWaves(data: Wire, content: HTMLElement): void {
  const nodes = new Map<number, string>();
  for (const raw of list(data.nodes).slice(0, MAX_DAG_NODES)) {
    const node = object(raw);
    const id = count(node.id);
    if (id !== undefined && id < MAX_DAG_NODES) nodes.set(id, str(node.state));
  }
  for (const raw of list(data.waves).slice(0, MAX_DAG_NODES)) {
    const wave = object(raw);
    const index = count(wave.index);
    if (index === undefined || index >= MAX_DAG_NODES) continue;
    const section = waveSection(index);
    const items = el("ol", "inline-list numerical");
    for (const value of list(wave.nodes).slice(0, MAX_DAG_NODES)) {
      const id = count(value);
      const state = id === undefined ? undefined : nodes.get(id);
      if (id === undefined || state === undefined) continue;
      nodes.delete(id);
      const item = el("li");
      item.append(el("p", "small", `${dagNodeLabel({ id, label: "" })} · ${stateLabel(state)}`));
      items.append(item);
    }
    if (items.childElementCount) {
      section.append(items);
      content.append(section);
    }
  }
  if (!content.childElementCount) content.append(el("p", "small muted",
    tr("运行未提供可显示的波次。", "This run did not report any waves to display.")));
}

export function dagView(data: Wire, links: DagTaskLinks, listedName: string,
  run: HTMLDetailsElement): { root: HTMLElement; nodes: readonly DagNode[]; fitCompact?: () => void } {
  const content = el("div", "dag-graph-view stack stack--tight");
  const details = el("details", "dag-graph-text");
  const summary = el("summary", "small", tr("按波次查看节点", "Nodes by wave"));
  const readout = el("div", "dag-readout stack stack--tight");
  const selection = el("div", "dag-selected-node");
  const waves = readDagWaves(data);
  const nodes = waves?.flat() ?? [];
  if (waves) {
    const lookup = new Map(nodes.map(node => [node.id, node]));
    let returnToDetailsAction: { readonly scroll: HTMLElement; readonly top: number } | undefined;
    const showDetails = button(tr("节点详情", "Node details"), () => {
      const detail = selection.querySelector<HTMLDetailsElement>(".runtime-execution");
      const title = detail?.querySelector("summary");
      const scroll = content.closest<HTMLElement>("#details-scroll");
      if (!detail || !title || !scroll) return;
      returnToDetailsAction = { scroll, top: scroll.scrollTop };
      detail.open = true;
      title.focus({ preventScroll: true });
      detail.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    }, "dag-detail-open");
    showDetails.disabled = true;
    const clear = () => {
      returnToDetailsAction = undefined;
      if (document.activeElement === showDetails) {
        graphMap.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
      }
      showDetails.disabled = true;
      selection.replaceChildren();
      for (const control of content.querySelectorAll('[aria-pressed="true"]')) control.setAttribute("aria-pressed", "false");
      for (const related of graphMap.querySelectorAll(".dag-graph-node[data-related]")) {
        related.removeAttribute("data-related");
        related.removeAttribute("data-relation");
      }
      clearPointerFeedback();
      highlightEdges();
    };
    const focusSelected = (title: HTMLElement) => {
      title.focus({ preventScroll: true });
      title.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    };
    const select = (id: number, focus: boolean, activation?: DagActivation) => {
      const node = lookup.get(id);
      if (!node) return;
      const graphControl = content.querySelector<HTMLElement>(`.dag-graph-node[data-node="${id}"]`);
      for (const other of content.closest('[role="tabpanel"]')?.querySelectorAll<HTMLElement>(".dag-graph-view") ?? []) {
        if (other !== content && other.querySelector(".runtime-execution")) dagSelections.get(other)?.clear();
      }
      const existing = selection.querySelector<HTMLDetailsElement>(`.runtime-execution[data-selected-node="${id}"]`);
      if (existing) {
        existing.open = true;
        const title = existing.querySelector("summary");
        if (focus && title) focusSelected(title);
        return;
      }
      clear();
      graphControl?.setAttribute("aria-pressed", "true");
      readout.querySelector(`[data-node-select="${id}"]`)?.setAttribute("aria-pressed", "true");
      highlightEdges(id);
      for (const upstreamId of node.upstream) {
        const card = content.querySelector(`.dag-graph-node[data-node="${upstreamId}"]`);
        card?.setAttribute("data-related", "");
        card?.setAttribute("data-relation", "upstream");
      }
      for (const child of nodes) {
        if (!child.upstream.includes(id)) continue;
        const card = content.querySelector(`.dag-graph-node[data-node="${child.id}"]`);
        card?.setAttribute("data-related", "");
        card?.setAttribute("data-relation", "downstream");
      }
      const detail = nodeDetail(node, lookup, links);
      const title = detail.querySelector("summary");
      const animate = activation?.pointer && dagMotionAllowed();
      if (title && animate) {
        title.setAttribute("data-dag-selection-feedback", "");
        const stop = () => title.removeAttribute("data-dag-selection-feedback");
        title.addEventListener("animationend", stop, { once: true });
        title.addEventListener("animationcancel", stop, { once: true });
      }
      // Pointer selection traces the connected directional route once and locks
      // onto the chosen card; keyboard selection and refresh stay still.
      if (animate) triggerRouteTrace(id);
      title?.addEventListener("click", event => {
        event.preventDefault();
        if (returnToDetailsAction) {
          const { scroll, top } = returnToDetailsAction;
          returnToDetailsAction = undefined;
          detail.open = false;
          const target = showDetails.getClientRects().length ? showDetails : graphControl;
          target?.focus({ preventScroll: true });
          scroll.scrollTop = top;
          return;
        }
        clear();
        const origin = activation?.origin;
        const target = origin?.getClientRects().length ? origin : graphControl;
        if (target) focusExecution(target);
      });
      showDetails.disabled = false;
      selection.append(detail);
      if (focus && title) focusSelected(title);
    };
    dagSelections.set(content, { select, clear });
    const runCounts = nodeStates(nodes);
    const waveCount = tr(`${counts.format(waves.length)} 个波次`, `${counts.format(waves.length)} ${waves.length === 1 ? "wave" : "waves"}`);
    const header = el("div", "row row--between dag-graph-toolbar");
    const opener = el("button", "button dag-canvas-open", tr("展开画布", "Expand canvas"));
    opener.type = "button";
    header.append(el("p", "small break dag-verified-roster", [
      waveCount, completedText(runCounts.get("completed") ?? 0, nodes.length),
    ].join(" · ")), opener);
    content.append(header);
    const name = str(data.name);
    if (name && name !== listedName) content.append(el("p", "small metric-label break", name));
    const times = executionTimeFacts(executionTimes(data));
    if (times.length) content.append(executionFacts(times));
    for (const [index, wave] of waves.entries()) {
      const section = waveSection(index);
      const items = el("ol", "dag-wave-nodes numerical");
      for (const node of wave) {
        const item = el("li");
        const choice = el("button", "button dag-node-choice");
        choice.type = "button";
        choice.addEventListener("click", event => select(node.id, true, { origin: choice, pointer: event.detail > 0 }));
        choice.dataset.nodeSelect = String(node.id);
        choice.setAttribute("aria-pressed", "false");
        choice.append(el("strong", "", dagNodeLabel(node)), executionState(node.state));
        item.append(choice);
        items.append(item);
      }
      section.append(items);
      readout.append(section);
    }
    const {
      map: graphMap, setWide, highlightEdges, triggerOpenSweep, triggerRouteTrace,
      triggerStateTransitions, clearPointerFeedback, clearFeedback, fitCompact,
    } = renderDagGraph(waves, node => {
      const task = node.taskKey ? links.task(node.taskKey) : undefined;
      if (task?.effectiveModel) return { label: tr("生效", "Effective"), value: task.effectiveModel, reasoning: task.reasoning };
      if (task?.configuredModel) return { label: tr("请求", "Requested"), value: task.configuredModel };
      if (node.configuredModel) return { label: tr("配置", "Configured"), value: node.configuredModel };
      return { label: "", value: "" };
    }, (id, origin, pointer) => {
      // On a stacked inspector the readout is below the graph, not an adjacent pane.
      select(id, !pointer || matchMedia("(width > 1000px)").matches, { origin, pointer });
    });
    const outgoing = new Map<number, number>();
    for (const node of nodes) for (const id of node.upstream) outgoing.set(id, (outgoing.get(id) ?? 0) + 1);
    for (const card of graphMap.querySelectorAll<HTMLButtonElement>(".dag-graph-node")) {
      const id = Number(card.dataset.node);
      // The shorter face still covers the full port spread; the graph owns the button and route geometry.
      if (Math.max(lookup.get(id)?.upstream.length ?? 0, outgoing.get(id) ?? 0) > 5 || card.childElementCount > 3) continue;
      const face = el("span", "dag-graph-node-face");
      face.setAttribute("aria-hidden", "true");
      card.prepend(face);
    }
    const workspace = el("div", "dag-graph-workspace");
    const detailAction = el("div", "dag-detail-action");
    detailAction.append(showDetails);
    workspace.append(graphMap, detailAction, selection);
    details.append(summary, readout);
    content.append(details, workspace);
    bindCanvas({ run, opener, map: graphMap, onPointerExpand: triggerOpenSweep, setWide: wide => {
      clearFeedback();
      setWide(wide);
      selection.querySelector("[data-dag-selection-feedback]")?.removeAttribute("data-dag-selection-feedback");
      if (wide) {
        header.append(showDetails);
        workspace.after(details);
      } else {
        returnToDetailsAction = undefined;
        detailAction.append(showDetails);
        workspace.before(details);
      }
    } });
    const transitions = currentDagTracker(run)?.observe(run, nodes) ?? [];
    if (transitions.length) triggerStateTransitions(transitions);
    return { root: content, nodes, fitCompact };
  } else {
    currentDagTracker(run)?.forget(run);
    content.append(el("p", "small muted", tr("无法验证完整拓扑", "Topology unverified")));
    unverifiedWaves(data, readout);
  }
  if (!waves) {
    details.open = true;
    details.append(summary, readout);
    content.append(details);
  }
  return { root: content, nodes };
}
