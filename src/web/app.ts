import { Api, RequestError, newClientMessageId, parseSession, parseSessions, sessionPath } from "./api.ts";
import type { Action, BranchSource, Image, Mode, Session } from "./api.ts";
import { byId, button, el, errorText, field, isImageType, list, notice, num, object, option, str } from "./dom.ts";
import type { Wire } from "./dom.ts";
import { Interactions, isRequest, requestId } from "./interactions.ts";
import type { Answer } from "./interactions.ts";
import { Transcript, liveReplyPhase, messageKey, roleOf } from "./transcript.ts";
import type { ToolTrace, TranscriptEntry } from "./transcript.ts";
import { readPage, readTranscriptStatus, TranscriptHistory } from "./transcript-history.ts";
import type { TranscriptStatus } from "./transcript-history.ts";
import { bindDetailsTabMarker, branchDialog, createDetailsLifecycle, createDetailsQueue, projectOverviewContext, refreshDetailsActivity,
  renderDetails, renderDetailsBranch, renderDetailsBranchMemory, renderTodoHistory } from "./details.ts";
import { mountContextControls } from "./context-controls.ts";
import { createDetailsTree, isStaleTree } from "./details-tree.ts";
import { renderCapabilities, renderLocalCompatibility } from "./capabilities.ts";
import { canShowSnapshot, renderJournal, renderRuntimePane, runtimeTaskIndex } from "./runtime-summary.ts";
import type { DagRuntimeOptions } from "./runtime-summary.ts";
import { createTaskOutput } from "./task-output.ts";
import { forgetComposerDraft, restoreComposerDraft, saveComposerDraft } from "./composer-drafts.ts";
import { floatingTaskReader } from "./task-reader.ts";
import { createTaskControls } from "./task-controls.ts";
import { focusExecution, revealDagNode } from "./dag-readout.ts";
import { dagNodeLabel } from "./dag-graph.ts";
import { createBackground } from "./background.ts";
import { cliHistory } from "./cli-history.ts";
import { cliLive } from "./cli-live.ts";
import { cliFollow } from "./cli-follow.ts";
import { workspaceBrowser, workspacePaths, workspaceRemovalError } from "./workspace-browser.ts";
import { COMPOSER_FILE_BYTES, COMPOSER_FILE_LIMIT } from "../composer-attachments.ts";
import { fileFormat, formatSize } from "./tool-attachment.ts";
import { opensReadOnlyView, parseBuiltinInput, terminalCommandReason } from "./builtin-commands.ts";
import { terminalOnlyCommands } from "../command-ownership.ts";
import type { BuiltinCommand } from "./builtin-commands.ts";
import { commandCatalog, commandToken, inlineCommandCompletion, installedExtension } from "./command-completion.ts";
import { getExtraExtensionCommand, type SessionModeId } from "./extra-extension-actions.ts";
import { bindCommandListKeys } from "./command-list-keys.ts";
import { createExtensionPanel } from "./extension-panel.ts";
import { mountSessionMode } from "./session-mode.ts";
import type { ExtensionRun } from "./extension-panel.ts";
import { mountAcpNative } from "./acp-native.ts";
import { projectCacheRates, projectContextUsage } from "../runtime-metrics.ts";
import { bindProjectRules, readGenerationSpeed, thinkingLabels } from "./session-sidebar.ts";
import { sessionRail } from "./session-rail.ts";
import { bindSessionOverview } from "./session-overview.ts";
import type { RailCloseState } from "./session-rail.ts";
import type { GenerationSpeed } from "../stream-speed.ts";
import { applyStaticLocale, saveUiLocale, tr, uiLocale } from "./locale.ts";
import { createWorkbenchState } from "./workbench-state.ts";
import { noticeLifecycle } from "./notice-lifecycle.ts";
import { motionTime, startMotionSpeed } from "./motion.ts";

applyStaticLocale();

const box = (id: string) => byId(id, HTMLElement);
const btn = (id: string) => byId(id, HTMLButtonElement);
const sel = (id: string) => byId(id, HTMLSelectElement);
const inp = (id: string) => byId(id, HTMLInputElement);
const form = (id: string) => byId(id, HTMLFormElement);
const dialog = (id: string) => byId(id, HTMLDialogElement);
const api = new Api(requireSignIn);
const stream = new Transcript(box("messages"), box("transcript"), box("no-messages"), true, "web", btn("transcript-latest"),
  (sessionId, selection) => appendToDraft(sessionId, tr(`选择：${selection}`, `Selection: ${selection}`), false), api);
const transcriptNotice = el("p", "notice small");
transcriptNotice.id = "transcript-status";
transcriptNotice.setAttribute("role", "status");
transcriptNotice.hidden = true;
// Keep it in view even when the transcript scrolls to the newest message.
form("composer").prepend(transcriptNotice);
const noticeReceipts = box("notice-receipts");
const commandNotice = box("extension-notice");
const restoreNoticeFocus = () => (prompt.disabled ? box("conversation") : prompt).focus({ preventScroll: true });
const renderTranscriptNotice = noticeLifecycle(transcriptNotice, noticeReceipts,
  { id: "snapshot-feedback", label: tr("快照提示", "Snapshot note"), restoreFocus: restoreNoticeFocus });
const renderCommandNotice = noticeLifecycle(commandNotice, noticeReceipts,
  { id: "command-feedback", label: tr("最近结果", "Last result"), restoreFocus: restoreNoticeFocus });
const interactions = new Interactions(box("interactions"));
const activityRow = box("activity-row");
const activityText = box("activity");
const prompt = byId("prompt", HTMLTextAreaElement);
const completion = inlineCommandCompletion(prompt, box("inline-commands"));
const mode = sel("prompt-mode");
const modelSelect = sel("model");
const thinkingSelect = sel("thinking");
const applyModel = el("button", "button button--quiet", tr("应用模型", "Apply model"));
applyModel.id = "apply-model";
applyModel.type = "button";
applyModel.hidden = true;
const modelStatus = el("p", "small muted sr-only");
modelStatus.id = "model-preview";
modelStatus.setAttribute("role", "status");
modelStatus.hidden = true;
modelSelect.setAttribute("aria-describedby", modelStatus.id);
thinkingSelect.setAttribute("aria-describedby", modelStatus.id);
modelSelect.parentElement?.after(applyModel);
const composeOptions = box("compose-options");
const composeToolbar = composeOptions.parentElement!;
const composeOptionsButton = btn("compose-options-button");
const composeSelectors = el("div", "row compose-selectors");
composeSelectors.append(...composeOptions.children);
const composeSettings = el("div", "stack stack--tight");
composeSettings.append(composeSelectors, modelStatus);
composeOptions.append(composeSettings);
const chooser = dialog("new-dialog");
const manager = dialog("manage-dialog");
const inspector = dialog("details-dialog");
const commandDialog = dialog("command-dialog");
const promptLibrary = dialog("prompt-library-dialog");
const extensionPanel = createExtensionPanel(commandDialog);
const sessionMode = mountSessionMode();
const branchModal = dialog("branch-dialog");
const settingLabels = thinkingLabels;
const thinkingSources: Readonly<Record<string, string>> = {
  explicit: tr("显式指定", "Selected"), session: tr("会话内记录", "Session"), global: tr("设备记忆", "Saved on this device"),
  "model-default": tr("模型默认", "Model default"), default: tr("默认设置", "Default"), fallback: tr("回退档位", "Fallback"),
  clamped: tr("按模型能力调整", "Adjusted for this model"),
};
type Attachment = { readonly name: string; readonly file: File } & (
  | { readonly kind: "image"; readonly source: Image; readonly url: string }
  | { readonly kind: "file"; uploadedId?: string }
);
type Draft = {
  text: string; mode: Mode; attachments: Attachment[]; reading: boolean; error: string;
  commandMode: boolean; commandText: string; commandError: string; commandStatus?: { readonly message: string; readonly temporary: true; readonly discard?: true };
  commandAdmission?: { readonly text: string; readonly id: string };
  admission?: { readonly attachments: readonly Attachment[]; readonly text: string; readonly mode: Mode; readonly turn: string; readonly id: string };
};
type RequestChange =
  | { readonly type: "upsert"; readonly request: Wire }
  | { readonly type: "timing"; readonly ids: readonly string[]; readonly timing: Wire }
  | { readonly type: "resolve"; readonly ids: readonly string[] };
type View = {
  extensionNotice?: { readonly message: string; readonly level: string; readonly temporary: boolean };
  transcriptFeedback?: { readonly status: TranscriptStatus; readonly message: string; readonly temporary: boolean };
  session: Session; status: "inactive" | "loading" | "ready" | "failed"; error: string; state: Wire;
  reads: AbortController;
  messages: TranscriptEntry[]; liveKey: string; tools: Map<string, ToolTrace>; requests: Map<string, Wire>;
  liveMessageKeys: Set<string>; transcript?: TranscriptStatus; history?: TranscriptHistory; historyEpoch: number;
  transcriptRefresh?: object; stateRefresh?: object; pendingStateUnknown?: boolean; refreshScheduled?: boolean;
  options: Wire; optionsError: string; handoff: Wire; queue: number | undefined; revision: number; serial: number;
  sync: number; optionSync: number; running: boolean; compacting: boolean;
  activitySettled?: boolean; replyPhase?: "thinking" | "writing";
  consideredDesktopDock?: boolean;
  pendingSnapshot?: Promise<void>;
  snapshotRequestChanges?: RequestChange[];
  detailData?: Wire;
  generationSpeed?: GenerationSpeed;
  modelSelection?: string;
  modelPreview?: { readonly key: string; result?: Wire };
};
type Release = { status: "pending" } | { status: "released"; command: string; copyStatus?: string }
  | { status: "failed" | "uncertain"; error: string };

let current: View | undefined;
const resetProjectRules = bindProjectRules(api,
  () => inspector.open && current?.status === "ready" ? current.session.id : undefined);
let engine: Wire = {};
let restarting = false;
let restartError = "";
let handoffSupport: Wire = {};
let connection: "connecting" | "online" | "offline" = "connecting";
let transport: "waiting" | "open" | "lost" = "waiting";
let recovering: false | "engine" | "transport" = false;
let bootstrapped = false;
let nativeExtraManagement = false;
let nativeContextComposition = false;
let unprotected = false;
let bootError = "";
let listError = "";
let sessions = new Map<string, Session>();
let workspaces: readonly string[] = [];
let workspaceRevision = 0;
let windowsWorkspaceLabels = false;
let directoryFilter = "";
let nextCreationDirectory = "";
const hasDirectory = (cwd: string) => workspaces.includes(cwd);
const languageReturnKey = "omo-web-language-return-session";
const selectedSessionKey = "omo-web-selected-session";
let archived = false;
let source: EventSource | undefined;
let selectionRestored = false;
let archivedRestored = false;
let viewBeforeStreamOpen: View | undefined;
let bootstrapRetryTimer = 0;
let streamWatchdog = 0;
let streamActivity = 0;
const RECOVERY_RETRY_MS = 400;
const MAX_RECOVERY_RETRY_MS = 8_000;
const RECOVERY_READ_TIMEOUT_MS = 20_000;
const STREAM_SILENCE_MS = 15_000; // Three server heartbeats.
let bootstrapRetryDelay = RECOVERY_RETRY_MS;
let recoveryBlocked = false;
let bootRequest: AbortController | undefined;
let bootSeq = 0;
let wakeReconnectSnapshot: (() => void) | undefined;
let listSeq = 0;
let mutation = 0;
let refreshTimer = 0;
let createPending = false;
let navOpen = false;
const railPreference = "omo-web-navigation-collapsed";
const inspectorPreference = "omo-web-desktop-inspector";
let railCollapsed = false;
let desktopInspectorOpen = true;
const writes = new Set<string>();
let configuringFresh: string | undefined;
const sending = new Set<string>();
const drafts = new Map<string, Draft>();
const releases = new Map<string, Release>();
const railClosures = new Map<string, RailCloseState>();
const railFailures = new Map<string, string>();
const folderRemovals = new Map<string, { pending?: boolean; error?: string }>();
const railClosePending = (id: string) => railClosures.get(id)?.status === "pending";
const sessionTransitionPending = (id: string) => railClosePending(id) || releases.get(id)?.status === "pending";
const mobile = matchMedia("(max-width: 760px)");
const compactInspector = matchMedia("(max-width: 1000px)");
const system = matchMedia("(prefers-color-scheme: dark)");
const countFormat = new Intl.NumberFormat(uiLocale);
const rateFormat = new Intl.NumberFormat(uiLocale, { maximumFractionDigits: 2 });
const focusCliLauncher = (id: string) => btn(mobile.matches ? "open-navigation" : railCollapsed ? "rail-toggle" : id).focus();
const rail = sessionRail(box("session-list"), {
  open: openSession, pause: id => void closeRailSession(id, false),
  close: id => void closeRailSession(id, true), retry: retryRailSession, changed: renderSessions, fallback: inp("search"),
  removeDirectory: cwd => void removeRailDirectory(cwd),
  membership: (type, id) => {
    if (!workbenchState.supported()) {
      try {
        const ids = [...rail.entries()].map(([key]) => key).filter(key => type !== "remove" || key !== id);
        localStorage.setItem("omo-web-open-sessions", JSON.stringify(type === "open" && !ids.includes(id) ? [...ids, id] : ids));
        sessionStorage.removeItem("omo-web-open-sessions");
      } catch (error) { if (!(error instanceof DOMException)) throw error; }
    }
    void workbenchState.mutate({ type, id }).catch(() => undefined);
  },
});
const workbenchState = createWorkbenchState(api, [...rail.entries()].map(([id]) => id), state => {
  if (!archivedRestored) {
    archived = state.navigation.archived;
    archivedRestored = true;
  }
  rail.replace(state.sessions);
  for (const key of ["theme", "palette", "effects"] as const) {
    const value = state.preferences[key];
    if (value === undefined) continue;
    const select = sel(key);
    if (select.value !== value) {
      select.value = value;
      select.dispatchEvent(new Event("workbench-apply"));
    }
    try { localStorage.setItem(`omo-web-${key}`, value); }
    catch (error) { if (!(error instanceof DOMException)) throw error; }
  }
  const language = state.preferences.language;
  if ((language === "en" || language === "zh-CN") && language !== uiLocale) {
    if ([...drafts.values()].some(draft => draft.text || draft.commandText || draft.attachments.length || draft.reading) ||
      createPending || sending.size || writes.size || current?.requests.size || follow.active ||
      [...railClosures.values()].some(close => close.status === "pending")) {
      notice(box("language-feedback"), tr("语言设置已更改；请先处理草稿和当前操作。", "Language changed; finish drafts and current actions first."));
    } else if (saveUiLocale(language)) {
      location.reload();
    }
  }
  if (bootstrapped && transport === "open" && !recovering && !bootError) restoreSelectedSession();
}, error => {
  if (error instanceof RequestError && error.code === "token_refused") void bootstrap(true);
  console.error("Workbench state synchronization failed", error);
});
const webBranchViews = new WeakMap<BranchSource, View>();
const showBranch = branchDialog(api, (session, text, source) => {
  if (source.kind === "web" && webBranchViews.get(source) !== current) {
    if (hasDirectory(session.cwd)) remember(session);
    return;
  }
  enterBranch(session, text, source);
});
const openBranch = (source: BranchSource) => {
  if (branchModal.open) return;
  if (source.kind === "web" && current) webBranchViews.set(source, current);
  branchModal.dataset.sourceKind = source.kind;
  showBranch(source);
};
const follow = cliFollow(api, hasDirectory, () => {
  if (follow.active) current?.history?.invalidate();
  renderSessions();
  renderView();
  if (current?.history) renderMessages(current);
});
const live = cliLive(api, () => focusCliLauncher("cli-live-button"), openBranch, hasDirectory);
const browser = workspaceBrowser(api, () => ({ roots: workspaces, selected: nextCreationDirectory || current?.session.cwd || directoryFilter }), selectBrowsedWorkspace, () => {
  if (mobile.matches && !navOpen) btn("open-navigation").focus();
  else if (btn("workspace-browser-button").hidden) inp("search").focus();
  else btn("workspace-browser-button").focus();
}, applyWorkspaceRemoval);
function applyWorkspaceRemoval(path: string): void {
  workspaceRevision++;
  workspaces = workspaces.filter(root => root !== path);
  folderRemovals.delete(path);
  if (nextCreationDirectory === path) nextCreationDirectory = "";
  if (directoryFilter === path) directoryFilter = "";
  restrictRailDirectories();
  if (current?.session.cwd === path) clearCurrentView();
  follow.recheckWorkspace();
  renderWorkspace();
  live.scopeChanged();
  history.scopeChanged();
  void fetchSessions();
  updateConnection();
}
async function removeRailDirectory(path: string): Promise<void> {
  if (!hasDirectory(path) || folderRemovals.get(path)?.pending) return;
  folderRemovals.set(path, { pending: true });
  renderSessions();
  try {
    const data = await api.request("/api/workspaces/remove", { path }, AbortSignal.timeout(10_000));
    if (data.path !== path || !Array.isArray(data.workspaces) || data.workspaces.includes(path)) {
      throw new RequestError(tr("未收到移除回执。", "No removal receipt."), 502, "invalid_workspace_receipt");
    }
    applyWorkspaceRemoval(path);
    box("rail-close-announcement").textContent = tr("已移除文件夹。", "Folder removed.");
  } catch (error) {
    if (hasDirectory(path)) folderRemovals.set(path, { error: workspaceRemovalError(error) });
    renderSessions();
  }
}
let leavingHistory = false;
let historyOpener = "cli-history-button";
function enterPickedSession(session: Session, focusComposer: boolean): void {
  leavingHistory = true;
  dialog("cli-history-dialog").close();
  openSession(session.id, focusComposer);
}
const history = cliHistory(api, {
  scope: () => ({ paths: workspaces, browse: !btn("workspace-browser-button").hidden }),
  directoryLabel: workspaceLabel,
  isOpened: id => rail.has(id),
  onDirectory: cwd => { nextCreationDirectory = cwd; },
  browse: onDismiss => browser.open(onDismiss),
  onClose: () => {
    if (!leavingHistory && !document.querySelector("dialog:modal")) {
      if (historyOpener === "prompt" && prompt.getClientRects().length) prompt.focus();
      else focusCliLauncher(historyOpener === "workspace-browser-button" && !btn(historyOpener).hidden ? historyOpener : "cli-history-button");
    }
    historyOpener = "cli-history-button";
    leavingHistory = false;
  },
  linkedSession: ({ webSessionId, cwd }) => {
    const session = webSessionId ? sessions.get(webSessionId) : undefined;
    return session?.cwd === cwd && hasDirectory(cwd) ? session : undefined;
  },
  openLinked: session => enterPickedSession(session, false),
  openBranch,
  resumeUnavailable: historyResumeUnavailable,
  onResumed: (session, show) => {
    if (!hasDirectory(session.cwd)) return;
    if (releases.get(session.id)?.status === "pending" && current?.session.id === session.id) markInactive(current);
    releases.delete(session.id);
    remember(session);
    if (show) enterPickedSession(session, true);
  },
});

function handoffReason(reason: unknown): string {
  switch (reason) {
    case "engine_offline": return tr("本机引擎未连接。", "Local engine offline.");
    case "shared_transport": return tr("切换到 CLI 需要私有本机连接。", "Switching to the CLI requires a private local connection.");
    case "missing_capability": return tr("此 OmO 版本不支持换端。", "This version of OmO does not support handoff.");
    case "profile_mismatch": return tr("本机引擎与 CLI 会话使用不同配置。", "The local engine and CLI session use different profiles.");
    case "session_busy": return tr("等本轮结束后再换端。", "Wait for this turn to finish before switching.");
    case "dialog_pending": return tr("先处理会话中的待答事项。", "Answer the pending request before switching.");
    default: return tr("这个会话暂时无法换端。", "This session cannot be switched right now.");
  }
}

function historyResumeUnavailable(): string {
  if (connection !== "online") return tr("连接断开，只能浏览记录。", "Offline. You can still browse the history.");
  return handoffSupport.supported === true ? "" : handoffReason(handoffSupport.reason);
}

function handoffUnavailable(view: View): string {
  if (railClosePending(view.session.id)) return tr("正在关闭会话…", "Closing session…");
  if (!view.session.active || view.status !== "ready") return tr("先恢复此会话。", "Resume this session first.");
  if (connection !== "online") return tr("连接断开，无法换端。", "Reconnect before switching.");
  if (handoffSupport.supported !== true) return handoffReason(handoffSupport.reason);
  if (view.running || view.compacting) return handoffReason("session_busy");
  if (view.requests.size) return handoffReason("dialog_pending");
  if (view.queue) return tr("等队列里的消息发送后再换端。", "Wait for queued messages to finish before switching.");
  if (view.handoff.eligible !== true) return handoffReason(view.handoff.reason);
  if (writes.has(view.session.id) || sending.has(view.session.id)) return tr("正在提交，请稍候。", "Submitting…");
  return "";
}

function markInactive(view: View): void {
  resetTranscriptBinding(view);
  view.optionSync++;
  view.snapshotRequestChanges = undefined;
  view.status = "inactive";
  view.running = false;
  view.compacting = false;
  view.generationSpeed = undefined;
}

function resetTranscriptBinding(view: View): void {
  invalidateHistory(view);
  view.sync++;
  view.revision++;
  view.transcriptRefresh = view.stateRefresh = undefined;
  view.pendingStateUnknown = view.refreshScheduled = undefined;
  view.messages = [];
  view.liveKey = "";
  view.replyPhase = undefined;
  view.liveMessageKeys.clear();
  view.tools.clear();
  view.transcript = "unavailable";
  if (view === current) stream.reset();
}

function invalidateHistory(view: View): void {
  view.historyEpoch++;
  view.history?.invalidate();
  view.history = undefined;
}

function invalidateHistoryOnConnectionChange(view: View): void {
  const hadHistory = Boolean(view.history);
  invalidateHistory(view);
  if (view === current) invalidateNativeBinding();
  if (hadHistory) {
    view.messages = [];
    view.liveMessageKeys.clear();
    view.transcript = "unavailable";
    stream.reset();
  }
}

function enterBranch(session: Session, editorText: string, source: BranchSource): void {
  if (!workspaces.includes(session.cwd)) return;
  if (source.kind === "live") live.closeAfterBranch();
  if (source.kind === "history") {
    leavingHistory = true;
    dialog("cli-history-dialog").close();
  }
  draftFor(session.id).text = editorText;
  remember(session);
  openSession(session.id, true);
}

function draftFor(id: string): Draft {
  let draft = drafts.get(id);
  if (!draft) {
    draft = { text: restoreComposerDraft(id), mode: "prompt", attachments: [], reading: false, error: "", commandMode: false, commandText: "", commandError: "" };
    drafts.set(id, draft);
  }
  return draft;
}

function composerCommand(text: string): boolean {
  return parseBuiltinInput(text).kind !== "plain" || commandToken.test(text.split(/\s/, 1)[0] ?? "");
}

function rememberAppearance(select: HTMLSelectElement, preference: "theme" | "palette" | "effects", apply: () => void): void {
  const key = `omo-web-${preference}`;
  try {
    const saved = localStorage.getItem(key);
    if (saved !== null && [...select.options].some(option => option.value === saved)) select.value = saved;
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
  }
  select.addEventListener("change", () => {
    apply();
    try { localStorage.setItem(key, select.value); }
    catch (error) { if (!(error instanceof DOMException)) throw error; }
    void workbenchState.mutate({ type: "preference", key: preference, value: select.value }).catch(() => undefined);
  });
  select.addEventListener("workbench-apply", apply);
  apply();
}

function startTheme(): void {
  const theme = sel("theme");
  const palette = sel("palette");
  const root = document.documentElement;
  let fadeTimeout: number | undefined;
  const apply = () => { root.dataset.theme = theme.value === "system" ? (system.matches ? "dark" : "light") : theme.value; };
  rememberAppearance(theme, "theme", apply);
  rememberAppearance(palette, "palette", () => { root.dataset.palette = palette.value; });
  const effects = sel("effects");
  rememberAppearance(effects, "effects", () => { root.dataset.effects = effects.value; });
  startMotionSpeed(sel("motion-speed"));
  system.addEventListener("change", apply);
  for (const select of [theme, palette]) {
    select.addEventListener("change", () => {
      window.clearTimeout(fadeTimeout);
      root.removeAttribute("data-appearance-fade");
      if (!matchMedia("(prefers-reduced-motion: no-preference)").matches ||
          matchMedia("(forced-colors: active)").matches) return;
      void root.offsetWidth;
      root.setAttribute("data-appearance-fade", "");
      fadeTimeout = window.setTimeout(() => root.removeAttribute("data-appearance-fade"), motionTime(260) + 45);
    });
  }
}

