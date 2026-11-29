import { button, el, fold, list, num, object, str } from "./dom.ts";
import type { Wire } from "./dom.ts";
import { MAX_DAG_NODES, dagNodeLabel, elapsedText, executionTime, executionTimeFacts, executionTimes, readDagWaves, renderDagGraph } from "./dag-graph.ts";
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
const stateLabel = (state: string) => knownActivityState(state) ?? tr("状态未知", "Unknown status");
export type TaskExecution = {
  readonly title: string;
  readonly description: string;
  readonly configuredModel: string;
  readonly effectiveModel: string;
  readonly reasoning: string;
};
type Fact = readonly [label: string, value: string];
export type TaskDagLink = { readonly label: string; readonly open: () => void };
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
  return { title: str(row.title), description: str(row.description), configuredModel: str(row.configuredModel),
    effectiveModel: provider && model ? `${provider}/${model}` : "", reasoning: provider && model ? str(effective.reasoning) : "" };
}

export function executionState(state: string, label = stateLabel(state)): HTMLElement {
  const chip = el("span", "execution-state", label);
  chip.dataset.state = state;
  return chip;
}

function routeOf(row: Wire): string {
  return [str(row.agent), str(row.category)].filter(Boolean).join(" · ");
}

function taskElapsed(row: Wire): string {
  return elapsedText(executionTime(row.createdAt), executionTime(row.updatedAt));
}

export function taskMeta(row: Wire): HTMLElement {
  const text = [routeOf(row), taskElapsed(row)].filter(Boolean).join(" · ");
  const meta = el("p", "execution-meta small muted numerical", text);
  meta.hidden = !text;
  return meta;
}

export function taskDetail(row: Wire, heading: readonly [string, string], link?: {
  readonly key: string;
  readonly dag?: TaskDagLink;
  readonly bindOutput?: BindTaskOutput;
}): HTMLDetailsElement {
  const task = taskExecution(row);
  const agent = str(row.agent);
  const category = str(row.category);
  const routes = [agent ? tr(`代理：${agent}`, `Agent: ${agent}`) : "",
    category ? tr(`类别：${category}`, `Category: ${category}`) : ""].filter(Boolean);
  const action = link?.dag ? button(tr(`DAG：${link.dag.label}`, `DAG: ${link.dag.label}`), link.dag.open, "task-dag-jump")
    : undefined;
  const description = task.description ? el("p", "small break", task.description) : undefined;
  const facts = (observed: TaskExecution) => executionFacts([
    [tr("路由", "Route"), routes.join(" · ")], [tr("执行方式", "Execution mode"), str(row.executionMode)],
    [tr("请求模型", "Requested model"), task.configuredModel], ...modelFacts(observed),
    [tr("创建", "Created"), timeText(row.createdAt)], [tr("更新", "Updated"), timeText(row.updatedAt)],
    [tr("记录时长", "Recorded span"), taskElapsed(row)], ...(!link?.dag ? [[tr("DAG 节点", "DAG node"), tr("未核验", "Unverified")] as const] : []),
  ]);
  let report = facts(task);
  const output = link?.bindOutput ? el("div", "task-output-host") : undefined;
  const actions = el("div", "row execution-actions");
  if (action) actions.append(action);
  const detail = fold("", ...(description ? [description] : []), report, actions, ...(output ? [output] : []));
  const label = el("span", "execution-heading");
  label.append(el("strong", "", heading[0]), executionState(str(row.status), heading[1]));
  detail.querySelector("summary")?.append(label, taskMeta(row));
  detail.className = "task-run";
  detail.name = "native-subagent-task";
  if (link) detail.dataset.taskKey = link.key;
  if (output) link?.bindOutput?.(detail, output, actions, effectiveModel => {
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
  const line = el("div", "stack stack--tight");
  const route = node.agent ? tr(`代理：${node.agent}`, `Agent: ${node.agent}`)
    : node.category ? tr(`类别：${node.category}`, `Category: ${node.category}`) : "";
  const attempt = node.attempt === undefined ? "" : tr(`尝试次数：${counts.format(node.attempt)}`, `Attempts: ${counts.format(node.attempt)}`);
  if (route || attempt) line.append(el("p", "small muted break", [route, attempt].filter(Boolean).join(" · ")));
  const upstream = node.upstream.flatMap(id => {
    const parent = lookup.get(id);
    return parent ? [parent] : [];
  });
  const downstream = [...lookup.values()].filter(child => child.upstream.includes(node.id));
  const dependency = (nodes: readonly DagNode[], label: string) => {
    const row = el("p", "small break");
    row.append(el("strong", "", label), nodes.map(dagNodeLabel).join(tr("、", ", ")) || tr("无", "None"));
    return row;
  };
  line.append(dependency(upstream, tr("依赖：", "Depends on: ")), dependency(downstream, tr("后续：", "Feeds: ")));
  const task = node.taskKey ? links?.task(node.taskKey) : undefined;
  const report = executionFacts([
    [tr("配置模型", "Configured model"), node.configuredModel],
    ...(task?.configuredModel ? [[tr("任务请求模型", "Task requested model"), task.configuredModel] as const] : []),
    ...modelFacts(task), ...executionTimeFacts(node.times),
  ]);
  const action = task && links ? button(task.title ? tr(`子代理：${task.title}`, `Agent: ${task.title}`)
    : tr("打开子代理", "Open agent"), () => links.openTask(node.taskKey), "node-task-jump")
    : el("p", "small muted", tr("未核验子代理关联", "Agent link unverified"));
  const detail = fold("", line,
    ...(task?.description ? [el("p", "small break", task.description)] : []), report, action);
  const heading = el("span", "execution-heading");
  heading.append(el("strong", "", dagNodeLabel(node)), executionState(node.state));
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
      for (const edge of content.querySelectorAll("[data-related]")) edge.removeAttribute("data-related");
      content.querySelector(".dag-graph-map")?.removeAttribute("data-selection");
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
      content.querySelector(".dag-graph-map")?.setAttribute("data-selection", "");
      for (const edge of content.querySelectorAll(`path[data-from="${id}"], path[data-to="${id}"]`)) {
        edge.setAttribute("data-related", "");
      }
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
      waveCount, completedText(runCounts.get("completed") ?? 0, nodes.length),
    ].join(" · ")));
    const name = str(data.name);
    if (name && name !== listedName) content.append(el("p", "small metric-label break", name));
    const times = executionTimeFacts(executionTimes(data));
    if (times.length) content.append(executionFacts(times));
    for (const [index, wave] of waves.entries()) {
      const section = waveSection(index);
      const items = el("ol", "dag-wave-nodes numerical");
      for (const node of wave) {
        const item = el("li");
        const choice = button("", () => select(node.id, true, choice), "dag-node-choice");
        choice.dataset.nodeSelect = String(node.id);
        choice.setAttribute("aria-pressed", "false");
        choice.append(el("strong", "", dagNodeLabel(node)), executionState(node.state));
        item.append(choice);
        items.append(item);
      }
      section.append(items);
      readout.append(section);
    }
  } else {
    content.append(el("p", "small muted", tr("无法验证完整拓扑", "Topology unverified")));
    unverifiedWaves(data, readout);
  }
  details.open = !waves;
  details.append(summary, readout);
  content.append(details);
  if (waves) content.append(renderDagGraph(waves, (id, origin) => dagSelections.get(content)?.select(id, true, origin)), selection);
  return { root: content, nodes };
}
