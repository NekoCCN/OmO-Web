import type { Api } from "./api.ts";
import { byId, button, el, notice, object, option, str } from "./dom.ts";
import type { Wire } from "./dom.ts";
import { tr } from "./locale.ts";

type Platform = "posix" | "win32";
type Purpose = "workspace" | "browse";
type Operation = { readonly kind: "browse" | "prepare" | "apply"; readonly controller: AbortController };

const REQUEST_TIMEOUT_MS = 10_000;
const isTimeout = (error: unknown): boolean => error instanceof DOMException && error.name === "TimeoutError";

export function workspacePaths(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((path): path is string => typeof path === "string" && Boolean(path)))] : [];
}

export function workspaceBrowser(
  api: Api,
  scope: () => { readonly roots: readonly string[]; readonly selected: string },
  onSelect: (path: string, roots: readonly string[], fromSidebar: boolean) => void,
  restoreFocus: () => void,
) {
  const launch = byId("workspace-browser-button", HTMLButtonElement);
  const modal = byId("workspace-browser-dialog", HTMLDialogElement);
  const close = byId("workspace-browser-close", HTMLButtonElement);
  const form = byId("workspace-browser-form", HTMLFormElement);
  const input = byId("workspace-browser-path", HTMLInputElement);
  const use = byId("workspace-browser-use", HTMLButtonElement);
  const rootField = byId("workspace-browser-root-field", HTMLElement);
  const roots = byId("workspace-browser-root", HTMLSelectElement);
  const up = byId("workspace-browser-up", HTMLButtonElement);
  const current = byId("workspace-browser-current", HTMLElement);
  const status = byId("workspace-browser-status", HTMLElement);
  const entries = byId("workspace-browser-entries", HTMLUListElement);
  const feedback = byId("workspace-browser-feedback", HTMLElement);
  const openDir = byId("workspace-browser-open", HTMLButtonElement);
  let platform: Platform | undefined;
  let operation: Operation | undefined;
  let parent = "";
  let restore: (() => void) | undefined;

  function message(text = "", error = false): void {
    feedback.classList.toggle("error", error);
    notice(feedback, text);
  }

  function render(): void {
    const applying = operation?.kind === "apply";
    const busy = applying || operation?.kind === "prepare";
    use.disabled = !input.value || busy;
    openDir.disabled = !input.value || busy;
    roots.disabled = busy;
    up.disabled = !parent || busy;
    input.readOnly = applying;
    close.setAttribute("aria-disabled", String(applying));
  }

  function abort(): void {
    const previous = operation;
    operation = undefined;
    previous?.controller.abort();
  }

  async function request(
    kind: Operation["kind"], route: string, body: object,
    accept: (data: Wire) => void, reject: (error: unknown) => void,
  ): Promise<void> {
    if (!modal.open || operation?.kind === "apply" || !platform) return;
    abort();
    const active = { kind, controller: new AbortController() };
    operation = active;
    render();
    const deadline = performance.now() + REQUEST_TIMEOUT_MS;
    const signal = AbortSignal.any([active.controller.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
    let onAbort: (() => void) | undefined;
    try {
      // Stop waiting even if a transport does not reject on abort.
      const aborted = new Promise<never>((_, stop) => {
        onAbort = () => stop(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
      });
      const data = await Promise.race([api.request(`/api/workspaces/${route}`, body, signal), aborted]);
      if (operation !== active || !modal.open || active.controller.signal.aborted) return;
      signal.throwIfAborted();
      // A response can resume before an already-due timeout task runs.
      if (performance.now() >= deadline) throw new DOMException("Workspace request timed out", "TimeoutError");
      operation = undefined;
      render();
      accept(data);
    } catch (error) {
      if ((operation !== active && operation !== undefined) || !modal.open || active.controller.signal.aborted) return;
      operation = undefined;
      render();
      reject(error);
    } finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
  }

  function resetListing(target = ""): void {
    parent = "";
    current.textContent = target;
    current.hidden = !target;
    entries.replaceChildren();
    entries.hidden = true;
  }

  function browse(path: string, focusPath = true): void {
    if (!path || (operation && operation.kind !== "browse") || !modal.open) return;
    input.value = path;
    // Move keyboard focus before removing the selected directory button.
    if (focusPath) {
      current.textContent = path;
      current.hidden = false;
      current.focus({ preventScroll: true });
    }
    resetListing(path);
    message();
    status.textContent = tr("正在读取目录…", "Reading directory…");
    void request("browse", "browse", { path }, data => {
      const canonical = str(data.path);
      if (!canonical || !Array.isArray(data.entries)) throw new Error("Invalid browse response");
      parent = str(data.parent);
      current.textContent = canonical;
      input.value = canonical;
      roots.value = scope().roots.includes(canonical) ? canonical : "";
      for (const item of data.entries) {
        const { name, path: destination, kind } = object(item);
        if (typeof name !== "string" || !name || typeof destination !== "string" || !destination) continue;
        if (kind !== "directory" && kind !== "file") continue;
        const row = el("li");
        const control = kind === "directory"
          ? button("", () => browse(destination), "button--quiet workspace-entry")
          : el("div", "workspace-entry");
        control.append(el("bdi", "break", name), el("span", "small muted", kind === "directory" ? tr("目录 ›", "Folder ›") : tr("文件", "File")));
        row.append(control);
        entries.append(row);
      }
      entries.hidden = !entries.childElementCount;
      status.textContent = data.truncated === true ? tr("仅显示部分条目。", "Showing some entries.") : entries.hidden ? tr("空目录。", "Empty directory.") : "";
      render();
    }, error => {
      status.textContent = "";
      roots.value = "";
      message(isTimeout(error) ? tr("读取超时，请重试。", "Read timed out. Try again.")
        : tr("无法读取目录，请核对路径。", "Couldn't read the directory. Check the path."), true);
    });
  }

  function select(data: Wire): void {
    const path = str(data.path);
    const allowed = workspacePaths(data.workspaces);
    if (!path || !allowed.includes(path)) throw new Error("Invalid workspace selection receipt");
    const fromSidebar = restore === undefined;
    restore = undefined;
    modal.close();
    onSelect(path, allowed, fromSidebar);
  }

  function openDirectory(path: string, purpose: Purpose = "workspace"): void {
    if (!path || (operation && operation.kind !== "browse")) return;
    if (operation?.kind === "browse") status.textContent = "";
    message(tr("打开目录…", "Opening directory…"));
    const failed = (error: unknown) => message(
      isTimeout(error) ? tr("打开超时，请重试。", "Opening timed out. Try again.")
        : tr("无法打开目录，请核对路径。", "Couldn't open directory. Check the path."), true);
    void request("prepare", "prepare", { path, purpose }, data => {
      const canonical = str(data.path);
      if (!canonical) throw new Error("Invalid directory receipt");
      if (data.status === "authorized") {
        if (purpose === "browse") browse(canonical);
        else select(data);
        return;
      }
      const token = str(data.confirmation);
      if (data.status !== "confirmation_required" || !token) throw new Error("Invalid directory ticket");
      // The explicit Open/Use action fixes the purpose. The server ticket
      // still pins the directory identity across lookup and use.
      void request("apply", "confirm", { confirmation: token, allow: true }, receipt => {
        if (receipt.path !== canonical) throw new Error("Invalid directory receipt");
        if (purpose === "browse") {
          if (receipt.purpose !== "browse") throw new Error("Invalid browse receipt");
          browse(canonical);
        } else {
          if (receipt.purpose === "browse") throw new Error("Invalid session directory receipt");
          select(receipt);
        }
      }, failed);
    }, failed);
  }

  function dismiss(): void {
    if (operation?.kind === "apply") return;
    abort();
    modal.close();
  }

  function setRoots(): void {
    const { roots: paths } = scope();
    const selected = roots.value;
    roots.replaceChildren(option(tr("选择目录", "Choose a directory"), ""), ...paths.map(path => option(path, path)));
    roots.value = paths.includes(selected) ? selected : "";
    rootField.hidden = !paths.length;
  }

  function open(onDismiss?: () => void): boolean {
    if (!platform || document.querySelector("dialog:modal")) return false;
    restore = onDismiss;
    abort();
    message();
    const { roots: paths, selected } = scope();
    const start = paths.includes(selected) ? selected : paths[0] ?? "";
    setRoots();
    roots.value = start;
    input.value = start;
    status.textContent = start ? "" : tr("暂无可用目录，可输入绝对路径。", "No available directories. Enter an absolute path.");
    resetListing();
    render();
    modal.showModal();
    if (start) browse(start, false);
    return true;
  }

  launch.addEventListener("click", () => open());
  form.addEventListener("submit", event => {
    event.preventDefault();
    openDirectory(input.value, "browse");
  });
  use.addEventListener("click", () => openDirectory(input.value));
  input.addEventListener("input", () => {
    if (operation?.kind === "browse" || operation?.kind === "prepare") {
      if (operation.kind === "browse") status.textContent = "";
      abort();
    }
    message();
    render();
  });
  roots.addEventListener("change", () => browse(roots.value));
  up.addEventListener("click", () => openDirectory(parent, "browse"));
  close.addEventListener("click", dismiss);
  modal.addEventListener("cancel", event => {
    event.preventDefault();
    dismiss();
  });
  modal.addEventListener("close", () => {
    if (modal.open) return;
    abort();
    message();
    resetListing();
    const onDismiss = restore ?? restoreFocus;
    restore = undefined;
    if (!document.querySelector("dialog:modal")) onDismiss?.();
  });

  return {
    open,
    update(value: unknown, tokenChanged: boolean): void {
      const candidate = object(value).platform;
      const next = candidate === "win32" || candidate === "posix" ? candidate : undefined;
      const invalidated = platform !== next || tokenChanged;
      platform = next;
      launch.hidden = !platform;
      input.placeholder = platform === "win32" ? "C:\\Projects\\OmO" : "/home/me/projects/OmO";
      if (!modal.open) return;
      if (!platform) {
        abort();
        modal.close();
      } else {
        setRoots();
        if (!invalidated) return;
        abort();
        resetListing();
        status.textContent = "";
        message(tr("连接已变更，请重新选择目录。", "Connection changed. Choose the directory again."), true);
        input.focus();
      }
    },
  };
}
