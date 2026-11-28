import { button, el, fold, list, num, object, str } from "./dom.ts";
import type { Wire } from "./dom.ts";
import { MAX_DAG_NODES, dagNodeLabel, executionTimeFacts, executionTimes, readDagWaves, renderDagGraph } from "./dag-graph.ts";
import type { DagNode } from "./dag-graph.ts";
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
const unfinished = new Set(["pending", "scheduled", "running", "paused", "blocked"]);
const highlightStates = new Set(["scheduled", "running", "paused", "blocked", "failed"]);
const stateLabel = (state: string) => knownActivityState(state) ?? tr("状态未知", "Unknown status");
export type TaskExecution = {
  readonly description: string;
  readonly configuredModel: string;
  readonly effectiveModel: string;
  readonly reasoning: string;
};
type Fact = readonly [label: string, value: string];
export type DagTaskLinks = {
  readonly task: (key: string) => TaskExecution | undefined;
  readonly openTask: (key: string) => void;
};

function executionFacts(items: readonly Fact[]): HTMLElement {
  const facts = el("dl", "capability-list small numerical break");
  for (const [label, value] of items) {
    const row = el("div");
    row.append(el("dt", "", label), el("dd", value ? "" : "muted", value || tr("未报告", "Not reported")));
    facts.append(row);
  }
  return facts;
}

function modelFacts(task?: TaskExecution): readonly Fact[] {
  return [[tr("生效模型", "Effective model"), task?.effectiveModel ?? ""],
    ...(task?.reasoning ? [[tr("推理档位", "Reasoning"), task.reasoning] as const] : [])];
}

export function taskExecution(row: Wire): TaskExecution {
  const effective = object(row.effectiveModel);
  const provider = str(effective.provider);
  const model = str(effective.modelId);
  return { description: str(row.description), configuredModel: str(row.configuredModel),
    effectiveModel: provider && model ? `${provider}/${model}` : "", reasoning: provider && model ? str(effective.reasoning) : "" };
}

export function taskDetail(row: Wire, heading: readonly [string, string], link?: {
  readonly key: string;
  readonly openDag?: () => void;
  readonly bindOutput?: BindTaskOutput;
}): HTMLDetailsElement {
  const task = taskExecution(row);
  const agent = str(row.agent);
  const category = str(row.category);
  const routes = [agent ? tr(`代理：${agent}`, `Agent: ${agent}`) : "",
    category ? tr(`类别：${category}`, `Category: ${category}`) : ""].filter(Boolean);
  const action = link?.openDag ? button(tr("打开 DAG 节点", "Open DAG node"), link.openDag, "task-dag-jump")
    : el("p", "small muted", tr("没有已核验的 DAG 节点关联。", "No verified DAG node link."));
  const description = el("p", "small break", task.description || tr("未报告任务描述。", "Task description not reported."));
  const facts = (observed: TaskExecution) => executionFacts([
    [tr("路由", "Route"), routes.join(" · ")], [tr("执行方式", "Execution mode"), str(row.executionMode)],
    [tr("请求模型", "Requested model"), task.configuredModel], ...modelFacts(observed),
    [tr("创建", "Created"), timeText(row.createdAt)], [tr("更新", "Updated"), timeText(row.updatedAt)],
  ]);
  let report = facts(task);
  const output = link?.bindOutput ? el("div", "task-output-host") : undefined;
  const detail = fold("", description, action, ...(output ? [output, report] : [report]));
  detail.querySelector("summary")?.append(el("strong", "", heading[0]), ` · ${heading[1]}`);
  detail.className = "task-run";
  detail.name = "native-subagent-task";
  if (link) detail.dataset.taskKey = link.key;
  if (output) link?.bindOutput?.(detail, output, effectiveModel => {
    const observed = taskExecution({ effectiveModel });
    const next = facts(observed.effectiveModel ? observed : task);
    report.replaceWith(next);
    report = next;
  });
  return detail;
}

export function focusExecution(summary: HTMLElement, anchor = summary): void {
  summary.focus({ preventScroll: true });
  anchor.scrollIntoView({ block: "start", inline: "nearest" });
}

