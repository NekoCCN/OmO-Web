import { list, num, object, str } from "./dom.ts";
import type { Wire } from "./dom.ts";
import type { Answer } from "./interactions.ts";
import { tr } from "./locale.ts";

export type Session = {
  readonly id: string;
  readonly name: string;
  readonly cwd: string;
  readonly updatedAt: number;
  readonly archived: boolean;
  readonly settled: boolean;
  readonly active: boolean;
  readonly running: boolean;
};

export function parseSession(value: unknown): Session | undefined {
  const raw = object(value);
  const id = str(raw.id);
  if (!id) return;
  return {
    id, name: str(raw.name) || tr("未命名会话", "Untitled session"), cwd: str(raw.cwd), updatedAt: num(raw.updatedAt) ?? 0,
    archived: raw.archived === true, settled: raw.settled === true, active: raw.active === true, running: raw.running === true,
  };
}

export const parseSessions = (data: Wire): Session[] => list(data.sessions).flatMap(value => {
  const session = parseSession(value);
  return session ? [session] : [];
});

export type Mode = "prompt" | "steer" | "follow_up";
export type CliLiveAction =
  | { readonly action: "connect" }
  | { readonly action: "disconnect" }
  | { readonly action: "input"; readonly mode: "prompt"; readonly message: string; readonly clientMessageId: string }
  | { readonly action: "stop"; readonly expectedTurnId: string };
export type BranchSource = { readonly kind: "web" | "history" | "live"; readonly id: string; readonly name: string };
export type BranchChoice = { readonly kind: "fork"; readonly entryId: string } | { readonly kind: "clone" };
export type Image = { readonly type: "image"; readonly data: string; readonly mimeType: string };
export type Action =
  | { readonly action: "resume" | "abort" | "clearQueue" }
  | { readonly action: "prompt"; readonly message: string; readonly mode: Mode; readonly expectedTurnId?: string; readonly clientMessageId: string; readonly images?: readonly Image[]; readonly files?: readonly string[] }
  | { readonly action: "command"; readonly invocation: string; readonly arguments?: string; readonly clientMessageId?: string }
  | { readonly action: "rename"; readonly name: string }
  | { readonly action: "archive" | "settle" | "fast" | "autoCompaction"; readonly enabled: boolean }
  | { readonly action: "model"; readonly provider: string; readonly modelId: string }
  | { readonly action: "thinking"; readonly level: string }
  | { readonly action: "compact"; readonly instructions?: string }
  | { readonly action: "navigate"; readonly targetId: string | null }
  | ({ readonly action: "answer"; readonly requestId: string } & Answer);

export class RequestError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message);
  }
}

const serviceErrors = new Map([
  ["workspace_refused", tr("目录不可用。", "Directory unavailable.")],
  ["workspace_confirmation_stale", tr("目录已变化，请重新打开。", "Directory changed. Open it again.")],
  ["workspace_confirmation_limit", tr("操作太多，请稍后重试。", "Too many requests. Try again shortly.")],
  ["session_not_found", tr("找不到会话。", "Session not found.")],
  ["session_not_open", tr("请先恢复会话。", "Resume the session first.")],
  ["resume_source_changed", tr("找不到原会话记录。", "Original session record not found.")],
  ["history_not_found", tr("找不到 CLI 记录，请刷新。", "CLI record not found. Refresh.")],
  ["history_preview_too_large", tr("记录过长，请在 CLI 查看。", "Record too large. View it in the CLI.")],
  ["history_too_large", tr("记录过长，请在 CLI 查看。", "Record too large. View it in the CLI.")],
  ["history_delete_busy", tr("正在删除另一批记录，请稍后刷新。", "Another deletion is in progress. Refresh shortly.")],
  ["authentication_required", tr("请重新登录。", "Sign in again.")],
  ["attachment_not_found", tr("找不到附件，请重试。", "Attachment not found. Try again.")],
  ["attachment_quota_exceeded", tr("附件存储空间不足。", "Not enough space for attachments.")],
  ["image_input_unsupported", tr("当前模型不接收图片。请换模型或移除图片。", "This model doesn't accept images. Switch models or remove the images.")],
  ["upload_aborted", tr("上传已取消或超时。", "Upload cancelled or timed out.")],
  ["upload_unavailable", tr("此会话不能发送文件。", "This session cannot send files.")],
  ["invalid_request", tr("请求无效。", "Invalid request.")],
]);

