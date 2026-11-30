import { el, list, num, object, str } from "./dom.ts";
import type { Wire } from "./dom.ts";
import { knownActivityState, timeText } from "./native-activity.ts";
import { dagRoster, dagView, executionState, taskDetail, taskExecution } from "./dag-readout.ts";
import type { DagTaskLinks, TaskDagLink, TaskExecution } from "./dag-readout.ts";
import { executionTime, runtimeKey } from "./dag-graph.ts";
import type { DagNode } from "./dag-graph.ts";
import { tr, uiLocale } from "./locale.ts";
import type { BindTaskOutput } from "./task-output.ts";

const unavailable = new Map([
  ["inactive", tr("会话未接入", "Session disconnected")],
  ["binding_unverified", tr("会话归属未核验", "Session ownership unverified")],
  ["unsupported", tr("宿主不支持", "Host unsupported")],
  ["native_unavailable", tr("宿主未报告", "Host did not report")],
  ["native_window_unverified", tr("最近 256 次无匹配", "No match in the last 256 runs")],
  ["engine_unavailable", tr("宿主不可用", "Host unavailable")],
  ["web_unsupported", tr("Web 服务不支持", "Web server unsupported")],
  ["read_refused", tr("读取被拒绝", "Read refused")],
  ["read_failed", tr("读取失败，刷新重试", "Read failed. Refresh to retry")],
]);
const counts = new Intl.NumberFormat(uiLocale);
type Pane = "tasks" | "dag";
type Snapshot = "waiting" | Wire;
type ReadDag = (key: string, signal: AbortSignal) => Promise<Wire>;
export type DagRuntimeOptions = {
  readonly read: ReadDag;
  readonly links: DagTaskLinks;
  readonly settled: (key: string, nodes: readonly DagNode[], body: HTMLElement) => void;
};
type TaskJump = (key: string) => TaskDagLink | undefined;
type PaneOptions = {
  readonly snapshot?: Snapshot;
  readonly dag?: DagRuntimeOptions;
  readonly taskJump?: TaskJump;
  readonly taskOutput?: (key: string) => BindTaskOutput;
  readonly history?: boolean;
};
const currentDagStates = new Set(["pending", "running", "paused"]);
const terminalDagStates = new Set(["completed", "failed", "cancelled"]);