function startPreferences(): void {
  const trigger = btn("preferences-button");
  const panel = box("workspace-preferences");
  const composer = box("composer-shell");
  const slot = box("compact-preferences-slot");
  const title = box("session-title");
  const actions = panel.parentElement!;
  const head = actions.parentElement!;
  const name = new Range();
  const place = () => {
    const open = panel.matches(":popover-open");
    if (open && !composer.hidden) return;
    const inFooter = trigger.parentElement === slot;
    const hasActions = [...actions.children].some(node => node instanceof HTMLButtonElement && node.offsetWidth > 0);
    const gap = hasActions ? parseFloat(getComputedStyle(actions).columnGap) : 0;
    // Compute the header budget with the trigger present, regardless of where it is now.
    const available = title.getBoundingClientRect().width - (inFooter ? trigger.offsetWidth + gap : 0);
    name.selectNodeContents(title);
    const compact = !composer.hidden && name.getBoundingClientRect().width > available;
    if (compact === inFooter) return;
    const refocus = document.activeElement === trigger || panel.contains(document.activeElement);
    if (open) panel.hidePopover();
    if (compact) slot.append(trigger);
    else panel.before(trigger);
    if (refocus) trigger.focus({ preventScroll: true });
  };
  trigger.addEventListener("click", () => trigger.focus({ preventScroll: true }));
  panel.addEventListener("toggle", place);
  const sizes = new ResizeObserver(place);
  sizes.observe(head);
  for (const control of actions.querySelectorAll("button")) if (control !== trigger) sizes.observe(control);
  const changes = new MutationObserver(place);
  changes.observe(composer, { attributes: true, attributeFilter: ["hidden"] });
  changes.observe(title, { childList: true });
  void document.fonts.ready.then(place);
  place();
}

function startLanguage(): void {
  const select = sel("language-select");
  const feedback = box("language-feedback");
  select.value = uiLocale;
  select.addEventListener("change", async () => {
    const next = select.value;
    if ((next !== "en" && next !== "zh-CN") || next === uiLocale) return;
    const refuse = (message: string) => {
      select.value = uiLocale;
      notice(feedback, message);
    };
    if ([...drafts.values()].some(draft => draft.text || draft.commandText || draft.attachments.length || draft.reading)) {
      refuse(tr("发送或清空草稿后切换语言。", "Send or clear your drafts before changing the language."));
      return;
    }
    if (createPending || sending.size || writes.size || current?.requests.size ||
      [...railClosures.values()].some(close => close.status === "pending")) {
      refuse(tr("先完成当前操作，再切换语言。", "Finish the current action before changing the language."));
      return;
    }
    if (follow.active) {
      refuse(tr("退出 CLI 跟随后切换语言。", "Stop following the CLI before changing the language."));
      return;
    }
    const id = current?.session.id;
    try {
      if (id) sessionStorage.setItem(languageReturnKey, id);
      else sessionStorage.removeItem(languageReturnKey);
    } catch {
      if (id) {
        refuse(tr("浏览器无法保留当前会话。关闭此会话页面后再切换语言。", "The browser could not preserve this session. Change the language from the start screen."));
        return;
      }
    }
    try {
      await workbenchState.mutate({ type: "preference", key: "language", value: next });
    } catch {
      refuse(tr("无法保存语言设置。", "Could not save the language setting."));
      return;
    }
    if (!saveUiLocale(next)) {
      try { sessionStorage.removeItem(languageReturnKey); } catch { /* No bookmark was stored. */ }
      refuse(tr("浏览器无法保存语言设置。", "Could not save the language setting."));
      return;
    }
    location.reload();
  });
}

function rememberSelectedSession(id?: string): void {
  try {
    if (id) sessionStorage.setItem(selectedSessionKey, id);
    else sessionStorage.removeItem(selectedSessionKey);
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
  }
}

function rememberArchivedView(): void {
  void workbenchState.mutate({ type: "navigation", archived }).catch(() => undefined);
}

function restoreSelectedSession(): void {
  if (!workbenchState.ready()) return;
  if (selectionRestored) return;
  selectionRestored = true;
  if (current) return;
  let id: string | null;
  try {
    id = sessionStorage.getItem(languageReturnKey) ?? sessionStorage.getItem(selectedSessionKey);
    sessionStorage.removeItem(languageReturnKey);
  } catch { return; }
  const session = id ? sessions.get(id) : undefined;
  if (!session || !hasDirectory(session.cwd) || !rail.has(session.id)) {
    if (id) rememberSelectedSession();
    return;
  }
  archived = session.archived;
  showSession(session, false, false);
}

function readLayoutPreference(key: string): string | null {
  try { return localStorage.getItem(key); }
  catch (error) {
    if (!(error instanceof DOMException)) throw error;
    return null;
  }
}

function saveLayoutPreference(key: string, value: string): void {
  try { localStorage.setItem(key, value); }
  catch (error) {
    if (!(error instanceof DOMException)) throw error;
  }
}

function renderRail(): void {
  box("workspace-shell").toggleAttribute("data-rail-collapsed", railCollapsed);
  const toggle = btn("rail-toggle");
  toggle.setAttribute("aria-expanded", String(!railCollapsed));
  const label = railCollapsed ? tr("展开会话导航", "Expand sessions") : tr("收起会话导航", "Collapse sessions");
  toggle.setAttribute("aria-label", label);
  toggle.title = label;
}

function toggleNav(open: boolean, restoreFocus = false): void {
  const wasOpen = navOpen;
  navOpen = open && mobile.matches;
  box("navigation").classList.toggle("is-open", navOpen);
  box("nav-scrim").hidden = !navOpen;
  box("conversation").inert = navOpen;
  box("skip-link").inert = navOpen;
  btn("open-navigation").setAttribute("aria-expanded", String(navOpen));
  if (navOpen && !wasOpen) btn("close-navigation").focus();
  else if (!navOpen && wasOpen && restoreFocus && mobile.matches) btn("open-navigation").focus({ preventScroll: true });
}

function updateConnection(): void {
  live.setTransport(transport);
  const wasOnline = connection === "online";
  connection = recoveryBlocked || !navigator.onLine || engine.online === false || transport === "lost" ? "offline"
    : bootstrapped && transport === "open" && !recovering && !bootError && engine.online === true ? "online" : "connecting";
  box("connection").dataset.state = connection;
  box("connection-label").textContent = { online: tr("本机已连接", "Connected"), offline: tr("连接不可用", "Offline"),
    connecting: tr("正在连接", "Connecting") }[connection];
  const version = str(engine.version);
  notice(box("engine-version"), version && tr(`引擎 ${version}`, `Engine ${version}`));
  const restart = btn("engine-restart");
  restart.hidden = !bootstrapped;
  restart.disabled = connection !== "online" || restarting;
  restart.textContent = restarting ? tr("正在重启 OmO…", "Restarting OmO…") : tr("重启 OmO", "Restart OmO");
  restart.toggleAttribute("data-restarting", restarting);
  const message = bootError || restartError || (!navigator.onLine ? tr("浏览器已离线。", "Browser offline.")
    : engine.online === false ? str(engine.error) || tr("Senpi 未连接。", "Senpi offline.")
    : transport === "lost" ? tr("实时连接已断开，正在重连。", "Connection lost. Reconnecting.") : listError);
  box("banner").toggleAttribute("data-unprotected", unprotected);
  box("access-warning").hidden = !unprotected;
  btn("retry").hidden = !message;
  notice(box("banner-text"), message);
  const available = connection === "online" && Boolean(workspaces.length);
  btn("new-sidebar").disabled = !available;
  btn("new-welcome").disabled = !available;
  box("welcome-copy").textContent = bootstrapped && !workspaces.length
    ? btn("workspace-browser-button").hidden
      ? tr("暂无目录，请检查启动设置。", "No directories. Check startup settings.")
      : tr("从侧栏选择目录。", "Choose a directory from the sidebar.")
    : tr("打开会话或选择目录。", "Open a session or choose a directory.");
  btn("create").disabled = !available || createPending;
  history.update();
  renderSessions();
  renderView();
  if (current?.history) renderMessages(current);
  if (!wasOnline && connection === "online" && current && (current.stateRefresh || current.transcriptRefresh)) scheduleSnapshot(current);
}

function applySessions(items: readonly Session[]): void {
  sessions = new Map(items.map(session => [session.id, session]));
  rail.update(items.filter(session => hasDirectory(session.cwd)));
  if (current) {
    const session = sessions.get(current.session.id);
    if (!session || !hasDirectory(session.cwd)) clearCurrentView();
    else {
      if (session.cwd !== current.session.cwd) resetTranscriptBinding(current);
      current.session = session;
      if (!session.active && current.status === "ready" && !sessionTransitionPending(session.id)) {
        markInactive(current);
        if (manager.open) manager.close();
      }
    }
  }
  renderSessions();
  renderView();
}

function remember(session: Session): void {
  mutation++;
  sessions.set(session.id, session);
  if (hasDirectory(session.cwd)) rail.update([session]);
  if (current?.session.id === session.id) current.session = session;
  renderSessions();
}

async function fetchSessions(): Promise<void> {
  const ticket = ++listSeq;
  const version = mutation;
  try {
    const data = await api.request("/api/sessions", undefined, AbortSignal.timeout(10_000));
    if (ticket !== listSeq || version !== mutation) return;
    listError = "";
    applySessions(parseSessions(data));
  } catch (error) {
    if (ticket === listSeq) listError = tr(`无法读取会话列表：${errorText(error)}`, `Couldn't load sessions: ${errorText(error)}`);
  }
  updateConnection();
}

function workspaceLabel(cwd: string): string {
  const labelPath = (path: string) => windowsWorkspaceLabels ? path.replaceAll("\\", "/") : path;
  const parts = labelPath(cwd).split("/").filter(Boolean);
  if (windowsWorkspaceLabels && parts.length === 1) return cwd;
  for (let depth = 1; depth <= parts.length; depth++) {
    const suffix = parts.slice(-depth).join("/");
    if (!workspaces.some(root => root !== cwd && labelPath(root).endsWith(`/${suffix}`))) {
      return windowsWorkspaceLabels ? suffix.replaceAll("/", "\\") : suffix;
    }
  }
  return cwd;
}

function renderWorkspace(): void {
  const picker = sel("workspace-select");
  const all = tr("所有目录", "All directories");
  syncSelect(picker, workspaces.map(root => [root, workspaceLabel(root)]), directoryFilter, all);
  picker.title = directoryFilter || all;
  box("workspace-field").hidden = workspaces.length < 2;
}

function leaveCurrentView(): void {
  taskReader.close();
  if (current) {
    current.reads.abort();
    invalidateHistory(current);
  }
  current = undefined;
  sessionMode.sync();
  wakeReconnectSnapshot?.();
  clearTimeout(refreshTimer);
  if (manager.open) manager.close();
  closeDetails(false);
  setComposeOptions(false);
  commandRequest?.abort();
  extensionPanel.reset();
  if (promptLibrary.open) promptLibrary.close();
  if (commandDialog.open) commandDialog.close();
  if (branchModal.open && branchModal.dataset.sourceKind === "web") branchModal.close();
  const path = dialog("session-path-dialog");
  if (path.open) path.close();
}

function clearCurrentView(): void {
  leaveCurrentView();
  rememberSelectedSession();
  stream.reset();
  interactions.reset();
  prompt.value = "";
  renderAttachments();
}

function restrictRailDirectories(): void {
  if (current && !hasDirectory(current.session.cwd)) clearCurrentView();
}

function filterDirectory(cwd: string): void {
  if (cwd && !hasDirectory(cwd)) return;
  directoryFilter = cwd;
  renderWorkspace();
  renderSessions();
}

function selectBrowsedWorkspace(cwd: string, roots: readonly string[], fromSidebar: boolean): void {
  workspaceRevision++;
  workspaces = roots;
  nextCreationDirectory = hasDirectory(cwd) ? cwd : "";
  if (directoryFilter && !hasDirectory(directoryFilter)) directoryFilter = "";
  restrictRailDirectories();
  follow.recheckWorkspace();
  renderWorkspace();
  live.scopeChanged();
  history.scopeChanged();
  if (fromSidebar) historyOpener = "workspace-browser-button";
  openCliHistory(cwd);
  void fetchSessions();
  updateConnection();
}

function cancelBootstrap(): void {
  clearTimeout(bootstrapRetryTimer);
  bootstrapRetryTimer = 0;
  bootSeq++;
  bootRequest?.abort();
  wakeReconnectSnapshot?.();
}

let checkingSignIn = false;
let signInPending = false;

function resumeSignIn(): void {
  const frame = byId("auth-recovery-frame", HTMLIFrameElement);
  api.authGeneration++;
  signInPending = false;
  frame.onload = null;
  byId("auth-recovery", HTMLDialogElement).close();
  frame.removeAttribute("src");
  recoveryBlocked = false;
  void bootstrap(true);
}

async function checkSignIn(): Promise<void> {
  if (!signInPending || checkingSignIn || document.hidden || !navigator.onLine) return;
  checkingSignIn = true;
  const generation = api.authGeneration;
  try {
    // Another window may have replaced the shared cookie while this request was in flight.
    // Use a separate client so a rejected probe cannot trigger another probe.
    await new Api().request("/api/sessions", undefined, AbortSignal.timeout(RECOVERY_READ_TIMEOUT_MS));
    if (generation === api.authGeneration) resumeSignIn();
  } catch (error) {
    if (generation !== api.authGeneration || byId("auth-recovery", HTMLDialogElement).open) return;
    if (error instanceof RequestError && error.status === 401 && error.code === "authentication_required") {
      showSignIn();
    } else {
      signInPending = false;
      recoveryBlocked = false;
      recoveryReadFailed(error);
      scheduleBootstrap(true);
      updateConnection();
    }
  } finally {
    checkingSignIn = false;
  }
}

function requireSignIn(): void {
  if (signInPending) return;
  signInPending = true;
  markTransportLost();
  recoveryBlocked = true;
  cancelBootstrap();
  closeEvents();
  void checkSignIn();
}

function showSignIn(): void {
  const dialog = byId("auth-recovery", HTMLDialogElement);
  const frame = byId("auth-recovery-frame", HTMLIFrameElement);
  bootError = tr("登录已失效。", "Your sign-in expired.");
  updateConnection();
  frame.onload = () => {
    const page = frame.contentDocument;
    if (page?.location.pathname !== "/auth/complete") {
      page?.querySelector<HTMLInputElement>("#password")?.focus();
      return;
    }
    resumeSignIn();
  };
  frame.src = tr("/auth/reauth?lang=zh", "/auth/reauth?lang=en");
  dialog.showModal();
}

byId("auth-recovery", HTMLDialogElement).addEventListener("cancel", event => event.preventDefault());

function retryableRead(error: unknown): boolean {
  if (error instanceof RequestError) return error.status === 408 || error.status === 429 ||
    (error.status >= 500 && error.status < 600);
  return error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError");
}

function recoveryReadFailed(error: unknown): void {
  const auth = error instanceof RequestError && (error.status === 401 || error.status === 403);
  bootError = auth ? tr("需要认证。恢复访问后请重试。", "Authentication required. Restore access and retry.")
    : tr(`无法连接本机 Web 服务：${errorText(error)}`, `Couldn't connect to OmO Web: ${errorText(error)}`);
  if (retryableRead(error)) return;
  recoveryBlocked = true;
  transport = "lost";
  closeEvents();
}

function scheduleBootstrap(reconcile: boolean): void {
  if (bootstrapRetryTimer || recoveryBlocked || !navigator.onLine) return;
  bootstrapRetryTimer = window.setTimeout(() => {
    bootstrapRetryTimer = 0;
    if (source?.readyState === EventSource.CLOSED) closeEvents();
    void bootstrap(reconcile);
  }, bootstrapRetryDelay);
  bootstrapRetryDelay = Math.min(bootstrapRetryDelay * 2, MAX_RECOVERY_RETRY_MS);
}

async function bootstrap(reconcile = false): Promise<void> {
  if (recoveryBlocked || !navigator.onLine) { updateConnection(); return; }
  cancelBootstrap();
  const ticket = bootSeq;
  const request = bootRequest = new AbortController();
  const version = mutation;
  const rootRevision = workspaceRevision;
  try {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(RECOVERY_READ_TIMEOUT_MS)]);
    const data = await api.request("/api/bootstrap", undefined, signal);
    if (ticket !== bootSeq) return;
    if (transport === "open" || !reconcile) bootstrapRetryDelay = RECOVERY_RETRY_MS;
    const token = str(data.token);
    const tokenChanged = token !== api.token;
    if (tokenChanged && current) invalidateHistoryOnConnectionChange(current);
    api.token = token;
    workbenchState.configure(data.workbenchState === true);
    void workbenchState.refresh();
    engine = object(data.engine);
    nativeExtraManagement = data.extraManagement === true;
    nativeContextComposition = data.nativeContextComposition === true;
    unprotected = data.unprotected === true;
    handoffSupport = object(data.handoff);
    const fileBrowser = object(data.fileBrowser);
    windowsWorkspaceLabels = fileBrowser.platform === "win32";
    if (rootRevision === workspaceRevision || tokenChanged) workspaces = workspacePaths(data.workspaces);
    if (directoryFilter && !hasDirectory(directoryFilter)) directoryFilter = "";
    if (nextCreationDirectory && !hasDirectory(nextCreationDirectory)) nextCreationDirectory = "";
    browser.update(fileBrowser, tokenChanged);
    history.scopeChanged(tokenChanged);
    restrictRailDirectories();
    follow.recheckWorkspace();
    renderWorkspace();
    live.scopeChanged();
    bootstrapped = true;
    bootError = "";
    listError = "";
    if (version === mutation) applySessions(parseSessions(data));
    if (!source) connectEvents();
    const release = current && releases.get(current.session.id);
    if (reconcile && recovering === "transport") {
      if (connection === "offline" && transport === "open" && engine.online === true) updateConnection();
      await reconcileReconnectSnapshot(ticket);
    } else if (reconcile && current && !railClosePending(current.session.id) && (!release || release.status === "failed")) {
      if (!current.session.active && current.status !== "loading" && engine.online === true) {
        current.status = "inactive";
        current.error = "";
      } else if (current.session.active && engine.online === true) {
        const view = current;
        await snapshot(view);
        if (view === current) void loadOptions(view);
      }
    }
  } catch (error) {
    if (ticket !== bootSeq) return;
    recoveryReadFailed(error);
    scheduleBootstrap(reconcile);
  } finally {
    if (bootRequest === request) bootRequest = undefined;
  }
  if (ticket !== bootSeq) return;
  if (recovering !== "transport" || (transport === "open" && engine.online === true && !bootError)) recovering = false;
  if (bootstrapped && transport === "open" && !recovering && !bootError) restoreSelectedSession();
  updateConnection();
}

async function reconcileReconnectSnapshot(ticket: number): Promise<void> {
  const canReconcile = () => ticket === bootSeq && recovering === "transport" && transport === "open" && engine.online === true;
  let retryDelay = RECOVERY_RETRY_MS;
  while (canReconcile()) {
    const view = current;
    if (!view?.session.active || railClosePending(view.session.id)) return;
    const release = releases.get(view.session.id);
    if (release && release.status !== "failed") return;

    // An existing read may still render, but only a read started after the gap can finish recovery.
    const wake = Promise.withResolvers<void>();
    wakeReconnectSnapshot = wake.resolve;
    let retryTimer: number | undefined;
    try {
      const applied = await Promise.race([view.pendingSnapshot ?? snapshot(view, false, true), wake.promise]);
      if (canReconcile() && view === current && releases.get(view.session.id) === release && applied === view.sync) {
        void loadOptions(view);
        return;
      }
    } catch (error) {
      if (canReconcile() && view === current && releases.get(view.session.id) === release) {
        if (!retryableRead(error) && !(error instanceof RequestError &&
          error.status === 409 && error.code === "session_changed")) throw error;
        // An open SSE stream will not generate another open event to retry a failed read.
        retryTimer = window.setTimeout(wake.resolve, retryDelay);
        retryDelay = Math.min(retryDelay * 2, MAX_RECOVERY_RETRY_MS);
        await wake.promise;
      }
    } finally {
      clearTimeout(retryTimer);
      if (wakeReconnectSnapshot === wake.resolve) wakeReconnectSnapshot = undefined;
    }
  }
}

const railQuery = () => inp("search").value.trim().toLocaleLowerCase();

function renderSessions(): void {
  const query = railQuery();
  const groups = new Map<string, Session[]>();
  for (const cwd of [...workspaces].sort((a, b) => a.localeCompare(b))) {
    if (!directoryFilter || cwd === directoryFilter) groups.set(cwd, []);
  }
  let anyOpened = false;
  for (const [id, saved] of rail.entries()) {
    const session = sessions.get(id) ?? saved ?? {
      id, name: id, cwd: "", updatedAt: 0, archived: false, active: false, running: false, settled: false,
    };
    const directory = hasDirectory(session.cwd) ? session.cwd : "";
    if (!directory && directoryFilter) continue;
    if (!directory && !groups.has("")) groups.set("", []);
    anyOpened = true;
    const entry = directory ? session : { ...session, cwd: "", active: false, running: false };
    if (entry.archived !== archived || (query && !matchesRailQuery(entry, query))) continue;
    groups.get(directory)?.push(entry);
  }
  const directories = [...groups].flatMap(([cwd, items]) =>
    items.length || !query || cwd.toLocaleLowerCase().includes(query)
      ? [{
        cwd, label: cwd ? workspaceLabel(cwd) : tr("目录不可用", "Directory unavailable"),
        sessions: items.sort((a, b) => b.updatedAt - a.updatedAt),
        removal: cwd && !btn("workspace-browser-button").hidden ? folderRemovals.get(cwd) ?? {} : undefined,
      }] : []);
  rail.render(directories, follow.active ? undefined : current?.session.id, session => {
    const available = Boolean(session.cwd && sessions.has(session.id));
    const error = railFailures.get(session.id);
    return {
      close: railClosures.get(session.id),
      canPause: available && session.active && releases.get(session.id)?.status !== "released",
      retry: !available || Boolean(error),
      error: available ? error : undefined,
      label: !available ? tr("不可用", "Unavailable")
        : releases.get(session.id)?.status === "released" ? tr("已释放", "Released")
        : session.running ? tr("运行中", "Running") : session.settled ? tr("已完成", "Done")
          : session.active ? tr("空闲", "Idle") : tr("待恢复", "Resume"),
    };
  });
  notice(box("list-empty"), directories.some(group => group.sessions.length) ? ""
    : !bootstrapped ? bootError ? tr("暂时无法读取会话", "Couldn't load sessions") : tr("正在读取会话…", "Loading sessions…")
      : query ? tr("无匹配会话", "No matching sessions")
        : !anyOpened ? tr("暂无会话", "No sessions yet")
          : archived ? tr("暂无归档会话", "No archived sessions") : tr("无匹配会话", "No matching sessions"));
  btn("recent").setAttribute("aria-pressed", String(!archived));
  btn("archived").setAttribute("aria-pressed", String(archived));
  history.refreshMembership();
}

function matchesRailQuery(session: Session, query: string): boolean {
  return [session.name, session.cwd].some(value => value.toLocaleLowerCase().includes(query));
}

