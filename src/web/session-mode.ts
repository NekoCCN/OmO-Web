import { byId, el, errorText, notice, object, str, type Wire } from "./dom.ts";
import { sessionModeById, SESSION_MODES, type SessionModeId } from "./extra-extension-actions.ts";
import { tr } from "./locale.ts";

type Availability = "ready" | "busy" | "connecting" | "offline" | "unavailable";
type Strategy = "keep" | "compact" | "fresh";
type Scope = {
  key: object;
  availability: () => Availability;
  request: (value?: SessionModeId, signal?: AbortSignal) => Promise<Wire>;
  compact: () => Promise<void>;
  fresh: (value: SessionModeId, current: () => boolean) => Promise<void>;
};
export type ModeState = {
  mode?: SessionModeId;
  pending?: "read" | "write" | "compact" | "fresh";
  error?: string;
};

function sessionMode(render: (state: ModeState, availability: Availability) => void) {
  let scope: Scope | undefined;
  let state: ModeState = {};
  let read: AbortController | undefined;

  function reset() {
    read?.abort();
    read = undefined;
    state = {};
  }

  function paint() {
    render(state, scope?.availability() ?? "unavailable");
  }

  function confirmed(result: Wire, value?: string): ModeState | undefined {
    const current = sessionModeById(str(result.mode));
    if (!current) return;
    const { id: mode, name } = current;
    const error = result.restartRequired === true
      ? tr(`仍为 ${name}。请不带 --session-mode 重开会话再切换。`, `Still ${name}. Reopen without --session-mode to switch.`)
      : value && mode !== value ? tr(`未切换，当前为 ${name}。`, `Mode unchanged: ${name}.`) : undefined;
    return { mode, error };
  }

  async function request(value?: SessionModeId, strategy: Strategy = "keep") {
    const target = scope;
    if (!target || target.availability() !== "ready" || state.pending || (value && (!state.mode || (value === state.mode && strategy !== "fresh")))) return;
    if (value && strategy !== "keep") {
      const name = sessionModeById(value)?.name;
      const warning = strategy === "compact"
        ? tr(`切换到 ${name} 后压缩当前上下文？压缩会调用模型，可能计费。压缩失败不会撤销模式切换。`,
          `Switch to ${name}, then compact this context? Compaction uses the model and may incur charges. If it fails, the mode stays changed.`)
        : tr(`在同一目录新建 ${name} 会话？对话从空白开始，项目规则和记忆仍可能生效。原会话和草稿保留。`,
          `Start a fresh ${name} session in this workspace? The transcript starts empty. Project rules and memory may still apply. The original session and drafts stay intact.`);
      if (!window.confirm(warning) || scope?.key !== target.key || target.availability() !== "ready") return;
    }
    const ticket: ModeState = { mode: state.mode, pending: strategy === "fresh" ? "fresh" : value ? "write" : "read" };
    state = ticket;
    read = value ? undefined : new AbortController();
    paint();
    try {
      if (value && strategy === "fresh") {
        await target.fresh(value, () => state === ticket);
        if (state === ticket) state = { mode: ticket.mode };
        return;
      }
      const receipt = await target.request(value, read?.signal);
      if (state !== ticket) return;
      if (receipt.ok === false) {
        const code = str(receipt.code);
        state = { mode: ticket.mode, error: [value ? tr("未能切换模式", "Could not change mode") :
          tr("无法读取模式", "Could not read mode"), code].filter(Boolean).join(" · ") };
        return;
      }
      const next = receipt.ok === true && confirmed(object(receipt.result), value);
      if (!next) {
        throw new Error(tr("Native 未确认当前模式。", "Native did not confirm the current mode."));
      }
      if (strategy !== "compact" || !value || next.error) { state = next; return; }
      if (object(receipt.result).changed !== true) {
        state = { ...next, error: tr("未确认模式有变化，未压缩。", "No confirmed mode change. Compaction skipped.") };
        return;
      }
      const progress: ModeState = { mode: next.mode, pending: "compact" };
      state = progress;
      paint();
      try {
        if (target.availability() !== "ready") throw new Error(tr("会话不再空闲。", "The session is no longer idle."));
        await target.compact();
        if (state === progress) state = next;
      } catch (error) {
        if (state !== progress) return;
        const name = sessionModeById(value)?.name;
        state = { ...next, error: tr(`已切换到 ${name}，压缩未确认：${errorText(error)}`,
          `Switched to ${name}. Compaction not confirmed: ${errorText(error)}`) };
      }
    } catch (error) {
      if (state !== ticket) return;
      // A lost write receipt is not proof that the previous mode is still active.
      state = { mode: strategy === "fresh" ? ticket.mode : undefined, error: errorText(error) };
    } finally {
      if (target.key === scope?.key && !state.pending) paint();
    }
  }

  return {
    request,
    // Native can report an abort separately from the HTTP action acknowledgement.
    compactionEvent(key: object, event: Wire) {
      if (scope?.key !== key || state.pending !== "compact" || !state.mode) return false;
      const mode = state.mode;
      if (event.type !== "compaction_end" || (!event.aborted && event.success !== false && !event.error && !event.errorMessage)) return false;
      const reason = event.aborted ? tr("已取消", "Cancelled") : str(event.errorMessage) || str(event.error) || tr("原生压缩失败", "Native compaction failed");
      const name = sessionModeById(mode)?.name;
      state = { mode, error: tr(`已切换到 ${name}，压缩未完成：${reason}`, `Switched to ${name}. Compaction incomplete: ${reason}`) };
      return true;
    },
    commandResult(key: object, response?: Wire, value?: string) {
      if (scope?.key !== key) return;
      reset();
      const receipt = object(object(response?.result).extension);
      if (receipt.version === 1 && receipt.command === "mode" && receipt.ok === true) {
        state = confirmed(object(receipt.result), value) ?? {};
      }
      // Without a confirmed mode, the next ready render reads /extra instead.
    },
    sync(next?: Scope) {
      const availability = next?.availability();
      if (next?.key !== scope?.key || availability === "unavailable") reset();
      else if (availability === "offline" || availability === "connecting") {
        const pending = state.pending;
        const error = pending === "compact" ? tr("模式已切换，连接中断，压缩结果未知。", "Mode switched. Connection lost; compaction unconfirmed.")
          : pending === "fresh" ? tr("连接中断，请核对新会话和模式。", "Connection lost. Check the new session and its mode.") : state.error;
        reset();
        state = { error };
      }
      scope = next;
      if (availability === "ready" && !state.mode && !state.error && !state.pending) void request();
      else paint();
    },
  };
}

