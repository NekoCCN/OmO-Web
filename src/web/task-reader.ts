import { object, str } from "./dom.ts";
import type { Wire } from "./dom.ts";
import { createTaskOutput } from "./task-output.ts";
import { tr } from "./locale.ts";

export function floatingTaskReader(dialog: HTMLDialogElement, title: HTMLElement, model: HTMLElement,
  host: HTMLElement, closeButton: HTMLButtonElement, compact: MediaQueryList, fallback: () => HTMLElement) {
  const output = createTaskOutput();
  let selected: { key: string; trigger: HTMLButtonElement } | undefined;
  function close(restore = false) {
    const previous = selected;
    selected = undefined;
    output.reset();
    title.textContent = model.textContent = "";
    model.hidden = true;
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
    dismiss() {
      if (!dialog.open) return false;
      close(dialog.contains(document.activeElement));
      return true;
    },
    keep(has: (key: string) => boolean) { if (selected && !has(selected.key)) close(); },
    open(key: string, trigger: HTMLButtonElement, read: (key: string, cursor: string | undefined, signal: AbortSignal) => Promise<Wire>,
      keyboard: boolean) {
      if (dialog.open && selected?.key === key) { closeButton.focus(); return; }
      close();
      selected = { key, trigger };
      title.textContent = trigger.closest(".task-run")?.querySelector("summary .execution-heading strong")?.textContent ||
        tr("子代理", "Subagent");
      dialog.toggleAttribute("data-keyboard-open", keyboard);
      if (compact.matches) dialog.showModal();
      else dialog.show();
      closeButton.focus({ preventScroll: true });
      output.bind(key, dialog.querySelector<HTMLElement>(".task-reader-frame")!, host, undefined, effective => {
        const data = object(effective);
        const provider = str(data.provider), id = str(data.modelId), reasoning = str(data.reasoning);
        model.textContent = provider && id ? [`${provider}/${id}`, reasoning].filter(Boolean).join(" · ") : "";
        model.hidden = !model.textContent;
      }, read);
      if (host.parentElement) host.parentElement.scrollTop = 0;
    },
  };
}