async function closeRailSession(id: string, remove: boolean): Promise<void> {
  const session = sessions.get(id);
  if (!rail.has(id) || sessionTransitionPending(id)) return;
  if (!session || !hasDirectory(session.cwd) || !session.active || releases.get(id)?.status === "released") {
    if (remove) {
      rail.remove(id);
      railFailures.delete(id);
      if (current?.session.id === id) clearCurrentView();
      renderSessions();
      renderView();
    }
    return;
  }
  railClosures.set(id, { status: "pending", remove });
  const announcement = box("rail-close-announcement");
  announcement.textContent = remove
    ? tr(`正在移除 ${session.name}…`, `Removing ${session.name}…`)
    : tr(`正在暂停 ${session.name}…`, `Pausing ${session.name}…`);
  renderSessions();
  if (current?.session.id === id) {
    wakeReconnectSnapshot?.();
    renderView();
  }

  let closed: Session;
  try {
    closed = await api.closeSession(session);
  } catch (failure) {
    const request = failure instanceof RequestError ? failure : undefined;
    const code = request?.code;
    const error = code === "session_busy" ? tr("回合或队列仍在运行，会话已保留。", "The turn or queue is still active. Session kept.")
      : code === "binding_unverified" || code === "session_changed" ? tr("会话连接无法核对，请刷新。", "Could not verify the session connection. Refresh.")
      : code === "close_state_unverified" ? tr("OmO 未确认回合和队列状态。", "OmO did not confirm the turn and queue state.")
      : code === "handoff_in_progress" ? tr("会话正在关闭或交接。", "The session is closing or being handed off.")
      : code === "engine_timeout" ? tr("OmO 未响应，请刷新核对。", "OmO did not respond. Refresh to check.")
      : request && (code === "authentication_required" || code === "workspace_refused") ? request.message
      : remove ? tr("无法安全移除，请重试。", "Couldn't safely remove. Try again.")
        : tr("暂停失败，请重试。", "Couldn't pause. Try again.");
    if (rail.has(id)) railClosures.set(id, { status: "failed", error });
    else railClosures.delete(id);
    announcement.textContent = tr(`${session.name}：${error}`, `${session.name}: ${error}`);
    renderSessions();
    if (current?.session.id === id) {
      if (!current.session.active && current.status === "ready") markInactive(current);
      else if (current.transcriptRefresh || current.stateRefresh) scheduleSnapshot(current);
      renderView();
    }
    return;
  }

  railClosures.delete(id);
  if (sessions.get(id)?.cwd !== closed.cwd || !hasDirectory(closed.cwd)) { renderSessions(); return; }
  releases.delete(id);
  const selected = current?.session.id === id;
  if (remove) { rail.remove(id); railFailures.delete(id); }
  if (selected && remove) {
    clearCurrentView();
  } else if (selected && current) {
    current.session = closed;
    markInactive(current);
  }
  remember(closed);
  if (selected) renderView();
  announcement.textContent = remove
    ? tr(`已从 Web 移除 ${closed.name}。`, `Removed ${closed.name} from Web.`)
    : tr(`已暂停 ${closed.name}。`, `Paused ${closed.name}.`);
}

function openSession(id: string, focusComposer = false): void {
  if (id === configuringFresh) return;
  const session = sessions.get(id);
  if (!session || !hasDirectory(session.cwd)) { void fetchSessions(); return; }
  rail.open(session);
  archived = session.archived;
  if (directoryFilter && directoryFilter !== session.cwd) {
    directoryFilter = "";
    renderWorkspace();
  }
  if (!matchesRailQuery(session, railQuery())) inp("search").value = "";
  showSession(session, focusComposer, true);
}

function retryRailSession(id: string): void {
  if (id === configuringFresh) return;
  const session = sessions.get(id);
  if (!session || !hasDirectory(session.cwd)) { void fetchSessions(); return; }
  openSession(id);
  btn("resume").click();
}

function showSession(session: Session, focusComposer: boolean, focusConversation: boolean): void {
  if (session.id === configuringFresh) return;
  follow.stop();
  const { id } = session;
  if (focusConversation) {
    toggleNav(false);
    box("conversation").focus();
  }
  if (id === current?.session.id) {
    renderSessions();
    if (!focusComposer) return;
    if (current.status === "ready") { prompt.focus(); return; }
  }
  leaveCurrentView();
  if (focusConversation) box("conversation").focus({ preventScroll: true });
  const release = releases.get(id);
  const load = session.active && release?.status !== "released" && release?.status !== "uncertain";
  const view: View = {
    session, status: load ? "loading" : "inactive", error: "", state: {}, messages: [], liveKey: "", liveMessageKeys: new Set(),
    reads: new AbortController(),
    tools: new Map(), requests: new Map(), options: {}, optionsError: "", handoff: {}, queue: undefined, revision: 0, serial: 0,
    sync: 0, optionSync: 0, historyEpoch: 0, running: session.running, compacting: false,
  };
  current = view;
  rememberSelectedSession(id);
  wakeReconnectSnapshot?.();
  stream.reset();
  interactions.reset();
  const draft = draftFor(id);
  prompt.value = draft.commandMode ? draft.commandText : draft.text;
  mode.value = draft.mode;
  renderAttachments();
  renderSessions();
  renderView();
  if (load) {
    void snapshot(view, true).then(() => {
      if (focusComposer && view === current && view.status === "ready" && document.activeElement === box("conversation")) prompt.focus();
    });
    void loadOptions(view);
  } else if (focusConversation && release?.status === "released" && !document.querySelector("dialog:modal")) box("handoff-title").focus();
}

function modelKey(value: Wire): string {
  return str(value.id) ? JSON.stringify([str(value.provider), str(value.id)]) : "";
}

function modelTitle(model: Wire): string {
  const name = str(model.name) || str(model.id);
  return name ? [str(model.provider), name].filter(Boolean).join(" · ") : "";
}

function syncSelect(node: HTMLSelectElement, choices: readonly (readonly [string, string])[], value: string, placeholder: string): void {
  const signature = JSON.stringify(choices);
  if (node.dataset.options !== signature) {
    node.replaceChildren(option(placeholder, ""), ...choices.map(([id, label]) => option(label, id)));
    node.dataset.options = signature;
  }
  node.value = value;
  if (node.selectedIndex < 0) node.value = "";
}

function renderModelOptions(view: View, disabled: boolean, canPreview: boolean): void {
  const selected = object(view.state.model);
  const activeKey = modelKey(selected);
  const models = list(view.options.models).map(object).filter(model => Boolean(modelKey(model)));
  const pending = view.state.pendingModelSwitch != null;
  if (!canPreview || pending || view.modelSelection === activeKey) view.modelSelection = undefined;
  const staged = models.find(model => modelKey(model) === view.modelSelection);
  const target = staged ?? models.find(model => modelKey(model) === activeKey);
  if (activeKey && !models.some(model => modelKey(model) === activeKey)) models.unshift(selected);
  syncSelect(modelSelect, models.map(model => [modelKey(model), modelTitle(model)]), modelKey(staged ?? selected), tr("模型", "Model"));
  modelSelect.disabled = disabled || pending || !list(view.options.models).length;
  applyModel.hidden = !staged;
  applyModel.disabled = disabled || pending;

  let message = pending ? tr("正在切换模型。", "Changing model…") : "";
  let profile: Wire | undefined;
  if (canPreview && !pending && target) {
    const key = JSON.stringify([activeKey, modelKey(target), view.state.thinkingLevel]);
    if (view.modelPreview?.key !== key && !writes.has(view.session.id)) {
      const ticket = { key, result: undefined as Wire | undefined };
      view.modelPreview = ticket;
      const params = new URLSearchParams({ provider: str(target.provider), modelId: str(target.id) });
      void api.request(`${sessionPath(view.session.id)}/model-preview?${params}`, undefined, view.reads.signal).catch(() => ({})).then(result => {
        if (current !== view || view.modelPreview !== ticket) return;
        ticket.result = result;
        renderView();
      });
    }
    const preview = view.modelPreview?.key === key ? view.modelPreview.result : undefined;
    const source = str(preview?.source);
    const level = str(preview?.level);
    if (preview?.status === "ok" && Object.hasOwn(thinkingSources, source) && Object.hasOwn(settingLabels, level)) {
      profile = preview;
      const levels = list(profile.availableLevels).map(str).filter(item => Object.hasOwn(settingLabels, item));
      const label = staged ? tr("切换后", "After switching") : tr("当前", "Current");
      const available = levels.map(item => settingLabels[item]).join(tr("、", ", "));
      message = tr(`${label}：${settingLabels[level]}（来源：${thinkingSources[source]}） · 可用：${available}`,
        `${label}: ${settingLabels[level]} (${thinkingSources[source]}) · Available: ${available}`);
    } else message = preview ? tr("无法预览此模型的思考档。", "Thinking preview is unavailable for this model.")
      : tr("正在读取模型档位…", "Loading thinking levels…");
  } else {
    view.modelPreview = undefined;
    if (canPreview && !pending && activeKey && !view.optionsError && list(view.options.models).length) {
      message = tr("此模型不在可用列表里。", "Current model unavailable.");
    }
  }
  if (modelStatus.textContent !== message) modelStatus.textContent = message;
  modelStatus.classList.toggle("sr-only", !staged);
  modelStatus.hidden = !message;
  modelSelect.title = !staged && message ? message : tr("模型", "Model");
  thinkingSelect.title = !staged && message ? message : tr("思考档", "Thinking level");
  const activeProfile = staged ? undefined : profile;
  const selectedLevel = str(activeProfile?.level ?? view.state.thinkingLevel);
  const levels = list(activeProfile?.availableLevels ?? view.options.levels).map(str).filter(level => Object.hasOwn(settingLabels, level));
  const hasLevels = levels.length > 0;
  if (Object.hasOwn(settingLabels, selectedLevel) && !levels.includes(selectedLevel)) levels.unshift(selectedLevel);
  syncSelect(thinkingSelect, levels.map(level => [level, tr(`思考：${settingLabels[level]}`, `Thinking: ${settingLabels[level]}`)]),
    selectedLevel, tr("思考档", "Thinking"));
  thinkingSelect.disabled = disabled || pending || Boolean(staged) || !hasLevels;
  if (manager.open) {
    const model = btn("manage-model"), thinking = btn("manage-thinking");
    model.textContent = modelTitle(selected) || "—";
    model.setAttribute("aria-label", `${tr("模型", "Model")} · ${model.textContent}`);
    model.disabled = modelSelect.disabled;
    thinking.textContent = Object.hasOwn(settingLabels, selectedLevel) ? settingLabels[selectedLevel] : "—";
    thinking.setAttribute("aria-label", `${tr("思考档", "Thinking level")} · ${thinking.textContent}`);
    thinking.disabled = thinkingSelect.disabled;
  }
}

function refreshModelOptions(view: View, previousKey: string): void {
  if (!previousKey || previousKey === modelKey(object(view.state.model))) return;
  view.modelSelection = undefined;
  view.modelPreview = undefined;
  view.options = { ...view.options, levels: [] };
  void loadOptions(view);
}

function turnActivity(view?: View) {
  let phase = "";
  let kind = "";
  let label = "";
  if (view) {
    const waiting = [...view.requests.values()].some(request => request.method !== "question" || request.waitForAnswer !== false);
    const tool = !view.activitySettled && [...view.tools.values()].find(item => item.stage === "running");
    const name = tool && /^[a-z\d_.:-]{1,64}$/i.test(tool.name) ? tool.name : "";
    if (waiting) {
      phase = "waiting";
      kind = "waiting";
      label = tr("等待输入", "Waiting for input");
    } else if (view.compacting) {
      phase = "active";
      kind = "compacting";
      label = tr("正在压缩上下文", "Compacting context");
    } else if (tool) {
      phase = "active";
      kind = "tool";
      label = name ? tr(`工具：${name}`, `Tool: ${name}`) : tr("工具运行中", "Running tool");
    } else if (!view.activitySettled && view.running) {
      phase = "active";
      kind = view.replyPhase ?? "running";
      label = kind === "thinking" ? tr("正在思考", "Thinking")
        : kind === "writing" ? tr("正在输出", "Writing reply") : tr("执行中", "Turn running");
    } else if (sending.has(view.session.id)) {
      phase = "pending";
      kind = "pending";
      label = tr("正在提交", "Submitting");
    } else if (view.requests.size) {
      phase = "waiting";
      kind = "waiting";
      label = tr(`待答 ${view.requests.size}`, `Pending answers: ${view.requests.size}`);
    }
    if (view.queue) {
      const queued = tr(`排队 ${view.queue}`, `Queued: ${view.queue}`);
      if (!phase) phase = kind = "pending";
      label = label ? `${label} · ${queued}` : queued;
    }
  }
  return { phase, kind, label };
}

function renderActivity(view?: View): void {
  const { phase, kind, label } = turnActivity(view);
  // Keep the empty live region mounted so the first update can be announced.
  activityRow.classList.toggle("sr-only", !phase);
  if (phase && activityRow.dataset.phase !== phase) activityRow.dataset.phase = phase;
  else if (!phase) delete activityRow.dataset.phase;
  if (kind && activityRow.dataset.kind !== kind) activityRow.dataset.kind = kind;
  else if (!kind) delete activityRow.dataset.kind;
  if (activityText.textContent !== label) {
    activityText.textContent = label;
    activityRow.title = label;
  }
}

function renderQuestionShortcut(requests: ReadonlyMap<string, Wire>): void {
  const shortcut = btn("sidebar-question");
  let count = 0;
  for (const request of requests.values()) if (request.method === "question" && ++count === 100) break;
  if (!count) {
    if (shortcut === document.activeElement) inspector.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
    shortcut.hidden = true;
    return;
  }
  const display = count === 100 ? "99+" : String(count);
  const label = tr(`Agent 提问 · ${display}`, `Agent questions · ${display}`);
  if (shortcut.textContent !== label) {
    shortcut.textContent = label;
    shortcut.setAttribute("aria-label", tr(`跳至首个 Agent 提问（${count === 100 ? "超过 99" : display} 个待答）`,
      `Jump to first Agent question (${count === 100 ? "over 99" : display} pending)`));
  }
  shortcut.hidden = false;
}

function renderView(): void {
  renderExtraEntries(current);
  syncAcpEntries(current);
  extensionPanel.sync();
  const following = follow.active;
  box("cli-follow-view").hidden = !following;
  box("transcript").hidden = following;
  btn("cli-follow-stop").hidden = !following;
  btn("cli-follow-button").setAttribute("aria-pressed", String(following));
  box("banner").hidden = !unprotected && (following || !box("banner-text").textContent);
  if (following) {
    if (current) current.consideredDesktopDock = false;
    completion.reset();
    renderActivity();
    renderTranscriptNotice();
    renderCommandNotice();
    box("composer-shell").hidden = true;
    btn("details-button").hidden = true;
    btn("web-branch-button").hidden = true;
    btn("manage-button").hidden = true;
    renderHeading(follow.target?.name ?? tr("跟随 CLI", "Follow CLI"), follow.target?.cwd ?? "");
    return;
  }
  const view = current;
  const session = view?.session;
  const release = session && releases.get(session.id);
  const railTransition = session && railClosures.get(session.id);
  const closing = session !== undefined && railClosePending(session.id);
  const pending = closing || release?.status === "pending";
  const receipt = release?.status === "released" ? release : undefined;
  const available = Boolean(view && view.status === "ready");
  renderActivity(available && session?.active && connection === "online" && !pending ? view : undefined);
  const transcript = available ? view?.transcript ?? view?.history?.status : undefined;
  if (transcript) {
    transcriptNotice.dataset.status = transcript;
    box("transcript").setAttribute("aria-describedby", transcriptNotice.id);
  } else {
    delete transcriptNotice.dataset.status;
    box("transcript").removeAttribute("aria-describedby");
  }
  // Transcript renders its own empty-state `hidden` attribute asynchronously.
  box("no-messages").style.display = transcript ? "none" : "";
  if (view && view.transcriptFeedback?.status !== transcript) {
    view.transcriptFeedback = transcript ? { status: transcript, temporary: transcript === "truncated",
      message: transcript === "truncated" ? tr("部分聊天记录未包含在快照中。", "Some chat history was omitted from this snapshot.")
        : tr("暂时无法读取聊天记录。新消息仍会显示在这里。", "Chat history is unavailable. New messages will still appear here.") } : undefined;
  }
  renderTranscriptNotice(available ? view?.transcriptFeedback : undefined);
  renderCommandNotice(available && view ? view.extensionNotice ?? draftFor(view.session.id).commandStatus : undefined);
  box("welcome").hidden = Boolean(view);
  box("inactive-session").hidden = !view || available;
  box("active-session").hidden = !available;
  if (!available) completion.reset();
  box("composer-shell").hidden = !available;
  prompt.disabled = !available || session?.active !== true || closing;
  renderHeading(session?.name ?? tr("会话工作台", "Workbench"), session?.cwd ?? "");
  btn("details-button").hidden = !available;
  if (!available) closeDetails(false);
  btn("web-branch-button").hidden = !session;
  btn("web-branch-button").disabled = pending;
  btn("manage-button").hidden = !available;
  if (!view) return;
  const draft = draftFor(view.session.id);
  if (manager.open) {
    const reason = release?.status === "pending" ? tr("正在释放会话…", "Releasing session…") : handoffUnavailable(view);
    btn("manage-handoff").disabled = Boolean(reason);
    notice(box("manage-handoff-status"), reason);
    notice(box("manage-handoff-error"), release?.status === "failed" ? release.error : "");
  }
  for (const modal of [manager, inspector]) if (modal.open) {
    modal.querySelectorAll<HTMLButtonElement>("[data-write]").forEach(node => {
      node.disabled = connection !== "online" || pending || writes.has(view.session.id) || node.hasAttribute("data-unavailable")
        || (node.hasAttribute("data-idle") && (view.running || view.compacting || sending.has(view.session.id)));
    });
  }
  detailsTree?.syncWrites();
  const active = view.status !== "inactive";
  box("inactive-title").textContent = view.status === "loading" ? tr("正在读取会话…", "Loading session…")
    : view.status === "failed" ? tr("无法读取会话", "Couldn't load session") : tr("继续此会话", "Continue this session");
  const showReceipt = Boolean(receipt && view.status !== "loading");
  box("inactive-title").hidden = showReceipt;
  notice(box("inactive-copy"), showReceipt ? "" : closing ? railTransition?.status === "pending" && railTransition.remove
    ? tr("正在移除…", "Removing…") : tr("正在暂停…", "Pausing…")
    : pending ? tr("正在转到 CLI…", "Switching to CLI…")
      : view.status !== "loading" && view.session.archived ? tr("已归档", "Archived") : "");
  box("handoff-receipt").hidden = !showReceipt;
  const code = box("handoff-command").firstElementChild;
  if (code && code.textContent !== (receipt?.command ?? "")) code.textContent = receipt?.command ?? "";
  notice(box("handoff-copy-status"), receipt?.copyStatus);
  notice(box("handoff-draft-note"), !available && (receipt || pending || release?.status === "uncertain") &&
    (draft.text || draft.commandText || draft.attachments.length || draft.reading) ? tr("草稿仍在这页。", "Your draft is still on this page.") : "");
  notice(box("session-error"), view.error || (release?.status === "uncertain" && view.status !== "loading" ? release.error : ""));
  const resume = btn("resume");
  resume.hidden = available || view.status === "loading";
  resume.disabled = connection !== "online" || pending || writes.has(view.session.id);
  resume.classList.toggle("button--primary", !receipt);
  resume.textContent = !receipt && release?.status !== "uncertain" && active && view.session.active
    ? tr("重试读取", "Retry") : tr("恢复会话", "Resume session");
  if (!available) {
    view.modelSelection = undefined;
    view.modelPreview = undefined;
    return;
  }

  const online = connection === "online";
  const busy = pending || writes.has(view.session.id);
  const posting = sending.has(view.session.id);
  const blocked = view.session.archived;
  const canSend = online && view.session.active && !blocked && !view.compacting;
  const chosenMode = mode.value;
  const commandMode = draft.commandMode;
  const commandInput = commandMode || composerCommand(draft.text);
  const primaryStop = view.running && (chosenMode === "prompt" || blocked || commandInput);
  btn("stop").hidden = !view.running;
  btn("stop").disabled = !online || busy;
  btn("stop").classList.toggle("button--primary", primaryStop);
  btn("stop").classList.toggle("button--danger", !primaryStop);
  const send = btn("send");
  send.hidden = commandInput || (view.running && (chosenMode === "prompt" || blocked));
  send.disabled = !canSend || busy || posting || draft.reading || (!draft.text.trim() && !draft.attachments.length);
  const sendLabel = view.running && chosenMode === "follow_up" ? tr("排队", "Queue")
    : view.running && chosenMode === "steer" ? tr("发送引导", "Steer") : tr("发送", "Send");
  box("send-label").textContent = send.title = sendLabel;
  const execute = btn("send-command");
  execute.hidden = !commandInput;
  const commandText = commandMode ? draft.commandText : draft.text;
  const readOnlyCommand = opensReadOnlyView(commandText);
  execute.disabled = !online || !view.session.active || busy || (blocked && !readOnlyCommand) ||
    (!readOnlyCommand && (view.running || view.compacting || Boolean(view.queue) || posting)) || !commandText.trim();
  btn("command-mode").setAttribute("aria-pressed", String(commandMode));
  btn("command-mode").disabled = closing;
  btn("command-picker").disabled = !online || blocked || closing;
  box("prompt-label").textContent = commandMode ? tr("命令及参数", "Command and arguments") : tr("消息", "Message");
  prompt.placeholder = commandMode ? tr("输入 /命令 或 $技能，可加参数…", "Enter a /command or $skill…") : tr("输入消息…", "Write a message…");
  btn("attach").disabled = commandInput || blocked || draft.reading || busy || posting;
  btn("attach").hidden = commandMode;
  (mode.closest("label") ?? mode).hidden = commandMode;
  mode.disabled = blocked || busy;
  renderModelOptions(view, !canSend || view.running || busy || posting, online && active && !pending);
  const usage = projectContextUsage(view.state.contextUsage);
  const contextLabel = tr("上下文", "Context");
  notice(box("context-usage"), usage.status !== "ok" ? "" : usage.percent !== undefined ? `${contextLabel} ${countFormat.format(usage.percent)}%`
    : usage.tokens !== undefined && usage.window ? `${contextLabel} ${countFormat.format(usage.tokens)} / ${countFormat.format(usage.window)}` : "");
  const cache = projectCacheRates(view.state.usageTotals);
  const latestCache = cache.status === "ok" && cache.latest !== undefined ? rateFormat.format(cache.latest * 100) : "";
  notice(box("cache-usage"), online && latestCache ? tr(`最新缓存 ${latestCache}%`, `Latest cache ${latestCache}%`) : "");
  const hint = closing ? railTransition?.status === "pending" && railTransition.remove
    ? tr("正在移除…", "Removing…") : tr("正在暂停…", "Pausing…")
    : pending ? tr("正在转到 CLI…", "Switching to CLI…")
    : !online ? tr("离线时可以编辑，重连后再发送。", "Edit offline; send after reconnecting.")
      : blocked ? tr("先在会话管理里取消归档。", "Unarchive this session in Manage session.")
        : (commandInput ? !readOnlyCommand && (view.running || view.compacting || view.queue)
          ? tr("等本轮和队列结束后再执行命令。", "Wait for this turn and queue to finish before running a command.")
           : tr("Shift + Enter 执行命令；开头加空格就按文字发送。", "Shift + Enter runs the command. Add a leading space to send it as text.")
          : view.compacting ? tr("等压缩完成后再发送。", "Send after compaction finishes.") : draft.reading ? tr("正在处理附件…", "Preparing attachments…")
            : posting && draft.attachments.length ? tr("正在发送附件…", "Sending attachments…")
            : view.running && chosenMode === "prompt" ? tr("停止本轮，或选引导或排队。", "Stop this turn, or choose Steer or Queue.")
              : tr("Shift + Enter 发送", "Shift + Enter to send"));
  box("composer-hint").textContent = hint;
  box("composer-hint").classList.toggle("sr-only", online && !pending && !blocked &&
    !draft.reading && !(posting && draft.attachments.length) && !view.compacting && !commandInput);
  notice(box("compose-error"), (commandMode ? draft.commandError : draft.error) || view.optionsError ||
    (!manager.open && release?.status === "failed" ? release.error : ""));
  interactions.render(view.requests, online && !pending, (id, answer) => answerRequest(view, id, answer));
  renderQuestionShortcut(view.requests);
  completion.render(view.options.commands, online && !blocked && !pending);
  dockDetailsOnReady(view);
}

function renderHeading(name: string, cwd: string): void {
  const title = box("session-title");
  if (title.textContent !== name) title.textContent = name;
  title.title = name;
  const path = box("session-path");
  notice(path, cwd);
  path.title = cwd;
  notice(box("session-path-short"), cwd ? workspaceLabel(cwd) : "");
  box("session-path-preview").hidden = !cwd;
  btn("session-path-trigger").hidden = !cwd;
  if (follow.active && cwd) path.dataset.workspaceLabel = workspaceLabel(cwd);
  else delete path.dataset.workspaceLabel;
}

function requestsFrom(state: Wire): Map<string, Wire> {
  const result = new Map<string, Wire>();
  for (const raw of [...list(state.pendingDialogs), ...list(state.pendingQuestions)]) {
    const request = object(raw);
    if (isRequest(request)) result.set(requestId(request), request);
  }
  return result;
}

function renderMessages(view: View, bottom = false): void {
  if (view !== current || view.status !== "ready") return;
  renderTranscript(view, bottom);
}

function renderTranscript(view: View, bottom = false, added?: number): void {
  const history = view.history;
  const entries = history?.entries.length ? [...history.entries, ...view.messages] : view.messages;
  const { kind } = turnActivity(view);
  const animateReply = kind === "writing" || kind === "thinking";
  stream.render(entries, view.liveKey, view.tools, bottom, history?.render(), added, view.session.id, animateReply);
}