const descriptions: Record<SessionModeId, string> = {
  omo: tr("完整工具、规划与委派引导", "All tools with planning and delegation guidance"),
  standard: tr("完整工具，无模式引导", "All tools without mode guidance"),
  bot: tr("委派子任务编辑和执行命令", "Delegate edits and commands to agents"),
  senpi: tr("原生编码工具，无 OmO 编排", "Native coding tools without OmO orchestration"),
  chat: tr("问答与只读检索", "Questions and read-only search"),
};

export function mountSessionMode() {
  const title = tr("会话模式", "Session mode");
  const triggers = ["composer-mode", "session-mode-settings"].map(id => byId(id, HTMLButtonElement));
  const menu = el("div", "session-mode-menu");
  menu.id = "session-mode-menu";
  menu.popover = "manual";
  menu.setAttribute("role", "group");
  menu.setAttribute("aria-label", title);
  const choices = el("div");
  choices.setAttribute("role", "menu");
  choices.setAttribute("aria-label", title);
  const history = el("div", "mode-history small");
  history.setAttribute("role", "radiogroup");
  history.setAttribute("aria-label", tr("本次切换的会话历史", "History for this switch"));
  const options = ([
    ["keep", tr("保留历史", "Keep")], ["compact", tr("压缩上下文", "Compact")], ["fresh", tr("新会话", "Fresh")],
  ] as const).map(([strategy, label]) => {
    const control = el("input");
    control.type = "radio";
    control.name = "mode-history";
    control.value = strategy;
    const row = el("label", "row");
    row.append(control, label);
    history.append(row);
    return { strategy, control };
  });
  menu.append(choices, history);
  let owner: HTMLButtonElement | undefined;
  const items = SESSION_MODES.map(({ id, name }) => {
    const item = el("button", "button button--quiet mode-choice");
    item.type = "button";
    item.tabIndex = -1;
    item.dataset.modeId = id;
    item.setAttribute("role", "menuitemradio");
    const mark = el("span", "mode-check", "✓");
    mark.setAttribute("aria-hidden", "true");
    item.append(el("strong", "", name), el("span", "muted", descriptions[id]), mark);
    item.addEventListener("click", () => {
      if (!owner) return;
      const strategy = options.find(option => option.control.checked)?.strategy;
      close(true);
      void controller.request(id, strategy);
    });
    choices.append(item);
    return item;
  });

  function close(restore = false) {
    if (!owner) return;
    const trigger = owner;
    owner = undefined;
    menu.hidePopover();
    options[0].control.checked = true;
    trigger.setAttribute("aria-expanded", "false");
    if (restore) trigger.focus({ preventScroll: true });
  }

  function position() {
    if (!owner) return;
    const rect = owner.getBoundingClientRect();
    const gap = parseFloat(getComputedStyle(menu).paddingTop);
    const start = owner.closest("dialog") ? rect.right - menu.offsetWidth : rect.left;
    const x = Math.min(start, innerWidth - menu.offsetWidth - gap);
    const above = rect.top - menu.offsetHeight - gap;
    const below = rect.bottom + gap;
    const y = below + menu.offsetHeight <= innerHeight - gap ? below : Math.max(gap, above);
    menu.style.left = `${Math.max(gap, x)}px`;
    menu.style.top = `${Math.min(y, innerHeight - menu.offsetHeight - gap)}px`;
  }

  function open(trigger: HTMLButtonElement) {
    if (trigger.getAttribute("aria-disabled") === "true") return;
    if (owner === trigger) { close(true); return; }
    if (!trigger.dataset.mode) { void controller.request(); return; }
    close();
    owner = trigger;
    trigger.after(menu);
    options[0].control.checked = true;
    trigger.setAttribute("aria-expanded", "true");
    menu.showPopover();
    position();
    items.find(item => item.dataset.modeId === trigger.dataset.mode)?.focus();
  }

  for (const trigger of triggers) {
    trigger.setAttribute("aria-haspopup", "menu");
    trigger.setAttribute("aria-expanded", "false");
    trigger.setAttribute("aria-controls", menu.id);
    trigger.addEventListener("click", () => open(trigger));
    trigger.addEventListener("keydown", event => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      open(trigger);
    });
    trigger.closest("dialog")?.addEventListener("close", () => { if (trigger === owner) close(); });
  }
  menu.addEventListener("keydown", event => {
    const index = items.findIndex(item => item === event.target);
    if (event.key === "Escape") { event.preventDefault(); close(true); return; }
    if (index < 0) {
      if (event.key === "Enter" || (event.key === "Tab" && event.shiftKey)) {
        event.preventDefault();
        items.find(item => item.dataset.modeId === owner?.dataset.mode)?.focus();
      } else if (event.key === "Tab") close(true);
      return;
    }
    let next: number;
    switch (event.key) {
      case "Tab":
        if (event.shiftKey) close(true);
        else { event.preventDefault(); options.find(option => option.control.checked)?.control.focus(); }
        return;
      case "ArrowDown": next = (index + 1) % items.length; break;
      case "ArrowUp": next = (index + items.length - 1) % items.length; break;
      case "Home": next = 0; break;
      case "End": next = items.length - 1; break;
      default: return;
    }
    event.preventDefault();
    items[next]?.focus();
  });
  const dismiss = (event: Event) => {
    if (owner && event.target instanceof Node && !owner.contains(event.target) && !menu.contains(event.target)) close();
  };
  document.addEventListener("pointerdown", dismiss);
  document.addEventListener("focusin", dismiss);
  window.addEventListener("resize", position);
  document.addEventListener("scroll", position, true);

  const controller = sessionMode(({ mode, pending, error }, availability) => {
    const disabled = availability !== "ready" || Boolean(pending);
    if (owner && (disabled || owner.dataset.mode !== mode)) close();
    const reason = pending === "read" ? tr("读取模式中…", "Reading mode…")
      : pending === "fresh" ? tr("新建中…", "Creating…")
      : pending === "compact" ? tr("压缩中…", "Compacting…")
      : pending === "write" ? tr("切换中…", "Switching…")
      : availability === "busy" ? tr("会话空闲后可切换", "Switch when the session is idle")
      : availability !== "ready" ? tr("会话未连接", "Session disconnected") : "";
    const name = mode && sessionModeById(mode)?.name;
    for (const trigger of triggers) {
      trigger.hidden = availability === "unavailable";
      const label = pending === "write" ? reason : name ?? (error ? tr("重试读取", "Retry mode") : tr("模式", "Mode"));
      if (trigger.textContent !== label) trigger.textContent = label;
      if (mode) trigger.dataset.mode = mode;
      else delete trigger.dataset.mode;
      trigger.title = [title, name, reason || (mode && descriptions[mode])].filter(Boolean).join(" · ");
      trigger.setAttribute("aria-label", [title, label, reason !== label && reason].filter(Boolean).join(" · "));
      trigger.setAttribute("aria-disabled", String(disabled));
      trigger.setAttribute("aria-busy", String(Boolean(pending)));
      notice(byId(`${trigger.id}-error`, HTMLElement), error);
    }
    for (const item of items) item.setAttribute("aria-checked", String(item.dataset.modeId === mode));
  });
  return controller;
}
