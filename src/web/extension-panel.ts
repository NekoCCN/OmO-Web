import { RequestError, newClientMessageId } from "./api.ts";
import { isPlainCommandKey } from "./command-list-keys.ts";
import { byId, el, errorText, field, notice, object, option, str } from "./dom.ts";
import type { Wire } from "./dom.ts";
import { buildExtraExtensionInput, isExtraExtensionFieldActive, SESSION_MODES } from "./extra-extension-actions.ts";
import type { ExtraExtensionCommand, ExtraExtensionField, ExtraExtensionInputResult, ExtraExtensionOperation } from "./extra-extension-actions.ts";
import { renderExtensionResult } from "./extension-result.ts";
import { tr } from "./locale.ts";

type Input = Extract<ExtraExtensionInputResult, { ok: true }>["input"];
export type ExtensionRun = { action: "command"; invocation: string; input: Input; clientMessageId: string };
type Availability = "ready" | "connecting" | "offline" | "busy" | "unavailable";
type Status = { state: "confirm" | "pending" | "failure" | "success" | "restart-required" | Exclude<Availability, "ready">; text: string };
type Controls = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
type Entry = {
  invocation: string;
  command: ExtraExtensionCommand;
  origin: HTMLButtonElement;
  owner: HTMLDialogElement;
  slot?: HTMLElement;
  raw?: () => void;
  isCurrent: () => boolean;
  availability: () => Availability;
  send: (action: ExtensionRun, signal?: AbortSignal) => Promise<Wire>;
  native?: true;
};

function createField(definition: ExtraExtensionField) {
  let control: Controls;
  if (definition.kind === "choice") {
    control = el("select");
    if (!definition.initial) control.append(option(definition.required ? tr("选择…", "Choose…") : tr("不指定", "Unspecified"), ""));
    control.append(...definition.choices.map(choice => option(tr(...choice.label), choice.id)));
    control.value = definition.initial ?? "";
  } else if (definition.kind === "textarea" || definition.kind === "json") {
    control = el("textarea", definition.kind === "json" ? "path" : "");
    control.rows = 4;
    if (definition.kind === "json") {
      control.placeholder = definition.example;
      control.spellcheck = false;
      control.dir = "ltr";
    }
  } else {
    control = el("input");
    control.type = definition.kind === "integer" ? "number" : "text";
    if (definition.kind === "integer" && definition.min !== undefined) control.min = String(definition.min);
    if (definition.kind === "integer" && definition.max !== undefined) control.max = String(definition.max);
    control.autocomplete = "off";
  }
  control.id = `extension-field-${definition.key}`;
  control.required = definition.required === true;
  const group = el("div", "stack stack--tight");
  const label = tr(...definition.label);
  group.append(field(definition.required || definition.kind === "choice" ? label : tr(`${label}（选填）`, `${label} (optional)`), control));
  if (definition.help) {
    const help = el("p", "small muted", tr(...definition.help));
    help.id = `${control.id}-help`;
    control.setAttribute("aria-describedby", help.id);
    group.append(help);
  }
  return { control, group };
}

const availabilityCopy: Record<Exclude<Availability, "ready">, readonly [string, string]> = {
  connecting: ["正在连接 Native…", "Connecting to Native…"],
  offline: ["Native 已断开。", "Native is offline."],
  busy: ["等本轮、待答和队列结束后再执行。", "Wait for the current turn, pending answers, and queue to finish."],
  unavailable: ["当前会话不可用。", "The current session is unavailable."],
};