function updateHistory(view: View, page: ReturnType<typeof readPage>): void {
  const before = view.history;
  if (page && before?.id === page.id && !before.reloading) return;
  before?.invalidate();
  view.history = undefined;
  if (!page) return;
  const { id, cwd } = view.session;
  const scope = (): boolean => view === current && view.history === history && view.session.id === id &&
    view.session.cwd === cwd && hasDirectory(cwd) && view.session.active && !follow.active &&
    (!releases.has(id) || releases.get(id)?.status === "failed");
  const enabled = (): boolean => scope() && view.status === "ready" && connection === "online" && !follow.active;
  const history = new TranscriptHistory(page, api, id, scope, enabled, () => view.messages, added => {
    if (!scope()) return;
    renderView();
    renderTranscript(view, false, added);
  }, () => {
    if (!enabled() || history.reloading) return;
    history.reloading = true;
    history.clearExpansion();
    renderView();
    renderTranscript(view);
    void snapshot(view).finally(() => {
      history.reloading = false;
      if (scope()) renderTranscript(view);
    });
  });
  view.history = history;
}

async function snapshot(view: View, bottom = false, reconnect = false, retryRefresh = false): Promise<number | undefined> {
  if (view !== current) return;
  const release = releases.get(view.session.id);
  const requiresManualResume = release?.status === "released" || release?.status === "uncertain";
  if (requiresManualResume && (view.status !== "loading" || !writes.has(view.session.id))) return;
  const ticket = ++view.sync;
  const historyEpoch = view.historyEpoch;
  const requestedSession = view.session;
  const transcriptRefresh = view.transcriptRefresh;
  const stateRefresh = view.stateRefresh;
  const deferTranscript = view.status === "ready" && view.running && Boolean(transcriptRefresh || stateRefresh);
  const settled = Promise.withResolvers<void>();
  view.pendingSnapshot = settled.promise;
  const revision = view.revision;
  const baseEntries = new Set(view.messages);
  const baseState = view.state;
  const baseSpeed = view.generationSpeed;
  const requestChanges: RequestChange[] = [];
  view.snapshotRequestChanges = requestChanges;
  const baseLiveKey = view.liveKey;
  const baseRunningTools = new Set([...view.tools].filter(([, tool]) => tool.stage === "running").map(([id]) => id));
  try {
    const signal = AbortSignal.any([view.reads.signal, AbortSignal.timeout(RECOVERY_READ_TIMEOUT_MS)]);
    const data = await api.request(sessionPath(view.session.id), undefined, signal);
    if (current !== view || ticket !== view.sync || releases.get(view.session.id) !== release) return;
    const parsed = parseSession(data.session);
    const page = readPage(data.page);
    if ((page && !parsed) || (parsed && (parsed.id !== requestedSession.id || parsed.cwd !== requestedSession.cwd))) {
      throw new RequestError(tr("会话读取响应已失效。", "The session read no longer matches this conversation."), 409, "stale_session_read");
    }
    if (view.historyEpoch !== historyEpoch && page) return;
    if (requiresManualResume && !parsed?.active) throw new Error(tr("本机服务未确认已恢复此会话。", "The local engine did not confirm the session resumed."));
    const session = parsed ?? view.session;
    if (!session.active && view.status === "ready" && railClosePending(session.id)) {
      remember(session);
      return;
    }
    if (requiresManualResume) releases.delete(session.id);
    remember(session);
    const rawState = object(data.state);
    // A size-refused or incomplete read cannot revoke controls observed on this binding.
    const state = view.pendingStateUnknown ? { ...view.state, ...rawState } : rawState;
    if (engine.online !== false) {
      if (data.generationSpeed === undefined && view.generationSpeed === baseSpeed) view.generationSpeed = undefined;
      else rememberGenerationSpeed(view, data.generationSpeed);
    }
    const previousModel = modelKey(object(view.state.model));
    view.handoff = object(data.handoff);
    // A state invalidation can need an immediate read even while a large message is still streaming.
    const applyTranscript = reconnect || (!deferTranscript &&
      (!view.transcriptRefresh || (view.transcriptRefresh === transcriptRefresh && !view.running)));
    const transcript = readTranscriptStatus(data.transcript);
    if (applyTranscript) {
      view.transcript = transcript;
      updateHistory(view, transcript === "unavailable" ? undefined : page);
      if (view.transcriptRefresh === transcriptRefresh) view.transcriptRefresh = undefined;
    }
    const messages = transcript === "unavailable" ? [] : list(data.messages).map(object);
    const changed = revision !== view.revision;
    const oldKeys = new Map(view.messages.map(entry => [entry.key, entry.message]));
    const keys = new Set<string>();
    const entries = messages.filter(message => Boolean(roleOf(message))).map((message, index) => {
      const base = messageKey(message) || `snapshot:${index}`;
      const key = keys.has(base) ? `${base}:${index}` : base;
      keys.add(key);
      const old = oldKeys.get(key);
      return { key, message: old && JSON.stringify(old) === JSON.stringify(message) ? old : message };
    });
    if (applyTranscript && transcript === "unavailable") {
      // No history was attested, so keep only events observed on this uninterrupted binding.
      view.messages = view.messages.filter(entry => view.liveMessageKeys.has(entry.key));
    }
    if (changed) {
      if (applyTranscript && transcript !== "unavailable") {
        const correction = transcript === "truncated" || Boolean(transcriptRefresh);
        const updates = view.messages.filter(entry => view.liveMessageKeys.has(entry.key) &&
          (!correction || !baseEntries.has(entry) || (view.running && entry.key === view.liveKey)));
        const newer = new Map(updates.map(entry => [entry.key, entry]));
        view.messages = [...entries.map(entry => newer.get(entry.key) ?? entry), ...updates.filter(entry => !keys.has(entry.key))];
      }
      // If an event arrived during the HTTP read, preserve only the fields it changed.
      view.state = { ...state, ...Object.fromEntries(Object.entries(view.state).filter(([key, value]) => value !== baseState[key])) };
      const streaming = session.running || state.isStreaming === true;
      if (!streaming && !view.running) {
        view.liveKey = "";
        view.replyPhase = undefined;
        if (applyTranscript && transcript !== "unavailable" && baseLiveKey && !keys.has(baseLiveKey)) {
          view.messages = view.messages.filter(entry => entry.key !== baseLiveKey);
        }
        for (const id of baseRunningTools) if (view.tools.get(id)?.stage === "running") view.tools.delete(id);
      }
    } else {
      if (applyTranscript && transcript !== "unavailable") view.messages = entries;
      view.state = state;
      if (!view.pendingStateUnknown || typeof rawState.isStreaming === "boolean" || session.running) {
        view.running = session.running || state.isStreaming === true;
      }
      if (!view.pendingStateUnknown || typeof rawState.isCompacting === "boolean") view.compacting = state.isCompacting === true;
      if (!view.pendingStateUnknown || num(rawState.pendingMessageCount) !== undefined) view.queue = num(state.pendingMessageCount);
      if (!view.running) {
        view.liveKey = "";
        view.replyPhase = undefined;
        for (const [id, tool] of view.tools) if (tool.stage === "running") view.tools.delete(id);
      }
      else if (applyTranscript && transcript !== "unavailable" && view.liveKey && !keys.has(view.liveKey)) {
        const live = oldKeys.get(view.liveKey);
        if (live) view.messages.push({ key: view.liveKey, message: live });
      }
    }
    view.liveMessageKeys = new Set(view.messages.flatMap(entry => view.liveMessageKeys.has(entry.key) ? [entry.key] : []));
    const requests = requestsFrom(rawState);
    if (view.pendingStateUnknown) {
      const dialogsKnown = Array.isArray(rawState.pendingDialogs);
      const questionsKnown = Array.isArray(rawState.pendingQuestions);
      for (const [id, request] of view.requests) {
        if (!(request.method === "question" ? questionsKnown : dialogsKnown) && !requests.has(id)) requests.set(id, request);
      }
      if (dialogsKnown && questionsKnown && view.stateRefresh === stateRefresh) view.pendingStateUnknown = undefined;
    }
    if (view.stateRefresh === stateRefresh) view.stateRefresh = undefined;
    if (!applyTranscript && !view.running && view.transcriptRefresh) scheduleSnapshot(view);
    // Replaying resolutions also covers requests that arrived and settled entirely during the GET.
    for (const change of requestChanges) applyRequestChange(requests, change);
    view.requests = requests;
    refreshModelOptions(view, previousModel);
    view.status = "ready";
    view.error = "";
    railFailures.delete(view.session.id);
    renderSessions();
    renderView();
    renderMessages(view, bottom);
    renderLiveDetailsActivity(view);
    return ticket;
  } catch (error) {
    if (current !== view || ticket !== view.sync || releases.get(view.session.id) !== release) return;
    if (sessionTransitionPending(view.session.id)) return;
    if (reconnect) throw error;
    if (retryRefresh && !view.running && view.status === "ready" && view.session.active && retryableRead(error)) {
      scheduleSnapshot(view, true);
      return;
    }
    if (view.status !== "ready" || !view.session.active) {
      view.status = "failed";
      view.error = errorText(error);
      railFailures.set(view.session.id, view.error);
      renderSessions();
    } else {
      draftFor(view.session.id).error = tr(`无法刷新会话：${errorText(error)}`, `Couldn't refresh the session: ${errorText(error)}`);
    }
    renderView();
  } finally {
    if (view.pendingSnapshot === settled.promise) view.pendingSnapshot = undefined;
    settled.resolve();
    if (view.snapshotRequestChanges === requestChanges) view.snapshotRequestChanges = undefined;
    if (view === current && !view.pendingSnapshot && view.refreshScheduled) {
      view.refreshScheduled = undefined;
      scheduleSnapshot(view);
    }
  }
}

async function loadOptions(view: View): Promise<void> {
  if (view !== current) return;
  const ticket = ++view.optionSync;
  try {
    const data = await api.request(`${sessionPath(view.session.id)}/options`, undefined,
      AbortSignal.any([view.reads.signal, AbortSignal.timeout(15_000)]));
    if (current !== view || ticket !== view.optionSync) return;
    view.options = data;
    view.optionsError = "";
  } catch (error) {
    if (current !== view || ticket !== view.optionSync) return;
    view.optionsError = tr(`无法读取模型和运行选项：${errorText(error)}`, `Couldn't load models and settings: ${errorText(error)}`);
  }
  renderView();
}

function closeEvents(): void {
  clearTimeout(streamWatchdog);
  viewBeforeStreamOpen = undefined;
  const events = source;
  source = undefined;
  events?.close();
}

function markTransportLost(): void {
  if (transport === "lost") return;
  transport = "lost";
  if (bootstrapped) recovering = "transport";
  cancelBootstrap();
  if (current) {
    invalidateHistoryOnConnectionChange(current);
    current.liveMessageKeys.clear();
    current.liveKey = "";
    current.replyPhase = undefined;
    current.activitySettled = undefined;
    current.tools.clear();
  }
  updateConnection();
}

function watchStream(events: EventSource, received = true): void {
  if (received) streamActivity = performance.now();
  clearTimeout(streamWatchdog);
  if (document.hidden || !navigator.onLine || events.readyState === EventSource.CLOSED) return;
  streamWatchdog = window.setTimeout(() => {
    if (events !== source || document.hidden || !navigator.onLine) return;
    markTransportLost();
    closeEvents();
    connectEvents();
  }, Math.max(0, STREAM_SILENCE_MS - (performance.now() - streamActivity)));
}

function connectEvents(): void {
  if (source || recoveryBlocked || !navigator.onLine) return;
  const events = new EventSource("/api/events");
  source = events;
  watchStream(events);
  events.addEventListener("open", () => {
    if (events !== source) return;
    watchStream(events);
    const reconnected = transport === "lost";
    viewBeforeStreamOpen = reconnected ? undefined : current;
    if (reconnected) recovering = "transport";
    transport = "open";
    updateConnection();
    if (reconnected) {
      if (engine.online === false) {
        void fetchSessions();
      } else void bootstrap(true);
    } else restoreSelectedSession();
  });
  events.addEventListener("error", () => {
    if (events !== source) return;
    markTransportLost();
    watchStream(events, false);
    // EventSource does not expose the status. Probe via a safe GET before replacing a terminal stream.
    if (events.readyState === EventSource.CLOSED) scheduleBootstrap(true);
  });
  events.addEventListener("heartbeat", () => {
    if (events === source) watchStream(events);
  });
  events.addEventListener("omo", event => {
    if (!(event instanceof MessageEvent) || typeof event.data !== "string" || events !== source) return;
    watchStream(events);
    try {
      const data: unknown = JSON.parse(event.data);
      onEvent(object(data));
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      if (current?.session.active) scheduleSnapshot(current);
    }
  });
}

function updateMessage(view: View, event: Wire, type: string): void {
  const message = object(event.message);
  const role = roleOf(message);
  if (!role) return;
  // Only settled deliveries carry actionable receipts.
  if (role === "toolResult" && (message.toolName === "send_file" || message.toolName === "send_link") && type !== "message_end") return;
  const before = view.messages[view.messages.length - 1];
  const base = messageKey(message);
  const active = role === "assistant" && view.liveKey;
  let key = (type !== "message_start" && active) || base || "";
  if (!key && type !== "message_start" && before && role === roleOf(before.message)) key = before.key;
  if (!key) key = `live:${++view.serial}`;
  const index = view.messages.findIndex(entry => entry.key === key);
  if (index < 0) view.messages.push({ key, message });
  else view.messages[index] = { key, message };
  view.liveMessageKeys.add(key);
  if (role === "assistant") {
    view.liveKey = type === "message_end" ? "" : key;
    if (type !== "message_end") view.running = true;
    view.replyPhase = type === "message_end" ? undefined : liveReplyPhase(message);
  }
}

function scheduleSnapshot(view: View, retry = false): void {
  if (current !== view) return;
  clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(() => {
    if (current !== view || !view.session.active || transport !== "open" || recovering === "transport" ||
        sessionTransitionPending(view.session.id)) return;
    if (view.transcriptRefresh && view.running && !view.stateRefresh) return;
    if (view.pendingSnapshot) { view.refreshScheduled = true; return; }
    void snapshot(view, false, false, !retry);
  }, retry ? 500 : 120);
}

function applyRequestChange(requests: Map<string, Wire>, change: RequestChange): void {
  if (change.type === "upsert") {
    requests.set(requestId(change.request), change.request);
    return;
  }
  for (const [key, request] of requests) {
    if (!change.ids.includes(key) && !change.ids.includes(str(request.requestId))) continue;
    if (change.type === "resolve") requests.delete(key);
    else if (request.method === "question") requests.set(key, { ...request, ...change.timing });
  }
}

function changeRequests(view: View, change: RequestChange): void {
  applyRequestChange(view.requests, change);
  view.snapshotRequestChanges?.push(change);
}

function receiveRequest(view: View, raw: unknown): void {
  const request = object(raw);
  if (isRequest(request)) changeRequests(view, { type: "upsert", request });
}

function rememberGenerationSpeed(view: View, value: unknown): boolean {
  const speed = readGenerationSpeed(value);
  if (!speed || (view.generationSpeed && view.generationSpeed.measuredAt >= speed.measuredAt)) return false;
  view.generationSpeed = speed;
  return true;
}

function renderLiveDetailsActivity(view: View): void {
  if (inspector.open && view.detailData) {
    refreshDetailsActivity(view.detailData, view.state, view.generationSpeed);
    syncContextControls(view);
  }
}

function onEvent(event: Wire): void {
  const type = str(event.type);
  if (type === "workbench-state-changed") { void workbenchState.refresh(); return; }
  if (type === "cli-live") { live.invalidate(str(event.id)); return; }
  if (type === "ready" || type === "engine") {
    if (type === "engine") {
      const status = object(event.engine);
      if (typeof status.online !== "boolean") return;
      if (recovering !== "transport") recovering = status.online && engine.online === false ? "engine" : false;
      engine = status;
      if (!status.online && recovering === "transport") {
        cancelBootstrap();
        bootError = "";
      }
      if (!status.online && current) {
        invalidateHistoryOnConnectionChange(current);
        current.liveMessageKeys.clear();
        current.liveKey = "";
        current.replyPhase = undefined;
        current.activitySettled = undefined;
        current.tools.clear();
        current.generationSpeed = undefined;
        renderLiveDetailsActivity(current);
      }
      updateConnection();
      if (status.online) void bootstrap(true);
      else void fetchSessions();
    }
    else if (recovering === "transport") {
      // The engine may have come online while the transport could not deliver the change.
      if (engine.online === false && object(event.engine).online === true) void bootstrap(true);
    }
    else if (recovering) return;
    else if (current && current === viewBeforeStreamOpen && engine.online !== false) void bootstrap(true);
    else if (!current || engine.online === false) void fetchSessions();
    if (type === "ready") viewBeforeStreamOpen = undefined;
    return;
  }
  if (type === "sessions") { void fetchSessions(); return; }
  const view = current;
  if (!view || event.sessionId !== view.session.id) return;
  if (view.status !== "ready" && view.status !== "loading") return;
  if (type === "extension_event") {
    if (event.name === "terminal_monitor_state") { background.monitor(object(event.data)); return; }
    if (event.name === "terminal_monitor_ended") { background.ended(object(event.data)); return; }
    if (event.name === "terminal_background_age") { background.shell(object(event.data)); return; }
    if (event.name === "omo.terminal.background") { background.shellRoster(object(event.data)); return; }
  }
  if (type === "generation_speed") {
    if (rememberGenerationSpeed(view, event.generationSpeed)) renderLiveDetailsActivity(view);
    return;
  }
  view.revision++;
  switch (type) {
    case "transcript_refresh_required":
      view.transcriptRefresh = {};
      if (!view.running) scheduleSnapshot(view);
      return;
    case "state_refresh_required":
      view.stateRefresh = {};
      view.pendingStateUnknown = true;
      scheduleSnapshot(view);
      return;
    case "agent_start":
    case "turn_start": {
      if (view.activitySettled) for (const [id, tool] of view.tools) if (tool.stage === "running") view.tools.delete(id);
      view.activitySettled = false;
      view.replyPhase = undefined;
      view.running = true;
      const turn = type === "turn_start" && str(event.turnId);
      if (turn) view.state = { ...view.state, currentTurnId: turn };
      break;
    }
    case "agent_end":
      view.replyPhase = undefined;
      if (event.willRetry === true) break;
      view.liveKey = "";
      view.activitySettled = true;
      scheduleSnapshot(view);
      break;
    case "agent_settled":
      view.running = false;
      view.liveKey = "";
      view.activitySettled = true;
      view.replyPhase = undefined;
      view.state = { ...view.state, currentTurnId: undefined };
      scheduleSnapshot(view);
      if (view.status === "ready" && inspector.open) {
        detailsTree?.invalidate();
        refreshVisibleDetails(view);
      }
      break;
    case "agent_idle":
      view.activitySettled = true;
      view.replyPhase = undefined;
      if (view.transcriptRefresh) {
        view.running = false;
        view.liveKey = "";
      }
      scheduleSnapshot(view);
      break;
    case "message_start":
    case "message_update":
    case "message_end":
      updateMessage(view, event, type);
      break;
    case "tool_execution_start":
    case "tool_execution_update":
    case "tool_execution_end": {
      const id = str(event.toolCallId);
      if (!id) break;
      const old = view.tools.get(id);
      if (old && old.stage !== "running" && type !== "tool_execution_end") return;
      const result = object(event.result ?? event.partialResult);
      let afterMessage = old?.afterMessage ?? null;
      if (!old) {
        const latest = view.messages.findLastIndex(({ message }) => message.role !== "toolResult");
        const tail = view.messages[latest];
        // With no earlier start or visible call, a late completion belongs
        // before the just-finished reply, not at the end of the next turn.
        afterMessage = type === "tool_execution_end" && tail?.message.role === "assistant" &&
          tail.message.stopReason === "stop" && view.liveMessageKeys.has(tail.key)
          ? view.messages.findLast(({ message }, index) => index < latest && message.role !== "toolResult")?.key ?? null
          : tail?.key ?? null;
      }
      view.tools.set(id, {
        id, name: str(event.toolName) || old?.name || "", args: event.args ?? old?.args, output: result.content ?? old?.output,
        afterMessage,
        ...(type === "tool_execution_end" && event.isError === false && result.genui !== undefined ? { genui: result.genui } : {}),
        stage: event.isError === true ? "error" : type === "tool_execution_end" ? "done" : "running",
      });
      break;
    }
    case "extension_ui_request":
      if (event.method === "notify") {
        const message = str(event.message), level = str(event.notifyType);
        view.extensionNotice = message ? { message, level, temporary: level === "info" || level === "success" || !level } : undefined;
      } else receiveRequest(view, event);
      break;
    case "ui_request_pending":
      receiveRequest(view, event.request);
      break;
    case "question_updated": {
      if (isRequest(event)) receiveRequest(view, event);
      else {
        const ids = [str(event.id), str(event.requestId)].filter(Boolean);
        const deadlineAtMs = num(event.deadlineAtMs);
        const remainingMs = num(event.remainingMs);
        if (!ids.length || (deadlineAtMs === undefined && remainingMs === undefined)) return;
        changeRequests(view, { type: "timing", ids, timing: {
          ...(deadlineAtMs === undefined ? {} : { deadlineAtMs }),
          ...(remainingMs === undefined ? {} : { remainingMs }),
        } });
      }
      break;
    }
    case "question_resolved":
    case "ui_request_resolved":
    case "extension_ui_resolved":
    case "extension_ui_request_resolved": {
      const ids = [event.id, event.requestId, event.uiRequestId].map(str).filter(Boolean);
      if (ids.length) changeRequests(view, { type: "resolve", ids });
      scheduleSnapshot(view);
      break;
    }
    case "compaction_start":
      view.compacting = true;
      break;
    case "compaction_end":
      view.compacting = false;
      if (!sessionMode.compactionEvent(view, event) && event.aborted !== true && str(event.errorMessage)) draftFor(view.session.id).error = str(event.errorMessage);
      if (event.aborted !== true && event.success !== false && !event.errorMessage && !event.error) resetTranscriptBinding(view);
      if (event.aborted !== true && !str(event.errorMessage) && inspector.open) {
        detailsTree?.invalidate();
        refreshVisibleDetails(view);
      }
      scheduleSnapshot(view);
      break;
    case "queue_update":
      view.queue = list(event.steering).length + list(event.followUp).length;
      if (inspector.open && overviewSelected()) loadDetailStats(view);
      else overviewDirty = true;
      detailsQueue?.activate(true);
      break;
    case "pending_input_update":
      scheduleSnapshot(view);
      if (inspector.open && overviewSelected()) loadDetailStats(view);
      else overviewDirty = true;
      detailsQueue?.activate(true);
      break;
    case "model_changed":
    case "service_tier_changed": {
      const previousModel = modelKey(object(view.state.model));
      if (event.model) view.state = { ...view.state, model: event.model };
      if (typeof event.thinkingLevel === "string") view.state = { ...view.state, thinkingLevel: event.thinkingLevel };
      if (typeof event.fastMode === "boolean") view.state = { ...view.state, fastMode: event.fastMode };
      renderLiveDetailsActivity(view);
      if (!previousModel || previousModel === modelKey(object(view.state.model))) {
        view.modelPreview = undefined;
        void loadOptions(view);
      } else refreshModelOptions(view, previousModel);
      scheduleSnapshot(view);
      break;
    }
    case "commands_changed":
    case "loaded_surfaces_changed":
      void loadOptions(view);
      break;
    case "auto_retry_start":
      view.activitySettled = false;
      view.replyPhase = undefined;
      view.running = true;
      break;
    case "auto_retry_end":
      scheduleSnapshot(view);
      break;
    case "session_replaced":
      view.extensionNotice = undefined;
      invalidateNativeBinding();
      resetRuntimeHistories();
      resetTranscriptBinding(view);
      view.status = "loading";
      view.running = false;
      view.compacting = false;
      view.activitySettled = undefined;
      view.state = {};
      view.requests.clear();
      view.queue = undefined;
      view.generationSpeed = undefined;
      resetProjectRules();
      renderLiveDetailsActivity(view);
      if (inspector.open) {
        detailsTree?.invalidate();
        refreshVisibleDetails(view);
      }
      scheduleSnapshot(view);
      break;
    case "transcript_write_failed":
    case "extension_error":
    case "retry_fallback_exhausted":
      draftFor(view.session.id).error = str(event.errorMessage) || str(event.error) || str(event.lastError) ||
        tr("本机引擎报告会话错误", "The local engine reported a session error.");
      break;
    case "session_closed":
    case "session_parked":
    case "session_released":
      if (!sessionTransitionPending(view.session.id)) markInactive(view);
      remember({ ...view.session, active: false, running: false });
      break;
    default: return;
  }
  renderView();
  renderMessages(view);
}

