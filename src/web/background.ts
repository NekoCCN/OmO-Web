import type { Api } from "./api.ts";
import { executionTime } from "./dag-graph.ts";
import { executionState } from "./dag-readout.ts";
import { el, list, num, object, str } from "./dom.ts";
import type { Wire } from "./dom.ts";
import { tr, uiLocale } from "./locale.ts";
import { timeText } from "./native-activity.ts";

const numbers = new Intl.NumberFormat(uiLocale);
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
  if (!data) { status.textContent = tr("读取中…", "Loading…"); return; }
  if (data.status !== "ok" || total === undefined || !Number.isSafeInteger(total) || total < 0 ||
      !Array.isArray(data.monitors) || entries.length > 256 || entries.length > total) {
    status.textContent = tr("监控状态不可用", "Monitor status unavailable");
    return;
  }
  if (total === 0) { status.textContent = tr("无监控", "No monitors"); return; }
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

const endLabels = {
  exit: ["已退出", "Exited"], timeout: ["超时", "Timed out"], killed: ["已终止", "Stopped"],
} as const;
type EndReason = keyof typeof endLabels;

function renderEnded(statusNode: HTMLElement, rowsNode: HTMLUListElement,
  data: readonly Wire[] | undefined): void {
  rowsNode.replaceChildren();
  if (data === undefined) { statusNode.textContent = tr("结束记录未报告", "End log not reported"); return; }
  if (data.length === 0) { statusNode.textContent = tr("无结束记录", "No ended records"); return; }
  statusNode.textContent = tr("只读", "Read-only");
  for (const entry of data) {
    const started = executionTime(entry.startedAtMs);
    const ended = executionTime(entry.endedAtMs);
    const reason = str(entry.reason) as EndReason;
    if (!str(entry.description) || started === undefined || ended === undefined ||
        !Object.hasOwn(endLabels, reason)) continue;
    const row = el("li", "execution-roster-row stack stack--tight");
    const heading = el("div", "execution-heading");
    heading.append(el("strong", "", str(entry.description)),
      executionState(reason, tr(endLabels[reason][0], endLabels[reason][1])));
    const facts = [timeText(ended)];
    const exitCode = num(entry.exitCode);
    const fireCount = num(entry.fireCount);
    if (exitCode !== undefined) facts.push(tr(`退出码 ${numbers.format(exitCode)}`, `Exit code ${numbers.format(exitCode)}`));
    if (fireCount !== undefined && fireCount > 0) facts.push(tr(`触发 ${numbers.format(fireCount)} 次`, `Fired ${numbers.format(fireCount)} times`));
    row.append(heading, el("p", "execution-meta small muted numerical", facts.join(" · ")));
    rowsNode.append(row);
  }
}

const ageLabels = {
  running: ["运行中", "Running"], reaped: ["已自动回收", "Auto-reaped"],
  reap_failed: ["回收失败", "Reap failed"],
} as const;
type AgeKind = keyof typeof ageLabels;