export function createExtensionPanel(dialog: HTMLDialogElement) {
  const box = (id: string) => byId(id, HTMLElement);
  const btn = (id: string) => byId(id, HTMLButtonElement);
  const panel = box("extension-panel"), title = box("command-title"), candidates = box("command-candidates");
  const home = panel.parentElement!;
  const select = byId("extension-operation", HTMLSelectElement);
  const form = byId("extension-form", HTMLFormElement), fields = box("extension-fields"), result = box("extension-result");
  const statusNode = box("extension-status"), confirmation = box("extension-confirmation");
  const run = btn("extension-run"), raw = btn("extension-raw"), confirm = btn("extension-confirm"), back = btn("extension-back");
  let entry: Entry | undefined;
  let operation: ExtraExtensionOperation | undefined;
  let status: Status | undefined;
  let pending: { reads?: AbortController } | undefined;
  let controls = new Map<string, ReturnType<typeof createField>>();
  let modeCards: HTMLButtonElement[] = [];
  const values = () => Object.fromEntries(Array.from(controls, ([key, { control }]) => [key, control.value]));

  function clearResult() {
    result.hidden = true;
    result.replaceChildren();
  }

  function sync() {
    if (!entry) return;
    if (!entry.isCurrent()) { reset(); return; }
    const availability = entry.availability();
    if (status?.state === "confirm" && availability !== "ready") status = undefined;
    const confirming = status?.state === "confirm";
    const feedback = pending || availability === "ready" || status?.state === "failure" || status?.state === "offline"
      ? status : { state: availability, text: tr(...availabilityCopy[availability]) };
    statusNode.dataset.state = feedback?.state ?? "idle";
    notice(statusNode, feedback?.text);
    confirmation.hidden = !confirming;
    run.disabled = Boolean(pending || confirming || availability !== "ready");
    raw.disabled = Boolean(pending);
    select.disabled = Boolean(pending);
    if (pending) form.setAttribute("aria-busy", "true");
    else form.removeAttribute("aria-busy");
    const inputs = values();
    for (const definition of operation?.fields ?? []) {
      const item = controls.get(definition.key);
      if (!item || !operation) continue;
      item.group.hidden = !isExtraExtensionFieldActive(operation, definition, inputs);
      item.control.disabled = item.group.hidden || Boolean(pending);
    }
    syncModeCards();
  }

  function modeSelect(): HTMLSelectElement | undefined {
    const control = controls.get("value")?.control;
    return control instanceof HTMLSelectElement ? control : undefined;
  }

  function syncModeCards() {
    const selectControl = modeSelect();
    const selected = selectControl?.value ?? "";
    modeCards.forEach((card, index) => {
      const checked = card.dataset.modeId === selected;
      card.setAttribute("aria-checked", String(checked));
      card.disabled = Boolean(pending) || !selectControl;
      card.tabIndex = checked || (!selected && index === 0) ? 0 : -1;
    });
  }

  function enhanceSessionModeCards() {
    modeCards = [];
    if (entry?.native || entry?.invocation !== "/mode" || operation?.id !== "switch") return;
    const item = controls.get("value");
    const selectControl = modeSelect();
    if (!item || !selectControl) return;
    selectControl.hidden = true;
    const cards = el("div", "session-mode-cards");
    cards.setAttribute("role", "radiogroup");
    cards.setAttribute("aria-label", tr("会话模式", "Session mode"));
    const choose = (modeId: string, focus = false) => {
      selectControl.value = modeId;
      selectControl.dispatchEvent(new Event("input", { bubbles: true }));
      syncModeCards();
      if (focus) modeCards.find((card) => card.dataset.modeId === modeId)?.focus();
    };
    for (const mode of SESSION_MODES) {
      const card = el("button", "button button--quiet session-mode-card");
      card.type = "button";
      card.dataset.modeId = mode.id;
      card.setAttribute("role", "radio");
      card.append(el("strong", "", mode.name), el("span", "small muted", tr(...mode.detail)));
      card.addEventListener("click", () => choose(mode.id));
      card.addEventListener("keydown", (event) => {
        const index = SESSION_MODES.findIndex((entry) => entry.id === mode.id);
        let next: (typeof SESSION_MODES)[number] | undefined;
        if (event.key === "ArrowDown" || event.key === "ArrowRight") next = SESSION_MODES[(index + 1) % SESSION_MODES.length];
        else if (event.key === "ArrowUp" || event.key === "ArrowLeft") next = SESSION_MODES[(index + SESSION_MODES.length - 1) % SESSION_MODES.length];
        if (!next) return;
        event.preventDefault();
        choose(next.id, true);
      });
      modeCards.push(card);
      cards.append(card);
    }
    item.group.append(cards);
    syncModeCards();
  }

  function renderOperation() {
    operation = entry?.command.operations.find(action => action.id === select.value);
    if (!operation) return;
    status = undefined;
    clearResult();
    notice(box("extension-help"), operation.help && tr(...operation.help));
    notice(box("extension-boundary"), operation.boundary && tr(...operation.boundary.message));
    const kind = operation.confirmation?.kind;
    confirm.textContent = kind === "paid" ? tr("确认发送模型请求", "Confirm model request") : tr("确认执行", "Confirm and run");
    confirm.classList.toggle("button--danger", kind === "destructive");
    confirm.classList.toggle("button--primary", kind !== "destructive");
    controls = new Map(operation.fields.map(definition => [definition.key, createField(definition)]));
    fields.replaceChildren(...Array.from(controls.values(), ({ group }) => group));
    fields.hidden = !controls.size;
    enhanceSessionModeCards();
    sync();
  }

  function reset(owner?: HTMLDialogElement) {
    if (owner && entry?.owner !== owner) return;
    pending?.reads?.abort();
    pending = undefined;
    if (entry?.origin.hasAttribute("aria-expanded")) entry.origin.setAttribute("aria-expanded", "false");
    entry = operation = status = undefined;
    controls.clear();
    modeCards = [];
    fields.replaceChildren();
    clearResult();
    panel.hidden = true;
    if (panel.parentElement !== home) home.append(panel);
    panel.setAttribute("aria-labelledby", title.id);
    candidates.hidden = false;
    title.textContent = tr("查找命令", "Find commands");
  }

  async function submit(confirmed: boolean) {
    const active = entry, action = operation;
    if (!active || !action || !active.isCurrent() || pending || active.availability() !== "ready") return;
    if (confirmed !== (status?.state === "confirm")) return;
    const built = buildExtraExtensionInput(action, values(), confirmed);
    if (!built.ok) {
      const asking = built.kind === "confirmation-required";
      status = { state: asking ? "confirm" : "failure", text: tr(...built.message) };
      if (asking) clearResult();
      sync();
      const invalidField = built.field && controls.get(built.field)?.control;
      if (invalidField) invalidField.setAttribute("aria-invalid", "true");
      (asking ? btn("extension-cancel") : invalidField || statusNode).focus();
      return;
    }

    const request = pending = { reads: action.effect === "read" ? new AbortController() : undefined };
    const current = () => entry === active && pending === request && active.isCurrent();
    clearResult();
    status = { state: "pending", text: tr("正在执行…", "Running…") };
    sync();
    statusNode.focus({ preventScroll: true });
    try {
      const response = await active.send({ action: "command", invocation: active.invocation, input: built.input,
        clientMessageId: newClientMessageId() }, request.reads?.signal);
      if (!current()) return;
      const receipt = active.native ? response : object(object(response.result).extension);
      if ((!active.native && (receipt.version !== 1 || receipt.command !== active.invocation.slice(1))) || typeof receipt.ok !== "boolean" ||
          (receipt.ok && !Object.hasOwn(receipt, "result"))) {
        throw new Error(tr("Native 未确认命令结果。请先检查状态，不要直接重复提交。",
          "Native did not confirm the result. Check the current state before resubmitting."));
      }
      if (!receipt.ok) {
        const { code, message } = active.native ? receipt : object(receipt.error);
        const unavailable = code === "unsupported" || code === "unavailable" || code === "inactive";
        status = { state: "failure", text: unavailable && active.native
          ? tr("当前 Native 不提供此功能。", "This action is unavailable in the current Native runtime.")
          : (active.native ? [str(message), str(code)] : [str(code), str(message)]).filter(Boolean).join(" · ") ||
            tr("操作未完成。", "Action did not complete.") };
        return;
      }
      const restart = object(receipt.result).restartRequired === true && action.effect === "write";
      status = restart ? { state: "restart-required", text: tr("需重启 Native 后生效", "A new Native runtime is required") }
        : { state: "success", text: tr("已完成", "Completed") };
      renderExtensionResult(result, receipt.result);
      result.hidden = false;
      const scroller = panel.closest(".details-scroll") ?? active.owner;
      if (document.activeElement === statusNode && result.getBoundingClientRect().top >= scroller.getBoundingClientRect().bottom) {
        result.querySelector("h3")?.focus();
      }
    } catch (error) {
      if (!current()) return;
      const code = error instanceof RequestError ? error.code : "";
      const offline = code === "engine_unavailable" || (error instanceof TypeError && active.availability() === "offline");
      status = { state: offline ? "offline" : "failure", text: [code, errorText(error)].filter(Boolean).join(" · ") };
    } finally {
      if (current()) { pending = undefined; sync(); }
    }
  }

  function cancelConfirmation() {
    status = undefined;
    sync();
    (run.disabled ? select : run).focus();
  }

  function collapse() {
    const origin = entry?.origin;
    reset();
    (origin?.getClientRects().length ? origin : box("command-search")).focus();
  }

  select.addEventListener("change", renderOperation);
  fields.addEventListener("input", event => {
    if (event.target instanceof HTMLElement) event.target.removeAttribute("aria-invalid");
    if (status?.state === "confirm" || status?.state === "failure") status = undefined;
    sync();
  });
  form.addEventListener("submit", event => { event.preventDefault(); void submit(false); });
  confirm.addEventListener("click", () => { void submit(true); });
  btn("extension-cancel").addEventListener("click", cancelConfirmation);
  raw.addEventListener("click", () => entry?.raw?.());
  back.addEventListener("click", collapse);

  function bind(owner: HTMLDialogElement) {
    owner.addEventListener("keydown", event => {
      if (entry?.owner !== owner || event.key !== "Escape" || !isPlainCommandKey(event)) return;
      if (status?.state === "confirm") {
        event.preventDefault();
        cancelConfirmation();
      } else if (entry.origin.hasAttribute("aria-expanded") &&
        (panel.contains(document.activeElement) || document.activeElement === entry.origin)) {
        event.preventDefault();
        collapse();
      }
    });
    owner.addEventListener("cancel", event => {
      if (entry?.owner !== owner || status?.state !== "confirm") return;
      event.preventDefault();
      cancelConfirmation();
    });
    owner.addEventListener("close", () => { if (!owner.open) reset(owner); });
  }

  return { bind, reset, sync, open(target: Entry) {
    if (entry?.origin === target.origin && target.origin.hasAttribute("aria-expanded")) { collapse(); return; }
    reset();
    entry = target;
    const fromPicker = target.owner === dialog;
    const inline = target.origin.hasAttribute("aria-expanded");
    if (target.slot) target.slot.append(panel);
    panel.hidden = false;
    if (fromPicker) {
      candidates.hidden = true;
      title.textContent = tr(...target.command.label);
      dialog.scrollTop = 0;
    } else {
      panel.setAttribute("aria-labelledby", inline ? target.origin.id : "prompt-library-title");
    }
    if (inline) target.origin.setAttribute("aria-expanded", "true");
    back.hidden = !fromPicker && !inline;
    back.textContent = fromPicker ? tr("返回命令", "Back to commands") : tr("收起", "Collapse");
    const invocation = box("extension-invocation");
    invocation.hidden = target.native === true;
    invocation.textContent = target.native ? "" : target.invocation;
    raw.hidden = !target.raw;
    select.replaceChildren(...target.command.operations.map(action => option(tr(...action.label), action.id)));
    select.value = target.command.initialOperation;
    renderOperation();
    select.focus({ preventScroll: fromPicker });
  } };
}
