import { createHmac, randomBytes } from "node:crypto";
import { networkInterfaces } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z, ZodError } from "zod";
import { CliHistory, historyQuarantineSupported, quarantineCliHistory, sessionDirName } from "./cli-history.ts";
import type { HistoryDeleteStatus, ScopedSummary } from "./cli-history.ts";
import { COMPOSER_FILE_BYTES } from "./composer-attachments.ts";
import { Engine } from "./engine.ts";
import type { EngineStatus } from "./engine.ts";
import { modelTarget } from "./model-options.ts";
import { NativeActivity } from "./native-activity.ts";
import type { NativeActivityView } from "./native-activity.ts";
import { backgroundActions } from "./native-background.ts";
import { TASK_OUTPUT_PAGE_BYTES, taskOutputCursor } from "./native-runtime-task-output.ts";
import { CHILD_TRANSCRIPT_PAGE_BYTES, childTranscriptCursor } from "./native-runtime-child-journal.ts";
import { actions, emptyBody, openInput, sessionKey, WebError } from "./protocol.ts";
import type { WireObject } from "./protocol.ts";
import { branchSelection } from "./session-branches.ts";
import { treeCursor } from "./session-entry-pages.ts";
import { overviewId, SessionOverview } from "./session-overview.ts";
import { Sessions } from "./sessions.ts";
import { startSendFile } from "./send-file.ts";
import { LinkService, linkRegistrationSchema, linkRequestSchema, linkStreamRequestSchema, parseLinkOrigins, LINK_REQUEST_ENVELOPE_BYTES, LINK_RESPONSE_ENVELOPE_BYTES, LINK_STREAM_SEND_BYTES } from "./send-link.ts";
import { TerminalSessions } from "./terminal-sessions.ts";
import { terminalInput } from "./terminal-view.ts";
import type { TerminalTranscript } from "./terminal-view.ts";
import { TRANSCRIPT_PAGE_BYTES } from "./transcript-pages.ts";
import { headers, loadWebAccess, WebAccessConfigError } from "./web-access.ts";
import { webAsset } from "./web-assets.ts";
import { linkPagePath, linkReturn, loginPage } from "./web-login.ts";
import { MAX_WORKSPACE_UPLOAD_BYTES, WorkspaceAccess, workspacePlatform } from "./workspace-access.ts";
import { sameDirectoryIdentity } from "./cli-history-identity.ts";
import { downloadWorkspaceFile } from "./workspace-download.ts";
import { WorkbenchState, workbenchMutation } from "./workbench-state.ts";
import { WEB_ACP_BYTES, webAcpRequest } from "./web-acp.ts";
import { WEB_EXTRA_BYTES, webExtraRequest } from "./web-extra-management.ts";
import type { PreparedExtra } from "./extra-startup.ts";

export type AppSettings = {
  readonly dataDir: string;
  readonly workspaces: readonly string[];
  readonly engineCommand: readonly [string, ...string[]];
  readonly prepareEngine?: (cwd: string) => Promise<PreparedExtra>;
  readonly nativeEnv?: Readonly<NodeJS.ProcessEnv>;
  readonly port: number;
  readonly cliAgentDir?: string;
  readonly webEnv?: Readonly<NodeJS.ProcessEnv>;
  readonly sendFile?: boolean;
  readonly renderGenui?: boolean;
  readonly terminalObserver?: boolean;
};

const MAX_REQUEST_BYTES = 12 * 1024 * 1024;
const MAX_JSON_BYTES = 512 * 1024;
const MAX_SSE_FRAME_BYTES = 96 * 1024;
const MAX_STREAM_CLIENTS = 16;
const MAX_HISTORY_DIRECTORIES = 32;
const MAX_HISTORY_SELECTIONS_PER_DIRECTORY = 400;
const MAX_HISTORY_DELETE_IDS = 32;
const MAX_HISTORY_DELETE_BYTES = 16 * 1024;
const SSE_PREFIX = "event: omo\ndata: ";
const SSE_SUFFIX = "\n\n";
const LINK_VIEWER_CSP = "default-src 'none'; script-src 'self' 'unsafe-inline' blob: data:; style-src 'self' 'unsafe-inline' blob: data:; img-src 'self' data: blob:; font-src data: blob:; media-src data: blob:; connect-src 'none'; frame-src 'self' blob: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
const linkViewerHeaders = {
  "Cache-Control": "no-store", "Content-Security-Policy": LINK_VIEWER_CSP,
  "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "SAMEORIGIN",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
} as const;
const linkViewerShell = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>OmO Web link viewer</title></head><body><main id=\"link-viewer\" data-omo-link-viewer=\"1\"></main></body></html>";
const LIVE_TRANSCRIPT_EVENTS = new Set([
  "message_start", "message_update", "message_end",
  "tool_execution_start", "tool_execution_update", "tool_execution_end",
]);
const encoder = new TextEncoder();
const workspacePath = z.strictObject({ path: z.string().min(1).max(4096), purpose: z.enum(["workspace", "browse"]).optional() });
const workspaceDecision = z.strictObject({ confirmation: z.uuid(), allow: z.boolean() });
const workspaceRemoval = z.strictObject({ path: workspacePath.shape.path });
const folderCreation = z.strictObject({ path: workspacePath.shape.path, name: z.string().min(1).max(255) });
const overviewDeleteInput = z.strictObject({
  confirm: z.literal(true),
  ids: z.array(overviewId).min(1).max(MAX_HISTORY_DELETE_IDS)
    .refine(ids => new Set(ids).size === ids.length),
});
const historyDeleteInput = overviewDeleteInput.extend({ cwd: workspacePath.shape.path });
type HistorySelection = { readonly id: string; readonly row?: ScopedSummary };
const cliLiveActions = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("connect") }),
  z.strictObject({ action: z.literal("disconnect") }),
  terminalInput.omit({ expectedTurnId: true }).extend({ action: z.literal("input"), mode: z.literal("prompt") }),
  z.strictObject({ action: z.literal("stop"), expectedTurnId: terminalInput.shape.expectedTurnId.unwrap() }),
]);

function jsonText(value: unknown): string | undefined {
  try { return JSON.stringify(value); }
  catch (error) {
    // Native JSON may parse successfully but be too deeply nested to serialize.
    if (!(error instanceof RangeError)) throw error;
    return undefined;
  }
}

function jsonWithin(value: unknown, limit: number, status = 200): Response | undefined {
  const text = jsonText(value);
  if (text === undefined || Buffer.byteLength(text) > limit) return;
  return new Response(text, { status, headers: { ...headers, "Content-Type": "application/json" } });
}

function apiJson(value: unknown, status = 200, write = false): Response {
  return jsonWithin(value, MAX_JSON_BYTES, status) ?? Response.json(write ? {
    code: "response_too_large_outcome_unknown",
    error: "操作回复超出 Web 读取上限或无法安全序列化。操作可能已经执行；请刷新检查状态，不要重复提交。",
  } : {
    code: "response_too_large", error: "回复超出 Web 读取上限或无法安全序列化，未返回不完整的数据。",
  }, { status: 502, headers });
}

function terminalPayloadTooLarge() {
  return new WebError(502, "terminal_payload_too_large", "CLI 会话数据超出 Web 读取上限，请在本机终端查看。");
}

function terminalSnapshotJson(value: TerminalTranscript): Response {
  const original = jsonWithin(value, TRANSCRIPT_PAGE_BYTES);
  if (original) return original;
  const metadata = { ...value, messages: [], transcript: value.transcript ?? { status: "truncated" } };
  // Keep session, attach and turn identity untouched. Use a contiguous recent
  // suffix of already-projected display rows, with full JSON envelope overhead.
  let remaining = TRANSCRIPT_PAGE_BYTES - Buffer.byteLength(JSON.stringify(metadata));
  let start = value.messages.length;
  while (start > 0) {
    const cost = Buffer.byteLength(JSON.stringify(value.messages[start - 1])) + Number(start < value.messages.length);
    if (cost > remaining) break;
    remaining -= cost;
    start--;
  }
  const result = jsonWithin({ ...metadata, messages: value.messages.slice(start) }, TRANSCRIPT_PAGE_BYTES);
  if (!result) throw terminalPayloadTooLarge();
  return result;
}