const dagSelections = new WeakMap<HTMLElement, {
  select: (id: number, focus: boolean, origin?: HTMLElement) => void;
  clear: () => void;
}>();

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
  const breakdown = stateBreakdown(state => state === "completed" ? undefined : read(state));
  const reportedStates = breakdown.length + Number(completed !== undefined);
  const recap = [
    ...(completed === undefined ? [] : [el("span", "dag-roster-progress", completedText(completed, total))]),
    ...(breakdown.length ? [el("span", "dag-roster-counts", breakdown.join(" · "))] : []),
  ];
  if (reportedStates < stateLabels.length) {
    recap.push(el("span", "dag-roster-counts", reportedStates
      ? tr("仅显示宿主报告的状态。", "Only reported states are shown.")
      : tr("宿主未报告节点状态计数。", "The host did not report node status counts.")));
  }
  return recap;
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
  const line = el("div", "stack stack--tight");
  const route = node.agent ? tr(`代理：${node.agent}`, `Agent: ${node.agent}`)
    : node.category ? tr(`类别：${node.category}`, `Category: ${node.category}`) : "";
  const attempt = node.attempt === undefined ? "" : tr(`尝试次数：${counts.format(node.attempt)}`, `Attempts: ${counts.format(node.attempt)}`);
  if (route || attempt) line.append(el("p", "small muted break", [route, attempt].filter(Boolean).join(" · ")));
  const upstream = node.upstream.flatMap(id => {
    const parent = lookup.get(id);
    return parent ? [parent] : [];
  });
  const describe = (parent: DagNode) => `${dagNodeLabel(parent)} (${stateLabel(parent.state)})`;
  const parents = upstream.map(dagNodeLabel);
  line.append(el("p", "small muted break", parents.length
    ? tr(`依赖：${parents.join("、")}`, `Depends on: ${parents.join(", ")}`)
    : tr("无上游依赖", "No upstream dependencies")));
  const groups = [
    [upstream.filter(parent => parent.state === "failed"), tr("失败上游", "Failed upstream")],
    [upstream.filter(parent => unfinished.has(parent.state)), tr("未结束上游", "Unfinished upstream")],
    [upstream.filter(parent => parent.state !== "failed" && !unfinished.has(parent.state)), tr("其他上游", "Other upstream")],
  ] as const;
  for (const [nodes, label] of groups) if (nodes.length) {
    line.append(el("p", "small break", `${label}${tr("：", ": ")}${nodes.map(describe).join(tr("、", ", "))}`));
  }
  const task = node.taskKey ? links?.task(node.taskKey) : undefined;
  const report = executionFacts([
    [tr("配置模型", "Configured model"), node.configuredModel],
    ...(task?.configuredModel ? [[tr("任务请求模型", "Task requested model"), task.configuredModel] as const] : []),
    ...modelFacts(task), ...executionTimeFacts(node.times),
  ]);
  const action = task && links ? button(tr("打开子代理任务", "Open subagent task"), () => links.openTask(node.taskKey), "node-task-jump")
    : el("p", "small muted", tr("没有已核验的子代理任务关联。", "No verified subagent task link."));
  const description = el("p", "small break", task?.description || tr("未报告任务描述。", "Task description not reported."));
  const detail = fold(`${dagNodeLabel(node)} · ${stateLabel(node.state)}`,
    line, description, ...(task ? [action, report] : [report, action]));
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