async function write(view: View, action: Action): Promise<Wire> {
  if (connection !== "online") throw new Error(tr("连接断开。重连后重试。", "Offline. Reconnect and try again."));
  if (railClosePending(view.session.id)) throw new Error(tr("正在关闭会话，请稍候。", "The session is closing. Wait for it to finish."));
  if (action.action !== "resume" && (view !== current || view.status !== "ready" || !view.session.active ||
    releases.get(view.session.id)?.status === "pending")) {
    throw new Error(tr("恢复会话后再试。", "Resume the session and try again."));
  }
  try {
    const data = await api.action(view.session.id, action);
    const session = parseSession(data.session);
    if (session) remember(session);
    return data;
  } catch (error) {
    if (error instanceof RequestError && (error.status === 401 || error.status === 403)) void bootstrap(true);
    throw error;
  }
}

async function answerRequest(view: View, id: string, answer: Answer): Promise<void> {
  const ids = [id, str(view.requests.get(id)?.requestId)].filter(Boolean);
  await write(view, { action: "answer", requestId: id, ...answer });
  changeRequests(view, { type: "resolve", ids });
  if (view === current) renderView();
  scheduleSnapshot(view);
}

function renderAttachments(): void {
  const view = current;
  const host = box("attachments");
  const draft = view && draftFor(view.session.id);
  host.hidden = !draft?.attachments.length || draft.commandMode;
  host.replaceChildren();
  if (!draft || !view) return;
  for (const attachment of draft.attachments) {
    const node = el("div", "attachment");
    if (attachment.kind === "image") {
      const thumb = el("img");
      thumb.alt = attachment.name;
      thumb.src = attachment.url;
      node.append(thumb);
    } else {
      const badge = el("span", "attachment-file", fileFormat(attachment.name));
      badge.setAttribute("aria-hidden", "true");
      node.append(badge);
    }
    const name = el("bdi", "attachment-name", attachment.name);
    name.title = attachment.name;
    const remove = button("×", () => {
      if (sending.has(view.session.id)) return;
      const index = draft.attachments.indexOf(attachment);
      draft.attachments = draft.attachments.filter(item => item !== attachment);
      draft.error = "";
      renderAttachments();
      renderView();
      const buttons = host.querySelectorAll("button");
      (buttons.item(Math.min(index, buttons.length - 1)) ?? (btn("attach").disabled ? prompt : btn("attach"))).focus();
    }, "button--quiet");
    remove.disabled = sending.has(view.session.id);
    remove.setAttribute("aria-label", tr(`移除附件：${attachment.name}`, `Remove attachment: ${attachment.name}`));
    const info = el("div", "attachment-info");
    info.append(name);
    if (attachment.kind === "file") info.append(el("span", "muted numerical", formatSize(attachment.file.size)));
    node.append(info, remove);
    host.append(node);
  }
}

function readImage(file: File, name: string, mimeType: string): Promise<Attachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const failed = () => reject(new Error(tr(`无法读取图片：${name}`, `Couldn't read image: ${name}`)));
    reader.addEventListener("error", failed, { once: true });
    reader.addEventListener("abort", failed, { once: true });
    reader.addEventListener("load", () => {
      const url = typeof reader.result === "string" ? reader.result : "";
      const prefix = `data:${mimeType};base64,`;
      if (!url.startsWith(prefix) || url.length <= prefix.length) { failed(); return; }
      const preview = new window.Image();
      preview.src = url;
      void preview.decode().then(() => {
        resolve({ kind: "image", file, name, url, source: { type: "image", mimeType, data: url.slice(prefix.length) } });
      }, failed);
    }, { once: true });
    reader.readAsDataURL(file.type === mimeType ? file : file.slice(0, file.size, mimeType));
  });
}

async function addFiles(files: readonly File[]): Promise<void> {
  const view = current;
  if (!files.length || !view || view.status !== "ready" || btn("attach").disabled || btn("attach").hidden) return;
  const draft = draftFor(view.session.id);
  draft.reading = true;
  renderView();
  const errors: string[] = [];
  for (const file of files) {
    if (draft.attachments.length >= COMPOSER_FILE_LIMIT) {
      errors.push(tr("最多添加 16 个附件。", "Attach up to 16 items.")); break;
    }
    const suffix = /\.(png|jpe?g|gif|webp)$/iu.exec(file.name)?.[1].toLowerCase();
    const type = isImageType(file.type) || !suffix ? file.type : `image/${suffix === "jpg" ? "jpeg" : suffix}`;
    const image = isImageType(type);
    const name = file.name || tr("粘贴的图片", "Pasted image");
    if (!file.size || file.size > (image ? 2_100_000 : COMPOSER_FILE_BYTES)) {
      errors.push(`${name} · ${!file.size ? tr("文件为空。", "Empty file.") : image
        ? tr("图片超过 2.1 MB。", "Image exceeds 2.1 MB.") : tr("文件超过 8 MiB。", "File exceeds 8 MiB.")}`);
      continue;
    }
    if (image && draft.attachments.filter(item => item.kind === "image").length >= 4) {
      errors.push(tr("最多添加 4 张图片。", "Attach up to 4 images.")); continue;
    }
    try {
      const item: Attachment = image ? await readImage(file, name, type) : { kind: "file", name, file };
      draft.attachments = [...draft.attachments, item];
    } catch (error) { errors.push(errorText(error)); }
  }
  draft.reading = false;
  draft.error = [...new Set(errors)].join(" ");
  if (view === current) { renderAttachments(); renderView(); }
}

async function sendPrompt(): Promise<void> {
  const view = current;
  if (!view || btn("send").disabled || btn("send").hidden) return;
  const id = view.session.id;
  const draft = draftFor(id);
  const old = draft.admission;
  const { text, attachments } = draft;
  // An unconfirmed write retains its original mode and fence for deduplication.
  const retry = old && old.text === text && old.attachments === attachments;
  const selectedMode = retry ? old.mode : view.running ? draft.mode : "prompt";
  const turn = retry ? old.turn : selectedMode === "prompt" ? "" : str(view.state.currentTurnId);
  const clientMessageId = retry ? old.id : newClientMessageId();
  draft.error = "";
  sending.add(id);
  renderView();
  renderAttachments();
  try {
    const authGeneration = api.authGeneration;
    const images: Image[] = [];
    const files: string[] = [];
    for (const attachment of attachments) {
      if (attachment.kind === "image") { images.push(attachment.source); continue; }
      if (view !== current || authGeneration !== api.authGeneration) {
        throw new Error(tr("会话已切换，附件未发送。", "Session changed. Attachments were not sent."));
      }
      if (!attachment.uploadedId) {
        const receipt = await api.request(`${sessionPath(id)}/attachments?${new URLSearchParams({ name: attachment.name })}`,
          attachment.file, AbortSignal.timeout(30_000), 201);
        if (typeof receipt.id !== "string" || receipt.name !== attachment.name || receipt.size !== attachment.file.size) {
          throw new Error(tr("未确认附件上传。", "Upload unconfirmed."));
        }
        attachment.uploadedId = receipt.id;
      }
      files.push(attachment.uploadedId);
    }
    if (authGeneration !== api.authGeneration) throw new Error(tr("连接已变更，消息未发送。", "Connection changed. Message not sent."));
    draft.admission = { id: clientMessageId, text, mode: selectedMode, turn, attachments };
    // Keep uncertain submissions in memory only; a reload is not a send retry.
    forgetComposerDraft(id, text);
    await write(view, {
      action: "prompt", message: text, mode: selectedMode, clientMessageId,
      ...(turn ? { expectedTurnId: turn } : {}),
      ...(images.length ? { images } : {}),
      ...(files.length ? { files } : {}),
    });
    draft.admission = undefined;
    if (draft.text === text) {
      draft.text = "";
      if (view === current && !draft.commandMode) prompt.value = "";
    }
    draft.attachments = draft.attachments.filter(attachment => !attachments.includes(attachment));
    scheduleSnapshot(view);
  } catch (error) {
    draft.error = tr(`未能发送：${errorText(error)}`, `Couldn't send: ${errorText(error)}`);
    if (error instanceof RequestError && error.status >= 400 && error.status < 500) {
      draft.admission = undefined;
      if (draft.text === text) saveComposerDraft(id, text);
      if (error.code === "attachment_not_found") for (const attachment of attachments) {
        if (attachment.kind === "file") attachment.uploadedId = undefined;
      }
    }
    scheduleSnapshot(view);
  } finally {
    sending.delete(id);
    if (view === current) { renderAttachments(); renderView(); }
  }
}

async function sendCommand(view: View): Promise<void> {
  if (btn("send-command").disabled || btn("send-command").hidden) return;
  const id = view.session.id;
  const draft = draftFor(id);
  const textField = draft.commandMode ? "commandText" : "text";
  const errorField = draft.commandMode ? "commandError" : "error";
  const text = draft[textField];
  const fail = (message: string) => { draft[errorField] = message; };
  const clear = () => {
    if (draft[textField] !== text) return;
    draft[textField] = "";
    if (current?.session.id === id && draft.commandMode === (textField === "commandText")) prompt.value = "";
  };
  draft.commandStatus = undefined;
  view.extensionNotice = undefined;
  const parsed = parseBuiltinInput(text);
  if (parsed.kind === "malformed" || parsed.kind === "tui-only") {
    fail(parsed.kind === "malformed" ? parsed.message
      : `${tr(`“/${parsed.name}”仅限本机 OmO 终端。`, `/${parsed.name} is available only in the local OmO terminal.`)} ${
        terminalCommandReason(parsed.name)} ${tr("输入未发送。", "Input was not sent.")}`);
    renderView();
    return;
  }
  if (parsed.kind === "builtin") {
    fail("");
    try {
      if (await runBuiltin(view, parsed.command, fail)) clear();
    } catch (error) {
      fail(tr(`命令失败：${errorText(error)}`, `Command failed: ${errorText(error)}`));
    }
    if (current?.session.id === id) renderView();
    return;
  }
  const [, invocation, args] = /^(\S+)(?:[ \t]+([^\r\n]*))?$/.exec(text) ?? [];
  if (!invocation || !commandToken.test(invocation) || /[\r\n]/.test(text)) {
    fail(tr("请输入单行 /命令 或 $技能，可附加参数。", "Enter a one-line /command or $skill, with optional arguments."));
    renderView();
    return;
  }
  const clientMessageId = draft.commandAdmission?.text === text ? draft.commandAdmission.id : newClientMessageId();
  draft.commandAdmission = { text, id: clientMessageId };
  fail("");
  sending.add(id);
  renderView();
  let response: Wire | undefined;
  try {
    response = await write(view, { action: "command", invocation, ...(args ? { arguments: args } : {}), clientMessageId });
    draft.commandAdmission = undefined;
    clear();
  } catch (error) {
    if (error instanceof RequestError && error.status >= 400 && error.status < 500) draft.commandAdmission = undefined;
    const code = error instanceof RequestError ? error.code : "";
    const label = code === "unknown_command" ? tr("未知命令", "Unknown command")
      : code === "session_busy" || code === "bridge_busy" ? tr("会话忙", "Session is busy")
        : code === "invalid_arguments" || code === "invalid_request" ? tr("命令输入无效", "Invalid command input")
          : tr("原生命令失败", "Native command failed");
    fail(tr(`${label}：${errorText(error)}`, `${label}: ${errorText(error)}`));
  } finally {
    sending.delete(id);
    if (invocation === "/mode") sessionMode.commandResult(view, response);
    if (current?.session.id === id) {
      renderView();
      scheduleSnapshot(current);
    }
  }
}

async function runBuiltin(view: View, command: BuiltinCommand, fail: (text: string) => void): Promise<boolean> {
  const id = view.session.id;
  const action = (value: Action, label: string) => runAction(view, value, label, fail);
  switch (command.name) {
    case "new":
      openChooser();
      return chooser.open;
    case "resume":
    case "sessions":
      historyOpener = "prompt";
      openCliHistory();
      return dialog("cli-history-dialog").open;
    case "name":
    case "rename":
      if (command.value !== undefined) return action({ action: "rename", name: command.value }, tr("重命名", "Rename"));
      btn("manage-button").click();
      manager.querySelector<HTMLInputElement>('[data-key="name"]')?.focus();
      return manager.open;
    case "session":
      openDetails();
      return inspector.open;
    case "settings":
    case "setting":
      btn("manage-button").click();
      manager.querySelector<HTMLElement>('[data-key="run-settings"]')?.focus();
      return manager.open;
    case "tree":
      openDetails("overview", prompt, "tree");
      return inspector.open;
    case "todo":
      openDetails("todo", prompt, "todo");
      return inspector.open;
    case "rules": {
      openDetails("todo", prompt);
      const rules = byId("runtime-instructions", HTMLDetailsElement);
      rules.open = true;
      const summary = rules.querySelector("summary");
      summary?.focus({ preventScroll: true });
      summary?.scrollIntoView({ block: "nearest" });
      return inspector.open;
    }
    case "tasks":
      openDetails("subagents", prompt);
      return inspector.open;
    case "dag":
      openDetails("dag", prompt, undefined, true);
      return inspector.open;
    case "help":
    case "hotkeys":
      await openCommandPicker(view, true);
      return commandDialog.open;
    case "reasoning":
    case "efforts": {
      const model = object(view.state.model);
      const level = str(view.state.thinkingLevel);
      if (!modelKey(model)) { fail(tr("没有已确认的模型。", "No model selected.")); return false; }
      if (!level || !Object.hasOwn(settingLabels, level)) { fail(tr("当前思考档未知。", "The current thinking level is unknown.")); return false; }
      if (command.name === "reasoning") {
        draftFor(id).commandStatus = { temporary: true, message: level === "off" ? tr("当前模型推理：关闭。", "Model reasoning: off.")
          : tr(`当前模型推理：开启（${level}）。`, `Model reasoning: on (${level}).`) };
        return true;
      }
      const reported = list(view.options.levels).map(str).filter(value => Object.hasOwn(settingLabels, value));
      const levels = reported.filter(value => value !== "off");
      if (!reported.length) { fail(tr("暂时无法读取可用思考档。", "Thinking levels are unavailable.")); return false; }
      if (model.reasoning === false || !levels.length) { fail(tr("当前模型不支持推理。", "This model does not support reasoning.")); return false; }
      if (reported.includes("off") && levels.length === 1) {
        fail(tr("此模型只能开启或关闭推理。", "This model can only turn reasoning on or off.")); return false;
      }
      draftFor(id).commandStatus = { temporary: true, message: tr(`当前档位：${level}。可用推理档：${levels.join("、")}。`,
        `Thinking: ${level}. Available levels: ${levels.join(", ")}.`) };
      return true;
    }
    case "fork":
      btn("web-branch-button").click();
      return dialog("branch-dialog").open;
    case "compact": {
      const completed = await action({ action: "compact", ...(command.instructions ? { instructions: command.instructions } : {}) },
        tr("压缩上下文", "Compact context"));
      if (completed) draftFor(id).commandStatus = { temporary: true, message: tr("上下文已压缩。", "Context compaction completed.") };
      return completed;
    }
    case "model": {
      if (!command.reference) {
        if (usesComposeOptionsPopover() && !sel("model").disabled) setComposeOptions(true);
        sel("model").focus();
        if (document.activeElement === sel("model")) {
          try { sel("model").showPicker?.(); } catch (error) { if (!(error instanceof DOMException)) throw error; }
          return true;
        }
        fail(tr("没有可选模型。", "No models available."));
        return false;
      }
      const matches = list(view.options.models).map(object).filter(model =>
        [str(model.id), `${str(model.provider)}/${str(model.id)}`].includes(command.reference ?? ""));
      if (matches.length === 1) return action({ action: "model", provider: str(matches[0].provider), modelId: str(matches[0].id) },
        tr("切换模型", "Change model"));
      fail(matches.length ? tr("多个模型同名，请用 provider/model。", "Duplicate model name. Use provider/model.")
        : tr("找不到此模型。用 /model 查看列表。", "Model not found. Use /model to list available models."));
      return false;
    }
    case "thinking": {
      if (!command.level) {
        if (usesComposeOptionsPopover() && !sel("thinking").disabled) setComposeOptions(true);
        sel("thinking").focus();
        if (document.activeElement === sel("thinking")) {
          try { sel("thinking").showPicker?.(); } catch (error) { if (!(error instanceof DOMException)) throw error; }
          return true;
        }
        fail(tr("没有可选思考档。", "No thinking levels available."));
        return false;
      }
      if (!list(view.options.levels).includes(command.level)) {
        fail(tr("此模型不支持这个思考档。", "This model does not support that thinking level."));
        return false;
      }
      return action({ action: "thinking", level: command.level }, tr("切换思考档", "Change thinking level"));
    }
    case "fast":
      if (typeof view.state.fastMode !== "boolean") { fail(tr("此模型没有快速模式。", "Fast mode is unavailable for this model.")); return false; }
      return action({ action: "fast", enabled: command.mode ? command.mode === "on" : !view.state.fastMode }, tr("切换快速模式", "Change fast mode"));
    case "clone":
    case "copy":
      writes.add(id);
      renderView();
      try {
        if (command.name === "copy") {
      const { text } = await api.request(`${sessionPath(id)}/last-assistant`, undefined, view.reads.signal);
      if (view !== current) return false;
          if (typeof text !== "string" || !text) { fail(tr("没有可复制的助手消息。", "No assistant message to copy.")); return false; }
          if (!navigator.clipboard) { fail(tr("浏览器无法访问剪贴板。", "The browser can't access the clipboard.")); return false; }
          await navigator.clipboard.writeText(text);
          draftFor(id).commandStatus = { temporary: true, discard: true, message: tr("已复制上一条回复。", "Copied the last assistant reply.") };
          return true;
        }
        const data = await api.request(`${sessionPath(id)}/branches`, { kind: "clone" });
        if (data.cancelled === true) { fail(tr("原生引擎取消了复制。", "OmO cancelled the clone.")); return false; }
        const session = parseSession(data.session);
        if (!session) throw new Error(tr("本机服务没有返回新会话。", "The local service did not return a new session."));
        if (view === current) enterBranch(session, "", { kind: "web", id, name: view.session.name });
        else remember(session);
        return true;
      } finally {
        writes.delete(id);
      }
  }
}

function submitComposer(): void {
  if (!current || current.status !== "ready" || !current.session.active || sessionTransitionPending(current.session.id)) return;
  const draft = draftFor(current.session.id);
  if (draft.commandMode || composerCommand(draft.text)) void sendCommand(current);
  else void sendPrompt();
}

async function runAction(view: View, action: Action, label: string, onError: (text: string, error?: unknown) => void, after?: (data: Wire) => void): Promise<boolean> {
  const id = view.session.id;
  if (writes.has(id) || sessionTransitionPending(id)) return false;
  writes.add(id);
  onError("");
  renderView();
  manager.setAttribute("aria-busy", "true");
  inspector.setAttribute("aria-busy", "true");
  try {
    const data = await write(view, action);
    if (view !== current) return true;
    if (action.action === "compact" && object(data.result).success === false) {
      throw new Error(object(data.result).aborted ? tr("已取消", "Cancelled") : tr("原生压缩失败", "Native compaction failed"));
    }
    after?.(data);
    if (action.action === "navigate") {
      if (object(data.result).cancelled === true) return false;
      resetRuntimeHistories();
      detailsLifecycle.cancel("branch", "memory");
      branchData = undefined;
      memoryData = undefined;
      detailsTree?.invalidate();
      resetTranscriptBinding(view);
      const editor = str(object(data.result).editorText);
      if (editor) {
        const draft = draftFor(id);
        draft.text = editor;
        if (!draft.commandMode) prompt.value = editor;
      }
    }
    if (action.action === "resume") view.status = "loading";
    if (action.action === "model" || action.action === "thinking") view.modelPreview = undefined;
    await snapshot(view, action.action === "resume" || action.action === "navigate");
    if (view !== current) return true;
    if (action.action === "resume") void loadOptions(view);
    if (manager.open) renderManager(view);
    if (inspector.open && action.action !== "abort") refreshVisibleDetails(view);
    return true;
  } catch (error) {
    if (action.action === "resume" && rail.has(id)) {
      railFailures.set(id, tr(`恢复失败：${errorText(error)}`, `Resume failed: ${errorText(error)}`));
      renderSessions();
    }
    if (view === current) onError(tr(`${label}失败：${errorText(error)}`, `${label} failed: ${errorText(error)}`), error);
    return false;
  } finally {
    writes.delete(id);
    manager.removeAttribute("aria-busy");
    inspector.removeAttribute("aria-busy");
    if (view === current) renderView();
  }
}

function openChooser(): void {
  if (connection !== "online" || !workspaces.length || chooser.open) return;
  follow.stop();
  const cwd = sel("new-cwd");
  cwd.replaceChildren(...workspaces.map(root => option(root, root)));
  cwd.value = nextCreationDirectory || current?.session.cwd || workspaces[0] || "";
  const chooseDirectory = workspaces.length > 1;
  box("new-cwd-field").hidden = !chooseDirectory;
  box("new-cwd-fixed").hidden = chooseDirectory;
  box("new-cwd-path").textContent = cwd.value;
  inp("new-name").value = "";
  notice(box("new-error"));
  chooser.showModal();
  if (!chooseDirectory) inp("new-name").focus();
}

async function createWebSession(cwd: string, name?: string, expectedStatus?: 201): Promise<Session> {
  const data = await api.request("/api/sessions", { cwd, ...(name ? { name } : {}) }, undefined, expectedStatus);
  const session = parseSession(data.session);
  if (!session || session.cwd !== cwd) throw new Error(tr("未收到对应目录的会话。", "No session returned for this workspace."));
  return session;
}

async function createSession(): Promise<void> {
  if (createPending || connection !== "online") return;
  const cwd = sel("new-cwd").value;
  if (!workspaces.includes(cwd)) return;
  const name = inp("new-name").value.trim();
  if (name.length > 120) { notice(box("new-error"), tr("会话名称不能超过 120 个字符。", "Keep the session name to 120 characters or fewer.")); return; }
  createPending = true;
  btn("create").disabled = true;
  notice(box("new-error"));
  try {
    const session = await createWebSession(cwd, name);
    nextCreationDirectory = "";
    remember(session);
    if (!follow.active) {
      if (chooser.open) chooser.close();
      openSession(session.id);
    }
  } catch (error) {
    notice(box("new-error"), tr(`创建失败：${errorText(error)}`, `Couldn't create session: ${errorText(error)}`));
    if (error instanceof RequestError && (error.status === 401 || error.status === 403)) void bootstrap(true);
  } finally {
    createPending = false;
    updateConnection();
  }
}

async function releaseToCli(view: View): Promise<void> {
  const id = view.session.id;
  if (view !== current || !manager.open || releases.get(id)?.status === "pending" || handoffUnavailable(view)) return;
  const attempt: Release = { status: "pending" };
  releases.set(id, attempt);
  view.history?.invalidate();
  renderView();
  renderMessages(view);
  box("manage-handoff-status").focus();
  const selected = () => current?.session.id === id ? current : undefined;
  const ownsFocus = () => manager.open || document.activeElement === btn("manage-button") ||
    box("composer-shell").contains(document.activeElement);
  const finish = (target: View, focus: string) => {
    const shouldFocus = ownsFocus();
    markInactive(target);
    target.error = "";
    if (manager.open) manager.close();
    renderView();
    if (shouldFocus && !document.querySelector("dialog:modal")) box(focus).focus();
  };
  try {
    const { session, command } = await api.handoff(id);
    if (releases.get(id) !== attempt) return;
    releases.set(id, { status: "released", command });
    remember(session);
    const target = selected();
    if (target) finish(target, "handoff-title");
  } catch (error) {
    if (releases.get(id) !== attempt) return;
    const uncertain = !(error instanceof RequestError) || error.status >= 500 || error.code === "session_not_open";
    const message = tr(`无法转到 CLI：${errorText(error)}`, `Couldn't switch to the CLI: ${errorText(error)}`);
    const target = selected();
    if (uncertain || (target && !target.session.active)) {
      releases.set(id, { status: "uncertain", error: message });
      const session = target?.session ?? sessions.get(id);
      if (session) remember({ ...session, active: false, running: false });
      if (target) finish(target, "session-error");
      void fetchSessions();
    } else {
      releases.set(id, { status: "failed", error: message });
      if (target) {
        renderView();
        renderMessages(target);
        if (manager.open && document.activeElement === box("manage-handoff-status")) box("manage-handoff-error").focus();
      }
    }
    if (error instanceof RequestError && (error.status === 401 || error.status === 403)) void bootstrap(true);
  }
}