function renderShell(target: ReturnType<typeof section>, roster: Wire | undefined,
  data: readonly Wire[] | undefined): void {
  const { count, status, rows } = target;
  rows.replaceChildren();
  count.textContent = "";
  status.hidden = false;
  if (roster === undefined) { status.textContent = tr("未报告", "Not reported"); return; }
  const total = num(roster.activeCount);
  const sessions = list(roster.sessions).map(object);
  if (total === undefined || !Number.isSafeInteger(total) || total < 0 ||
      !Array.isArray(roster.sessions) || sessions.length > 256 || sessions.length > total) {
    status.textContent = tr("Shell 状态不可用", "Shell status unavailable");
    return;
  }
  const activity = (data ?? []).filter(entry => entry.kind !== "running" ||
    sessions.some(row => row.id === entry.id && row.startedAtMs === entry.startedAtMs));
  if (total === 0 && activity.length === 0) {
    status.textContent = tr("无后台 Shell", "No background Shell"); return;
  }
  count.textContent = numbers.format(total);
  status.textContent = sessions.length < total || roster.truncated === true
    ? tr(`显示 ${numbers.format(sessions.length)} 项 · 只读`, `${numbers.format(sessions.length)} shown · Read-only`)
    : tr("只读", "Read-only");
  for (const entry of sessions) {
    const started = executionTime(entry.startedAtMs);
    if (!str(entry.id) || started === undefined) continue;
    const row = el("li", "execution-roster-row stack stack--tight");
    const heading = el("div", "execution-heading");
    heading.append(el("strong", "", str(entry.id)), executionState("running"));
    row.append(heading, el("p", "execution-meta small muted numerical", timeText(started)));
    const description = str(entry.description);
    if (description) row.append(el("p", "small muted", description));
    const reminder = activity.find(item => item.kind === "running" &&
      item.id === entry.id && item.startedAtMs === entry.startedAtMs);
    if (reminder) appendAge(row, reminder);
    rows.append(row);
  }
  for (const entry of activity) {
    if (entry.kind === "running") continue;
    const started = executionTime(entry.startedAtMs);
    const kind = str(entry.kind) as AgeKind;
    if (!str(entry.id) || !Object.hasOwn(ageLabels, kind) || started === undefined) continue;
    const row = el("li", "execution-roster-row stack stack--tight");
    const heading = el("div", "execution-heading");
    heading.append(el("strong", "", str(entry.id)), executionState(kind, tr(ageLabels[kind][0], ageLabels[kind][1])));
    row.append(heading, el("p", "execution-meta small muted numerical", timeText(started)));
    const description = str(entry.description);
    if (description) row.append(el("p", "small muted", description));
    appendAge(row, entry);
    rows.append(row);
  }

  function appendAge(row: HTMLElement, entry: Wire) {
    const age = num(entry.ageMinutes);
    if (age === undefined || !Number.isSafeInteger(age) || age < 0) return;
    const autoReap = num(entry.autoReapMinutes);
    const facts = [tr(`运行时长 ${numbers.format(age)} 分钟`, `Runtime: ${numbers.format(age)} min`)];
    if (entry.autoReapMinutes !== null && autoReap !== undefined) {
      facts.push(tr(`自动回收 ${numbers.format(autoReap)} 分钟`, `Auto-reap after ${numbers.format(autoReap)} minutes`));
    }
    row.append(el("p", "execution-meta small muted numerical", facts.join(" · ")));
    const reason = str(entry.reason);
    if (reason) row.append(el("p", "small muted", reason));
    // The `stop` payload is only a tool hint (Native has no stop RPC):
    // show the validated bash id as plain text, never as a control.
    if (entry.kind !== "reaped" && str(entry.stopBashId)) {
      row.append(el("p", "small muted numerical", `kill_bash ${str(entry.stopBashId)}`));
    }
  }
}

const ageKey = (row: Wire): string => str(row.id);
const endedKey = (row: Wire): string => `${str(row.id)}:${str(row.endedAtMs)}`;
function mergeByKey(server: readonly Wire[], local: readonly Wire[] | undefined,
  keyOf: (row: Wire) => string): Wire[] {
  const merged = new Map<string, Wire>();
  for (const row of server) if (keyOf(row)) merged.set(keyOf(row), row);
  for (const row of local ?? []) if (keyOf(row)) merged.set(keyOf(row), row);
  return [...merged.values()];
}
function appendByKey(local: readonly Wire[] | undefined, row: Wire,
  keyOf: (row: Wire) => string): Wire[] {
  const next = (local ?? []).filter(item => keyOf(item) !== keyOf(row));
  next.push(row);
  return next.slice(-64);
}