function sseFrame(event: WireObject): Uint8Array | undefined {
  const text = jsonText(event);
  if (text === undefined || Buffer.byteLength(text) + SSE_PREFIX.length + SSE_SUFFIX.length > MAX_SSE_FRAME_BYTES) return;
  return encoder.encode(`${SSE_PREFIX}${text}${SSE_SUFFIX}`);
}

function browserEngineStatus(status: EngineStatus): EngineStatus {
  return sseFrame({ type: "engine", engine: status }) ? status : status.online ? { online: true }
    : { online: false, error: "OmO 状态详情超出 Web 读取上限，请查看本机终端。" };
}

function activityResponse(data: NativeActivityView): Response {
  if (data.status === "unavailable") return apiJson({ status: data.status, reason: data.reason });
  const { status, connected, language, updatedAt, runs, tasks } = data;
  return apiJson({ status, connected, language, updatedAt, runs, tasks });
}

async function payload(request: Request, maxBytes?: number): Promise<unknown> {
  if (request.headers.get("content-type")?.split(";")[0]?.toLowerCase() !== "application/json") {
    throw new WebError(415, "json_required", "需要 application/json 请求体。");
  }
  try {
    if (maxBytes === undefined || !request.body) return await request.json();
    const buffer = Buffer.alloc(maxBytes);
    const reader = request.body.getReader();
    let bytes = 0;
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        if (next.value.byteLength > maxBytes - bytes) {
          void reader.cancel().catch(() => undefined);
          throw new WebError(413, "request_too_large", "请求体超过上限。");
        }
        buffer.set(next.value, bytes);
        bytes += next.value.byteLength;
      }
    } finally { reader.releaseLock(); }
    return JSON.parse(buffer.subarray(0, bytes).toString("utf8"));
  }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new WebError(400, "invalid_json", "请求体不是有效 JSON。");
  }
}

