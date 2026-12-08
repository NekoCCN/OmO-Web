import { RequestError } from "./api.ts";
import { byId, el, notice, object, str } from "./dom.ts";
import { tr } from "./locale.ts";

const serverStatuses = ["deleted", "stale", "unsafe", "in_use", "unverified", "failed", "outcome_unknown"] as const;
type Status = typeof serverStatuses[number] | "not_sent" | "refused" | "busy";
type Target = { readonly id: string; readonly name: string };
type Selection = { readonly cwd: string; readonly ids: readonly string[] };
type Removal = {
  readonly current: () => boolean;
  readonly request: (path: string, body: Selection & { readonly confirm: true }, signal: AbortSignal) => Promise<unknown>;
  readonly onRefusal?: (id: string, reason: string) => void;
};

export async function removeCliJournals({ cwd, ids }: Selection, { current, request, onRefusal }: Removal) {
  const receipt = new Map<string, Status>(ids.map(id => [id, "not_sent"]));
  for (let offset = 0; offset < ids.length && current(); offset += 32) {
    const batch = ids.slice(offset, offset + 32);
    try {
      const { results } = object(await request("/api/cli-history/delete",
        { cwd, ids: batch, confirm: true }, AbortSignal.timeout(15_000)));
      const rows = Array.isArray(results) && results.length === batch.length ? results.map(object) : [];
      const statuses = batch.map((id, index) => {
        const row = rows[index];
        return row?.id === id ? serverStatuses.find(status => status === row.status) : undefined;
      });
      if (statuses.some(status => status === undefined)) {
        for (const id of batch) receipt.set(id, "outcome_unknown");
        break;
      }
      batch.forEach((id, index) => {
        const status = statuses[index] ?? "outcome_unknown";
        receipt.set(id, status);
        if (status === "unverified") onRefusal?.(id, str(rows[index]?.reason));
      });
      if (statuses.includes("outcome_unknown")) break;
    } catch (error) {
      const status = error instanceof RequestError && error.code === "history_delete_busy" ? "busy"
        : error instanceof RequestError && (error.status === 400 || error.status === 403 || error.status === 413)
          ? "refused" : "outcome_unknown";
      for (const id of batch) receipt.set(id, status);
      break;
    }
  }
  return receipt;
}

export function historyBulk(removal: {
  readonly remove: (cwd: string, targets: readonly Target[], onRefusal: NonNullable<Removal["onRefusal"]>) => Promise<ReadonlyMap<string, Status>>;
  readonly changed: () => void;
  readonly removed: (cwd: string, ids: ReadonlySet<string>, failures: ReadonlyMap<string, string>) => void;
}) {
  const dialog = byId("cli-history-confirm", HTMLDialogElement);
  const confirm = byId("cli-history-confirm-remove", HTMLButtonElement);
  const cancel = byId("cli-history-confirm-cancel", HTMLButtonElement);
  const open = byId("cli-history-remove", HTMLButtonElement);
  const clear = byId("cli-history-clear", HTMLButtonElement);
  const counter = byId("cli-history-count", HTMLElement);
  const progress = byId("cli-history-removing", HTMLElement);
  const reportStatus = byId("cli-history-removal-status", HTMLElement);
  const failures = byId("cli-history-removal-failures", HTMLElement);
  let confirmation: { readonly cwd: string; readonly targets: readonly Target[] } | undefined;
  let receipt: { readonly cwd: string; readonly deleted: number; readonly failed: readonly (Target & { message: string })[] } | undefined;
  let renderedReceipt: typeof receipt;
  let runningCwd = "";
  let receiptGeneration = 0;

  function render(view: { cwd: string; targets: readonly Target[]; hidden: number; ready: boolean }) {
    const total = view.targets.length;
    const counted = tr(`已选 ${total} 项`, `${total}\u00a0selected`);
    const countText = counted + (view.hidden ? tr(` · 已隐藏 ${view.hidden} 项`, ` · ${view.hidden}\u00a0hidden`) : "");
    if (counter.textContent !== countText) counter.textContent = countText;
    open.disabled = !view.ready || Boolean(runningCwd) || !total;
    clear.disabled = Boolean(runningCwd) || !total;
    open.onclick = () => {
      confirmation = { cwd: view.cwd, targets: view.targets };
      byId("cli-history-confirm-count", HTMLElement).textContent = total === 1
        ? tr(`删除「${view.targets[0].name}」？`, `Delete “${view.targets[0].name}”?`)
        : tr(`删除 ${total} 个 CLI 会话？`, `Delete ${total} CLI sessions?`);
      byId("cli-history-confirm-directory", HTMLElement).textContent = view.cwd;
      dialog.showModal();
      cancel.focus({ preventScroll: true });
    };
    notice(progress, runningCwd === view.cwd && Boolean(runningCwd) ? tr("正在删除…", "Deleting…") : "");
    const latest = receipt?.cwd === view.cwd ? receipt : undefined;
    if (latest === renderedReceipt) return;
    renderedReceipt = latest;
    notice(reportStatus, latest ? [
      latest.deleted ? tr(`已删除 ${latest.deleted} 项`, `Deleted ${latest.deleted}`) : "",
      latest.failed.length ? tr(`${latest.failed.length} 项未确认`, `${latest.failed.length} unconfirmed`) : "",
    ].filter(Boolean).join(" · ") : "");
    failures.replaceChildren(...(latest?.failed ?? []).map(({ name, message }) => {
      const row = el("li");
      row.append(el("strong", "", name), document.createTextNode(` — ${message}`));
      return row;
    }));
    failures.hidden = !failures.childElementCount;
  }

  function dismiss() {
    confirmation = undefined;
    if (dialog.open) dialog.close();
  }
  dialog.addEventListener("close", () => {
    if (!dialog.open) confirmation = undefined;
  });
  cancel.addEventListener("click", dismiss);
  confirm.addEventListener("click", async () => {
    if (!confirmation || runningCwd) return;
    const { cwd, targets } = confirmation;
    const generation = receiptGeneration;
    runningCwd = cwd;
    receipt = undefined;
    dismiss();
    removal.changed();
    if (!progress.hidden) progress.focus();
    const reasons = new Map<string, string>();
    const results = await removal.remove(cwd, targets, (id, reason) => reasons.set(id, reason));
    const restoreFocus = document.activeElement === progress;
    const deleted = new Set<string>();
    const failed = targets.flatMap(target => {
      const status = results.get(target.id) ?? "not_sent";
      if (status === "deleted") {
        deleted.add(target.id);
        return [];
      }
      return [{ ...target, message: failureText(status, reasons.get(target.id)) }];
    });
    runningCwd = "";
    if (generation === receiptGeneration) {
      receipt = { cwd, deleted: deleted.size, failed };
      removal.removed(cwd, deleted, new Map(failed.map(({ id, message }) => [id, message])));
    }
    removal.changed();
    if (restoreFocus && !reportStatus.hidden) reportStatus.focus();
  });
  return {
    render, dismiss, get busy() { return Boolean(runningCwd); },
    reset() {
      dismiss();
      receiptGeneration++;
      receipt = undefined;
    },
  };
}