export function createBackground(host: HTMLElement, api: Api) {
  const shell = section(tr("Shell", "Shell"));
  const monitors = section(tr("监控", "Monitors"));
  const endedStatus = el("p", "small muted");
  endedStatus.setAttribute("role", "status");
  const endedList = el("ul", "execution-roster");
  monitors.root.append(el("h4", "", tr("已结束", "Ended")), endedStatus, endedList);
  host.append(shell.root, monitors.root);
  let path = "";
  let visible = false;
  let loaded = false;
  let read: AbortController | undefined;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let monitorData: Wire | undefined;
  let shellData: Wire | undefined;
  let endedLog: Wire[] | undefined;
  let shellLog: Wire[] | undefined;
  let monitorRevision = 0;
  let shellRevision = 0;

  function focus(control?: HTMLElement): void {
    if (visible) (control?.getClientRects().length ? control : host).focus({ preventScroll: true });
  }
  function sync(): void {
    renderShell(shell, shellData, shellLog);
    renderMonitors(monitors, monitorData);
    renderEnded(endedStatus, endedList, endedLog);
  }
  function reset(): void {
    read?.abort();
    read = undefined;
    clearTimeout(refreshTimer);
    visible = false;
    loaded = false;
    path = "";
    monitorData = undefined;
    shellData = undefined;
    endedLog = shellLog = undefined;
    sync();
  }
  function load(session: string, refresh = false): void {
    if (path && path !== session) reset();
    path = session;
    visible = true;
    if (read || (loaded && !refresh)) return;
    clearTimeout(refreshTimer);
    const request = read = new AbortController();
    const monitorAtRead = monitorRevision;
    const shellAtRead = shellRevision;
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(20_000)]);
    void api.request(`${path}/background`, undefined, signal).then(data => {
      if (read !== request) return;
      const monitorsView = object(data.monitors);
      const endedView = object(data.ended);
      const shellView = object(data.shell);
      if (monitorAtRead === monitorRevision) {
        monitorData = monitorsView.status === "ok" ? monitorsView : { status: "unavailable" };
      }
      if (shellAtRead === shellRevision) {
        shellData = shellView.status === "ok" ? shellView : undefined;
      }
      // The two logs can receive events independently of either roster.
      if (endedView.status === "ok") endedLog = mergeByKey(list(endedView.ended).map(object), endedLog, endedKey).slice(-64);
      if (shellView.status === "ok") shellLog = mergeByKey(list(shellView.age).map(object), shellLog, ageKey).slice(-64);
    }, () => {
      if (read !== request) return;
      monitorData ??= { status: "unavailable", reason: "read_failed" };
    }).finally(() => {
      if (read !== request) return;
      read = undefined;
      loaded = true;
      sync();
      // Private stdio may not deliver Native extension events. Refresh only
      // the visible panel in a visible tab, and never overlap a read.
      const poll = (): void => {
        if (!visible) return;
        if (document.hidden) { refreshTimer = setTimeout(poll, 4000); return; }
        load(path, true);
      };
      refreshTimer = setTimeout(poll, 4000);
    });
  }
  return {
    load,
    leave() {
      visible = false;
      read?.abort();
      read = undefined;
      clearTimeout(refreshTimer);
      loaded = false;
      shellData = undefined;
      shellLog = undefined;
    },
    reset,
    unavailable() {
      const focused = host.contains(document.activeElement);
      reset();
      visible = !host.hidden;
      monitorData = { status: "unavailable" };
      sync();
      shell.status.textContent = unavailable();
      if (focused && document.activeElement === document.body) focus();
    },
    monitor(data: Wire) {
      monitorRevision++;
      monitorData = { ...data, status: "ok" };
      if (visible) sync();
    },
    ended(data: Wire) {
      endedLog = appendByKey(endedLog, data, endedKey);
      if (visible) sync();
    },
    shell(data: Wire) {
      shellLog = appendByKey(shellLog, data, ageKey);
      if (visible) sync();
    },
    shellRoster(data: Wire) {
      shellRevision++;
      shellData = { ...data, status: "ok" };
      if (visible) sync();
    },
  };
}
