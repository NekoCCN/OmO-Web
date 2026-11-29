import { RequestError } from "./api.ts";
import { button, el, field, notice, str } from "./dom.ts";
import type { Wire } from "./dom.ts";
import { tr } from "./locale.ts";

type Action = { action: "send"; key: string; message: string } | { action: "cancel"; key: string };
const receipts = {
  send: new Map([
    ["steered", tr("消息已送达", "Message delivered")], ["queued", tr("消息已排队", "Message queued")],
    ["held", tr("消息待恢复后送达", "Message held")], ["revived", tr("任务已恢复", "Task resumed")],
  ]),
  cancel: new Map([
    ["cancelled", tr("任务已取消", "Task canceled")], ["cancel_pending", tr("已请求取消", "Cancel requested")],
    ["released", tr("任务已释放", "Task released")], ["noop", tr("无变化", "No change")],
  ]),
};
const mutable = new Set(["pending", "running", "paused"]);

export function createTaskControls() {
  let active: { key: string; root: HTMLElement; clear: () => void } | undefined;
  function reset() {
    active?.clear();
    active = undefined;
  }
  return {
    reset,
    keep: (has: (key: string) => boolean) => { if (active && !has(active.key)) reset(); },
    bind(key: string, detail: HTMLDetailsElement, actions: HTMLElement, canWrite: () => boolean,
      submit: (action: Action, signal: AbortSignal) => Promise<Wire>, refresh: () => void) {
      if (!mutable.has(detail.querySelector<HTMLElement>("summary .execution-state")?.dataset.state ?? "") || !canWrite()) {
        if (active?.key === key) reset();
        return;
      }
      const root = active?.key === key ? active.root : create();
      const focused = document.activeElement;
      actions.after(root);
      if (focused instanceof HTMLElement && root.contains(focused)) queueMicrotask(() => {
        if (focused.getClientRects().length && document.activeElement === detail.querySelector("summary")) {
          focused.focus({ preventScroll: true });
        }
      });
      detail.addEventListener("toggle", () => {
        if (detail.isConnected && !detail.open && active?.key === key) reset();
      });

      function create(): HTMLElement {
        const root = el("div", "stack stack--tight task-controls");
        const feedback = el("p", "notice small task-action-feedback");
        feedback.setAttribute("role", "status");
        feedback.hidden = true;
        let form: HTMLFormElement | undefined;
        let posting: AbortController | undefined;
        let opener: HTMLButtonElement | undefined;
        const send = button(tr("发消息", "Message"), () => open("send", send), "button--quiet task-send");
        const cancel = button(tr("取消任务", "Cancel task"), () => open("cancel", cancel), "button--quiet button--danger task-cancel");
        const controlsRow = el("div", "row execution-actions");
        controlsRow.append(send, cancel);
        root.append(controlsRow, feedback);
        function message(text?: string, error = false) {
          feedback.classList.toggle("error", error);
          notice(feedback, text);
        }
        function dismiss(restore: boolean) {
          form?.remove();
          form = undefined;
          if (restore && opener?.getClientRects().length) opener.focus();
        }
        function open(kind: Action["action"], control: HTMLButtonElement) {
          if (!root.isConnected || !control.getClientRects().length || !canWrite() || posting) return;
          if (active?.root !== root) {
            reset();
            active = { key, root, clear: () => {
              const request = posting;
              posting = undefined;
              request?.abort();
              dismiss(false);
              message();
            } };
          }
          dismiss(false);
          message();
          opener = control;
          const editor = form = el("form", "stack stack--tight background-editor");
          const input = kind === "send" ? el("textarea") : undefined;
          if (input) {
            input.rows = 2;
            input.required = true;
            input.maxLength = 32_000;
            editor.append(field(tr("消息", "Message"), input));
          } else editor.append(el("p", "small", tr("取消此任务？", "Cancel this task?")));
          const footer = el("div", "row execution-actions");
          const back = button(tr("返回", "Back"), () => { if (!posting) dismiss(true); }, "button--quiet");
          const confirm = el("button", `button ${input ? "button--primary" : "button--danger"}`,
            input ? tr("发送", "Send") : tr("确认取消", "Confirm cancel"));
          confirm.type = "submit";
          footer.append(back, confirm);
          editor.append(footer);
          root.append(editor);
          (input ?? back).focus();
          editor.addEventListener("keydown", event => {
            if (event.key !== "Escape" || event.isComposing || posting) return;
            event.preventDefault();
            dismiss(true);
          });
          editor.addEventListener("submit", event => {
            event.preventDefault();
            if (posting || !canWrite() || !editor.getClientRects().length || active?.root !== root) return;
            if (input && !input.value.trim()) { input.focus(); return; }
            const action: Action = input ? { action: "send", key, message: input.value } : { action: "cancel", key };
            const request = posting = new AbortController();
            const controls = [send, cancel, back, confirm];
            controls.forEach(item => item.setAttribute("aria-disabled", "true"));
            if (input) input.readOnly = true;
            message(tr("提交中…", "Submitting…"));
            const live = () => posting === request && active?.root === root && root.isConnected;
            const unconfirmed = () => message(tr("未确认操作结果", "Outcome unconfirmed"), true);
            void submit(action, AbortSignal.any([request.signal, AbortSignal.timeout(28_000)])).then(result => {
              if (!live()) return;
              const label = result.status === "ok" && result.key === key && result.action === kind
                ? receipts[kind].get(str(result.kind)) : undefined;
              if (!label) return unconfirmed();
              message(label);
              dismiss(editor.contains(document.activeElement));
            }, (error: unknown) => {
              if (!live()) return;
              if (error instanceof RequestError && error.code === "background_delivery_uncertain") {
                message(tr("送达未确认，勿重复发送", "Delivery unconfirmed. Don’t resend."), true);
                dismiss(editor.contains(document.activeElement));
              } else if (error instanceof RequestError && ["task_not_found", "session_changed", "session_not_open",
                "unsupported", "background_unavailable", "engine_unavailable"].includes(error.code)) {
                message(tr("任务不可用", "Task unavailable"), true);
                dismiss(editor.contains(document.activeElement));
              } else unconfirmed();
            }).finally(() => {
              if (!live()) return;
              posting = undefined;
              controls.forEach(item => item.removeAttribute("aria-disabled"));
              if (input) input.readOnly = false;
              if (root.closest("details")?.open && !root.closest("[hidden]")) refresh();
            });
          });
        }
        return root;
      }
    },
  };
}