function renderManager(view: View): void {
  const body = box("manage-body");
  const previously = document.activeElement;
  const focusedKey = previously instanceof HTMLElement && manager.contains(previously) ? previously.dataset.key : undefined;
  const id = view.session.id;
  const fail = (message: string) => notice(box("manage-error"), message);
  const name = el("input");
  name.type = "text";
  name.required = true;
  name.maxLength = 120;
  name.value = view.session.name;
  name.dataset.key = "name";
  const rename = el("form", "manage-inline");
  const save = el("button", "button", tr("保存", "Save"));
  save.type = "submit";
  save.dataset.write = "";
  save.dataset.key = "save";
  rename.append(field(tr("会话名称", "Session name"), name), save);
  rename.addEventListener("submit", event => {
    event.preventDefault();
    const value = name.value.trim();
    if (!value) { fail(tr("请输入会话名称。", "Enter a session name.")); return; }
    if (value !== view.session.name) void runAction(view, { action: "rename", name: value }, tr("重命名", "Rename"), fail);
  });

  const row = (label: string, key: string, action: Action, disabled = false) => {
    const control = button(label, () => void runAction(view, action, label, fail));
    control.dataset.key = key;
    control.dataset.write = "";
    control.disabled = disabled || connection !== "online";
    return control;
  };
  box("manage-status").replaceChildren(
    row(view.session.archived ? tr("取消归档", "Unarchive") : tr("归档", "Archive"), "archive", { action: "archive", enabled: !view.session.archived }),
    row(view.session.settled ? tr("重新标为未结清", "Mark as open") : tr("标为已结清", "Mark as done"), "settle", { action: "settle", enabled: !view.session.settled }),
  );
  const flags = box("manage-runtime-flags");
  flags.replaceChildren();
  const fast = view.state.fastMode;
  const auto = view.state.autoCompactionEnabled;
  if (typeof fast === "boolean") flags.append(row(fast ? tr("关闭快速模式", "Turn off fast mode") : tr("开启快速模式", "Turn on fast mode"),
    "fast", { action: "fast", enabled: !fast }));
  if (typeof auto === "boolean") flags.append(row(auto ? tr("关闭自动压缩", "Turn off auto-compaction") : tr("开启自动压缩", "Turn on auto-compaction"),
    "auto", { action: "autoCompaction", enabled: !auto }));
  flags.hidden = !flags.childElementCount;
  const compactForm = el("form", "manage-inline");
  const instructions = el("input");
  instructions.type = "text";
  instructions.maxLength = 6000;
  instructions.dataset.key = "instructions";
  const compact = el("button", "button", tr("压缩上下文", "Compact context"));
  compact.type = "submit";
  compact.dataset.write = "";
  compact.dataset.idle = "";
  compact.dataset.key = "compact";
  compact.disabled = connection !== "online" || view.running || view.compacting;
  compactForm.append(field(tr("压缩说明（选填）", "Instructions (optional)"), instructions), compact);
  compactForm.addEventListener("submit", event => {
    event.preventDefault();
    if (view.running || view.compacting || writes.has(id)) { fail(tr("等本轮结束后再压缩。", "Wait for this turn to finish before compacting.")); return; }
    const value = instructions.value.trim();
    void runAction(view, { action: "compact", ...(value ? { instructions: value } : {}) }, tr("压缩上下文", "Compact context"), fail);
  });
  box("manage-compact-slot").replaceChildren(compactForm);
  save.disabled = connection !== "online";
  body.replaceChildren(rename);
  if (focusedKey && !previously?.isConnected) {
    [...manager.querySelectorAll<HTMLElement>("[data-key]")].find(node => node.dataset.key === focusedKey)?.focus();
  }
}

let commandRequest: AbortController | undefined;
let commandOptions: readonly Wire[] = [];

const extraEntries = [
  { id: "prompt-library-button", surface: "prompts", owner: promptLibrary, slot: "prompt-library-slot" },
] as const;
let promptLibraryView: View | undefined;

const acpNative = mountAcpNative({
  request: (path, body, signal) => api.request(path, body, signal),
  readOptions: (path, signal) => api.request(path, undefined, signal),
  onAccepted: (_surface, sessionId) => {
    const view = current;
    if (view?.session.id === sessionId && view.status === "ready" && inspector.open) loadDetails(view, true);
  },
});
const contextControls = mountContextControls(box("runtime-context-controls"), {
  request: (path, body, signal) => api.request(path, body, signal),
});

function extraSession(view: View | undefined): view is View {
  return Boolean(view && view === current && view.status === "ready" && view.session.active && !view.session.archived && !follow.active);
}

function requestMode(id: string, value?: SessionModeId, signal?: AbortSignal) {
  return api.request(`${sessionPath(id)}/extra`, { surface: "mode", input: value ? { value } : {} }, signal);
}

async function freshSession(view: View, value: SessionModeId, valid: () => boolean) {
  const { id, cwd } = view.session;
  // A sessions SSE refresh can publish the new ID before the create response arrives.
  const existing = new Set(sessions.keys());
  if (createPending || !hasDirectory(cwd)) throw new Error(tr("暂时无法新建会话。", "Cannot create a session right now."));
  createPending = true;
  btn("create").disabled = true;
  writes.add(id);
  renderView();
  const idle = () => valid() && nativeExtraManagement && extraSession(view) && view.session.cwd === cwd && hasDirectory(cwd)
    && !view.pendingStateUnknown && !view.session.running && extensionAvailability(view, true) === "ready";
  let created: Session | undefined;
  try {
    const session = await createWebSession(cwd, undefined, 201);
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu.test(session.id) || session.id === id ||
        existing.has(session.id) || rail.has(session.id) || drafts.has(session.id) ||
        !session.active || session.archived || session.running) {
      throw new Error(tr("未确认新的空闲会话，请核对列表。", "New idle session not confirmed. Check the session list."));
    }
    created = session;
    configuringFresh = session.id;
    writes.add(session.id);
    if (!idle()) throw new Error(tr("原会话不再空闲，未设置模式。", "Original session no longer idle. Mode not set."));
    const receipt = await requestMode(session.id, value);
    const result = object(receipt.result);
    if (result.restartRequired === true) throw new Error(tr("新会话由 --session-mode 固定。", "New session locked by --session-mode."));
    if (receipt.ok !== true || result.mode !== value) {
      throw new Error([tr("未确认所选模式。", "Selected mode not confirmed."), str(receipt.code)].filter(Boolean).join(" "));
    }
    const activate = idle() && !sessionTransitionPending(session.id);
    writes.delete(session.id);
    configuringFresh = undefined;
    remember(sessions.get(session.id) ?? session);
    if (activate && valid()) openSession(session.id, true);
    else { rail.open(session); renderSessions(); }
  } catch (error) {
    if (created) {
      railFailures.set(created.id, tr("模式未确认，请核对。", "Mode unconfirmed. Check before sending."));
      remember(sessions.get(created.id) ?? created);
      rail.open(created);
      renderSessions();
    }
    if (!valid()) return;
    if (error instanceof RequestError && (error.status === 401 || error.status === 403)) void bootstrap(true);
    const prefix = created ? tr("新会话已创建，见侧栏。", "Session created. See the sidebar.")
      : tr("新建未确认，请先核对会话列表。", "Creation unconfirmed. Check the session list first.");
    throw new Error(`${prefix} ${errorText(error)}`);
  } finally {
    if (created) writes.delete(created.id);
    configuringFresh = undefined;
    writes.delete(id);
    createPending = false;
    btn("create").disabled = connection !== "online" || !workspaces.length;
    if (current?.session.id === id) renderView();
  }
}

function renderExtraEntries(view: View | undefined): void {
  const shown = extraSession(view) && nativeExtraManagement;
  for (const { id, owner } of extraEntries) {
    const origin = btn(id);
    origin.hidden = !shown;
    if (!shown && owner === promptLibrary && promptLibrary.open) promptLibrary.close();
  }
  box("session-extra").hidden = !shown;
  sessionMode.sync(shown ? {
    key: view, availability: () => view.pendingStateUnknown || view.session.running ? "busy" : extensionAvailability(view),
    fresh: (value, valid) => freshSession(view, value, valid),
    compact: async () => {
      const { id, cwd } = view.session;
      writes.add(id);
      renderView();
      try {
        const data = await api.action(id, { action: "compact" });
        const result = object(data.result);
        const session = parseSession(data.session);
        if (result !== data.result || session?.id !== id || session.cwd !== cwd || result.success === false || result.aborted || result.error || result.errorMessage) {
          throw new Error(str(result.errorMessage) || str(result.error) || tr("请核对原生压缩结果。", "Check the Native compaction result."));
        }
        if (current === view) {
          scheduleSnapshot(view);
          if (inspector.open) refreshVisibleDetails(view);
        }
      } catch (error) {
        if (current === view && error instanceof RequestError && (error.status === 401 || error.status === 403)) void bootstrap(true);
        throw error;
      } finally {
        writes.delete(id);
        if (current?.session.id === id) renderView();
      }
    },
    request: async (value, signal) => {
      const id = view.session.id;
      if (value) { writes.add(id); renderView(); }
      try {
        const data = await requestMode(id, value, signal);
        if (value && current === view && data.ok === true && object(data.result).changed === true) scheduleSnapshot(view);
        return data;
      } catch (error) {
        if (view === current && !signal?.aborted && error instanceof RequestError && (error.status === 401 || error.status === 403)) {
          void bootstrap(true);
        }
        throw error;
      } finally {
        if (value) {
          writes.delete(id);
          if (current?.session.id === id) renderView();
        }
      }
    },
  } : undefined);
}

function openExtraEntry({ id, surface, owner, slot }: typeof extraEntries[number]): void {
  const view = current;
  if (!nativeExtraManagement || !extraSession(view) || sessionTransitionPending(view.session.id)) return;
  const command = getExtraExtensionCommand(surface);
  if (!command) return;
  const owningView = () => owner.open;
  if (owner === promptLibrary && !promptLibrary.open) {
    promptLibraryView = view;
    promptLibrary.showModal();
  }
  if (!owningView()) return;
  const origin = btn(id);
  extensionPanel.open({ invocation: surface, native: true, command, origin, owner, slot: box(slot),
    isCurrent: () => extraSession(view) && owningView() && !origin.hidden,
    availability: () => extensionAvailability(view), send: async ({ input }, signal) => {
      const data = await api.request(`${sessionPath(view.session.id)}/extra`, { surface, input }, signal);
      if (view === current && !signal?.aborted && data.ok === true && object(data.result).changed === true) scheduleSnapshot(view);
      return data;
    } });
}

function syncAcpEntries(view: View | undefined): void {
  syncContextControls(view);
  const selected = inspector.querySelector('[role="tab"][aria-selected="true"]')?.id;
  const tab = selected === "runtime-open-subagents" ? "agents" : selected === "runtime-open-dag" ? "dag" :
    selected === "runtime-open-capabilities" ? "tools" : undefined;
  acpNative.sync(inspector.open && extraSession(view) && tab && !peekDetails ? {
    sessionId: view.session.id, viewKey: view, tab, availability: extensionAvailability(view),
  } : undefined);
}

function syncContextControls(view: View | undefined): void {
  const overview = btn("runtime-open-overview").getAttribute("aria-selected") === "true";
  contextControls.sync(inspector.open && overview && extraSession(view) && !peekDetails && view.detailData ? {
    sessionId: view.session.id, viewKey: view.session.id,
    availability: extensionAvailability(view), extraManagement: nativeExtraManagement, composition: nativeContextComposition,
    ...projectOverviewContext(view.detailData, view.state),
  } : undefined);
}

function extensionAvailability(view: View, ownsWrite = false) {
  if (!navigator.onLine) return "offline";
  if (connection !== "online") return connection;
  const id = view.session.id;
  if (current !== view || view.status !== "ready" || !view.session.active || view.session.archived ||
      sessionTransitionPending(id) || follow.active) return "unavailable";
  if (view.running || view.compacting || view.queue || view.requests.size || sending.has(id) || (!ownsWrite && writes.has(id))) return "busy";
  return "ready";
}

async function executeExtension(view: View, action: Omit<ExtensionRun, "input"> & { readonly input: Wire }, signal?: AbortSignal): Promise<Wire> {
  const id = view.session.id;
  writes.add(id);
  renderView();
  let data: Wire | undefined;
  try {
    data = await api.request(`${sessionPath(id)}/actions`, action, signal);
    if (view === current && !signal?.aborted) {
      const session = parseSession(data.session);
      if (session) remember(session);
      if (object(object(data.result).extension).ok === true) scheduleSnapshot(view);
    }
    return data;
  } catch (error) {
    if (view === current && error instanceof RequestError && (error.status === 401 || error.status === 403)) void bootstrap(true);
    throw error;
  } finally {
    writes.delete(id);
    if (action.invocation === "/mode" && action.input.value) sessionMode.commandResult(view, data, str(action.input.value));
    if (current?.session.id === id) renderView();
  }
}

function appendToDraft(sessionId: string, text: string, focusComposer = true): boolean {
  const view = current;
  if (!extraSession(view) || view.session.id !== sessionId || sessionTransitionPending(sessionId) || prompt.disabled) return false;
  const draft = draftFor(sessionId);
  if (composerCommand(draft.text) || draft.text.length + text.length + 2 > 200_000) return false;
  draft.text += draft.text ? `\n\n${text}` : text;
  saveComposerDraft(sessionId, draft.text);
  if (focusComposer && inspector.matches(":modal")) closeDetails(false);
  showCommandMode(view, false, focusComposer);
  if (focusComposer) prompt.setSelectionRange(draft.text.length, draft.text.length);
  return true;
}

function showCommandMode(view: View, enabled: boolean, focus = true): void {
  if (view !== current) return;
  const draft = draftFor(view.session.id);
  draft.commandMode = enabled;
  prompt.value = enabled ? draft.commandText : draft.text;
  renderAttachments();
  renderView();
  if (focus) prompt.focus();
}

function insertCommand(view: View, invocation: string): void {
  if (view !== current || !commandToken.test(invocation)) return;
  const draft = draftFor(view.session.id);
  const [head = ""] = draft.commandText.split(/\s/, 1);
  const rest = commandToken.test(head) ? draft.commandText.slice(head.length) : "";
  draft.commandText = `${invocation}${rest || " "}`;
  draft.commandError = "";
  if (commandDialog.open) commandDialog.close();
  if (manager.open) manager.close();
  if (inspector.matches(":modal")) closeDetails(false);
  showCommandMode(view, true);
  prompt.setSelectionRange(invocation.length + 1, invocation.length + 1);
}

function renderCommandOptions(view: View): void {
  const results = box("command-list");
  const management = box("command-management-list");
  const focused = document.activeElement;
  const focusedList = focused && (management.contains(focused) ? management : results.contains(focused) ? results : undefined);
  const invocationToRestore = focused instanceof HTMLButtonElement && focusedList ? focused.dataset.invocation : undefined;
  let restored: HTMLButtonElement | undefined;
  const query = inp("command-search").value.trim().toLocaleLowerCase();
  const managementRows: HTMLLIElement[] = [];
  const nodes = commandOptions.flatMap(command => {
    const invocation = str(command.invocation);
    // ACP lives in Agents, DAG and Tools. Keep slash compatibility for an
    // explicit search, without presenting it as a default Web action.
    if (!query && (invocation === "/acp-model" || invocation === "/subagent-model" ||
        (nativeExtraManagement && (invocation === "/auto-compact" || invocation === "/mode" || extraEntries.some(entry => invocation === `/${entry.surface}`))))) return [];
    const description = str(command.description);
    const source = str(command.source);
    const installed = installedExtension(command);
    const title = installed && tr(...installed.label);
    const sourceLabel = source === "builtin" ? tr("内置命令", "Built-in") : source === "skill" ? tr("技能", "Skill")
      : source === "prompt" ? tr("提示模板", "Prompt template") : tr("扩展", "Extension");
    if (!commandToken.test(invocation) || ![invocation, title, description, sourceLabel, source].join(" ").toLocaleLowerCase().includes(query)) return [];
    const raw = () => insertCommand(view, invocation);
    const makeEntry = (label: string, style: string, list: HTMLElement) => {
      const entry = button(label, () => {
        if (view !== current || !commandDialog.open) return;
        if (!installed) { raw(); return; }
        extensionPanel.open({ invocation, command: installed, origin: entry, owner: commandDialog, raw,
          isCurrent: () => view === current && commandDialog.open, availability: () => extensionAvailability(view),
          send: (action, signal) => executeExtension(view, action, signal) });
      }, style);
      entry.dataset.invocation = invocation;
      if (list === focusedList && invocation === invocationToRestore) restored = entry;
      return entry;
    };
    if (title && !query) {
      const row = el("li");
      row.append(makeEntry(title, "command-management-entry", management));
      managementRows.push(row);
    }
    const row = el("li", "stack stack--tight");
    const insert = makeEntry(invocation, `button--quiet path${installed ? " command-extension-entry" : ""}`, results);
    insert.setAttribute("aria-label", installed ? tr(`打开 ${invocation} · ${title}`, `Open ${invocation} · ${title}`)
      : tr(`插入命令：${invocation}`, `Insert command: ${invocation}`));
    row.append(insert, el("p", "small muted break", [title || sourceLabel, description].filter(Boolean).join(" · ")));
    return [row];
  });
  const terminalLabel = tr("仅限本机终端", "Native terminal only");
  for (const name of terminalOnlyCommands) {
    const invocation = `/${name}`;
    const reason = terminalCommandReason(name);
    if (!`${invocation} ${terminalLabel} ${reason}`.toLocaleLowerCase().includes(query)) continue;
    const row = el("li", "stack stack--tight");
    row.append(el("code", "path", invocation), el("p", "small muted break", `${terminalLabel} · ${reason}`));
    nodes.push(row);
  }
  management.replaceChildren(...managementRows);
  box("command-management").hidden = !managementRows.length;
  results.replaceChildren(...nodes);
  results.hidden = !nodes.length;
  restored?.focus({ preventScroll: true });
  notice(box("command-status"), commandRequest ? tr("正在读取命令…", "Reading commands…") : nodes.length ? "" : query ? tr("没有匹配的命令。", "No matching commands.")
    : tr("此会话没有可用命令。", "This session has no listed commands."));
}

async function openCommandPicker(view: View, help = false): Promise<void> {
  if (commandDialog.open || btn("command-picker").disabled) return;
  commandRequest?.abort();
  extensionPanel.reset();
  const request = commandRequest = new AbortController();
  commandOptions = commandCatalog([]);
  const filter = inp("command-search");
  const shortcuts = byId("command-shortcuts", HTMLDetailsElement);
  shortcuts.open = help;
  filter.value = "";
  box("command-list").replaceChildren();
  box("command-list").hidden = true;
  notice(box("command-error"));
  commandDialog.showModal();
  renderCommandOptions(view);
  if (help) shortcuts.querySelector("summary")?.focus();
  const live = () => !request.signal.aborted && commandDialog.open && view === current;
  try {
    const data = await api.request(`${sessionPath(view.session.id)}/options`, undefined, request.signal);
    if (!live()) return;
    commandOptions = commandCatalog(data.commands);
  } catch (error) {
    if (!live()) return;
    notice(box("command-error"), tr(`无法读取扩展命令：${errorText(error)}。内置命令仍可用。`,
      `Couldn't load extension commands: ${errorText(error)}. Built-in commands remain available.`));
  } finally {
    if (commandRequest === request) commandRequest = undefined;
    if (live()) renderCommandOptions(view);
  }
}

const detailsLifecycle = createDetailsLifecycle(() => inspector.open);
const detailsTabMarker = bindDetailsTabMarker(inspector, box("runtime-shortcuts"));
let detailsTree: ReturnType<typeof createDetailsTree> | undefined;
let detailsQueue: ReturnType<typeof createDetailsQueue> | undefined;
let overviewDirty = false;
let branchData: Wire | undefined;
let memoryData: Wire | undefined;
let nativeData: { tasks: Wire; dag: Wire; memory: Wire; taskIndex: ReturnType<typeof runtimeTaskIndex>; snapshot?: Wire;
  childTranscript?: boolean } | undefined;
const taskOutput = createTaskOutput();
const taskReaderDialog = dialog("task-reader-dialog");
const taskReader = floatingTaskReader(taskReaderDialog, {
  title: box("task-reader-title"), model: box("task-reader-model"), state: box("task-reader-state"),
  host: box("task-reader-content"), closeButton: btn("task-reader-close"),
}, compactInspector,
  () => {
    const tab = inspector.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    return tab?.getClientRects().length ? tab : btn("details-button").hidden ? box("conversation") : btn("details-button");
  });
taskReaderDialog.addEventListener("close", syncDetailsPresentation);
const taskControls = createTaskControls();
const canManageTask = (path: string) => Boolean(current &&
  current.status === "ready" && current.session.active && !current.session.archived && connection === "online" &&
  !sessionTransitionPending(current.session.id) && sessionPath(current.session.id) === path);