export function unverifiedDeletion(reason?: string): string {
  switch (reason) {
    case "terminal-unreachable": case "probe-expired": return tr("CLI 未响应，未删除", "CLI did not respond — not deleted");
    case "registry-changed": return tr("CLI 注册正在变化，未删除", "CLI registrations changed — not deleted");
    case "bucket-changed": return tr("会话目录正在变化，未删除", "Session folder changed — not deleted");
    case "registry-unreadable": return tr("无法读取 CLI 注册表，未删除", "Could not read CLI registry — not deleted");
    case "registry-unverified": case "registration-unverified": return tr("CLI 注册未通过校验，未删除", "CLI registration failed validation — not deleted");
    case "terminal-protocol": return tr("CLI 状态回复无效，未删除", "Invalid CLI status response — not deleted");
    case "terminal-mismatch": return tr("CLI 会话身份不一致，未删除", "CLI session identity did not match — not deleted");
    case "web-owners-unverified": return tr("无法核对 Web 占用状态，未删除", "Could not check Web usage — not deleted");
    case "scan-budget": return tr("目录记录过多，未删除", "Too many records to check — not deleted");
    case "request-ended": return tr("请求已中止，未删除", "Request stopped — not deleted");
    case "unsupported": return tr("此主机不支持删除", "Deletion is not supported on this host");
    case "mover-unverified": return tr("无法核对移动进程，未删除", "Could not verify the move process — not deleted");
    case "journal-unverified": return tr("无法核对日志状态，未删除", "Could not verify journal state — not deleted");
    case "no-profile": case "stopped": return tr("CLI 记录服务不可用，未删除", "CLI history service unavailable — not deleted");
    default: return tr("无法校验删除条件，未删除", "Could not verify deletion conditions — not deleted");
  }
}

export const parkedDeletion = () => tr("Native 保留了待恢复记录，未删除。", "Native has a pending restore record. Not deleted.");

function failureText(status: Status, reason?: string): string {
  switch (status) {
    case "in_use": return reason === "rpc-parked"
      ? parkedDeletion()
      : tr("使用中；关闭或释放会话后再刷新。", "In use. Close or release the session, then refresh.");
    case "stale": return tr("记录已变更；刷新后重新选择。", "Record changed. Refresh and select again.");
    case "unsafe": return tr("无法安全删除。", "Cannot delete safely.");
    case "unverified": return unverifiedDeletion(reason);
    case "failed": return tr("无法移动日志；请刷新。", "Could not move the journal. Refresh the list.");
    case "outcome_unknown": return tr("结果不明；请核对本机恢复目录。", "Outcome unknown. Check the local recovery directory.");
    case "busy": return tr("另一批正在移除；请稍后刷新。", "Another removal is running. Refresh shortly.");
    case "refused": return tr("删除未执行，请检查目录或连接。", "Deletion refused. Check the directory or connection.");
    case "not_sent": return tr("未提交。", "Not submitted.");
    case "deleted": return "";
  }
}
