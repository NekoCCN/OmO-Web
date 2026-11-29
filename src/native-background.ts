import { z } from "zod";
import { projectTasks, scopedTasks } from "./native-runtime-projection.ts";
import { readExtension, sameBinding, withinBinding } from "./native-runtime.ts";
import type { RuntimeInactiveReason, RuntimeReadScope } from "./native-runtime.ts";
import { WebError } from "./protocol.ts";
import type { MonitorSnapshot, WireObject } from "./protocol.ts";

/**
 * Bounded, session-owned background backend.
 *
 * Fixed operations only (task list / send / cancel). The browser receives
 * opaque per-binding keys, never raw Native task ids, and every operation is
 * dispatched under the exact same binding that was verified for reads:
 * `withinBinding` re-checks `get_state` (session id, cwd, session file,
 * archived) before and after the extension request.
 *
 * Native has no session-scoped monitor list/management RPC (verified against
 * the installed omo-task handler). Monitors are reported unavailable here,
 * never fabricated, and no guessed monitor endpoint is ever dispatched.
 */

const TASK_KEY = z.string().regex(/^[a-f0-9]{64}$/u);

export const backgroundActions = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("send"), key: TASK_KEY,
    message: z.string().min(1).max(32_000) }),
  z.strictObject({ action: z.literal("cancel"), key: TASK_KEY,
    reason: z.string().max(2_000).optional() }),
]);
export type BackgroundAction = z.infer<typeof backgroundActions>;

export type BackgroundFailure =
  | { readonly status: "unavailable"; readonly reason: string }
  | { readonly status: "ownership_changed" } | { readonly status: "malformed" };
type TasksView = BackgroundFailure | ReturnType<typeof projectTasks>;
type ActionOutcome = BackgroundFailure | { readonly status: "not_found" } |
  { readonly status: "delivery_uncertain" } | { readonly kind: string };

export type MonitorView = { readonly status: "ok"; readonly activeCount: number;
  readonly monitors: MonitorSnapshot["monitors"]; readonly truncated: boolean } |
  { readonly status: "unavailable"; readonly reason: "no_snapshot" };

export type BackgroundView = {
  readonly tasks: TasksView;
  readonly monitors: MonitorView;
};

// Monitor roster is a change-only extension-event snapshot, not an RPC: the
// terminal builtin emits `terminal_monitor_state` on every set change but no
// current snapshot on subscribe. `undefined` (no snapshot received on this
// live binding) is therefore distinct from a confirmed empty roster.
const MONITORS_NO_SNAPSHOT = { status: "unavailable", reason: "no_snapshot" } as const;

export async function readBackground(scope: RuntimeReadScope | RuntimeInactiveReason,
  monitors?: () => MonitorSnapshot | undefined): Promise<BackgroundView> {
  if (typeof scope === "string") {
    return { tasks: { status: "unavailable", reason: scope }, monitors: MONITORS_NO_SNAPSHOT };
  }
  const tasks = await withinBinding(scope, () => readExtension(
    scope, { name: "omo.task.list", data: { parent_session_id: scope.target.sessionId } },
    raw => projectTasks(raw, scope.target)));
  // A failed binding must never carry a monitor roster: those monitors
  // belong to a different live object than the one that failed
  // verification (ownership_changed/malformed/unavailable). Never fall
  // through to the mutable cache on failure.
  if (tasks.status !== "ok" && tasks.status !== "empty") {
    return { tasks, monitors: MONITORS_NO_SNAPSHOT };
  }
  // Read the cache only after the binding-verified roster returned: the
  // snapshot event rolls in async, so reading it at call time would always
  // miss the first event of a connection.
  const snapshot = monitors?.();
  const view: MonitorView = snapshot === undefined ? MONITORS_NO_SNAPSHOT : {
    status: "ok", activeCount: snapshot.activeCount, monitors: snapshot.monitors,
    truncated: snapshot.truncated,
  };
  return { tasks, monitors: view };
}

const sessionChanged = () => new WebError(409, "session_changed", "会话连接已切换，请重新读取。");
const taskNotFound = () => new WebError(404, "task_not_found", "找不到这个后台任务，或它不属于当前会话。");