export const sessionPath = (id: string): string => `/api/sessions/${encodeURIComponent(id)}`;
export const cliHistoryPath = (id: string): string => `/api/cli-history/${encodeURIComponent(id)}`;
export const cliLivePath = (id: string): string => `/api/cli-live/${encodeURIComponent(id)}`;
export const branchPath = ({ kind, id }: BranchSource): string => {
  switch (kind) {
    case "web": return sessionPath(id);
    case "history": return cliHistoryPath(id);
    case "live": return cliLivePath(id);
  }
};

export function newClientMessageId(): string {
  try {
    const id = globalThis.crypto?.randomUUID?.();
    if (typeof id === "string" && id) return id;
  } catch {
    // Fall through to the insecure-context path below.
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export class Api {
  token = "";
  authGeneration = 0;

  constructor(private readonly onAuthenticationRequired?: () => void) {}

  async request(path: string, body?: object, signal?: AbortSignal, expectedStatus?: number): Promise<Wire> {
    const post = body !== undefined;
    const file = body instanceof File ? body : undefined;
    const authGeneration = this.authGeneration;
    const response = await fetch(path, {
      method: post ? "POST" : "GET",
      signal,
      cache: "no-store",
      ...(post ? { headers: { "Content-Type": file ? file.type || "application/octet-stream" : "application/json", "X-OmO-Token": this.token },
        body: file ?? JSON.stringify(body) } : {}),
    });
    let data: Wire;
    try {
      const raw: unknown = await response.json();
      data = object(raw);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new RequestError(tr(`本机 Web 服务返回了无效响应（HTTP ${response.status}）`, `Invalid Web server response (HTTP ${response.status}).`), response.status, "");
    }
    if (!response.ok || (expectedStatus !== undefined && response.status !== expectedStatus)) {
      const code = str(data.code);
      if (response.status === 401 && code === "authentication_required" && authGeneration === this.authGeneration) {
        this.onAuthenticationRequired?.();
      }
      const message = serviceErrors.get(code) || str(data.error) ||
        tr(`请求失败（HTTP ${response.status}）`, `Request failed (HTTP ${response.status}).`);
      throw new RequestError(message, response.status, code);
    }
    return data;
  }

  action(id: string, action: Action): Promise<Wire> {
    return this.request(`${sessionPath(id)}/actions`, action);
  }

  async closeSession({ id, cwd }: Session): Promise<Session> {
    const data = await this.request(`${sessionPath(id)}/actions`, { action: "close" }, undefined, 200);
    const raw = object(data.session);
    const session = parseSession(raw);
    const result = data.result;
    if (!session || raw.id !== id || raw.cwd !== cwd || raw.active !== false || raw.running !== false ||
      !result || typeof result !== "object" || Array.isArray(result) || Object.keys(result).length) {
      throw new RequestError(tr("未收到有效的关闭回执。", "No valid close receipt was returned."), 502, "close_unconfirmed");
    }
    return session;
  }

  cliLiveAction(id: string, action: CliLiveAction): Promise<Wire> {
    return this.request(`${cliLivePath(id)}/actions`, action);
  }

  async resumeHistory(id: string): Promise<Session> {
    const data = await this.request(`${cliHistoryPath(id)}/resume`, {});
    const session = parseSession(data.session);
    if (!session?.active) throw new RequestError(tr("没有收到可继续的 Web 会话。请检查会话列表。", "No active Web session returned. Check the session list."), 502, "");
    return session;
  }

  async handoff(id: string): Promise<{ session: Session; command: string }> {
    const data = await this.request(`${sessionPath(id)}/handoff`, {});
    const session = parseSession(data.session);
    const command = str(data.command);
    if (!session || session.id !== id || object(data.session).active !== false || !command.trim()) {
      throw new RequestError(tr("无法确认会话已释放，未显示启动命令。", "Session release unconfirmed; launch command not shown."), 502, "");
    }
    return { session, command };
  }
}
