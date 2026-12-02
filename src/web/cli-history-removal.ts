import { RequestError } from "./api.ts";
import { byId, el, notice, object } from "./dom.ts";
import { tr } from "./locale.ts";

const serverStatuses = ["deleted", "stale", "unsafe", "in_use", "unverified", "failed", "outcome_unknown"] as const;
type Status = typeof serverStatuses[number] | "not_sent" | "refused" | "busy";
type Target = { readonly id: string; readonly name: string };
type Selection = { readonly cwd: string; readonly ids: readonly string[] };
type Removal = {
  readonly current: () => boolean;
  readonly request: (path: string, body: Selection & { readonly confirm: true }, signal: AbortSignal) => Promise<unknown>;
};

export async function removeCliJournals({ cwd, ids }: Selection, { current, request }: Removal) {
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
      batch.forEach((id, index) => receipt.set(id, statuses[index] ?? "outcome_unknown"));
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
  readonly remove: (cwd: string, targets: readonly Target[]) => Promise<ReadonlyMap<string, Status>>;
  readonly changed: () => void;
  readonly removed: (cwd: string, ids: ReadonlySet<string>) => void;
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
  let receipt: { readonly cwd: string; readonly deleted: number; readonly failed: readonly (Target & { status: Status })[] } | undefined;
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
    failures.replaceChildren(...(latest?.failed ?? []).map(({ name, status }) => {
      const row = el("li");
      row.append(el("strong", "", name), document.createTextNode(` — ${failureText(status)}`));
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
    const results = await removal.remove(cwd, targets);
    const restoreFocus = document.activeElement === progress;
    const deleted = new Set<string>();
    const failed = targets.flatMap(target => {
      const status = results.get(target.id) ?? "not_sent";
      if (status === "deleted") {
        deleted.add(target.id);
        return [];
      }
      return [{ ...target, status }];
    });
    runningCwd = "";
    if (generation === receiptGeneration) {
      receipt = { cwd, deleted: deleted.size, failed };
      removal.removed(cwd, deleted);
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

function failureText(status: Status): string {
  switch (status) {
    case "in_use": return tr("使用中；关闭或释放会话后再刷新。", "In use. Close or release the session, then refresh.");
    case "stale": return tr("记录已变更；刷新后重新选择。", "Record changed. Refresh and select again.");
    case "unsafe": return tr("无法安全删除。", "Cannot delete safely.");
    case "unverified": return tr("无法核对记录状态。", "Could not verify record status.");
    case "failed": return tr("无法移动日志；请刷新。", "Could not move the journal. Refresh the list.");
    case "outcome_unknown": return tr("结果不明；请核对本机恢复目录。", "Outcome unknown. Check the local recovery directory.");
    case "busy": return tr("另一批正在移除；请稍后刷新。", "Another removal is running. Refresh shortly.");
    case "refused": return tr("删除未执行，请检查目录或连接。", "Deletion refused. Check the directory or connection.");
    case "not_sent": return tr("未提交。", "Not submitted.");
    case "deleted": return "";
  }
}