const background = createBackground(box("runtime-background"), api);
type DagScope = "current" | "history";
type DagTarget = { readonly scope: DagScope; readonly key: string; readonly node: number; readonly taskKey: string; readonly label: string };
const observedDagNodes = { current: new Map<string, readonly DagTarget[]>(), history: new Map<string, readonly DagTarget[]>() };
type DagPresentation = {
  readonly node?: number;
  readonly focus?: string;
  readonly textOpen: boolean;
  readonly scroll: readonly [left: number, top: number];
};
const dagPresentations = new WeakMap<HTMLElement, DagPresentation>();
let dagReveal: DagTarget | undefined;
let dagJumpError = false;
let detailsOpener: HTMLElement | undefined;
let peekDetails = false;
type DetailReveal = "tree" | "todo";
let detailReveal: DetailReveal | undefined;
let capabilitiesAttempted = false;
const detailsTabs = () => [...inspector.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
const capabilitiesSelected = () => !box("runtime-capabilities").hidden;
const overviewSelected = () => !box("runtime-metrics").hidden;
const branchSelected = () => !box("runtime-todo").hidden;
const backgroundSelected = () => !box("runtime-background").hidden;
const memoryDisclosure = () => byId("runtime-memory-branch", HTMLDetailsElement);
const nativePanel = () => !box("runtime-subagent").hidden ? "tasks" : !box("runtime-dag").hidden ? "dag"
  : branchSelected() && memoryDisclosure().open ? "memory" : undefined;
const historyKinds = ["todo", "dag"] as const;
type RuntimeHistory = typeof historyKinds[number];
const historyReadKind = (kind: RuntimeHistory) => kind === "todo" ? "todoHistory" : "dagHistory";
const historyDisclosure = (kind: RuntimeHistory) => byId(`runtime-${kind}-history`, HTMLDetailsElement);
const historyBody = (kind: RuntimeHistory) => historyDisclosure(kind).querySelector<HTMLElement>(".fold-body")!;
const historyVisible = (kind: RuntimeHistory) => inspector.open && !box(`runtime-${kind}`).hidden && historyDisclosure(kind).open;

function resetRuntimeHistory(kind: RuntimeHistory): void {
  if (kind === "dag" && dagReveal?.scope === "history") dagReveal = undefined;
  detailsLifecycle.cancel(historyReadKind(kind));
  if (kind === "dag") detailsLifecycle.cancel("dagHistoryRows");
  const disclosure = historyDisclosure(kind);
  const summary = disclosure.querySelector("summary");
  if (historyBody(kind).contains(document.activeElement) && summary?.getClientRects().length) {
    summary.focus({ preventScroll: true });
  }
  disclosure.open = false;
  historyBody(kind).replaceChildren();
}

function resetDagAssociations(): void {
  observedDagNodes.current.clear();
  observedDagNodes.history.clear();
  dagReveal = undefined;
  if (dagJumpError) {
    notice(box("details-error"));
    dagJumpError = false;
  }
}

function resetRuntimeHistories(): void {
  for (const kind of historyKinds) resetRuntimeHistory(kind);
  resetDagAssociations();
}

function invalidateNativeBinding(): void {
  background.unavailable();
  taskOutput.reset();
  taskReader.close();
  taskControls.reset();
  detailsLifecycle.cancel("runtime", "dag", "activity");
  nativeData = undefined;
  resetDagAssociations();
  if (!inspector.open) return;
  resetRuntimeHistory("dag");
  const status = { status: "unavailable", reason: "binding_unverified" };
  replaceRuntimeRuns(box("runtime-dag-current"), renderRuntimePane("dag", status));
  replaceRuntimeRuns(box("runtime-subagent-runs"), renderRuntimePane("tasks", status));
}

function syncDetailsRefresh(): void {
  const refresh = btn("details-refresh");
  if (capabilitiesSelected() && detailsLifecycle.active("capabilities")) refresh.setAttribute("aria-disabled", "true");
  else refresh.removeAttribute("aria-disabled");
}

function clearCapabilities(): void {
  detailsLifecycle.cancel("capabilities");
  capabilitiesAttempted = false;
  const status = box("capabilities-status");
  status.textContent = "";
  status.className = "sr-only";
  box("capabilities-content").replaceChildren();
  syncDetailsRefresh();
}

function cancelInactiveDetailsReads(): void {
  if (!overviewSelected()) {
    detailsLifecycle.cancel("stats");
    detailsTree?.abort();
    detailsQueue?.deactivate();
  }
  if (!branchSelected()) {
    detailsLifecycle.cancel("branch");
    resetProjectRules();
  }
  const panel = nativePanel();
  if (panel !== "memory") detailsLifecycle.cancel("memory");
  if (!panel) detailsLifecycle.cancel("runtime");
  if (panel !== "dag") detailsLifecycle.cancel("dag");
  if (panel !== "tasks") detailsLifecycle.cancel("activity");
  if (!capabilitiesSelected() && detailsLifecycle.active("capabilities")) clearCapabilities();
  for (const kind of historyKinds) if (box(`runtime-${kind}`).hidden) resetRuntimeHistory(kind);
}

function loadCapabilities(view: View): void {
  if (detailsLifecycle.active("capabilities")) return;
  const read = detailsLifecycle.read("capabilities", () => capabilitiesSelected() && current === view);
  const status = box("capabilities-status");
  const content = box("capabilities-content");
  const compatibility = renderLocalCompatibility();
  capabilitiesAttempted = true;
  content.replaceChildren(compatibility);
  status.className = "small muted";
  status.textContent = tr("正在读取能力清单…", "Loading capabilities…");
  syncDetailsRefresh();
  void api.request(`${sessionPath(view.session.id)}/capabilities`, undefined, read.timed(10_000)).then(data => {
    if (!read.isCurrent()) return;
    content.replaceChildren(...renderCapabilities(data));
    status.className = "sr-only";
    status.textContent = tr("能力已加载。", "Capabilities loaded.");
  }, (error: unknown) => {
    if (!read.isCurrent()) return;
    status.className = "notice error small";
    if (error instanceof RequestError && error.status === 404 && error.code === "not_found") {
      status.textContent = tr("此版本的 Web 服务不提供能力清单。", "This Web server does not list capabilities.");
    } else if (error instanceof RequestError && (error.code === "session_changed" || error.code === "session_not_open" || error.code === "session_not_found")) {
      status.textContent = tr("会话已断开。打开会话后重试。", "Session disconnected. Open it and try again.");
    } else {
      status.textContent = tr("无法读取能力清单。刷新重试。", "Couldn't load capabilities. Refresh to retry.");
    }
  }).finally(() => {
    if (read.finish()) syncDetailsRefresh();
  });
}

function selectDetailsView(tab: HTMLButtonElement, load = true, readOnly = false): void {
  peekDetails = readOnly;
  if (tab.getAttribute("aria-selected") === "true") { syncAcpEntries(current); return; }
  if (backgroundSelected()) {
    background.leave();
    nativeData = undefined;
  }
  if (tab.id !== "runtime-open-subagents") {
    extensionPanel.reset(inspector);
    taskOutput.reset();
    taskControls.reset();
    const row = box("runtime-subagent").querySelector<HTMLDetailsElement>(".task-run[open]");
    if (row) row.open = false;
  }
  dagReveal = undefined;
  if (dagJumpError) {
    notice(box("details-error"));
    dagJumpError = false;
  }
  for (const button of detailsTabs()) {
    const selected = button === tab;
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
    const target = button.getAttribute("aria-controls");
    if (target) box(target).hidden = !selected;
  }
  cancelInactiveDetailsReads();
  syncAcpEntries(current);
  detailsTabMarker.sync(true);
  box("details-scroll").scrollTop = 0;
  detailReveal = undefined;
  if (load && inspector.open && current?.status === "ready") loadDetails(current);
  syncDetailsRefresh();
}

function revealDetailsTarget(): void {
  if (!detailReveal) return;
  const root = detailReveal === "todo" ? "#runtime-todo [data-runtime-branch]" : "#runtime-tree";
  const fold = inspector.querySelector<HTMLDetailsElement>(`${root} details`);
  if (!fold) return;
  detailReveal = undefined;
  fold.open = true;
  const title = fold.querySelector("summary");
  if (document.activeElement === btn(root === "#runtime-tree" ? "runtime-open-overview" : "runtime-open-todo")) {
    title?.focus({ preventScroll: true });
    title?.scrollIntoView({ block: "start" });
  }
}

function openDetails(tab = "overview", opener: HTMLElement = btn("details-button"), reveal?: DetailReveal, readOnly = false): void {
  if (current?.status !== "ready") return;
  const target = btn(`runtime-open-${tab}`);
  selectDetailsView(target, true, readOnly);
  detailsOpener = opener;
  detailReveal = reveal;
  if (!compactInspector.matches && !desktopInspectorOpen) {
    desktopInspectorOpen = true;
    saveLayoutPreference(inspectorPreference, "open");
  }
  if (!inspector.open) showDetails(current);
  target.focus({ preventScroll: true });
  revealDetailsTarget();
}

function showDetails(view: View): void {
  notice(box("details-error"));
  overviewDirty = false;
  const context = box("runtime-context-controls");
  for (const panel of inspector.querySelectorAll('[role="tabpanel"]:not(#runtime-capabilities, #runtime-todo, #runtime-dag, #runtime-background, #runtime-subagent)')) {
    for (const child of [...panel.children]) if (child !== context) child.remove();
  }
  box("runtime-subagent-runs").replaceChildren();
  box("runtime-dag-current").replaceChildren();
  box("runtime-todo").querySelector("[data-runtime-branch]")?.remove();
  box("runtime-memory-journal").replaceChildren();
  box("runtime-memory-branch-content").replaceChildren();
  memoryDisclosure().open = false;
  const visible = () => current === view && inspector.open && overviewSelected();
  detailsQueue = createDetailsQueue(api, sessionPath(view.session.id), () => visible() && view.status === "ready",
    () => view.session.active && connection === "online" && !writes.has(view.session.id)
      && !sessionTransitionPending(view.session.id),
    () => {
      if (window.confirm(tr("清空所有尚未发送的排队输入？", "Remove all unsent messages from the queue?"))) {
        void runAction(view, { action: "clearQueue" }, tr("清空队列", "Clear queue"),
          message => notice(box("details-error"), message));
      }
    });
  const canNavigate = () => view.session.active && connection === "online" && !view.running && !view.compacting
    && !view.requests.size && !(view.queue && view.queue > 0) && !sending.has(view.session.id)
    && !writes.has(view.session.id) && !sessionTransitionPending(view.session.id);
  const tree = createDetailsTree(api, sessionPath(view.session.id), visible, canNavigate, (targetId, expectedLeafId) => {
    const draft = draftFor(view.session.id);
    const warning = draft.text.trim()
      ? tr("切换上下文位置？选中的消息可能替换当前草稿。", "Switch context? The selected message may replace your draft.")
      : tr("切换上下文位置？原有分支仍会保留。", "Switch context? Existing branches are kept.");
    const fail = (message: string, error?: unknown) => {
      if (detailsTree !== tree) return;
      const stale = isStaleTree(error);
      if (stale) tree.invalidate();
      notice(box("details-error"), stale ? "" : message);
    };
    if (window.confirm(warning)) {
      const action = { action: "navigate", targetId, expectedLeafId } as const;
      void runAction(view, action, tr("切换上下文", "Switch context"), fail, result => {
        if (object(result.result).cancelled === true) fail(tr("本次切换已取消。", "Context switch cancelled."));
      });
    }
  });
  detailsTree = tree;
  box("runtime-metrics").append(detailsTree.root);
  // HTMLDialogElement.show() runs the dialog focusing steps even when non-modal.
  if (compactInspector.matches) inspector.showModal();
  else inspector.open = true;
  detailsLifecycle.open();
  syncAcpEntries(view);
  detailsTabMarker.sync(false);
  btn("details-button").setAttribute("aria-expanded", "true");
  box("details-scroll").scrollTop = 0;
  loadDetails(view);
}

function dockDetailsOnReady(view: View | undefined, enteringDesktop = false): void {
  if (!view || view.status !== "ready" || follow.active || (view.consideredDesktopDock && !enteringDesktop)) return;
  view.consideredDesktopDock = true;
  if (!desktopInspectorOpen || compactInspector.matches || inspector.open) return;
  selectDetailsView(btn("runtime-open-overview"));
  showDetails(view);
}

function closeDetails(restoreFocus = true): void {
  if (!inspector.open) return;
  acpNative.sync();
  contextControls.sync();
  peekDetails = false;
  extensionPanel.reset(inspector);
  inspector.close();
  detailsTabMarker.reset();
  detailsLifecycle.close(() => {
    background.reset();
    taskOutput.reset();
    taskControls.reset();
    detailsTree?.abort();
    detailsTree = undefined;
    detailsQueue?.deactivate();
    detailsQueue = undefined;
    overviewDirty = false;
    branchData = undefined;
    memoryData = undefined;
    nativeData = undefined;
    resetRuntimeHistories();
    resetProjectRules();
    if (current) current.detailData = undefined;
    detailReveal = undefined;
    clearCapabilities();
  });
  const trigger = btn("details-button");
  trigger.setAttribute("aria-expanded", "false");
  const opener = detailsOpener ?? trigger;
  detailsOpener = undefined;
  if (restoreFocus) (opener.getClientRects().length ? opener : trigger.hidden ? box("conversation") : trigger).focus({ preventScroll: true });
}

function dismissDetails(): void {
  if (!inspector.matches(":modal")) {
    desktopInspectorOpen = false;
    saveLayoutPreference(inspectorPreference, "closed");
  }
  closeDetails();
}

function syncDetailsPresentation(): void {
  const trigger = btn("details-button");
  if (compactInspector.matches) {
    trigger.setAttribute("aria-haspopup", "dialog");
    if (inspector.open && !inspector.matches(":modal")) closeDetails(inspector.contains(document.activeElement));
    return;
  }
  trigger.removeAttribute("aria-haspopup");
  if (!inspector.matches(":modal") || document.querySelector("dialog:modal:not(#details-dialog)")) return;
  const scroller = box("details-scroll");
  const scrollTop = scroller.scrollTop;
  const active = document.activeElement;
  // The user already opened this modal. Keep its contents when it becomes a dock.
  inspector.close();
  inspector.open = true;
  detailsTabMarker.sync(false);
  if (active instanceof HTMLElement && inspector.contains(active)) active.focus({ preventScroll: true });
  scroller.scrollTop = scrollTop;
}

function setComposeOptions(open: boolean): void {
  composeOptionsButton.setAttribute("aria-expanded", String(open));
}

function usesComposeOptionsPopover(): boolean {
  return getComputedStyle(composeToolbar).getPropertyValue("--compact-options").trim() === "1";
}

function syncComposeOptionsLayout(): void {
  const compact = usesComposeOptionsPopover();
  if (compact === composeToolbar.hasAttribute("data-compact")) return;
  const active = document.activeElement;
  if (!compact) setComposeOptions(false);
  composeToolbar.toggleAttribute("data-compact", compact);
  if (compact && composeOptions.contains(active) && composeOptionsButton.getAttribute("aria-expanded") !== "true") {
    composeOptionsButton.focus({ preventScroll: true });
  } else if (!compact && active === composeOptionsButton) {
    (composeOptions.querySelector<HTMLElement>("select:enabled:not([hidden] *)") ?? prompt).focus({ preventScroll: true });
  }
}

function loadDetailStats(view: View): void {
  const read = detailsLifecycle.read("stats", () => overviewSelected() && view === current);
  const tree = detailsTree?.root;
  const queue = detailsQueue;
  const overview = box("runtime-metrics");
  const fail = (message: string) => notice(box("details-error"), message);
  const loading = !overview.querySelector(".runtime-metrics") && !overview.querySelector(":scope > p")
    ? el("p", "muted", tr("正在读取运行详情…", "Loading run details…")) : undefined;
  if (loading) overview.prepend(loading);
  fail("");
  void api.request(`${sessionPath(view.session.id)}/details`, undefined, read.signal).then(data => {
    if (!read.isCurrent() || !tree || !queue) return;
    view.detailData = data;
    overviewDirty = false;
    if (engine.online !== false) rememberGenerationSpeed(view, data.generationSpeed);
    queue.update(num(object(data.state).pendingMessageCount));
    renderDetails(data, view.state, tree, queue.root, view.generationSpeed);
    syncContextControls(view);
    revealDetailsTarget();
  }).catch(error => {
    if (!read.isCurrent()) return;
    overview.querySelector(":scope > p")?.remove();
    fail(tr(`无法读取运行详情：${errorText(error)}`, `Couldn't load run details: ${errorText(error)}`));
  }).finally(() => {
    read.finish();
  });
}

function loadBranchDetails(view: View): void {
  const read = detailsLifecycle.read("branch", () => branchSelected() && current === view);
  detailsLifecycle.cancel("todoHistory");
  if (!branchData) renderDetailsBranch({ status: "loading" });
  void api.request(`${sessionPath(view.session.id)}/branch-runtime?scope=todo`, undefined, read.timed(20_000)).catch((): Wire => ({
    status: "unavailable", reason: "read_failed",
  })).then(data => {
    if (!read.isCurrent()) return;
    read.finish();
    const previousLeaf = todoLeaf(branchData);
    const leaf = todoLeaf(data);
    if (previousLeaf !== undefined && leaf !== undefined && previousLeaf !== leaf) resetRuntimeHistories();
    branchData = data;
    if (leaf !== undefined) detailsTree?.checkLeaf(leaf);
    renderDetailsBranch(data);
    revealDetailsTarget();
    if (historyVisible("todo")) loadRuntimeHistory(view, "todo");
  }).finally(() => {
    read.finish();
  });
}

function todoLeaf(data?: Wire): string | null | undefined {
  if (data?.status === "ok" && (typeof data.leafId === "string" || data.leafId === null)) return data.leafId;
}

function loadBranchMemory(view: View): void {
  const read = detailsLifecycle.read("memory", () => nativePanel() === "memory" && current === view);
  if (!memoryData) renderDetailsBranchMemory({ status: "loading" });
  void api.request(`${sessionPath(view.session.id)}/branch-runtime`, undefined, read.timed(20_000)).catch((): Wire => ({
    status: "unavailable", reason: "read_failed",
  })).then(data => {
    if (!read.isCurrent()) return;
    memoryData = data;
    renderDetailsBranchMemory(data);
  }).finally(() => {
    read.finish();
  });
}

function replaceRuntimeRuns(host: HTMLElement, contents: readonly HTMLElement[], restore = true): void {
  const rows = ".dag-run, .task-run";
  const keyOf = (node: HTMLElement) => node.dataset.dagKey ?? node.dataset.taskKey;
  const taskStates = host.id === "runtime-subagent-runs" ? new Map([...host.querySelectorAll<HTMLElement>(".task-run[data-task-key]")]
    .map(row => [row.dataset.taskKey, row.querySelector<HTMLElement>("summary .execution-state")?.dataset.state])) : undefined;
  const opened = new Set([...host.querySelectorAll<HTMLDetailsElement>(rows)].filter(row => row.open).flatMap(row => keyOf(row) || []));
  const active = document.activeElement;
  const graphs = new Map([...host.querySelectorAll<HTMLDetailsElement>(".dag-run[open]")].flatMap(run => {
    const key = keyOf(run);
    if (!key) return [];
    const map = run.querySelector(".dag-graph-map");
    if (!map) {
      const waiting = dagPresentations.get(run);
      return waiting ? [[key, waiting] as const] : [];
    }
    const node = run.querySelector<HTMLElement>("[data-selected-node]")?.dataset.selectedNode;
    const focus = run.contains(active) && active instanceof HTMLElement ? (
      active.matches(".dag-graph-node") ? `.dag-graph-node[data-node="${active.dataset.node}"]`
      : active.matches(".dag-node-choice") ? `.dag-node-choice[data-node-select="${active.dataset.nodeSelect}"]`
      : [".dag-selected-node summary", ".node-task-jump", ".dag-graph-text > summary", ".dag-graph-map"]
        .find(selector => active.matches(selector))
    ) : undefined;
    const state: DagPresentation = { node: node === undefined ? undefined : Number(node), focus,
      textOpen: run.querySelector<HTMLDetailsElement>(".dag-graph-text")?.open === true,
      scroll: [map.scrollLeft, map.scrollTop] };
    return [[key, state] as const];
  }));
  const focused = host.contains(active) ? active?.closest<HTMLElement>(rows) : undefined;
  const focusedKey = focused && keyOf(focused);
  const focusedAction = [".task-dag-jump", ".task-output-open", ".task-reader-open"].find(selector => active?.matches(selector)) ?? "summary";
  host.replaceChildren(...contents);
  let nextFocus: HTMLElement | null = null;
  for (const run of host.querySelectorAll<HTMLDetailsElement>(rows)) {
    const key = keyOf(run);
    if (key && taskStates?.get(key) === "running") {
      const stage = run.querySelector<HTMLElement>("summary .execution-state")?.dataset.state;
      if (stage === "completed") run.dataset.taskArrival = "done";
      if (stage === "failed" || stage === "error" || stage === "lost") run.dataset.taskArrival = "failed";
    }
    if (key && restore && opened.has(key)) {
      run.open = true;
      const graph = graphs.get(key);
      if (graph) dagPresentations.set(run, graph);
    }
    if (key && key === focusedKey) nextFocus = run.querySelector(focusedAction) ?? run.querySelector("summary");
  }
  if (focused && document.activeElement === document.body) {
    (nextFocus ?? host.closest("details")?.querySelector("summary") ??
      host.closest<HTMLElement>('[role="tabpanel"]'))?.focus({ preventScroll: true });
  }
}

function reportExpiredDagLink(): void {
  dagReveal = undefined;
  dagJumpError = true;
  const status = box("details-error");
  notice(status, tr("该 DAG 节点关联已无法核验。可打开相应运行查看最新详情。",
    "This DAG node link is no longer verified. Open the run to see its latest details."));
  if (document.activeElement === btn("runtime-open-dag")) status.scrollIntoView({ block: "start" });
}

function openRevealedDag(host: HTMLElement, scope: DagScope): void {
  const target = dagReveal;
  if (!target || target.scope !== scope) return;
  const run = host.querySelector<HTMLDetailsElement>(`.dag-run[data-dag-key="${target.key}"]`);
  if (!run) {
    reportExpiredDagLink();
    return;
  }
  run.open = true;
  if (document.activeElement === btn("runtime-open-dag")) run.scrollIntoView({ block: "start" });
}

function openLinkedDag(view: View, target: DagTarget): void {
  if (current !== view || !inspector.open || nativePanel() !== "tasks" || !nativeData?.taskIndex.has(target.taskKey)
      || !observedDagNodes[target.scope].get(target.key)?.includes(target)) return;
  const tab = btn("runtime-open-dag");
  selectDetailsView(tab, false, true);
  dagReveal = target;
  tab.focus({ preventScroll: true });
  renderNativeDetails(view);
  if (target.scope === "history") {
    const history = historyDisclosure("dag");
    history.open = true;
    history.scrollIntoView({ block: "start" });
  }
}

function taskDagTargets(): ReadonlyMap<string, DagTarget | null> {
  const result = new Map<string, DagTarget | null>();
  for (const runs of Object.values(observedDagNodes)) {
    for (const nodes of runs.values()) for (const target of nodes) {
      result.set(target.taskKey, result.has(target.taskKey) ? null : target);
    }
  }
  return result;
}

function scopedDagOptions(view: View, scope: DagScope, parent: AbortSignal): DagRuntimeOptions {
  return {
    read: async (key, row) => {
      const signal = AbortSignal.any([parent, row, AbortSignal.timeout(28_000)]);
      signal.throwIfAborted();
      const data = await api.request(`${sessionPath(view.session.id)}/native-runtime/dag/${key}?scope=${scope}`, undefined, signal);
      signal.throwIfAborted();
      return data;
    },
    links: {
      task: key => nativeData?.taskIndex.get(key),
      openTask: key => {
        if (view !== current || !inspector.open || nativePanel() !== "dag" || !nativeData?.taskIndex.has(key)) return;
        selectDetailsView(btn("runtime-open-subagents"), true, true);
        if (detailsLifecycle.active("runtime")) renderNativeDetails(view);
        const row = box("runtime-subagent").querySelector<HTMLDetailsElement>(`.task-run[data-task-key="${key}"]`);
        const summary = row?.querySelector("summary");
        if (row && summary) {
          row.open = true;
          focusExecution(summary);
        }
      },
    },
    settled: (key, nodes, body) => {
      if (view !== current || !inspector.open || nativePanel() !== "dag" || parent.aborted) return;
      const routes = nodes.flatMap(node => node.taskKey && nativeData?.taskIndex.has(node.taskKey)
        ? [{ scope, key, node: node.id, taskKey: node.taskKey, label: dagNodeLabel(node) }] : []);
      if (nodes.length) observedDagNodes[scope === "current" ? "history" : "current"].delete(key);
      if (routes.length) observedDagNodes[scope].set(key, routes);
      else observedDagNodes[scope].delete(key);
      const target = dagReveal;
      if (target?.scope !== scope || target.key !== key) {
        const run = body.parentElement;
        const presentation = run && dagPresentations.get(run);
        if (run && presentation) {
          dagPresentations.delete(run);
          if (presentation.node !== undefined) revealDagNode(body, presentation.node, false);
          const readout = body.querySelector<HTMLDetailsElement>(".dag-graph-text");
          if (readout && nodes.length) readout.open = presentation.textOpen;
          body.querySelector(".dag-graph-map")?.scrollTo(...presentation.scroll);
          if (presentation.focus && document.activeElement === run.firstElementChild) {
            body.querySelector<HTMLElement>(presentation.focus)?.focus();
          }
        }
        return;
      }
      if (routes.some(route => route.node === target.node && route.taskKey === target.taskKey)) {
        dagReveal = undefined;
        const focus = document.activeElement;
        revealDagNode(body, target.node, focus === btn("runtime-open-dag") || focus === body.previousElementSibling);
      } else reportExpiredDagLink();
    },
  };
}

function pruneDagTargets(scope: DagScope, data: Wire): void {
  const keys = new Set(data.status === "ok" ? list(data.rows).map(row => object(row).key) : []);
  const runs = observedDagNodes[scope];
  for (const [key, targets] of runs) {
    if (!keys.has(key)) { runs.delete(key); continue; }
    const valid = targets.filter(target => nativeData?.taskIndex.has(target.taskKey));
    if (valid.length) runs.set(key, valid);
    else runs.delete(key);
  }
}

function runtimeFailure(error: unknown): Wire {
  const reason = error instanceof RequestError && error.status === 404 && error.code === "not_found" ? "web_unsupported"
    : error instanceof RequestError && error.status >= 400 && error.status < 500 ? "read_refused" : "read_failed";
  return { status: "unavailable", reason };
}

function loadRuntimeHistory(view: View, kind: RuntimeHistory): void {
  if (view !== current || !historyVisible(kind)) return;
  const body = historyBody(kind);
  const leaf = todoLeaf(branchData);
  if (kind === "todo" && (detailsLifecycle.active("branch") || leaf === undefined)) {
    body.replaceChildren(...renderTodoHistory(detailsLifecycle.active("branch") ? undefined : { status: "ownership_changed" }));
    return;
  }
  if (kind === "dag") detailsLifecycle.cancel("dagHistoryRows");
  const read = detailsLifecycle.read(historyReadKind(kind), () => historyVisible(kind) && current === view);
  const path = sessionPath(view.session.id);
  if (kind === "todo") body.replaceChildren(...renderTodoHistory());
  else if (!body.childElementCount) body.replaceChildren(...renderRuntimePane("dag", undefined, { history: true }));
  const endpoint = kind === "todo" ? "/todo-history" : "/native-runtime/dag-history";
  void api.request(`${path}${endpoint}`, undefined, read.timed(20_000)).catch(runtimeFailure).then(async data => {
    if (!read.isCurrent()) return;
    if (kind === "todo") {
      const verified = data.status !== "ok" || (leaf === data.leafId && leaf === todoLeaf(branchData));
      body.replaceChildren(...renderTodoHistory(verified ? data : { status: "ownership_changed" }));
      return;
    }
    pruneDagTargets("history", data);
    if (!canShowSnapshot(data)) {
      const scope = detailsLifecycle.scope("dagHistoryRows", () => historyVisible("dag") && current === view);
      const dag = scopedDagOptions(view, "history", scope.signal);
      replaceRuntimeRuns(body, renderRuntimePane("dag", data, { history: true, dag }), dagReveal?.scope !== "history");
      openRevealedDag(body, "history");
      return;
    }
    if (dagReveal?.scope === "history") {
      replaceRuntimeRuns(body, renderRuntimePane("dag", data, { history: true }));
      reportExpiredDagLink();
      return;
    }
    replaceRuntimeRuns(body, renderRuntimePane("dag", data, { history: true, snapshot: "waiting" }));
    const snapshot = await api.request(`${path}/activity`, undefined, read.timed(8_000)).catch(runtimeFailure);
    if (read.isCurrent()) body.replaceChildren(...renderRuntimePane("dag", data, { history: true, snapshot }));
  }).finally(() => {
    read.finish();
  });
}

function renderNativeDetails(view: View): void {
  const panel = nativePanel();
  if (!panel || !nativeData) return;
  if (panel === "memory") {
    box("runtime-memory-journal").replaceChildren(renderJournal(nativeData.memory));
    return;
  }
  const data = nativeData;
  if (panel === "dag") {
    const scope = detailsLifecycle.scope("dag", () => nativePanel() === "dag" && current === view);
    const host = box("runtime-dag-current");
    const dag = scopedDagOptions(view, "current", scope.signal);
    replaceRuntimeRuns(host, renderRuntimePane("dag", data.dag, { dag }), !dagReveal);
    openRevealedDag(host, "current");
    return;
  }
  const fallback = canShowSnapshot(data.tasks);
  const snapshot = fallback ? data.snapshot ?? "waiting" : undefined;
  const targets = taskDagTargets();
  taskOutput.keep(key => data.taskIndex.has(key));
  taskReader.keep(key => data.taskIndex.has(key));
  taskControls.keep(key => data.taskIndex.has(key));
  const active = document.activeElement;
  const outputFocus = active instanceof HTMLElement && active.closest("#runtime-subagent .task-output") ? active : undefined;
  const selection = document.getSelection();
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection ?? {};
  const selectedText = anchorNode?.parentElement?.closest("#runtime-subagent .task-output");
  replaceRuntimeRuns(box("runtime-subagent-runs"), renderRuntimePane("tasks", data.tasks, { snapshot, taskJump: key => {
    const target = targets.get(key);
    return target ? { label: target.label, open: () => openLinkedDag(view, target) } : undefined;
  }, taskOutput: key => (detail, host, actions, setModel) => {
    const path = sessionPath(view.session.id);
    taskControls.bind(key, detail, actions,
      () => current === view && canManageTask(path) && nativeData?.taskIndex.has(key) === true,
      (action, signal) => api.request(`${path}/background/actions`, action, signal, 200),
      () => { if (current === view && nativePanel() === "tasks") loadNativeDetails(view); });
    const readOutput = async (key: string, cursor: string | undefined, request: AbortSignal) => {
      const signal = AbortSignal.any([request, AbortSignal.timeout(28_000)]);
      const query = cursor ? `?${new URLSearchParams({ cursor })}` : "";
      return api.request(`${sessionPath(view.session.id)}/native-runtime/task/${key}/output${query}`, undefined, signal);
    };
    const readTranscript = data.childTranscript ? (key: string, cursor: string | undefined, request: AbortSignal) => {
      const signal = AbortSignal.any([request, AbortSignal.timeout(28_000)]);
      const query = cursor ? `?${new URLSearchParams({ cursor })}` : "";
      return api.request(`${path}/native-runtime/task/${key}/transcript${query}`, undefined, signal);
    } : undefined;
    taskOutput.bind(key, detail, host, actions, setModel, readOutput, (trigger, keyboard) => {
      const task = nativeData?.taskIndex.get(key);
      if (current === view && task) taskReader.open({ key, task, trigger, read: readOutput, readTranscript, keyboard });
    }, readTranscript);
  } }));
  taskReader.updateState(key => box("runtime-subagent").querySelector<HTMLElement>(`.task-run[data-task-key="${key}"] summary .execution-state`)?.dataset.state);
  if (outputFocus?.getClientRects().length && document.activeElement === document.body) outputFocus.focus({ preventScroll: true });
  if (selection && anchorNode?.isConnected && focusNode?.isConnected && selectedText?.contains(focusNode) &&
      anchorOffset !== undefined && focusOffset !== undefined) {
    selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
  }
  if (!fallback || data.snapshot || detailsLifecycle.active("activity")) return;
  const read = detailsLifecycle.read("activity", () => current === view && nativeData === data);
  void api.request(`${sessionPath(view.session.id)}/activity`, undefined, read.timed(8_000))
    .catch(() => ({ status: "unavailable" })).then(snapshot => {
      if (!read.isCurrent()) return;
      data.snapshot = snapshot;
      if (nativePanel() === "tasks") renderNativeDetails(view);
    }).finally(() => {
      read.finish();
    });
}

function loadNativeDetails(view: View): void {
  detailsLifecycle.cancel("activity");
  const panel = nativePanel();
  if (panel === "dag") detailsLifecycle.cancel("dag");
  const read = detailsLifecycle.read("runtime", () => current === view && Boolean(nativePanel()));
  const host = box(panel === "memory" ? "runtime-memory-journal" : panel === "dag" ? "runtime-dag-current" : "runtime-subagent-runs");
  if (!host.childElementCount) {
    const status = el("p", "small muted", tr("正在读取原生运行信息…", "Loading native runtime…"));
    status.setAttribute("role", "status");
    host.append(status);
  }
  // The host can fence the three parallel reads with two state requests.
  void api.request(`${sessionPath(view.session.id)}/native-runtime`, undefined, read.timed(20_000))
    .catch((error: unknown) => {
      const failure = runtimeFailure(error);
      return { tasks: failure, dag: failure, memory: failure };
    }).then(data => {
      if (!read.isCurrent()) return;
      const tasks = object(data.tasks);
      nativeData = { tasks, dag: object(data.dag), memory: object(data.memory), taskIndex: runtimeTaskIndex(tasks),
        childTranscript: "childTranscript" in data && data.childTranscript === true };
      pruneDagTargets("current", nativeData.dag);
      renderNativeDetails(view);
    }).finally(() => {
      read.finish();
    });
}

function loadDetails(view: View, refresh = false): void {
  if (view !== current || view.status !== "ready" || !inspector.open) return;
  cancelInactiveDetailsReads();
  if (backgroundSelected()) background.load(sessionPath(view.session.id), refresh);
  if (overviewSelected()) {
    if (refresh || (!detailsLifecycle.active("stats") && (overviewDirty || !view.detailData))) loadDetailStats(view);
    detailsTree?.activate();
    detailsQueue?.activate(refresh);
  }
  if (branchSelected()) {
    if (refresh || (!branchData && !detailsLifecycle.active("branch"))) loadBranchDetails(view);
    else revealDetailsTarget();
  }
  const panel = nativePanel();
  if (panel === "memory" && (refresh || (!memoryData && !detailsLifecycle.active("memory")))) loadBranchMemory(view);
  if (panel) {
    if (refresh || (!nativeData && !detailsLifecycle.active("runtime"))) loadNativeDetails(view);
    else if (nativeData && !detailsLifecycle.active("runtime")) renderNativeDetails(view);
  }
  if (refresh && historyVisible("dag")) loadRuntimeHistory(view, "dag");
  if (capabilitiesSelected() && (refresh || !capabilitiesAttempted)) loadCapabilities(view);
}

function refreshVisibleDetails(view: View): void {
  // A settlement or action may have changed a hidden read; re-read it on next intent.
  if (!overviewSelected()) overviewDirty = true;
  if (!branchSelected()) branchData = undefined;
  if (nativePanel() !== "memory") memoryData = undefined;
  if (!nativePanel()) nativeData = undefined;
  if (!capabilitiesSelected()) capabilitiesAttempted = false;
  loadDetails(view, true);
}

function openCliHistory(cwd?: string): void {
  toggleNav(false);
  history.open(cwd);
}

function listen(): void {
  const stopFollowing = () => {
    follow.stop();
    toggleNav(false);
    focusCliLauncher("cli-follow-button");
  };
  btn("cli-follow-button").addEventListener("click", () => {
    if (follow.active) { stopFollowing(); return; }
    toggleNav(false);
    closeDetails(false);
    setComposeOptions(false);
    follow.start();
    btn("cli-follow-stop").focus({ preventScroll: true });
  });
  btn("cli-follow-stop").addEventListener("click", stopFollowing);
  btn("cli-history-button").addEventListener("click", () => openCliHistory());
  bindSessionOverview(api);
  btn("cli-live-button").addEventListener("click", () => { follow.stop(); toggleNav(false); live.open(); });
  btn("web-branch-button").addEventListener("click", () => {
    if (current && !sessionTransitionPending(current.session.id)) {
      openBranch({ kind: "web", id: current.session.id, name: current.session.name });
    }
  });
  btn("open-navigation").addEventListener("click", () => toggleNav(true));
  btn("close-navigation").addEventListener("click", () => toggleNav(false, true));
  btn("nav-scrim").addEventListener("click", () => toggleNav(false, true));
  railCollapsed = readLayoutPreference(railPreference) === "true";
  desktopInspectorOpen = readLayoutPreference(inspectorPreference) !== "closed";
  renderRail();
  btn("rail-toggle").addEventListener("click", () => {
    railCollapsed = !railCollapsed;
    saveLayoutPreference(railPreference, String(railCollapsed));
    renderRail();
  });
  mobile.addEventListener("change", () => {
    const active = document.activeElement;
    const restore = navOpen || active === btn("open-navigation") || active === btn("rail-toggle") || box("navigation").contains(active);
    toggleNav(false);
    if (restore && !document.querySelector("dialog:modal")) {
      btn(mobile.matches ? "open-navigation" : "rail-toggle").focus({ preventScroll: true });
    }
  });
  syncDetailsPresentation();
  compactInspector.addEventListener("change", () => {
    syncDetailsPresentation();
    if (!compactInspector.matches) dockDetailsOnReady(current, true);
  });
  document.addEventListener("close", event => {
    if (event.target !== inspector) syncDetailsPresentation();
  }, true);
  new ResizeObserver(syncComposeOptionsLayout).observe(form("composer"));
  const optionsOpen = () => composeOptionsButton.getAttribute("aria-expanded") === "true";
  composeOptionsButton.addEventListener("click", () => setComposeOptions(!optionsOpen()));
  const dismissOptionsOutside = (event: Event) => {
    if (!promptLibrary.open && optionsOpen() && event.target instanceof Node && !composeOptionsButton.contains(event.target)
      && !composeOptions.contains(event.target)) setComposeOptions(false);
  };
  document.addEventListener("click", dismissOptionsOutside);
  document.addEventListener("focusin", dismissOptionsOutside);
  const workbenchEscape = (event: KeyboardEvent) => event.key === "Escape" && !event.defaultPrevented &&
    !event.isComposing && !document.querySelector("dialog:modal, #workspace-preferences:popover-open");
  document.addEventListener("keydown", event => {
    // The non-modal reader is above the workbench even when focus is outside it.
    if (workbenchEscape(event) && taskReader.dismiss()) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
  document.addEventListener("keydown", event => {
    if (!workbenchEscape(event)) return;
    if (navOpen) toggleNav(false, true);
    else if (optionsOpen()) {
      setComposeOptions(false);
      composeOptionsButton.focus({ preventScroll: true });
    } else if (inspector.open) dismissDetails();
  });
  inp("search").addEventListener("input", renderSessions);
  sel("workspace-select").addEventListener("change", () => filterDirectory(sel("workspace-select").value));
  btn("recent").addEventListener("click", () => { archived = false; rememberArchivedView(); renderSessions(); });
  btn("archived").addEventListener("click", () => { archived = true; rememberArchivedView(); renderSessions(); });
  window.addEventListener("focus", checkSignIn);
  document.addEventListener("visibilitychange", () => {
    void checkSignIn();
    // A suspended tab may come back with a socket that still looks open.
    if (source) watchStream(source, false);
    if (document.hidden || !navigator.onLine || recoveryBlocked || connection !== "online") return;
    void fetchSessions();
    void workbenchState.refresh();
    if (current && inspector.open) loadDetails(current, true);
  });
  window.addEventListener("offline", () => {
    closeEvents();
    cancelBootstrap();
    markTransportLost();
    updateConnection();
  });
  window.addEventListener("online", () => {
    void checkSignIn();
    if (!recoveryBlocked && !source && !bootRequest && !bootstrapRetryTimer) void bootstrap(bootstrapped);
  });
  btn("new-welcome").addEventListener("click", openChooser);
  btn("new-sidebar").addEventListener("click", openChooser);
  form("new-form").addEventListener("submit", event => { event.preventDefault(); void createSession(); });
  const pathDialog = dialog("session-path-dialog");
  for (const modal of [chooser, manager, commandDialog, promptLibrary, pathDialog]) {
    for (const close of modal.querySelectorAll("[data-close]")) close.addEventListener("click", () => modal.close());
  }
  for (const owner of [commandDialog, promptLibrary, manager, inspector]) extensionPanel.bind(owner);
  for (const entry of extraEntries) btn(entry.id).addEventListener("click", () => openExtraEntry(entry));
  promptLibrary.addEventListener("close", () => {
    if (promptLibrary.open) return;
    const view = promptLibraryView;
    promptLibraryView = undefined;
    const origin = btn("prompt-library-button");
    if (!view || !extraSession(view) || origin.hidden || document.querySelector("dialog:modal")) return;
    if (usesComposeOptionsPopover()) setComposeOptions(true);
    origin.focus({ preventScroll: true });
  });
  btn("session-path-trigger").addEventListener("click", () => {
    const cwd = box("session-path").textContent;
    if (!cwd || pathDialog.open) return;
    const title = box("session-title");
    notice(box("session-path-session"), title.scrollWidth > title.clientWidth ? title.textContent ?? "" : "");
    box("session-path-full").textContent = cwd;
    notice(box("session-path-status"));
    pathDialog.showModal();
  });
  btn("session-path-copy").addEventListener("click", async () => {
    const path = box("session-path-full");
    const cwd = path.textContent;
    if (!cwd) return;
    let message = tr("已复制路径。", "Path copied.");
    try { await navigator.clipboard.writeText(cwd); }
    catch { message = tr("剪贴板不可用。可选中路径手动复制。", "Clipboard unavailable. Select and copy the path."); }
    if (pathDialog.open && path.textContent === cwd) notice(box("session-path-status"), message);
  });
  btn("manage-button").addEventListener("click", () => {
    if (!current || manager.open) return;
    extensionPanel.reset(manager);
    notice(box("manage-error"));
    renderManager(current);
    manager.showModal();
    renderView();
  });
  manager.addEventListener("close", renderView);
  for (const control of [modelSelect, thinkingSelect]) {
    btn(`manage-${control.id}`).addEventListener("click", event => {
      if (control.disabled) return;
      // The click that opens compact options must not also dismiss them as an outside click.
      event.stopPropagation();
      manager.close();
      if (usesComposeOptionsPopover()) setComposeOptions(true);
      control.focus();
    });
  }
  btn("manage-handoff").addEventListener("click", () => { if (current) void releaseToCli(current); });
  btn("handoff-copy").addEventListener("click", async () => {
    const view = current;
    if (!view) return;
    const receipt = releases.get(view.session.id);
    if (receipt?.status !== "released") return;
    try {
      await navigator.clipboard.writeText(receipt.command);
      receipt.copyStatus = tr("已复制命令。", "Command copied.");
    } catch {
      receipt.copyStatus = tr("剪贴板不可用。可选中命令手动复制。", "Clipboard unavailable. Select and copy the command.");
    }
    if (current?.session.id === view.session.id && releases.get(view.session.id) === receipt) renderView();
  });
  btn("details-button").addEventListener("click", () => { if (inspector.open) dismissDetails(); else openDetails(); });
  const journal = box("runtime-memory-journal");
  journal.classList.add("fold-body");
  box("runtime-memory-branch-content").before(journal);
  memoryDisclosure().addEventListener("toggle", () => {
    if (current && inspector.open && branchSelected()) loadDetails(current);
  });
  for (const kind of historyKinds) {
    historyDisclosure(kind).addEventListener("toggle", () => {
      if (current && historyVisible(kind)) loadRuntimeHistory(current, kind);
      else resetRuntimeHistory(kind);
    });
  }
  box("runtime-metrics").addEventListener("click", event => {
    if (!(event.target instanceof Element) || !event.target.closest("#runtime-open-resources")) return;
    selectDetailsView(btn("runtime-open-todo"));
    memoryDisclosure().open = true;
    const heading = box("runtime-resources-title");
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: "start" });
  });
  for (const tab of detailsTabs()) tab.addEventListener("click", () => selectDetailsView(tab));
  box("runtime-shortcuts").addEventListener("keydown", event => {
    const tabs = detailsTabs();
    const index = tabs.findIndex(tab => tab === event.target);
    if (index < 0) return;
    const next = event.key === "Home" ? tabs[0] : event.key === "End" ? tabs.at(-1)
      : event.key === "ArrowLeft" ? tabs[(index + tabs.length - 1) % tabs.length]
        : event.key === "ArrowRight" ? tabs[(index + 1) % tabs.length] : undefined;
    if (!next) return;
    event.preventDefault();
    selectDetailsView(next);
    next.focus({ preventScroll: true });
  });
  btn("details-refresh").addEventListener("click", () => {
    if (!current || !inspector.open) return;
    if (nativePanel() === "tasks") taskOutput.refresh();
    loadDetails(current, true);
    if (overviewSelected()) { detailsTree?.refresh(); contextControls.refreshComposition(); }
  });
  inspector.querySelector("[data-close]")?.addEventListener("click", dismissDetails);
  inspector.addEventListener("cancel", event => {
    if (event.defaultPrevented) return;
    event.preventDefault();
    dismissDetails();
  });
  btn("command-mode").addEventListener("click", () => {
    if (!current) return;
    manager.close();
    showCommandMode(current, !draftFor(current.session.id).commandMode);
  });
  btn("command-picker").addEventListener("click", () => { if (current) void openCommandPicker(current); });
  bindCommandListKeys(commandDialog, inp("command-search"), box("command-list"));
  commandDialog.addEventListener("close", () => {
    if (!commandDialog.open) commandRequest?.abort();
  });
  inp("command-search").addEventListener("input", () => {
    if (current && commandDialog.open) renderCommandOptions(current);
  });
  btn("retry").addEventListener("click", () => {
    closeEvents();
    markTransportLost();
    if (!bootstrapped) transport = "waiting";
    recoveryBlocked = false;
    bootstrapRetryDelay = RECOVERY_RETRY_MS;
    bootError = "";
    listError = "";
    updateConnection();
    void bootstrap(true);
  });
  btn("engine-restart").addEventListener("click", () => {
    if (restarting) return;
    // Restart drops the live native routes. A draft or running turn would be
    // left pointing at a gone session, so those states ask for a decision
    // first instead of silently discarding them.
    if (sending.size || writes.size || current?.requests.size || follow.active ||
        [...railClosures.values()].some(close => close.status === "pending")) {
      restartError = tr("请先完成当前操作，再重启 OmO。", "Finish the current action, then restart OmO.");
      updateConnection();
      return;
    }
    restarting = true;
    restartError = "";
    updateConnection();
    void (async () => {
      try {
        const data = await api.request("/api/engine/restart", {}, AbortSignal.timeout(120_000));
        const status = object(data.engine);
        if (typeof status.online === "boolean") engine = status;
        // The server closed every native route; this page must not keep a
        // half-live view that pretends the old session still answers.
        if (current) {
          current.liveKey = "";
          current.liveMessageKeys.clear();
          current.replyPhase = undefined;
          current.activitySettled = undefined;
          current.tools.clear();
          current.generationSpeed = undefined;
          invalidateHistory(current);
        }
        recovering = "engine";
        await bootstrap(true);
      } catch (error) {
        restartError = tr(`重启失败：${errorText(error)}`, `Restart failed: ${errorText(error)}`);
      } finally {
        restarting = false;
        updateConnection();
      }
    })();
  });
  btn("resume").addEventListener("click", () => {
    const view = current;
    if (!view || btn("resume").disabled) return;
    const release = releases.get(view.session.id);
    const manual = release?.status === "released" || release?.status === "uncertain";
    if (view.session.active && !manual) {
      view.status = "loading";
      view.error = "";
      renderView();
      void snapshot(view, true);
      void loadOptions(view);
      return;
    }
    const main = box("conversation");
    main.focus();
    void runAction(view, { action: "resume" }, tr("恢复会话", "Resume session"), text => { view.error = text; renderView(); }).then(() => {
      if (view !== current || document.activeElement !== main || document.querySelector("dialog:modal")) return;
      if (view.status === "ready") prompt.focus();
      else if (!box("session-error").hidden) box("session-error").focus();
    });
  });
  form("composer").addEventListener("submit", event => { event.preventDefault(); submitComposer(); });
  prompt.addEventListener("input", () => {
    if (!current) return;
    const draft = draftFor(current.session.id);
    if (draft.commandMode) {
      draft.commandText = prompt.value;
      draft.commandError = "";
    } else {
      draft.text = prompt.value;
      saveComposerDraft(current.session.id, draft.text);
      draft.error = "";
    }
    renderView();
    if (!prompt.value) void workbenchState.refresh();
  });
  prompt.addEventListener("keydown", event => {
    if (completion.key(event)) return;
    if (event.defaultPrevented || event.key !== "Enter" || event.isComposing || event.keyCode === 229 ||
        completion.composing || event.altKey || !(event.shiftKey || event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    if (!event.repeat) submitComposer();
  });
  prompt.addEventListener("focus", renderView);
  prompt.maxLength = 200_000;
  prompt.addEventListener("paste", event => {
    const files = [...(event.clipboardData?.files ?? [])];
    if (!files.length || btn("attach").hidden || btn("attach").disabled) return;
    if (!event.clipboardData?.types.includes("text/plain")) event.preventDefault();
    void addFiles(files);
  });
  const composeBox = prompt.closest<HTMLElement>(".compose-box");
  composeBox?.addEventListener("dragover", event => {
    if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
  });
  composeBox?.addEventListener("drop", event => {
    const files = [...event.dataTransfer?.files ?? []];
    if (!files.length) return;
    event.preventDefault();
    void addFiles(files);
  });
  btn("attach").addEventListener("click", () => inp("files").click());
  inp("files").addEventListener("change", event => {
    const input = event.currentTarget;
    if (input instanceof HTMLInputElement) {
      void addFiles([...input.files ?? []]);
      input.value = "";
    }
  });
  mode.addEventListener("change", () => {
    if (!current) return;
    draftFor(current.session.id).mode = mode.value === "steer" || mode.value === "follow_up" ? mode.value : "prompt";
    renderView();
  });
  btn("stop").addEventListener("click", () => {
    const view = current;
    if (view) void runAction(view, { action: "abort" }, tr("停止", "Stop"), text => { draftFor(view.session.id).error = text; renderView(); });
  });
  btn("sidebar-question").addEventListener("click", () => {
    const target = interactions.firstQuestion;
    if (!target?.isConnected) return;
    if (inspector.matches(":modal")) closeDetails(false);
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
  modelSelect.addEventListener("change", () => {
    const view = current;
    if (!view || modelSelect.disabled) return;
    view.modelSelection = modelSelect.value || undefined;
    renderView();
  });
  applyModel.addEventListener("click", async () => {
    const view = current;
    const model = list(view?.options.models).map(object).find(item => modelKey(item) === view?.modelSelection);
    if (!view || !model || applyModel.disabled) return;
    await runAction(view, { action: "model", provider: str(model.provider), modelId: str(model.id) }, tr("切换模型", "Change model"),
      text => { draftFor(view.session.id).error = text; renderView(); });
    if (current !== view) return;
    view.modelSelection = undefined;
    renderView();
    if (document.activeElement === document.body || document.activeElement === applyModel) modelSelect.focus();
  });
  sel("thinking").addEventListener("change", () => {
    const view = current;
    const level = sel("thinking").value;
    if (view && level && !sel("thinking").disabled) void runAction(view, { action: "thinking", level }, tr("切换思考档", "Change thinking level"),
      text => { draftFor(view.session.id).error = text; renderView(); });
    else renderView();
  });
}

startTheme();
startPreferences();
startLanguage();
listen();
void bootstrap();
