import type { Session } from "./api.ts";
import { button, el, list, notice } from "./dom.ts";
import { tr } from "./locale.ts";

const storageKey = "omo-web-open-sessions";

function restoreOpened(): Set<string> {
  try {
    const stored = sessionStorage.getItem(storageKey);
    const ids: unknown = stored ? JSON.parse(stored) : [];
    return new Set(list(ids).filter((id): id is string => typeof id === "string" && id.length > 0));
  } catch (error) {
    if (!(error instanceof DOMException || error instanceof SyntaxError)) throw error;
    return new Set();
  }
}

function railIcon(name: "browse" | "close"): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(ns, "svg");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("fill", "currentColor");
  icon.setAttribute("aria-hidden", "true");
  icon.setAttribute("focusable", "false");
  const use = document.createElementNS(ns, "use");
  use.setAttribute("href", `/icons.svg#${name}`);
  icon.append(use);
  return icon;
}

type Row = {
  readonly item: HTMLLIElement;
  readonly open: HTMLButtonElement;
  readonly close: HTMLButtonElement;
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
};
type Directory = {
  readonly cwd: string;
  readonly label: string;
  readonly sessions: readonly Session[];
};
export type RailCloseState = { readonly status: "pending" } | { readonly status: "failed"; readonly error: string };

export function sessionRail(host: HTMLElement, controls: {
  readonly open: (id: string) => void;
  readonly close: (id: string) => void;
  readonly fallback: HTMLInputElement;
}) {
  const opened = restoreOpened();
  const folded = new Set<string>();
  const groups = new Map<string, Group>();
  const rows = new Map<string, Row>();
  let serial = 0;

  function save(): void {
    try { sessionStorage.setItem(storageKey, JSON.stringify([...opened])); }
    catch (error) { if (!(error instanceof DOMException)) throw error; }
  }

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
    const prefix = `rail-directory-${++serial}`;
    label.id = `${prefix}-label`;
    path.id = `${prefix}-path`;
    rows.id = `${prefix}-rows`;
    path.dir = "ltr";
    indicator.setAttribute("aria-hidden", "true");
    toggle.setAttribute("aria-controls", rows.id);
    toggle.setAttribute("aria-labelledby", label.id);
    section.dataset.cwd = cwd;
    toggle.append(railIcon("browse"), label, indicator, path);
    heading.append(toggle);
    section.append(heading, rows);
    const group = { section, toggle, label, path, rows };
    groups.set(cwd, group);
    return group;
  }

  function createRow(id: string): Row {
    const item = el("li", "session-rail-row");
    const open = button("", () => controls.open(id), "button--quiet session-link");
    const close = button("", () => {
      if (!close.hasAttribute("aria-disabled")) controls.close(id);
    }, "button--quiet session-rail-close");
    const name = el("span");
    const status = el("small");
    const error = el("p", "notice error small session-rail-close-error");
    error.id = `rail-close-error-${++serial}`;
    error.hidden = true;
    item.dataset.sessionRow = id;
    open.dataset.session = id;
    close.dataset.closeSession = id;
    open.append(name, status);
    close.append(railIcon("close"));
    item.append(open, close, error);
    const row = { item, open, close, name, status, error };
    rows.set(id, row);
    return row;
  }

  function render(directories: readonly Directory[], current: string | undefined,
    presentation: (session: Session) => { readonly label: string; readonly close?: RailCloseState }): void {
    const active = document.activeElement;
    const focused = active instanceof HTMLButtonElement && host.contains(active) ? active : undefined;
    const focusedDirectory = focused?.closest<HTMLElement>("[data-cwd]")?.dataset.cwd;
    const focusedRow = focused?.closest(".session-rail-row");
    const neighbors = [focusedRow?.nextElementSibling, focusedRow?.previousElementSibling]
      .map(item => item?.querySelector<HTMLButtonElement>(".session-link"));
    const unusedGroups = new Set(groups.keys());
    const unusedRows = new Set(rows.keys());
    let nextGroup = host.firstElementChild;
    for (const { cwd, label, sessions } of directories) {
      const group = groups.get(cwd) ?? createGroup(cwd);
      if (group.label.textContent !== label) group.label.textContent = label;
      group.path.hidden = label === cwd;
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
          const title = tr(`关闭会话：${session.name}`, `Close session: ${session.name}`);
          row.close.setAttribute("aria-label", title);
          row.close.title = title;
        }
        const { label, close } = presentation(session);
        const pending = close?.status === "pending";
        const status = pending ? tr("正在关闭…", "Closing…") : label;
        if (row.status.textContent !== status) row.status.textContent = status;
        if (pending) row.close.setAttribute("aria-disabled", "true");
        else row.close.removeAttribute("aria-disabled");
        notice(row.error, close?.status === "failed" ? close.error : "");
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
      if (!opened.has(session.id)) { opened.add(session.id); save(); }
    },
    remove(id: string): boolean {
      if (!opened.delete(id)) return false;
      save();
      return true;
    },
    retain(authorized: (id: string) => boolean): void {
      const count = opened.size;
      for (const id of opened) if (!authorized(id)) opened.delete(id);
      if (opened.size !== count) save();
    },
    render,
  };
}