function count(value: unknown): number | undefined {
  const n = num(value);
  return n !== undefined && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

export function runtimeMessage(data: Wire): string {
  switch (data.status) {
    case "unavailable": {
      if (data.reason === "native_window_unverified") return unavailable.get(data.reason) ?? "";
      return unavailable.get(str(data.reason)) ?? tr("不可用", "Unavailable");
    }
    case "ownership_changed": return tr("会话归属已变化", "Session ownership changed");
    default: return tr("数据无效", "Invalid data");
  }
}

export function canShowSnapshot(data: Wire): boolean {
  return data.status === "unavailable" && data.reason === "unsupported";
}

function liveRows(kind: Pane, data: Wire, history: boolean): readonly Wire[] | undefined {
  if (data.status !== "ok") return;
  const entries = list(data.rows).map(object);
  const states = history ? terminalDagStates : currentDagStates;
  if (!entries.length || entries.length > 256 || !entries.every(row =>
    knownActivityState(str(row.status)) && executionTime(row.createdAt) !== undefined &&
    executionTime(row.updatedAt) !== undefined && (kind === "tasks" ||
      (count(row.nodeCount) !== undefined && states.has(str(row.status)))))) return;
  if (kind === "tasks" ? count(data.omittedCount) === undefined : data.coverage !== "native_window" ||
    typeof data.limitReached !== "boolean") return;
  return entries;
}

export function runtimeTaskIndex(data: Wire): ReadonlyMap<string, TaskExecution> {
  const unique = new Map<string, TaskExecution>();
  const duplicates = new Set<string>();
  for (const row of liveRows("tasks", data, false) ?? []) {
    const key = runtimeKey(row.key);
    if (!key || duplicates.has(key)) continue;
    if (unique.delete(key)) duplicates.add(key);
    else unique.set(key, taskExecution(row));
  }
  return unique;
}

export const taskRosterRows = (data: Wire): readonly Wire[] | undefined => liveRows("tasks", data, false);

function dagLoadError(data: Wire): HTMLElement {
  const content = el("div", "dag-readout stack stack--tight");
  content.append(el("p", "small muted", data.status === "not_found"
    ? tr("运行已离开列表，刷新重试", "Run no longer listed. Refresh to retry") : runtimeMessage(data)));
  return content;
}

function rows(kind: Pane, data: readonly Wire[], options: PaneOptions & { readonly taskKeys?: ReadonlyMap<string, TaskExecution> } = {}): HTMLElement {
  const { dag, taskJump, taskOutput, taskKeys, snapshot } = options;
  const persisted = snapshot !== undefined;
  const result = el("ol", persisted ? "inline-list numerical" : "execution-roster numerical");
  for (const [i, row] of data.entries()) {
    const item = el("li", "stack stack--tight");
    const nodeCount = kind === "dag" ? (persisted ? list(row.nodes).length : count(row.nodeCount)) : undefined;
    const created = persisted && kind === "tasks" ? row.startedAt : row.createdAt;
    const updated = persisted && kind === "tasks" ? row.completedAt : row.updatedAt;
    const state = knownActivityState(str(row.status)) ?? tr("状态未知", "Unknown status");
    const label = !persisted ? str(kind === "dag" ? row.name : row.title) : "";
    const title = label || `${kind === "tasks" ? tr("任务", "Task") : tr("运行", "Run")} ${counts.format(i + 1)}`;
    const heading = `${title} · ${state}`;
    const key = runtimeKey(row.key);
    if (kind === "tasks" && !persisted) {
      item.append(taskDetail(row, [title, state], taskKeys?.has(key) ? {
        key, dag: taskJump?.(key), bindOutput: taskOutput?.(key),
      } : undefined));
      result.append(item);
      continue;
    }
    const recap = nodeCount === undefined ? "" : tr(`${counts.format(nodeCount)} 个节点`,
      `${counts.format(nodeCount)} ${nodeCount === 1 ? "node" : "nodes"}`);
    const roster = nodeCount !== undefined && !persisted ? dagRoster(nodeCount, object(row.counts)) : [];
    if (dag && kind === "dag" && !persisted && key) {
      const details = el("details", "dag-run");
      details.dataset.dagKey = key;
      const body = el("div", "dag-content");
      const loading = el("p", "small muted", tr("读取依赖图…", "Loading graph…"));
      loading.setAttribute("role", "status");
      const summary = el("summary");
      const heading = el("span", "execution-heading");
      heading.append(el("strong", "", title), executionState(str(row.status), state));
      summary.append(heading, ...(roster.length ? roster : [el("span", "dag-roster-counts", recap)]));
      details.append(summary, body);
      let request: AbortController | undefined;
      let loaded = false;
      details.addEventListener("toggle", () => {
        if (!details.open) {
          request?.abort();
          request = undefined;
          return;
        }
        if (request || loaded || !details.isConnected) return;
        const run = request = new AbortController();
        const live = () => request === run && details.isConnected && details.open;
        body.replaceChildren(loading);
        void dag.read(key, run.signal).then(data => {
          if (!live()) return;
          const view = data.status === "ok" ? dagView(data, dag.links, label, details) : undefined;
          body.replaceChildren(view?.root ?? dagLoadError(data));
          view?.fitCompact?.();
          loaded = data.status === "ok";
          dag.settled(key, view?.nodes ?? [], body);
        }, (error: unknown) => {
          if (error instanceof DOMException && error.name === "AbortError") return;
          if (live()) {
            body.replaceChildren(dagLoadError({ status: "unavailable", reason: "read_failed" }));
            dag.settled(key, [], body);
          }
        }).finally(() => { if (request === run) request = undefined; });
      });
      item.append(details);
      result.append(item);
      continue;
    } else {
      item.append(el("p", "metric-label small", heading));
      if (recap) item.append(el("p", "small muted", recap));
      if (roster.length) {
        const progress = el("p", "break numerical");
        progress.append(...roster);
        item.append(progress);
      }
    }
    if (num(created) !== undefined) {
      item.append(el("p", "small muted", persisted && kind === "tasks"
        ? tr(`开始：${timeText(created)}`, `Started: ${timeText(created)}`) : tr(`创建：${timeText(created)}`, `Created: ${timeText(created)}`)));
    }
    if (num(updated) !== undefined && updated !== created) {
      item.append(el("p", "small muted", persisted && kind === "tasks"
        ? tr(`结束：${timeText(updated)}`, `Ended: ${timeText(updated)}`) : tr(`更新：${timeText(updated)}`, `Updated: ${timeText(updated)}`)));
    }
    result.append(item);
  }
  return result;
}

function snapshotSection(kind: Pane, snapshot: Snapshot): HTMLElement {
  const section = el("section", "subpanel stack stack--tight");
  section.append(el("h4", "", tr("磁盘快照 · 只读", "Saved snapshot · Read-only")));
  if (snapshot === "waiting") {
    const status = el("p", "small muted", tr("正在查找已保存的快照…", "Looking for a saved snapshot…"));
    status.setAttribute("role", "status");
    section.append(status);
  } else if (snapshot.status === "ok") {
    const entries = list(kind === "tasks" ? snapshot.tasks : snapshot.runs).map(object);
    section.append(el("p", "small muted", tr(`保存时间：${timeText(snapshot.updatedAt)} · 非实时`, `Saved: ${timeText(snapshot.updatedAt)} · Not live`)));
    section.append(entries.length ? rows(kind, entries, { snapshot }) : el("p", "small muted",
      tr("快照没有此类记录，不代表当前没有。", "No matching records in the snapshot. There may still be live activity.")));
  } else {
    section.append(el("p", "small muted", tr("没有可读快照。", "No readable snapshot.")));
  }
  return section;
}

export function renderRuntimePane(kind: Pane, data?: Wire, { snapshot, dag, taskJump, taskOutput, history = false }: PaneOptions = {}): HTMLElement[] {
  const section = el("section", "subpanel stack stack--tight execution-section");
  if (!history) section.append(el("h3", "", kind === "tasks" ? tr("子代理", "Subagents") : tr("当前运行", "Current runs")));
  const status = el("p", "small muted");
  status.setAttribute("role", "status");
  section.append(status);
  if (!data) {
    status.textContent = tr("读取中…", "Loading…");
  } else if (data.status === "empty") {
    status.textContent = kind === "tasks" ? tr("无子代理任务", "No subagent tasks")
      : history ? tr("无历史运行", "No past runs") : tr("无当前运行", "No current runs");
  } else if (data.status === "ok") {
    const entries = liveRows(kind, data, history);
    const omitted = count(data.omittedCount);
    if (entries) {
      status.textContent = kind === "dag" && data.limitReached === true ? tr("最近 256 次运行", "Last 256 runs") : "";
      status.hidden = !status.textContent;
      section.append(rows(kind, entries, { dag, taskJump, taskOutput, taskKeys: kind === "tasks" ? runtimeTaskIndex(data) : undefined }));
      if (kind === "tasks" && omitted) section.append(el("p", "small muted", tr(`另有 ${counts.format(omitted)} 项未显示`,
        `${counts.format(omitted)} omitted`)));
    } else status.textContent = runtimeMessage({});
  } else {
    status.textContent = runtimeMessage(data);
  }
  return [section, ...(data && snapshot && canShowSnapshot(data) ? [snapshotSection(kind, snapshot)] : [])];
}

export function renderJournal(data?: Wire): HTMLElement {
  const section = el("section", "subpanel stack stack--tight");
  section.id = "runtime-journal";
  section.append(el("h3", "", tr("本会话记忆", "Session memory")));
  const status = el("p", "small muted");
  status.setAttribute("role", "status");
  section.append(status);
  if (!data) {
    status.textContent = tr("正在读取会话记忆…", "Loading session memory…");
  } else if (data.status === "ok") {
    const total = count(data.totalSteps);
    const reflected = count(data.reflectedSteps);
    if (total !== undefined && reflected !== undefined) {
      status.hidden = true;
      const values = el("dl", "capability-list small numerical");
      for (const [label, value] of [[tr("记录步数", "Recorded steps"), total], [tr("已反思步数", "Reflected steps"), reflected]] as const) {
        const row = el("div");
        row.append(el("dt", "", label), el("dd", "", counts.format(value)));
        values.append(row);
      }
      section.append(values);
    } else status.textContent = runtimeMessage({});
  } else {
    status.textContent = runtimeMessage(data);
  }
  return section;
}
