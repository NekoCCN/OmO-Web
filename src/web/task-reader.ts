import { object, str } from "./dom.ts";
import type { Wire } from "./dom.ts";
import type { TaskExecution } from "./dag-readout.ts";
import { createTaskOutput } from "./task-output.ts";
import { tr } from "./locale.ts";
import { knownActivityState } from "./native-activity.ts";

export function floatingTaskReader(dialog: HTMLDialogElement, elements: {
  readonly title: HTMLElement; readonly model: HTMLElement; readonly state: HTMLElement;
  readonly host: HTMLElement; readonly closeButton: HTMLButtonElement;
}, compact: MediaQueryList, fallback: () => HTMLElement) {
  const { title, model, state, host, closeButton } = elements;
  const output = createTaskOutput();
  let selected: { key: string; trigger: HTMLButtonElement } | undefined;
  let observedStatus: string | undefined;
  function facts(task?: TaskExecution, status = "") {
    state.textContent = observedStatus ?? status;
    state.hidden = !state.textContent;
    model.textContent = task?.effectiveModel
      ? [task.effectiveModel, task.reasoning].filter(Boolean).join(" · ")
      : task?.configuredModel ? `${tr("请求", "Requested")}: ${task.configuredModel}` : "";
    model.hidden = !model.textContent;
  }
  function close(restore = false) {
    const previous = selected;
    selected = undefined;
    observedStatus = undefined;
    output.reset();
    title.textContent = "";
    facts();
    delete dialog.dataset.taskState;
    delete dialog.dataset.taskArrival;
    if (dialog.open) dialog.close();
    if (!restore || !previous) return;
    const { key, trigger } = previous;
    const replacement = document.querySelector<HTMLElement>(`.task-run[open][data-task-key="${key}"] .task-reader-open`);
    const target = trigger.getClientRects().length ? trigger : replacement?.getClientRects().length ? replacement : fallback();
    target.focus({ preventScroll: true });
  }
  closeButton.addEventListener("click", () => close(true));
  dialog.addEventListener("cancel", event => { event.preventDefault(); close(true); });
  return {
    close,
    updateState(read: (key: string) => string | undefined) {
      if (!selected) return;
      const next = read(selected.key);
      if (next === dialog.dataset.taskState) return;
      const previous = dialog.dataset.taskState;
      delete dialog.dataset.taskArrival;
      if (!next) { delete dialog.dataset.taskState; return; }
      dialog.dataset.taskState = next;
      observedStatus = knownActivityState(next);
      if (observedStatus) { state.textContent = observedStatus; state.hidden = false; }
      if (previous === "running" && next === "completed") dialog.dataset.taskArrival = "done";
      if (previous === "running" && (next === "failed" || next === "error" || next === "lost")) dialog.dataset.taskArrival = "failed";
    },
    dismiss() {
      if (!dialog.open) return false;
      close(dialog.contains(document.activeElement));
      return true;
    },
    keep(has: (key: string) => boolean) { if (selected && !has(selected.key)) close(); },
    open({ key, task, trigger, read, readTranscript, keyboard }: {
      readonly key: string; readonly task: TaskExecution; readonly trigger: HTMLButtonElement;
      readonly read: (key: string, cursor: string | undefined, signal: AbortSignal) => Promise<Wire>;
      readonly readTranscript?: (key: string, cursor: string | undefined, signal: AbortSignal) => Promise<Wire>;
      readonly keyboard: boolean;
    }) {
      if (dialog.open && selected?.key === key) { closeButton.focus(); return; }
      close();
      selected = { key, trigger };
      const summary = trigger.closest(".task-run")?.querySelector("summary");
      const stage = summary?.querySelector<HTMLElement>(".execution-state")?.dataset.state;
      if (stage) dialog.dataset.taskState = stage;
      title.textContent = task.title || summary?.querySelector(".execution-heading strong")?.textContent || tr("子代理", "Subagent");
      facts(task, summary?.querySelector(".execution-state")?.textContent);
      dialog.toggleAttribute("data-keyboard-open", keyboard);
      if (compact.matches) dialog.showModal();
      else dialog.show();
      closeButton.focus({ preventScroll: true });
      output.bind(key, dialog, host, undefined, (effective, status) => {
        if (!status) { facts(); return; }
        const data = object(effective);
        const provider = str(data.provider), id = str(data.modelId), reasoning = str(data.reasoning);
        facts(provider && id ? { ...task, effectiveModel: `${provider}/${id}`, reasoning } : task, status);
      }, read, undefined, readTranscript);
      if (host.parentElement) host.parentElement.scrollTop = 0;
    },
  };
}