export async function startApp(settings: AppSettings) {
  const access = await loadWebAccess(settings.webEnv ?? {}, settings.port);
  const workspaces = await WorkspaceAccess.fromConfig(settings.workspaces,
    WorkbenchState.loadWorkspaceRoots(settings.dataDir));
  const root = workspaces.engineDirectory();
  if (!root) throw new WebError(400, "invalid_workspace", "至少需要一个允许的工作目录。");
  const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
  const tokenBytes = Buffer.from(secret);
  const profile = settings.cliAgentDir?.trim() || undefined;
  const history = new CliHistory(profile, workspaces);
  const overview = new SessionOverview(profile);
  const native = new NativeActivity(profile);
  let legacyHistorySessions = new Map<string, ScopedSummary>();
  const scopedHistorySessions = new Map<string, Map<string, ScopedSummary>>();
  let removingHistory = false;
  const historyKey = (session: ScopedSummary, exact: boolean) => createHmac("sha256", tokenBytes)
    .update(JSON.stringify([session.cwd, session.id, session.workspaceKey,
      ...(exact ? ["exact", session.journal] : [])])).digest("hex");
  async function activityFor(durableId: string, cwd: string, expectedKey?: string): Promise<Response> {
    const key = await workspaces.exact(cwd);
    if (key === undefined || (expectedKey !== undefined && !sameDirectoryIdentity(expectedKey, key))) {
      throw new WebError(403, "workspace_refused", "此工作目录已不可用。");
    }
    const data = await native.read(durableId, cwd);
    if (expectedKey !== undefined && !sameDirectoryIdentity(expectedKey, await workspaces.exact(cwd) ?? "")) {
      throw new WebError(403, "workspace_refused", "此工作目录已不可用。");
    }
    return activityResponse(data);
  }
  const clients = new Map<ReadableStreamDefaultController<Uint8Array>, { expires: number; cleanup: () => void }>();
  const forget = (client: ReadableStreamDefaultController<Uint8Array>) => {
    clients.get(client)?.cleanup();
    return clients.delete(client);
  };
  const disconnect = (client: ReadableStreamDefaultController<Uint8Array>) => {
    if (!forget(client)) return;
    // The stream may already be closed or cancelled by the peer; that must
    // never throw into the heartbeat or event fanout path.
    try { client.close(); } catch { /* already closed */ }
  };
  const publish = (chunk: Uint8Array) => {
    const now = Date.now();
    for (const [client, { expires }] of clients) {
      if (expires <= now || (client.desiredSize ?? 0) <= 0) { disconnect(client); continue; }
      try { client.enqueue(chunk); } catch { disconnect(client); }
    }
  };
  const fanout = (event: WireObject) => {
    if (!clients.size) return;
    const chunk = sseFrame(event);
    if (chunk) return publish(chunk);
    // Sessions.event has already matched the Native route and substituted its
    // Web id. An unscoped overflow must not invalidate arbitrary sessions.
    const id = sessionKey.safeParse(event.sessionId);
    if (!id.success) return;
    const type = typeof event.type === "string" && LIVE_TRANSCRIPT_EVENTS.has(event.type)
      ? "transcript_refresh_required" : "state_refresh_required";
    const refresh = sseFrame({ type, sessionId: id.data });
    if (refresh) publish(refresh);
  };
  const terminals = new TerminalSessions(profile, workspaces, id => fanout({ type: "cli-live", id }));
  // Default sharing primary: the engine is a Web-owned private non-listening
  // stdio host whose profile env is pinned to the configured agent dir, so its
  // journals land in the same bucket CliHistory scans. Listening socket hosts
  // are not offered: a discoverable endpoint lets another stock TUI attach to
  // the Web host instead of being refused by the native holder guard.
  const cliProfileDir = profile === undefined ? undefined : resolve(profile);
  const { OMO_WEB_PASSWORD_FILE: _passwordFile, OMO_WEB_ACP_AGENTS_MODULE: _agentsModule,
    OMO_WEB_ACP_ROUTES_MODULE: _routesModule, OMO_WEB_ACP_CUSTODY: _custody,
    OMO_WEB_EXTRA_PROMPTS_MODULE: _promptsModule, OMO_WEB_EXTRA_PLANNING_MODULE: _planningModule,
    OMO_WEB_EXTRA_COMPACT_MODULE: _compactModule, ...engineEnv } = settings.nativeEnv ?? process.env;
  const linkOrigins = access.protected ? parseLinkOrigins(settings.webEnv?.OMO_WEB_LINK_ORIGINS) : [];
  const linksEnabled = access.protected && linkOrigins.length > 0;
  const linkService = linksEnabled ? new LinkService(linkOrigins) : undefined;
  let extensionPath: string | undefined;
  let attachmentQuota: number | undefined;
  if (settings.sendFile || linksEnabled) {
    if (settings.sendFile) {
      const raw = settings.webEnv?.OMO_WEB_ATTACHMENT_QUOTA_BYTES;
      if (raw !== undefined) {
        const bytes = Number(raw);
        if (!/^[0-9]+$/u.test(raw) || bytes < 1 || !Number.isSafeInteger(bytes)) {
          throw new WebAccessConfigError("OMO_WEB_ATTACHMENT_QUOTA_BYTES", "Expected a positive whole number of bytes, or leave it unset.");
        }
        attachmentQuota = bytes;
      }
    }
    const extension = new URL("../native/web-send-file.mjs", import.meta.url);
    if (!(await Bun.file(extension).exists())) {
      throw new WebError(500, "missing_extension", settings.sendFile ? "缺少文件发送扩展。" : "缺少链接扩展。");
    }
    extensionPath = fileURLToPath(extension);
  }
  let observerPath: string | undefined;
  if (settings.terminalObserver !== false) {
    const observer = new URL("../native/web-terminal-observer.mjs", import.meta.url);
    if (!(await Bun.file(observer).exists())) throw new WebError(500, "missing_extension", "缺少终端观察扩展。");
    observerPath = fileURLToPath(observer);
  }
  const extensions: string[] = [];
  if (extensionPath) extensions.push("--extension", extensionPath);
  if (observerPath) extensions.push("--extension", observerPath);
  if (settings.renderGenui) {
    const extension = new URL("../native/web-genui.mjs", import.meta.url);
    const files = [extension, ...["web-genui-schema", "web-genui-v2", "web-genui-v2-schema", "web-genui-v2-fallback"]
      .map(name => new URL(`../native/${name}.mjs`, import.meta.url))];
    if (!(await Promise.all(files.map(path => Bun.file(path).exists()))).every(Boolean)) {
      throw new WebError(500, "missing_extension", "缺少 GenUI 扩展。");
    }
    extensions.push("--extension", fileURLToPath(extension));
  }
  const prepared = await settings.prepareEngine?.(root);
  const webAcp = cliProfileDir ? prepared?.acp : undefined;
  const webExtra = cliProfileDir ? prepared?.management : undefined;
  const explicitExtraPaths = (prepared?.paths ?? []).filter(path => path !== webExtra?.planning);
  for (const path of explicitExtraPaths) extensions.push("--extension", path);
  // Used only by the private Native child and sessions opened by this host.
  const acpCustody = webAcp || webExtra ? randomBytes(32).toString("hex") : undefined;
  if (webAcp) {
    const extension = new URL("../native/web-acp.mjs", import.meta.url);
    if (!(await Bun.file(extension).exists())) throw new WebError(500, "missing_extension", "缺少 Web ACP 扩展。");
    extensions.push("--extension", fileURLToPath(extension));
  }
  if (webExtra) {
    // Preserve Extra's Native resource identity so this explicit entry wins over
    // both the installed package and the same-identity profile extension.
    const extension = new URL("../native/extra-planning-overlay/extensions/planning-guide/index.js", import.meta.url);
    const required = [extension, new URL("../native/extra-planning-overlay/package.json", import.meta.url),
      new URL("../native/web-extra-management.mjs", import.meta.url)];
    if (!(await Promise.all(required.map(file => Bun.file(file).exists()))).every(Boolean)) {
      throw new WebError(500, "missing_extension", "缺少 Web Extra 扩展。");
    }
    extensions.push("--extension", fileURLToPath(extension));
  } else if (cliProfileDir) {
    const extension = new URL("../native/web-extra-management.mjs", import.meta.url);
    if (!(await Bun.file(extension).exists())) throw new WebError(500, "missing_extension", "缺少 Web 上下文扩展。");
    extensions.push("--extension", fileURLToPath(extension));
  }
  const managementEnv = { OMO_WEB_ACP_CUSTODY: acpCustody,
    ...(webAcp && { OMO_WEB_ACP_AGENTS_MODULE: webAcp.agents, OMO_WEB_ACP_ROUTES_MODULE: webAcp.routes }),
    ...(webExtra && { OMO_WEB_EXTRA_PROMPTS_MODULE: webExtra.prompts, OMO_WEB_EXTRA_PLANNING_MODULE: webExtra.planning,
      OMO_WEB_EXTRA_COMPACT_MODULE: webExtra.compaction }) };
  let linkBridge: { readonly secret: string; readonly register: (input: unknown, signal: AbortSignal) => Promise<unknown> } | undefined;
  if (linkService) {
    const service = linkService;
    linkBridge = {
      secret: randomBytes(32).toString("hex"),
      register: async (input, signal) => {
        const parsed = linkRegistrationSchema.parse(input);
        const binding = await sessions.linkBinding(parsed);
        return await service.register(parsed, binding, signal);
      },
    };
  }
  const bridge = extensionPath
    ? await startSendFile(settings.dataDir, input => sessions.attachmentBinding(input), attachmentQuota, linkBridge) : undefined;
  const sendFile = settings.sendFile ? bridge : undefined;
  const command: readonly [string, ...string[]] = extensions.length
    ? [...settings.engineCommand, ...extensions]
    : settings.engineCommand;
  const sendFileEnv = sendFile ? { OMO_WEB_SEND_FILE_BRIDGE: sendFile.url, OMO_WEB_SEND_FILE_SECRET: sendFile.secret } : {};
  const linkEnv = linkService && bridge?.link ? { OMO_WEB_LINK_BRIDGE: bridge.link.url, OMO_WEB_LINK_SECRET: bridge.link.secret } : {};
  const engine: Engine = new Engine(command, root, event => sessions.event(event), status => {
    if (!status.online) sessions.disconnected();
    if (clients.size) fanout({ type: "engine", engine: browserEngineStatus(status) });
  }, undefined, cliProfileDir === undefined ? { env: { ...engineEnv, ...sendFileEnv, ...linkEnv } } : { privateHost: true, env: { ...engineEnv, ...sendFileEnv, ...linkEnv, ...managementEnv,
    OMO_CODING_AGENT_DIR: cliProfileDir, SENPI_CODING_AGENT_DIR: cliProfileDir, PI_CODING_AGENT_DIR: cliProfileDir,
    // Controlled client capability, not user config: private in-process stdio
    // ignores `question` from set_client_info, so native ask_user_question
    // would fall back to a select dialog and lose structured UI. Verified on
    // omo 5.1.81: this env restores real pendingQuestions with explicit settle.
    OMO_RPC_CLIENT_CAPABILITIES: "question", SENPI_RPC_CLIENT_CAPABILITIES: "question",
    PI_RPC_CLIENT_CAPABILITIES: "question" } });
  const sessions: Sessions = new Sessions(settings.dataDir, workspaces, engine, fanout,
    async (nativeSessionId, cwd) => history.branchSource(nativeSessionId, cwd),
    { sameProfile: cliProfileDir !== undefined,
      ...(cliProfileDir === undefined ? {} : { profileDir: cliProfileDir }),
      ...(prepared?.paths.length ? { extraCommandPaths: new Set(prepared.paths) } : {}), acpCustody });
  try { await sessions.load(); } catch (error) { await bridge?.stop(); linkService?.stop(); throw error; }
  const workbenchState = new WorkbenchState(settings.dataDir);
  // Folders persist like opened sessions: every workspace root is stored
  // with its directory identity and restored on the next start. A folder
  // whose directory was deleted or replaced drops out through exact() and
  // is removed from the persisted set at the same moment.
  workbenchState.setWorkspaceRoots(workspaces.rootEntries());
  workspaces.onRootsChanged = entries => workbenchState.setWorkspaceRoots(entries);
  async function selectedHistory(id: string | undefined) {
    let selected = id === undefined ? undefined : legacyHistorySessions.get(id);
    if (id !== undefined) {
      for (const catalog of scopedHistorySessions.values()) {
        const row = catalog.get(id);
        if (row !== undefined) {
          selected = row;
          break;
        }
      }
    }
    if (!selected || selected.workspaceKey === undefined ||
        !sameDirectoryIdentity(selected.workspaceKey, await workspaces.exact(selected.cwd) ?? "")) {
      throw new WebError(404, "history_not_found", "找不到这条 CLI 历史，请刷新列表。");
    }
    return selected;
  }
  async function removeHistory(request: Request) {
    const { cwd, ids } = historyDeleteInput.parse(await payload(request, MAX_HISTORY_DELETE_BYTES));
    const workspaceKey = await workspaces.exact(cwd);
    if (workspaceKey === undefined) throw new WebError(403, "workspace_refused", "此工作目录未获授权或已不可用。");
    const catalog = scopedHistorySessions.get(cwd);
    const selections = ids.map(id => {
      const row = catalog?.get(id);
      return { id, row: row?.cwd === cwd && row.workspaceKey !== undefined && sameDirectoryIdentity(row.workspaceKey, workspaceKey) ? row : undefined };
    });
    const removal = await removeHistorySelections(request, selections, async () => {
      if (!sameDirectoryIdentity(workspaceKey, await workspaces.exact(cwd) ?? "")) {
        throw new WebError(403, "workspace_refused", "此工作目录未获授权或已不可用。");
      }
    });
    for (const { id, status } of removal.results) if (status === "deleted") catalog?.delete(id);
    return removal;
  }
  async function removeHistorySelections(request: Request, selections: readonly HistorySelection[], checkWorkspace?: () => Promise<void>) {
    const unverified = (reason: string) => ({ status: "unverified" as const, reason });
    if (!selections.some(item => item.row) || !historyQuarantineSupported()) {
      return { results: selections.map(({ id, row }) => ({ id,
        ...(row === undefined ? { status: "stale" as const } : unverified("unsupported")) })) };
    }
    if (removingHistory) throw new WebError(409, "history_delete_busy", "已有一批 CLI 历史正在移除，请刷新后重试。");
    removingHistory = true;
    try {
      const [webOwners, terminal] = await Promise.all([sessions.cliHistoryOwners(), terminals.historyOwnersDetailed()]);
      await checkWorkspace?.();
      if (request.signal.aborted) throw new WebError(408, "request_aborted", "本次请求已取消。");
      const owners = [...(webOwners ?? []), ...(terminal.owners ?? [])];
      const inventories = new Map<string, Awaited<ReturnType<CliHistory["deletionInventoryDetailed"]>>>();
      const statusFor = async (row: ScopedSummary): Promise<{ status: HistoryDeleteStatus; reason?: string }> => {
        let parked = false;
        for (const owner of owners) {
          if (owner.nativeId !== row.nativeSessionId && (!row.journal || owner.path !== row.journal.path)) continue;
          if (!owner.parked) return { status: "in_use" };
          parked = true;
        }
        if (parked) return { status: "in_use", reason: "rpc-parked" };
        if (request.signal.aborted) return unverified("request-ended");
        if (!webOwners) return unverified("web-owners-unverified");
        if (!terminal.owners) return unverified(terminal.cause);
        const bucket = sessionDirName(row.cwd);
        const proof = inventories.get(bucket) ?? await history.deletionInventoryDetailed(row.cwd);
        inventories.set(bucket, proof);
        const { inventory } = proof;
        if (inventory === "unverified") return unverified(proof.cause);
        if (inventory === "unsafe") return { status: inventory };
        const remove = (selected: ScopedSummary) => request.signal.aborted ? "unverified" : quarantineCliHistory(selected, inventory);
        let status: HistoryDeleteStatus;
        if (checkWorkspace || row.journal?.profileKey === undefined) {
          // A scoped selection must keep the workspace identity captured at
          // selection time, even when it also carries the profile identity.
          status = await sessions.removeCliHistory(row, () => remove(row));
        } else {
          const workspaceKey = await workspaces.exact(row.cwd);
          // Unselected directories go directly to the Native move lock.
          const selected = { ...row, workspaceKey };
          status = workspaceKey === undefined ? remove(row) : await sessions.removeCliHistory(selected, () => remove(selected));
        }
        return status === "unverified" ? unverified(request.signal.aborted ? "request-ended" : "journal-unverified") : { status };
      };
      const results: { id: string; status: HistoryDeleteStatus; reason?: string }[] = [];
      for (const { id, row } of selections) {
        results.push({ id, ...(row === undefined ? { status: "stale" as const } : await statusFor(row)) });
      }
      return { results };
    } finally {
      removingHistory = false;
    }
  }
  async function liveBranchSource(id: string) {
    const { nativeSessionId, cwd, leafId } = await terminals.branchIdentity(id);
    return { ...await history.branchSource(nativeSessionId, cwd), leafId };
  }

  const fetch = async (request: Request, listener?: Bun.Server<undefined>): Promise<Response> => {
    const json = (value: unknown, status = 200) => apiJson(value, status, request.method !== "GET");
    try {
      const { pathname, searchParams } = new URL(request.url);
      const address = listener?.requestIP(request)?.address;
      const login = pathname === "/auth/login" || pathname === "/auth/reauth";
      const linkPage = linkService && access.protected && linkPagePath.test(pathname);
      if (access.protected && (login || pathname === "/login.css" || pathname === "/link-login.js")) {
        const authority = access.requestAuthority(request, url);
        if (request.method === "GET") {
          if (login) return await loginPage(request, pathname === "/auth/reauth");
          const file = webAsset(pathname)!;
          if (!(await file.exists())) throw new WebError(404, "missing_asset", "静态资源不存在，请先执行 bun run build。");
          return new Response(file, { headers: { ...headers, "Content-Type": file.type } });
        }
        if (!login || request.method !== "POST") throw new WebError(405, "method_refused", "该 HTTP 方法不可用。");
        const result = await access.login(request, authority, address ?? "");
        if (result.status !== 303) return await loginPage(request, pathname === "/auth/reauth", result.status,
          "retryAfter" in result ? result.retryAfter : undefined);
        return new Response(null, { status: 303, headers: { ...headers, "Set-Cookie": result.cookie,
          Location: pathname === "/auth/reauth" ? "/auth/complete" : linkReturn(searchParams.get("next")) ?? "/" } });
      }
      const auth = access.authorize(request, url, tokenBytes, address);
      if (auth instanceof Response) {
        if (auth.status === 401 && (pathname === "/" || linkPage) && request.method === "GET" && !request.headers.has("Authorization")) {
          return await loginPage(request, false);
        }
        return auth;
      }
      if (access.protected && pathname === "/auth/logout" && request.method === "POST") {
        emptyBody.parse(await payload(request));
        return new Response("{}", { headers: { ...headers, "Content-Type": "application/json",
          "Set-Cookie": access.logout(request, access.requestAuthority(request, url), tokenBytes) } });
      }
      // Native compact can take up to 180 s. Rejected requests keep the short listener default.
      listener?.timeout(request, 240);

      if (request.method === "GET") {
        if (linkPage) {
          return new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>OmO Web</title><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/tool-ledger.css"><script defer src="/link-page.js"></script></head><body class="link-page"></body></html>`, {
            headers: { ...headers, "Content-Type": "text/html; charset=utf-8",
              "Content-Security-Policy": `${headers["Content-Security-Policy"]}; frame-src 'self'` },
          });
        }
        const lookup = /^\/api\/links\/([a-f0-9-]{36})$/u.exec(pathname);
        if (lookup?.[1] && linkService && access.protected) {
          const session = linkService.sessionForLink(lookup[1]);
          await sessions.authorizeLink(session);
          const response = json({ session, token: secret, ...linkService.metadata(session, lookup[1]) });
          const migrated = auth && access.migrateCookie(request, url);
          if (migrated) response.headers.set("Set-Cookie", migrated);
          return response;
        }
        if (access.protected && pathname === "/auth/complete") {
          return new Response("<!doctype html><title>OmO Web</title>", { headers: {
            ...headers, "Content-Type": "text/html", "X-Frame-Options": "SAMEORIGIN",
            "Content-Security-Policy": "default-src 'none'; frame-ancestors 'self'",
          } });
        }
        if (linkService && (pathname === "/link-viewer" || pathname === "/link-viewer.js" || pathname === "/link-streams.js" || pathname === "/link-runtime.js")) {
          if (pathname === "/link-viewer") {
            const file = Bun.file(new URL("../public/link-viewer.html", import.meta.url));
            const response = await file.exists()
              ? new Response(file, { headers: { ...linkViewerHeaders, "Content-Type": "text/html; charset=utf-8" } })
              : new Response(linkViewerShell, { headers: { ...linkViewerHeaders, "Content-Type": "text/html; charset=utf-8" } });
            return response;
          }
          const file = Bun.file(new URL(pathname === "/link-runtime.js" ? "../dist/link-runtime.js" : `../public${pathname}`, import.meta.url));
          if (!(await file.exists())) throw new WebError(404, "not_found", "找不到这个地址。");
          return new Response(file, { headers: { ...linkViewerHeaders,
            "Content-Type": pathname.endsWith(".js") ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8" } });
        }
        const file = webAsset(pathname);
        if (file && !login && pathname !== "/login.css") {
          if (!(await file.exists())) throw new WebError(404, "missing_asset", "静态资源不存在，请先执行 bun run build。");
          const csp = pathname === "/" && access.protected
            ? { "Content-Security-Policy": `${headers["Content-Security-Policy"]}; frame-src 'self'` } : {};
          return new Response(file, { headers: { ...headers, ...csp, "Content-Type": file.type } });
        }
        if (pathname === "/api/bootstrap") {
          try {
            await workspaces.verifyEngineDirectory(root);
            await engine.probe();
          } catch (error) {
            if (!(error instanceof WebError)) throw error;
          }
          const response = json({ token: secret, engine: browserEngineStatus(engine.status), workspaces: await workspaces.paths(), sessions: await sessions.scopedList(),
            workbenchState: true,
            ...(webExtra && { extraManagement: true }),
            ...(cliProfileDir && { nativeContextComposition: true }),
            handoff: sessions.handoffSupport(), fileBrowser: { platform: workspacePlatform }, unprotected: access.unprotected,
            ...(auth ? { cookieSignIn: true } : {}) });
          const migrated = auth && access.migrateCookie(request, url);
          if (migrated) response.headers.set("Set-Cookie", migrated);
          return response;
        }
        if (pathname === "/api/sessions") return json({ sessions: await sessions.scopedList() });
        if (pathname === "/api/session-overview/groups") return json(await overview.groups(searchParams));
        const overviewGroup = /^\/api\/session-overview\/groups\/([a-f0-9]{64})\/sessions$/u.exec(pathname);
        if (overviewGroup?.[1]) return json(await overview.sessions(overviewId.parse(overviewGroup[1]), searchParams));
        const overviewTranscript = /^\/api\/session-overview\/sessions\/([a-f0-9]{64})(\/content)?$/u.exec(pathname);
        if (overviewTranscript?.[1]) {
          const id = overviewId.parse(overviewTranscript[1]);
          return json(await (overviewTranscript[2] ? overview.transcriptContent(id, searchParams) : overview.transcript(id, searchParams)));
        }
        if (pathname === "/api/workbench-state") return json(workbenchState.snapshot());
        if (pathname === "/api/cli-follow") {
          const follow = await terminals.follow();
          return follow.status === "ok" ? terminalSnapshotJson(follow) : json(follow);
        }
        if (pathname === "/api/cli-live") {
          const listing = jsonWithin(await terminals.list(), TRANSCRIPT_PAGE_BYTES);
          if (!listing) throw terminalPayloadTooLarge();
          return listing;
        }
        if (pathname === "/api/cli-history") {
          const requested = searchParams.has("cwd") ? workspacePath.shape.path.parse(searchParams.get("cwd")) : undefined;
          if (requested !== undefined && searchParams.size !== 1) {
            throw new WebError(400, "invalid_request", "请求参数不正确。");
          }
          const scope = requested === undefined ? undefined : { root: requested, workspaceKey: await workspaces.exact(requested) };
          if (scope !== undefined && scope.workspaceKey === undefined) {
            throw new WebError(403, "workspace_refused", "此工作目录未获授权或已不可用。");
          }
          const { available, sessions: rows } = await history.listWithIds(scope);
          if (scope !== undefined && !sameDirectoryIdentity(scope.workspaceKey ?? "", await workspaces.exact(scope.root) ?? "")) {
            throw new WebError(403, "workspace_refused", "此工作目录未获授权或已不可用。");
          }
          const returned = new Map<string, ScopedSummary>();
          const result: { id: string; name: string; cwd: string; updatedAt: number; adopted: boolean; webSessionId?: string }[] = [];
          let bytes = Buffer.byteLength(JSON.stringify({ available, sessions: [] }));
          const entries = rows.map(row => [historyKey(row, scope !== undefined), row] as const);
          const returnedNativeIds = new Set<string>();
          // Preserve the legacy last-row value for duplicated recorded IDs.
          for (const [id, row] of scope === undefined ? new Map(entries) : entries) {
            if (returned.has(id) || (scope !== undefined && returnedNativeIds.has(row.nativeSessionId))) continue;
            const { cwd, updatedAt, nativeSessionId, workspaceKey } = row;
            const name = scope === undefined ? row.name : row.name.slice(0, 256);
            const alias = sessions.findAlias(nativeSessionId, cwd, workspaceKey);
            const summary = { id, name, cwd, updatedAt, adopted: alias !== undefined,
              ...(scope !== undefined && alias ? { webSessionId: alias } : {}) };
            if (scope !== undefined) {
              bytes += Buffer.byteLength(JSON.stringify(summary)) + Number(result.length > 0);
              if (bytes > MAX_JSON_BYTES) break;
            }
            result.push(summary);
            returnedNativeIds.add(nativeSessionId);
            returned.set(id, row.name === name ? row : { ...row, name });
          }
          if (scope === undefined) {
            legacyHistorySessions = returned;
          } else if (returned.size) {
            // Keep recently returned references independently per directory.
            // A hot bucket cannot churn a different directory's selections.
            const catalog = scopedHistorySessions.get(scope.root) ?? new Map<string, ScopedSummary>();
            for (const [id, row] of returned) {
              catalog.delete(id);
              catalog.set(id, row);
            }
            for (const id of catalog.keys()) {
              if (catalog.size <= MAX_HISTORY_SELECTIONS_PER_DIRECTORY) break;
              catalog.delete(id);
            }
            scopedHistorySessions.delete(scope.root);
            scopedHistorySessions.set(scope.root, catalog);
            for (const cwd of scopedHistorySessions.keys()) {
              if (scopedHistorySessions.size <= MAX_HISTORY_DIRECTORIES) break;
              scopedHistorySessions.delete(cwd);
            }
          }
          return json({ available, sessions: result });
        }
        const historyRoute = /^\/api\/cli-history\/([a-f0-9]{64})(\/activity)?$/.exec(pathname);
        if (historyRoute) {
          const [, id, activity] = historyRoute;
          const selected = await selectedHistory(id);
          const { session, messages, internal } = await history.read(selected.id, selected.cwd, selected.workspaceKey);
          if (session.cwd !== selected.cwd) throw new WebError(404, "history_not_found", "找不到这条 CLI 历史，请刷新列表。");
          if (activity) return await activityFor(internal.nativeSessionId, session.cwd, selected.workspaceKey);
          const { name, cwd, updatedAt } = session;
          const preview = jsonWithin({ session: { id, name, cwd, updatedAt,
            adopted: sessions.findAlias(internal.nativeSessionId, session.cwd, selected.workspaceKey) !== undefined }, messages },
          TRANSCRIPT_PAGE_BYTES);
          if (!preview) {
            throw new WebError(413, "history_preview_too_large", "CLI 历史预览超出 Web 读取上限或无法安全序列化，请在本机 OmO 查看原记录。");
          }
          return preview;
        }
        if (pathname === "/api/events") {
          if (clients.size >= MAX_STREAM_CLIENTS) throw new WebError(429, "too_many_streams", "打开的页面太多，请关闭部分页面后重试。");
          let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
          const stream = new ReadableStream<Uint8Array>({
            start(client) {
              controller = client;
              const close = () => disconnect(client);
              const expiry = auth && setTimeout(close, Math.max(0, auth.expires - Date.now()));
              auth?.disconnects.add(close);
              request.signal.addEventListener("abort", close, { once: true });
              clients.set(client, { expires: auth?.expires ?? Infinity, cleanup: () => {
                if (expiry) clearTimeout(expiry);
                auth?.disconnects.delete(close);
                request.signal.removeEventListener("abort", close);
              } });
              if (request.signal.aborted) { close(); return; }
              client.enqueue(encoder.encode("retry: 500\n\n"));
              const ready = sseFrame({ type: "ready", engine: browserEngineStatus(engine.status) });
              if (ready) client.enqueue(ready);
            },
            cancel() { if (controller) forget(controller); },
          }, { highWaterMark: 1024 * 1024, size: chunk => chunk?.byteLength ?? 0 });
          listener?.timeout(request, 0);
          return new Response(stream, { headers: { ...headers, Connection: "close",
            "Content-Type": "text/event-stream; charset=utf-8", "X-Accel-Buffering": "no" } });
        }
      } else if (pathname === "/api/workbench-state") {
        workbenchState.mutate(workbenchMutation.parse(await payload(request, 64 * 1024)));
        fanout({ type: "workbench-state-changed" });
        return json(workbenchState.snapshot());
      } else if (pathname === "/api/sessions") {
        const { cwd, name } = openInput.parse(await payload(request));
        return json({ session: await sessions.create(cwd, name) }, 201);
      } else if (pathname === "/api/engine/restart") {
        emptyBody.parse(await payload(request));
        const status = await engine.restart();
        return json({ engine: browserEngineStatus(status) });
      } else if (pathname === "/api/workspaces/browse") {
        const { path } = workspacePath.parse(await payload(request));
        return apiJson(await workspaces.browse(path));
      } else if (pathname === "/api/workspaces/folder") {
        const { path, name } = folderCreation.parse(await payload(request));
        return json(await workspaces.createDirectory(path, name), 201);
      } else if (pathname === "/api/workspaces/upload") {
        if (request.method !== "POST") throw new WebError(405, "method_not_allowed", "此入口只支持 POST。");
        listener?.timeout(request, 30);
        const { path, name, target } = folderCreation.extend({ target: z.string().regex(/^[a-f0-9]{64}$/u) })
          .parse(Object.fromEntries(searchParams));
        if (searchParams.size !== 3) throw new WebError(400, "invalid_request", "请求参数不正确。");
        const type = request.headers.get("Content-Type")?.split(";", 1)[0]?.trim();
        if (!type || !/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/iu.test(type) ||
            /^(multipart|message)\//iu.test(type)) {
          throw new WebError(415, "invalid_upload_type", "请选择普通文件。");
        }
        if (Number(request.headers.get("Content-Length")) > MAX_WORKSPACE_UPLOAD_BYTES) {
          throw new WebError(413, "upload_too_large", "文件超过 8 MiB。");
        }
        return json(await workspaces.upload(path, target, name, request.body), 201);
      } else if (pathname === "/api/workspaces/remove") {
        const { path } = workspaceRemoval.parse(await payload(request));
        const retained = new Set(workbenchState.snapshot().sessions);
        if (sessions.workspaceInUse(path, retained)) {
          throw new WebError(409, "workspace_in_use", "请先从侧栏移除该文件夹的会话。");
        }
        const removed = await workspaces.remove(path);
        return json(removed);
      } else if (pathname === "/api/workspaces/prepare") {
        const { path, purpose } = workspacePath.parse(await payload(request));
        return json(await workspaces.prepare(path, purpose ?? "workspace"));
      } else if (pathname === "/api/workspaces/confirm") {
        const { confirmation, allow } = workspaceDecision.parse(await payload(request));
        return json(await workspaces.confirm(confirmation, allow));
      }
      if (pathname === "/api/cli-history/delete" || pathname === "/api/session-overview/delete") {
        if (request.method !== "POST") throw new WebError(405, "method_not_allowed", "此入口只支持 POST。");
        if (request.headers.get("Origin") !== access.requestAuthority(request, url).origin) {
          throw new WebError(403, "origin_refused", "请求来源与监听地址不匹配。");
        }
        if (searchParams.size !== 0) throw new WebError(400, "invalid_request", "请求参数不正确。");
        if (pathname === "/api/session-overview/delete") {
          const { ids } = overviewDeleteInput.parse(await payload(request, MAX_HISTORY_DELETE_BYTES));
          return json(await removeHistorySelections(request, ids.map(id => ({ id, row: overview.selection(id) }))));
        }
        return json(await removeHistory(request));
      }

      const live = /^\/api\/cli-live\/([a-f0-9]{64})(?:\/(actions|branch-options|branches))?$/.exec(pathname);
      if (live?.[1]) {
        const [, id, resource] = live;
        if (request.method === "GET" && !resource) return terminalSnapshotJson(await terminals.snapshot(id));
        if (request.method === "GET" && resource === "branch-options") {
          return json(await sessions.branchOptionsFor(await liveBranchSource(id)));
        }
        if (request.method === "POST" && resource === "branches") {
          const selection = branchSelection.parse(await payload(request));
          const result = await sessions.branchFrom(await liveBranchSource(id), selection);
          return json(result, result.cancelled ? 200 : 201);
        }
        if (request.method === "POST" && resource === "actions") {
          const command = cliLiveActions.parse(await payload(request));
          switch (command.action) {
            case "connect": return terminalSnapshotJson(await terminals.attach(id));
            case "disconnect": return json(await terminals.detach(id));
            case "input": {
              const { mode, message, clientMessageId } = command;
              return json(await terminals.input(id, { mode, message, clientMessageId }));
            }
            case "stop": return json(await terminals.interrupt(id, command.expectedTurnId));
          }
        }
      }
      const historyResume = /^\/api\/cli-history\/([a-f0-9]{64})\/resume$/.exec(pathname);
      if (historyResume) {
        if (request.method === "POST") {
          emptyBody.parse(await payload(request));
          const selected = await selectedHistory(historyResume[1]);
          const source = await history.branchSource(selected.id, selected.cwd, selected.workspaceKey);
          return json({ session: await sessions.resumeCli(source, selected.name) });
        }
      }
      const historyBranch = /^\/api\/cli-history\/([a-f0-9]{64})\/(branch-options|branches)$/.exec(pathname);
      if (historyBranch) {
        const [, id, resource] = historyBranch;
        if (request.method === "GET" && resource === "branch-options") {
          const selected = await selectedHistory(id);
          return json(await sessions.branchOptionsFor(await history.branchSource(selected.id, selected.cwd, selected.workspaceKey)));
        }
        if (request.method === "POST" && resource === "branches") {
          const selection = branchSelection.parse(await payload(request));
          const selected = await selectedHistory(id);
          const result = await sessions.branchFrom(await history.branchSource(selected.id, selected.cwd, selected.workspaceKey), selection);
          return json(result, result.cancelled ? 200 : 201);
        }
      }
      const task = /^\/api\/sessions\/([a-z0-9-]+)\/native-runtime\/task\/([a-f0-9]{64})\/output$/u.exec(pathname);
      if (task?.[2]) {
        if (request.method !== "GET") throw new WebError(405, "method_not_allowed", "此入口只支持 GET。");
        const cursor = searchParams.size === 0 ? undefined : taskOutputCursor.safeParse(searchParams.get("cursor"));
        if (searchParams.size > 1 || cursor?.success === false) throw new WebError(400, "invalid_request", "请求参数不正确。");
        const result = await sessions.nativeTaskOutput(sessionKey.parse(task[1]), task[2], cursor?.data);
        return jsonWithin(result, TASK_OUTPUT_PAGE_BYTES) ?? json({ status: "malformed" });
      }
      const child = /^\/api\/sessions\/([a-z0-9-]+)\/native-runtime\/task\/([a-f0-9]{64})\/transcript$/u.exec(pathname);
      if (child?.[2]) {
        if (request.method !== "GET") throw new WebError(405, "method_not_allowed", "此入口只支持 GET。");
        const cursor = searchParams.size === 0 ? undefined : childTranscriptCursor.safeParse(searchParams.get("cursor"));
        if (searchParams.size > 1 || cursor?.success === false) throw new WebError(400, "invalid_request", "请求参数不正确。");
        const result = await sessions.nativeChildTranscript(sessionKey.parse(child[1]), child[2], cursor?.data);
        return jsonWithin(result, CHILD_TRANSCRIPT_PAGE_BYTES) ?? json({ status: "malformed" });
      }
      const background = /^\/api\/sessions\/([a-z0-9-]+)\/background(\/actions)?$/u.exec(pathname);
      if (background?.[1]) {
        const [, id, actionsPath] = background;
        if (actionsPath === undefined) {
          if (request.method !== "GET") throw new WebError(405, "method_not_allowed", "此入口只支持 GET。");
          if (searchParams.size > 0) throw new WebError(400, "invalid_request", "请求参数不正确。");
          return json(await sessions.background(sessionKey.parse(id)));
        }
        if (request.method !== "POST") throw new WebError(405, "method_not_allowed", "此入口只支持 POST。");
        return json(await sessions.backgroundAction(sessionKey.parse(id), backgroundActions.parse(await payload(request))));
      }
      const dag = /^\/api\/sessions\/([a-z0-9-]+)\/native-runtime\/dag\/([a-f0-9]{64})$/u.exec(pathname);
      if (request.method === "GET" && dag?.[2]) {
        const [scope = "current", ...extra] = searchParams.getAll("scope");
        if (extra.length || (scope !== "current" && scope !== "history")) {
          throw new WebError(400, "invalid_request", "请求参数不正确。");
        }
        return json(await sessions.nativeDag(sessionKey.parse(dag[1]), dag[2], scope));
      }
      const linkRoute = /^\/api\/sessions\/([a-z0-9-]+)\/links\/([a-f0-9-]+)(?:\/(request|close|extend|activity|stream))?$/u.exec(pathname);
      if (linkRoute?.[1] && linkRoute[2]) {
        const links = linkService;
        if (!links || !access.protected) throw new WebError(404, "not_found", "找不到这个地址。");
        if (auth && !auth.linkRequests) {
          const { loginKey } = auth;
          auth.linkRequests = new AbortController();
          auth.linkRequests.signal.addEventListener("abort", () => links.revokeLogin(loginKey), { once: true });
        }
        if (searchParams.size !== 0) throw new WebError(400, "invalid_request", "请求参数不正确。");
        const id = sessionKey.parse(linkRoute[1]);
        const linkId = linkRoute[2];
        const resource = linkRoute[3];
        try { await sessions.authorizeLink(id); }
        catch (error) {
          if (error instanceof WebError && (error.code === "session_not_found" || error.code === "workspace_refused")) {
            links.revokeSession(id);
          }
          throw error;
        }
        if (resource === undefined) {
          if (request.method !== "GET") throw new WebError(405, "method_not_allowed", "此入口只支持 GET。");
          return json(links.metadata(id, linkId));
        }
        if (resource === "activity") {
          if (request.method !== "GET") throw new WebError(405, "method_not_allowed", "此入口只支持 GET。");
          return json(links.activity(id, linkId));
        }
        if (request.method !== "POST") throw new WebError(405, "method_not_allowed", "此入口只支持 POST。");
        if (resource === "close") {
          emptyBody.parse(await payload(request, 4096));
          return json(links.close(id, linkId));
        }
        if (resource === "extend") {
          emptyBody.parse(await payload(request, 4096));
          return json(links.extend(id, linkId));
        }
        const loginKey = auth ? auth.loginKey : createHmac("sha256", tokenBytes).update("basic\0")
          .update(request.headers.get("authorization") ?? "").digest("hex");
        const signal = auth?.linkRequests ? AbortSignal.any([request.signal, auth.linkRequests.signal]) : request.signal;
        const workbenchOrigin = access.requestAuthority(request, url).origin;
        if (resource === "stream") {
          const streamInput = linkStreamRequestSchema.parse(await payload(request, LINK_STREAM_SEND_BYTES));
          if (signal.aborted) throw new WebError(408, "request_aborted", "本次请求已取消。");
          if (streamInput.action === "open") {
            return json(links.openStream(id, linkId, streamInput, { loginKey, signal, workbenchOrigin }));
          }
          if (streamInput.action === "poll") {
            return json(await links.pollStream(id, linkId, streamInput, { loginKey, signal, workbenchOrigin }));
          }
          if (streamInput.action === "send") {
            return json(links.sendStream(id, linkId, streamInput, { loginKey, workbenchOrigin }));
          }
          return json(links.closeStream(id, linkId, streamInput, { loginKey, workbenchOrigin }));
        }
        const input = linkRequestSchema.parse(await payload(request, LINK_REQUEST_ENVELOPE_BYTES));
        const result = await links.request(id, linkId, input, { loginKey, signal, workbenchOrigin });
        const response = jsonWithin(result, LINK_RESPONSE_ENVELOPE_BYTES);
        if (!response) throw new WebError(502, "link_response_too_large", "链接响应超出 Web 读取上限。");
        return response;
      }
      const attachment = /^\/api\/sessions\/([a-z0-9-]+)\/attachments\/([a-f0-9-]+)$/u.exec(pathname);
      if (request.method === "GET" && attachment?.[2] && sendFile) {
        const id = sessionKey.parse(attachment[1]);
        const cwd = await sessions.downloadWorkspace(id);
        if (searchParams.get("probe") === "1" && searchParams.size === 1) {
          return json(await sendFile.store.inspect(id, attachment[2], cwd));
        }
        return await sendFile.store.download(id, attachment[2], request.headers, cwd);
      }
      const inputAttachment = /^\/api\/sessions\/([a-z0-9-]+)\/attachments$/u.exec(pathname);
      if (request.method === "POST" && inputAttachment) {
        if (!sendFile) throw new WebError(501, "upload_unavailable", "此服务不能发送文件。");
        const id = sessionKey.parse(inputAttachment[1]);
        const name = searchParams.get("name");
        if (searchParams.size !== 1 || name === null) throw new WebError(400, "invalid_request", "请求参数不正确。");
        if (Number(request.headers.get("Content-Length")) > COMPOSER_FILE_BYTES) {
          throw new WebError(413, "upload_too_large", "文件超过 8 MiB。");
        }
        listener?.timeout(request, 30);
        const signal = AbortSignal.any([request.signal, AbortSignal.timeout(25_000)]);
        return json(await sendFile.store.upload(name, request.body, sessions.composerAttachmentBinding(id), signal), 201);
      }
      const download = /^\/api\/downloads\/(web|history|overview|live)\/([a-z0-9-]+)$/u.exec(pathname);
      if (download?.[1] && download?.[2]) {
        if (request.method !== "GET") throw new WebError(405, "method_not_allowed", "此入口只支持 GET。");
        const probe = searchParams.get("probe") === "1";
        const paths = searchParams.getAll("path");
        if (!paths.length || searchParams.size !== paths.length + Number(probe) ||
          (probe ? paths.length > 16 || url.search.length > 8193 : paths.length !== 1)) {
          throw new WebError(400, "invalid_request", "请求参数不正确。");
        }
        const scope = download[1];
        const rawId = download[2];
        let workspace: string;
        if (scope === "web") {
          workspace = await sessions.downloadWorkspace(sessionKey.parse(rawId));
        } else if (scope === "history") {
          workspace = (await selectedHistory(rawId)).cwd;
        } else if (scope === "overview") {
          workspace = await overview.downloadWorkspace(overviewId.parse(rawId));
          if (await workspaces.exact(workspace) === undefined) {
            throw new WebError(403, "workspace_refused", "此工作目录未获授权或已不可用。");
          }
        } else {
          workspace = await terminals.downloadWorkspace(rawId);
        }
        if (probe) {
          const available: string[] = [];
          for (const path of new Set(paths)) {
            request.signal.throwIfAborted();
            try {
              await downloadWorkspaceFile(workspace, path, request.headers, true);
              available.push(path);
            } catch (error) {
              if (!(error instanceof WebError) || ![400, 403, 404].includes(error.status)) throw error;
            }
          }
          return json({ available });
        }
        return await downloadWorkspaceFile(workspace, paths[0], request.headers);
      }
      const route = /^\/api\/sessions\/([a-z0-9-]+)(?:\/(options|model-preview|details|queue|tree|branch-runtime|instructions|capabilities|activity|native-runtime(?:\/dag-history)?|todo-history|workbench-status|actions|acp|extra|branch-options|branches|handoff|last-assistant|transcript(?:\/content)?))?$/i.exec(pathname);
      if (route) {
        const id = sessionKey.parse(route[1]);
        if (route[2] === "acp" || route[2] === "extra") {
          if (request.method !== "POST") throw new WebError(405, "method_refused", "该 HTTP 方法不可用。");
          if (searchParams.size) throw new WebError(400, "invalid_request", "请求参数不正确。");
          const acp = route[2] === "acp";
          const input = await payload(request, acp ? WEB_ACP_BYTES : WEB_EXTRA_BYTES);
          // Catalogue reads and changes are explicitly requested through this
          // Web control surface, never through the model or command relay.
          listener?.timeout(request, 45);
          return json(acp ? await sessions.acp(id, webAcpRequest.parse(input), request.signal)
            : await sessions.extra(id, webExtraRequest.parse(input), request.signal));
        }
        if (request.method === "POST" && route[2] === "actions") {
          const action = actions.parse(await payload(request));
          if (action.action === "navigate" && searchParams.size > 0) {
            throw new WebError(400, "invalid_request", "请求参数不正确。");
          }
          return json(await sessions.action(id, action, sendFile?.store));
        }
        if (request.method === "POST" && route[2] === "branches") {
          const result = await sessions.branchWeb(id, branchSelection.parse(await payload(request)));
          return json(result, result.cancelled ? 200 : 201);
        }
        if (request.method === "POST" && route[2] === "handoff") {
          emptyBody.parse(await payload(request));
          const { session, command } = await sessions.handoff(id);
          return json({ session, command });
        }
        if (request.method === "GET") {
          if (route[2] === "options") return json(await sessions.options(id));
          if (route[2] === "model-preview") {
            if (searchParams.size !== 2 || searchParams.getAll("provider").length !== 1 || searchParams.getAll("modelId").length !== 1) {
              throw new WebError(400, "invalid_request", "请求参数不正确。");
            }
            return json(await sessions.modelPreview(id, modelTarget.parse({
              provider: searchParams.get("provider"), modelId: searchParams.get("modelId"),
            })));
          }
          if (route[2] === "branch-options") return json(await sessions.webBranchOptions(id));
          if (route[2] === "transcript" || route[2] === "transcript/content") {
            const cursor = searchParams.get("cursor");
            if (searchParams.size !== 1 || cursor === null) throw new WebError(400, "invalid_request", "请求参数不正确。");
            return json(await sessions.transcript(id, cursor, route[2] === "transcript/content"));
          }
          if (route[2] === "tree") {
            if (searchParams.size === 0) return json(await sessions.tree(id));
            if (searchParams.size !== 1) throw new WebError(400, "invalid_request", "请求参数不正确。");
            return json(await sessions.tree(id, treeCursor.parse(searchParams.get("cursor"))));
          }
          if ((route[2] === "details" || route[2] === "queue" || route[2] === "workbench-status" ||
              route[2] === "native-runtime/dag-history" || route[2] === "todo-history") &&
              searchParams.size > 0) throw new WebError(400, "invalid_request", "请求参数不正确。");
          if (route[2] === "details") return json(await sessions.details(id));
          if (route[2] === "queue") return json(await sessions.queue(id));
          if (route[2] === "branch-runtime") {
            if (searchParams.size === 0) return json(await sessions.branchRuntime(id));
            if (searchParams.size === 1 && searchParams.get("scope") === "todo") return json(await sessions.currentTodo(id));
            throw new WebError(400, "invalid_request", "请求参数不正确。");
          }
          if (route[2] === "todo-history") return json(await sessions.todoHistory(id));
          if (route[2] === "instructions") return json(await sessions.instructions(id));
          if (route[2] === "capabilities") return json(await sessions.capabilities(id));
          if (route[2] === "native-runtime") return json(await sessions.nativeRuntime(id));
          if (route[2] === "native-runtime/dag-history") return json(await sessions.nativeDagHistory(id));
          if (route[2] === "workbench-status") return json(await sessions.workbenchStatus(id));
          if (route[2] === "last-assistant") {
            const copy = jsonWithin(await sessions.lastAssistant(id), TRANSCRIPT_PAGE_BYTES);
            if (!copy) throw new WebError(502, "last_assistant_too_large", "最后一条回复超出 Web 复制上限，未复制任何部分；请在本机 OmO 复制。");
            return copy;
          }
          if (route[2] === "activity") {
            const row = (await sessions.scopedList()).find(session => session.id === id);
            if (!row) throw new WebError(404, "session_not_found", "找不到这个会话。");
            if (!row.active) throw new WebError(409, "session_not_open", "会话未接入引擎，请先恢复会话。");
            if (!profile) return json({ status: "unavailable", reason: "no-agent-dir" });
            const durable = await sessions.nativeSessionId(id).catch(error => {
              if (!(error instanceof WebError)) throw error;
              return undefined;
            });
            return durable ? await activityFor(durable, row.cwd) : json({ status: "unavailable", reason: "session-unavailable" });
          }
          if (!route[2]) return json(await sessions.snapshot(id, request.signal));
        }
      }
      throw new WebError(404, "not_found", "找不到这个地址。");
    } catch (error) {
      if (error instanceof WebError) return json({ code: error.code, error: error.message }, error.status);
      if (error instanceof ZodError) return json({ code: "invalid_request", error: "请求参数不正确。" }, 400);
      console.error("OmO Web request failed", error);
      return json({ code: "internal_error", error: "OmO Web 出现错误；请查看本机终端。" }, 500);
    }
  };

  let server: Bun.Server<undefined>;
  try {
    access.persist(settings.dataDir);
    server = Bun.serve({
      hostname: access.hostname,
      port: settings.port,
      ...(access.tls === undefined ? {} : { tls: access.tls }),
      idleTimeout: 10,
      maxRequestBodySize: MAX_REQUEST_BYTES,
      fetch,
    });
  } catch (error) {
    access.close();
    workbenchState.close();
    linkService?.stop();
    await bridge?.stop();
    throw error;
  }
  const url = access.origin === undefined ? server.url : new URL(access.origin);
  if (linkService) {
    const port = new URL(server.url).port;
    const selfOrigins = new Set<string>([server.url.origin, url.origin]);
    if (access.origin) selfOrigins.add(new URL(access.origin).origin);
    if (access.proxyOrigin) selfOrigins.add(access.proxyOrigin.origin);
    if (access.hostname !== "0.0.0.0") selfOrigins.add(`http://${access.hostname}:${port}`);
    selfOrigins.add(`http://127.0.0.1:${port}`);
    for (const entries of Object.values(networkInterfaces())) {
      for (const entry of entries ?? []) if (entry.family === "IPv4") selfOrigins.add(`http://${entry.address}:${port}`);
    }
    linkService.setSelfOrigins(selfOrigins);
  }
  const heartbeat = setInterval(() => publish(encoder.encode("event: heartbeat\ndata: {}\n\n")), 5000);
  let closing: Promise<void> | undefined;
  return {
    url: new URL(url),
    unprotected: access.unprotected,
    weakPassword: access.weakPassword,
    remotePlaintext: access.remotePlaintext,
    proxyOrigin: access.proxyOrigin?.origin,
    fetch,
    stop() {
      closing ??= (async () => {
        clearInterval(heartbeat);
        terminals.stop();
        sessions.stop();
        overview.stop();
        workbenchState.close();
        for (const client of clients.keys()) disconnect(client);
        access.close();
        linkService?.stop();
        await Promise.all([server.stop(true), engine.stop(), bridge?.stop()]);
      })();
      return closing;
    },
  };
}