export function dagView(data: Wire, links?: DagTaskLinks, listedName = ""): { root: HTMLElement; nodes: readonly DagNode[] } {
  const content = el("div", "dag-graph-view stack stack--tight");
  const details = el("details", "dag-graph-text");
  const summary = el("summary", "small", tr("按波次查看节点", "Nodes by wave"));
  const readout = el("div", "dag-readout stack stack--tight");
  const selection = el("div", "dag-selected-node");
  const waves = readDagWaves(data);
  const nodes = waves?.flat() ?? [];
  if (waves) {
    const lookup = new Map(nodes.map(node => [node.id, node]));
    const clear = () => {
      selection.replaceChildren();
      for (const control of content.querySelectorAll('[aria-pressed="true"]')) control.setAttribute("aria-pressed", "false");
    };
    const select = (id: number, focus: boolean, origin?: HTMLElement) => {
      const node = lookup.get(id);
      if (!node) return;
      const graphControl = content.querySelector<HTMLElement>(`.dag-graph-node[data-node="${id}"]`);
      for (const other of content.closest('[role="tabpanel"]')?.querySelectorAll<HTMLElement>(".dag-graph-view") ?? []) {
        if (other !== content && other.querySelector(".runtime-execution")) dagSelections.get(other)?.clear();
      }
      if (selection.firstElementChild?.getAttribute("data-selected-node") === String(id)) {
        const title = selection.querySelector("summary");
        if (focus && title) focusExecution(title);
        return;
      }
      clear();
      graphControl?.setAttribute("aria-pressed", "true");
      readout.querySelector(`[data-node-select="${id}"]`)?.setAttribute("aria-pressed", "true");
      const detail = nodeDetail(node, lookup, links);
      const title = detail.querySelector("summary");
      title?.addEventListener("click", event => {
        event.preventDefault();
        clear();
        const target = origin?.getClientRects().length ? origin : graphControl;
        if (target) focusExecution(target);
      });
      selection.append(detail);
      if (focus && title) focusExecution(title);
    };
    dagSelections.set(content, { select, clear });
    const runCounts = nodeStates(nodes);
    const waveCount = tr(`${counts.format(waves.length)} 个波次`, `${counts.format(waves.length)} ${waves.length === 1 ? "wave" : "waves"}`);
    content.append(el("p", "small break dag-verified-roster", [
      tr("已核验快照", "Verified snapshot"), waveCount, completedText(runCounts.get("completed") ?? 0, nodes.length),
    ].join(" · ")));
    const currentBreakdown = stateBreakdown(state => state === "completed" ? undefined : runCounts.get(state));
    if (currentBreakdown.length) content.append(el("p", "small muted break", currentBreakdown.join(" · ")));
    const name = str(data.name);
    if (name && name !== listedName) content.append(el("p", "small metric-label break", name));
    const times = executionTimeFacts(executionTimes(data));
    if (times.length) content.append(executionFacts(times));
    const highlights: string[] = [];
    for (const [index, wave] of waves.entries()) {
      const section = waveSection(index);
      const items = el("ol", "dag-wave-nodes numerical");
      const distribution = nodeStates(wave);
      const focus = stateBreakdown(state => highlightStates.has(state) ? distribution.get(state) : undefined);
      if (focus.length) highlights.push(`${waveTitle(index)}${tr("：", ": ")}${focus.join(" · ")}`);
      for (const node of wave) {
        const item = el("li");
        const choice = button("", () => select(node.id, true, choice), "dag-node-choice");
        choice.dataset.nodeSelect = String(node.id);
        choice.setAttribute("aria-pressed", "false");
        choice.append(el("strong", "", dagNodeLabel(node)), el("span", "muted", stateLabel(node.state)));
        item.append(choice);
        items.append(item);
      }
      section.append(el("p", "small muted break", stateBreakdown(state => distribution.get(state)).join(" · ")), items);
      readout.append(section);
    }
    if (highlights.length) {
      const preview = el("span", "dag-wave-preview");
      for (const caption of highlights.slice(0, 3)) preview.append(el("span", "dag-roster-counts", caption));
      if (highlights.length > 3) preview.append(el("span", "dag-roster-counts",
        tr(`另有 ${counts.format(highlights.length - 3)} 个波次，展开查看`,
          `${counts.format(highlights.length - 3)} more waves`)));
      summary.append(preview);
    }
  } else {
    content.append(el("p", "small muted", tr("无法验证完整拓扑；仅显示可识别的节点，不显示依赖连线。",
      "Could not verify the full graph. Only recognized nodes are shown, without dependency lines.")));
    unverifiedWaves(data, readout);
  }
  details.open = !waves;
  details.append(summary, readout);
  content.append(details, selection);
  if (waves) content.append(renderDagGraph(waves, id => dagSelections.get(content)?.select(id, true)));
  return { root: content, nodes };
}
