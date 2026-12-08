import type { Session } from "./api.ts";
import { button, el, list, notice } from "./dom.ts";
import { tr } from "./locale.ts";

const storageKey = "omo-web-open-sessions";

function readEntries(stored: string | null, opened: Map<string, Session | undefined>): void {
  const entries: unknown = stored ? JSON.parse(stored) : [];
  for (const entry of list(entries)) {
    if (typeof entry === "string" && /^[A-Za-z0-9_-]{1,128}$/u.test(entry) && !opened.has(entry)) opened.set(entry, undefined);
    else if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      const value = entry as Record<string, unknown>;
      if (typeof value.id === "string" && /^[A-Za-z0-9_-]{1,128}$/u.test(value.id) && !opened.has(value.id)) opened.set(value.id, undefined);
    }
  }
}

function restoreOpened(): Map<string, Session | undefined> {
  const opened = new Map<string, Session | undefined>();
  for (const key of ["localStorage", "sessionStorage"] as const) {
    try {
      const storage = window[key];
      readEntries(storage.getItem(storageKey), opened);
    } catch (error) {
      if (!(error instanceof DOMException || error instanceof SyntaxError)) throw error;
    }
  }
  return opened;
}

function railIcon(name: "browse" | "close" | "pause" | "folder-remove"): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(ns, "svg");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("fill", "currentColor");
  icon.setAttribute("aria-hidden", "true");
  icon.setAttribute("focusable", "false");
  if (name === "pause") {
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", "M7 5h4v14H7zm6 0h4v14h-4z");
    icon.append(path);
  } else {
    const use = document.createElementNS(ns, "use");
    use.setAttribute("href", `/icons.svg#${name}`);
    icon.append(use);
  }
  return icon;
}

type Row = {
  readonly item: HTMLLIElement;
  readonly open: HTMLButtonElement;
  readonly pause: HTMLButtonElement;
  readonly close: HTMLButtonElement;
  readonly retry: HTMLButtonElement;
  readonly name: HTMLSpanElement;
  readonly status: HTMLElement;
  readonly error: HTMLElement;
};
type Group = {
  readonly section: HTMLElement;
  readonly toggle: HTMLButtonElement;
  readonly label: HTMLSpanElement;
  readonly path: HTMLSpanElement;
  readonly rows: HTMLUListElement;
  readonly remove: HTMLButtonElement;
  readonly feedback: HTMLElement;
};
type Directory = {
  readonly cwd: string;
  readonly label: string;
  readonly sessions: readonly Session[];
  readonly removal?: { readonly pending?: boolean; readonly error?: string };
};
export type RailCloseState = { readonly status: "pending"; readonly remove: boolean } | { readonly status: "failed"; readonly error: string };