export function backgroundFailureError(failure: BackgroundFailure): WebError {
  switch (failure.status) {
    case "ownership_changed": return sessionChanged();
    case "malformed": return new WebError(502, "background_reply_invalid", "OmO 返回了无效的后台任务数据。");
    case "unavailable": switch (failure.reason) {
      case "inactive": return new WebError(409, "session_not_open", "请先恢复未归档的会话。");
      case "binding_unverified": return sessionChanged();
      case "unsupported": return new WebError(409, "unsupported", "此 OmO 连接不支持后台任务操作。");
      case "engine_unavailable": return new WebError(503, "engine_unavailable", "OmO 引擎尚不可用。");
      case "native_unavailable": return new WebError(409, "background_unavailable", "OmO 无法提供后台任务，请重新加载。");
      default: return new WebError(502, "background_reply_invalid", "OmO 返回了无效的后台任务数据。");
    }
  }
}

// Native send/cancel return raw handler details (raw task ids, internal
// reason/detail strings). Project to a minimal receipt: the opaque key, the
// fixed action, and the short outcome kind. Nothing else crosses the wire.
//
// Successful kinds are per-action, verified against the installed omo-task.js
// handler (omo-ai plugin) and mirroring src/web/background.ts:
// - send (I9): steered/queued/held/revived.
// - cancel (A9): cancelled/cancel_pending/released/noop.
// Denials and uncertain delivery have distinct errors; neither is a receipt.
const SEND_OK: ReadonlySet<string> = new Set(["steered", "queued", "held", "revived"]);
const SEND_DENIED: ReadonlySet<string> = new Set([
  "not_continuable", "one_shot_agent", "scope_denied", "admission_refused",
  "cwd_unavailable", "config_generation_mismatch", "failed", "unresponsive", "capacity_deferred",
]);
const CANCEL_OK: ReadonlySet<string> = new Set(["cancelled", "cancel_pending", "released", "noop"]);

export function projectOutcome(raw: WireObject, action: "send" | "cancel"): ActionOutcome {
  if (raw.kind === "not_found") return { status: "not_found" };
  if (raw.kind === "unavailable") return { status: "unavailable", reason: "native_unavailable" };
  if (typeof raw.kind !== "string") return { status: "malformed" };
  const ok = action === "send" ? SEND_OK : CANCEL_OK;
  if (ok.has(raw.kind)) return { kind: raw.kind };
  if (action === "send" && (raw.kind === "uncertain" || raw.kind === "delivery_uncertain")) {
    return { status: "delivery_uncertain" };
  }
  if (action === "send" && SEND_DENIED.has(raw.kind)) {
    return { status: "unavailable", reason: "native_unavailable" };
  }
  return { status: "malformed" };
}

export async function applyBackgroundAction(
  scope: RuntimeReadScope | RuntimeInactiveReason, action: BackgroundAction,
): Promise<{ readonly status: "ok"; readonly key: string; readonly action: "send" | "cancel"; readonly kind: string }> {
  if (typeof scope === "string") throw backgroundFailureError({ status: "unavailable", reason: scope });
  const { target } = scope;
  const result = await withinBinding(scope, async (): Promise<ActionOutcome> => {
    // Resolve the opaque key against this session's own roster first. A key
    // from another binding never matches, so foreign ids are indistinguishable
    // from absent ones and never reach Native dispatch.
    const tasks = await readExtension(scope,
      { name: "omo.task.list", data: { parent_session_id: target.sessionId } },
      raw => scopedTasks(raw, target));
    if ("status" in tasks) return tasks as BackgroundFailure;
    const resolved = tasks.byKey.get(action.key);
    if (!resolved) return { status: "not_found" };
    // Re-verify the exact binding between roster resolution and dispatch, so
    // the write lands on the session whose roster issued the key.
    const guard = await sameBinding(scope);
    if (guard) return guard;
    const request = action.action === "send"
      ? { name: "omo.task.send" as const, data: { to: resolved.id, message: action.message } }
      : { name: "omo.task.cancel" as const,
          data: { task_id: resolved.id, ...(action.reason === undefined ? {} : { reason: action.reason }) } };
    // Engine failures arrive as bounded Failure values (fault mapping in
    // native-runtime), never as thrown WebErrors, so no local remapping here.
    return readExtension(scope, request, raw => projectOutcome(raw, action.action));
  });
  if ("status" in result) {
    if (result.status === "not_found") throw taskNotFound();
    if (result.status === "delivery_uncertain") {
      throw new WebError(409, "background_delivery_uncertain", "送达未确认；请先查看任务，勿重复发送。");
    }
    if (result.status === "ownership_changed") throw sessionChanged();
    throw backgroundFailureError(result);
  }
  if (!scope.isCurrent()) throw sessionChanged();
  return { status: "ok", key: action.key, action: action.action, kind: result.kind };
}