export function sessionRail(host: HTMLElement, controls: {
  readonly open: (id: string) => void;
  readonly pause: (id: string) => void;
  readonly close: (id: string) => void;
  readonly retry: (id: string) => void;
  readonly removeDirectory: (cwd: string) => void;
  readonly changed: () => void;
  readonly membership: (type: "open" | "remove", id: string) => void;
  readonly fallback: HTMLInputElement;
}) {
  const opened = restoreOpened();
  const folded = new Set<string>();
  const groups = new Map<string, Group>();
  const rows = new Map<string, Row>();
  let serial = 0;

  function setFolded(group: Group, collapsed: boolean): void {
    group.toggle.setAttribute("aria-expanded", String(!collapsed));
    group.rows.hidden = collapsed;
  }

  function createGroup(cwd: string): Group {
    const section = el("section", "session-group");
    const heading = el("h2", "session-group-heading");
    const toggle = button("", () => {
      if (folded.delete(cwd)) setFolded(group, false);
      else {
        folded.add(cwd);
        setFolded(group, true);
      }
    }, "button--quiet session-group-toggle");
    const label = el("span", "session-group-label");
    const path = el("span", "path session-group-path", cwd);
    const indicator = el("span", "session-group-chevron");
    const rows = el("ul", "session-group-rows");
    const remove = button("", () => {
      if (!remove.hasAttribute("aria-disabled")) controls.removeDirectory(cwd);
    }, "button--quiet session-group-remove");
    const feedback = el("p", "notice error small session-group-error");
    const prefix = `rail-directory-${++serial}`;
    label.id = `${prefix}-label`;
    path.id = `${prefix}-path`;
    rows.id = `${prefix}-rows`;
    feedback.id = `${prefix}-error`;
    feedback.setAttribute("role", "status");
    feedback.hidden = true;
    path.dir = "ltr";
    indicator.setAttribute("aria-hidden", "true");
    toggle.setAttribute("aria-controls", rows.id);
    toggle.setAttribute("aria-labelledby", label.id);
    section.dataset.cwd = cwd;
    toggle.append(railIcon("browse"), label, indicator, path);
    remove.append(railIcon("folder-remove"));
    heading.append(toggle);
    const header = el("div", "session-group-header");
    header.append(heading, remove);
    section.append(header, feedback, rows);
    const group = { section, toggle, label, path, rows, remove, feedback };
    groups.set(cwd, group);
    return group;
  }

  function createRow(id: string): Row {
    const item = el("li", "session-rail-row");
    const open = button("", () => controls.open(id), "button--quiet session-link");
    const pause = button("", () => {
      if (!pause.hasAttribute("aria-disabled")) controls.pause(id);
    }, "button--quiet session-rail-pause");
    const close = button("", () => {
      if (!close.hasAttribute("aria-disabled")) controls.close(id);
    }, "button--quiet session-rail-close");
    const name = el("span");
    const status = el("small");
    const error = el("p", "notice error small session-rail-close-error");
    const retry = button(tr("重试", "Retry"), () => controls.retry(id), "button--quiet session-rail-retry");
    retry.hidden = true;
    error.id = `rail-close-error-${++serial}`;
    error.hidden = true;
    item.dataset.sessionRow = id;
    open.dataset.session = id;
    close.dataset.closeSession = id;
    close.dataset.removeSession = id;
    pause.dataset.pauseSession = id;
    open.append(name, status);
    pause.append(railIcon("pause"));
    close.append(railIcon("close"));
    item.append(open, pause, close, error, retry);
    const row = { item, open, pause, close, retry, name, status, error };
    rows.set(id, row);
    return row;
  }

  function render(directories: readonly Directory[], current: string | undefined,
    presentation: (session: Session) => {
      readonly label: string; readonly canPause: boolean; readonly retry: boolean;
      readonly close?: RailCloseState; readonly error?: string;
    }): void {
    const active = document.activeElement;
    const focused = active instanceof HTMLButtonElement && host.contains(active) ? active : undefined;
    const focusedDirectory = focused?.closest<HTMLElement>("[data-cwd]")?.dataset.cwd;
    const focusedRow = focused?.closest(".session-rail-row");
    const neighbors = [focusedRow?.nextElementSibling, focusedRow?.previousElementSibling]
      .map(item => item?.querySelector<HTMLButtonElement>(".session-link"));
    const unusedGroups = new Set(groups.keys());
    const unusedRows = new Set(rows.keys());
    let nextGroup = host.firstElementChild;
    for (const { cwd, label, sessions, removal } of directories) {
      const group = groups.get(cwd) ?? createGroup(cwd);
      if (group.label.textContent !== label) group.label.textContent = label;
      group.remove.hidden = !removal;
      const action = removal?.pending ? tr("正在移除文件夹", "Removing folder") : tr("移除文件夹", "Remove folder");
      group.remove.setAttribute("aria-label", `${action}: ${label}`);
      group.remove.title = action;
      if (removal?.pending) group.remove.setAttribute("aria-disabled", "true");
      else group.remove.removeAttribute("aria-disabled");
      notice(group.feedback, removal?.error);
      if (group.feedback.hidden) group.remove.removeAttribute("aria-describedby");
      else group.remove.setAttribute("aria-describedby", group.feedback.id);
      group.path.hidden = !cwd || label === cwd;
      if (group.path.hidden) group.toggle.removeAttribute("aria-describedby");
      else group.toggle.setAttribute("aria-describedby", group.path.id);
      setFolded(group, folded.has(cwd));
      if (group.section !== nextGroup) host.insertBefore(group.section, nextGroup);
      nextGroup = group.section.nextElementSibling;
      unusedGroups.delete(cwd);
      let nextRow = group.rows.firstElementChild;
      for (const session of sessions) {
        const row = rows.get(session.id) ?? createRow(session.id);
        if (row.name.textContent !== session.name) {
          row.name.textContent = row.open.title = session.name;
          const title = tr(`从 Web 移除：${session.name}`, `Remove from Web: ${session.name}`);
          row.close.setAttribute("aria-label", title);
          row.close.title = title;
          row.pause.setAttribute("aria-label", tr(`暂停会话：${session.name}`, `Pause session: ${session.name}`));
          row.pause.title = tr("暂停会话", "Pause session");
        }
        const { label, close, canPause, retry, error } = presentation(session);
        const pending = close?.status === "pending";
        const status = pending ? close.remove ? tr("正在移除…", "Removing…") : tr("正在暂停…", "Pausing…") : label;
        if (row.status.textContent !== status) row.status.textContent = status;
        row.pause.hidden = !canPause;
        for (const control of [row.pause, row.close]) {
          if (pending) control.setAttribute("aria-disabled", "true");
          else control.removeAttribute("aria-disabled");
        }
        notice(row.error, close?.status === "failed" ? close.error : error);
        row.retry.hidden = !retry || pending;
        if (row.error.hidden) row.close.removeAttribute("aria-describedby");
        else row.close.setAttribute("aria-describedby", row.error.id);
        if (session.id === current) row.open.setAttribute("aria-current", "true");
        else row.open.removeAttribute("aria-current");
        if (row.item !== nextRow) group.rows.insertBefore(row.item, nextRow);
        nextRow = row.item.nextElementSibling;
        unusedRows.delete(session.id);
      }
    }
    for (const id of unusedRows) { rows.get(id)?.item.remove(); rows.delete(id); }
    for (const cwd of unusedGroups) { groups.get(cwd)?.section.remove(); groups.delete(cwd); }
    if (focused && document.activeElement === document.body) {
      const directory = focusedDirectory ? groups.get(focusedDirectory) : undefined;
      [focused, ...neighbors, directory?.toggle, controls.fallback]
        .find(target => target?.getClientRects().length)?.focus({ preventScroll: true });
    }
  }

  return {
    has: (id: string) => opened.has(id),
    open(session: Session): void {
      folded.delete(session.cwd);
      const added = !opened.has(session.id);
      opened.set(session.id, session);
      if (added) controls.membership("open", session.id);
    },
    update(sessions: readonly Session[]): void {
      for (const session of sessions) if (opened.has(session.id)) {
        opened.set(session.id, session);
      }
    },
    replace(ids: readonly string[]): void {
      const next = new Map(ids.map(id => [id, opened.get(id)]));
      opened.clear();
      for (const [id, session] of next) opened.set(id, session);
      try {
        localStorage.setItem(storageKey, JSON.stringify(ids));
        sessionStorage.removeItem(storageKey);
      } catch (error) { if (!(error instanceof DOMException)) throw error; }
      controls.changed();
    },
    entries: () => opened.entries(),
    remove(id: string): boolean {
      if (!opened.delete(id)) return false;
      controls.membership("remove", id);
      return true;
    },
    render,
  };
}
