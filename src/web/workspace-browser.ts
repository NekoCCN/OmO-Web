import type { Api } from "./api.ts";
import { RequestError } from "./api.ts";
import { byId, button, el, notice, object, option, str } from "./dom.ts";
import type { Wire } from "./dom.ts";
import { tr } from "./locale.ts";
import { uploadError, uploadFile } from "./workspace-upload.ts";

type Platform = "posix" | "win32";
type Purpose = "workspace" | "browse";
type RevealDirection = "child" | "parent";
type Operation = { readonly kind: "browse" | "prepare" | "apply" | "folder" | "remove" | "upload"; readonly controller: AbortController };

const REQUEST_TIMEOUT_MS = 10_000;
const isTimeout = (error: unknown): boolean => error instanceof DOMException && error.name === "TimeoutError";

function isDescendantPath(ancestor: string, target: string, kind: Platform | undefined): boolean {
  if (!ancestor || !target || ancestor === target) return false;
  if (kind === "win32") {
    const base = ancestor.toLowerCase();
    const candidate = target.toLowerCase();
    if (base === candidate) return false;
    const prefix = base.endsWith("\\") || base.endsWith("/") ? base : `${base}\\`;
    return candidate.startsWith(prefix);
  }
  const prefix = ancestor.endsWith("/") ? ancestor : `${ancestor}/`;
  return target.startsWith(prefix);
}

function revealDirection(previous: string, next: string, kind: Platform | undefined): RevealDirection | undefined {
  if (isDescendantPath(previous, next, kind)) return "child";
  if (isDescendantPath(next, previous, kind)) return "parent";
  return undefined;
}

export function workspaceRemovalError(error: unknown): string {
  if (isTimeout(error)) return tr("移除超时，请重试。", "Removal timed out. Try again.");
  if (error instanceof RequestError) {
    if (error.code === "workspace_in_use") return tr("请先从侧栏移除该文件夹的会话。", "Remove this folder’s sessions from the sidebar first.");
    if (error.code === "workspace_refused") return tr("此文件夹已不可用。", "This folder is no longer available.");
  }
  return tr("无法移除文件夹，请重试。", "Couldn't remove the folder. Try again.");
}

export function workspacePaths(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((path): path is string => typeof path === "string" && Boolean(path)))] : [];
}

export function workspaceBrowser(
  api: Api,
  scope: () => { readonly roots: readonly string[]; readonly selected: string },
  onSelect: (path: string, roots: readonly string[], fromSidebar: boolean) => void,
  restoreFocus: () => void,
  onRemove: (path: string) => void,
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
  const folderForm = byId("workspace-browser-folder-form", HTMLFormElement);
  const folderName = byId("workspace-browser-folder-name", HTMLInputElement);
  const folderCreate = byId("workspace-browser-folder-create", HTMLButtonElement);
  const folderCancel = byId("workspace-browser-folder-cancel", HTMLButtonElement);
  const newFolder = byId("workspace-browser-new-folder", HTMLButtonElement);
  const folderActions = newFolder.parentElement!;
  const upload = byId("workspace-browser-upload", HTMLButtonElement);
  const uploadInput = byId("workspace-browser-files", HTMLInputElement);
  const removeFolder = byId("workspace-browser-remove", HTMLButtonElement);
  let platform: Platform | undefined;
  let operation: Operation | undefined;
  let parent = "";
  let restore: (() => void) | undefined;
  let listed = "";
  let uploadTarget = "";
  let steadyStatus = "";

  function message(text = "", error = false): void {
    feedback.classList.toggle("error", error);
    notice(feedback, text);
  }

  function folderError(error: unknown): string {
    if (isTimeout(error)) return tr("操作超时，请重试。", "That timed out. Try again.");
    if (error instanceof RequestError) {
      if (error.code === "folder_exists") return tr("同名文件夹已存在。", "A folder with that name already exists.");
      if (error.code === "invalid_folder_name") return tr("请输入单个文件夹名称，不能包含斜杠。", "Enter one folder name without slashes.");
      if (error.code === "folder_no_space") return tr("空间不足，无法创建文件夹。", "Not enough space to create the folder.");
      if (error.code === "folder_denied") return tr("无法在此目录创建文件夹。", "Can't create a folder here.");
      if (error.code === "workspace_refused") return tr("此目录已不可用。", "That folder is no longer available.");
    }
    return tr("操作失败，请重试。", "That didn't work. Try again.");
  }

  const naming = () => !folderForm.hidden;

  function syncRootsValue(): void {
    roots.value = listed && scope().roots.includes(listed) ? listed : "";
  }

  function clearReveal(): void {
    delete current.dataset.reveal;
    delete entries.dataset.reveal;
  }

  function applyReveal(direction: RevealDirection | undefined): void {
    clearReveal();
    if (!direction) return;
    // Flush style on the reused path banner so consecutive same-direction hops re-trigger.
    void current.offsetWidth;
    current.dataset.reveal = direction;
    entries.dataset.reveal = direction;
  }

  function render(): void {
    const applying = operation?.kind === "apply";
    const uploading = operation?.kind === "upload";
    const mutating = applying || uploading || operation?.kind === "folder" || operation?.kind === "remove";
    const preparing = operation?.kind === "prepare";
    const browsing = operation?.kind === "browse";
    const busy = mutating || preparing;
    const pending = busy || browsing;
    const focused = document.activeElement;
    // Move keyboard focus before disabling the active control so it stays inside the dialog.
    if (
      (pending && entries.contains(focused)) ||
      (busy && (focused === up || focused === openDir || focused === use || (mutating && focused === roots)))
    ) {
      if (!current.hidden) current.focus({ preventScroll: true });
      else input.focus({ preventScroll: true });
    }
    use.disabled = !input.value || busy;
    openDir.disabled = !input.value || busy;
    roots.disabled = mutating;
    up.disabled = !parent || busy;
    input.readOnly = applying;
    folderCreate.disabled = pending;
    folderName.disabled = pending;
    // Creating needs a listing of the exact directory; removing needs an
    // authorized root, and the server re-checks that nothing is open there.
    newFolder.hidden = !listed || busy || naming();
    newFolder.disabled = pending;
    upload.hidden = !uploadTarget || naming();
    folderActions.hidden = newFolder.hidden && upload.hidden;
    upload.disabled = (pending && !uploading) || input.value !== listed;
    upload.setAttribute("aria-disabled", String(pending || input.value !== listed));
    removeFolder.hidden = !listed || busy || naming() || !scope().roots.includes(listed);
    removeFolder.disabled = pending;
    for (const control of entries.querySelectorAll<HTMLButtonElement>("button.workspace-entry")) {
      control.disabled = pending;
    }
    const retaining = Boolean(listed) && pending;
    entries.toggleAttribute("data-pending", retaining);
    current.toggleAttribute("data-pending", retaining);
    entries.setAttribute("aria-busy", String(pending));
    close.setAttribute("aria-disabled", String(applying || uploading));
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
    if (!modal.open || operation?.kind === "apply" || operation?.kind === "upload" || !platform) return;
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

  function resetListing(): void {
    parent = "";
    listed = "";
    uploadTarget = "";
    steadyStatus = "";
    clearReveal();
    current.textContent = "";
    current.hidden = true;
    status.textContent = "";
    entries.replaceChildren();
    entries.hidden = true;
    if (naming()) stopNaming();
  }
  function paint(data: Wire, created?: string): void {
    const canonical = str(data.path);
    if (!canonical || !Array.isArray(data.entries)) throw new Error("Invalid browse response");
    const previousListed = listed;
    const direction = created === undefined ? revealDirection(previousListed, canonical, platform) : undefined;
    if (created === undefined && canonical !== previousListed && naming()) {
      folderForm.hidden = true;
      folderName.value = "";
    }
    parent = str(data.parent);
    listed = canonical;
    uploadTarget = str(data.uploadTarget);
    current.textContent = canonical;
    current.hidden = false;
    input.value = canonical;
    syncRootsValue();
    entries.replaceChildren();
    for (const item of data.entries) {
      const { name, path: destination, kind } = object(item);
      if (typeof name !== "string" || !name || typeof destination !== "string" || !destination) continue;
      if (kind !== "directory" && kind !== "file") continue;
      const row = el("li");
      const control = kind === "directory"
        ? button("", () => { if (!operation) browse(destination); }, "button--quiet workspace-entry")
        : el("div", "workspace-entry");
      if (created !== undefined && destination === created) row.dataset.created = "";
      control.append(el("bdi", "break", name), el("span", "small muted", kind === "directory" ? tr("目录 ›", "Folder ›") : tr("文件", "File")));
      row.append(control);
      entries.append(row);
    }
    entries.hidden = !entries.childElementCount;
    if (canonical !== previousListed) entries.scrollTop = 0;
    steadyStatus = data.truncated === true ? tr("仅显示部分条目。", "Showing some entries.")
      : entries.hidden ? tr("空目录。", "Empty directory.") : "";
    status.textContent = steadyStatus;
    applyReveal(direction);
    render();
  }

  function startNaming(): void {
    if (!listed || operation) return;
    message();
    folderForm.hidden = false;
    folderName.value = "";
    render();
    folderName.focus({ preventScroll: true });
  }

  function stopNaming(): void {
    folderForm.hidden = true;
    folderName.value = "";
    if (modal.open && listed) newFolder.focus({ preventScroll: true });
    render();
  }
  function browse(path: string, focusPath = true): void {
    if (!path || (operation && operation.kind !== "browse" && operation.kind !== "prepare") || !modal.open) return;
    clearReveal();
    message();
    status.textContent = tr("正在读取目录…", "Reading directory…");
    void request("browse", "browse", { path }, data => {
      paint(data);
      if (focusPath && modal.open && !current.hidden) current.focus({ preventScroll: true });
    }, error => {
      status.textContent = steadyStatus;
      syncRootsValue();
      message(isTimeout(error) ? tr("读取超时，请重试。", "Read timed out. Try again.")
        : tr("无法读取目录，请核对路径。", "Couldn't read the directory. Check the path."), true);
    });
  }

  function createFolder(): void {
    if (!listed || operation) return;
    folderCreate.disabled = true;
    message(tr("正在创建…", "Creating…"));
    void request("folder", "folder", { path: listed, name: folderName.value.trim() }, data => {
      folderForm.hidden = true;
      folderName.value = "";
      paint(data, str(data.created));
      message(tr("文件夹已创建。", "Folder created."));
      // The disabled submit button and then the hidden form both drop focus to
      // the body, so restore it after those updates have settled.
      window.setTimeout(() => {
        if (modal.open && !newFolder.hidden) newFolder.focus({ preventScroll: true });
      }, 0);
    }, error => {
      render();
      message(folderError(error), true);
    });
  }

  function removeCurrent(): void {
    if (!listed || operation || !scope().roots.includes(listed)) return;
    message(tr("正在移除…", "Removing…"));
    void request("remove", "remove", { path: listed }, data => {
      const removed = str(data.path);
      if (!removed) throw new Error("Invalid folder receipt");
      parent = "";
      resetListing();
      onRemove(removed);
      setRoots();
      message(tr("已从工作区移除，目录内容未改动。", "Removed from workspaces. The folder itself is unchanged."));
      // The removed row and its button are gone, so move focus to the path
      // field instead of letting it fall back to the page body.
      window.setTimeout(() => {
        if (modal.open) input.focus({ preventScroll: true });
      }, 0);
      render();
    }, error => {
      render();
      message(workspaceRemovalError(error), true);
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
    if (!path || (operation && operation.kind !== "browse" && operation.kind !== "prepare")) return;
    if (operation?.kind === "browse") status.textContent = steadyStatus;
    message(tr("打开目录…", "Opening directory…"));
    const failed = (error: unknown) => {
      status.textContent = steadyStatus;
      syncRootsValue();
      message(
        isTimeout(error) ? tr("打开超时，请重试。", "Opening timed out. Try again.")
          : tr("无法打开目录，请核对路径。", "Couldn't open directory. Check the path."), true);
    };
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
    if (operation?.kind === "apply" || operation?.kind === "upload") return;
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
    resetListing();
    steadyStatus = start ? "" : tr("暂无可用目录，可输入绝对路径。", "No available directories. Enter an absolute path.");
    status.textContent = steadyStatus;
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
      abort();
      status.textContent = steadyStatus;
      syncRootsValue();
    }
    message();
    render();
  });
  roots.addEventListener("change", () => browse(roots.value));
  up.addEventListener("click", () => openDirectory(parent, "browse"));
  newFolder.addEventListener("click", startNaming);
  upload.addEventListener("click", () => {
    if (!operation && uploadTarget && input.value === listed) uploadInput.click();
  });
  uploadInput.addEventListener("change", () => {
    const files = [...uploadInput.files ?? []];
    uploadInput.value = "";
    if (!files.length || operation || !modal.open || !uploadTarget || input.value !== listed) return;
    const path = listed, target = uploadTarget;
    const active = { kind: "upload" as const, controller: new AbortController() };
    operation = active;
    render();
    message(tr("正在上传…", "Uploading…"));
    void (async () => {
      let saved = 0;
      let failure = "";
      for (const file of files.slice(0, 16)) {
        if (operation !== active) return;
        try {
          await uploadFile(api, path, target, file, AbortSignal.any([active.controller.signal, AbortSignal.timeout(20_000)]));
          saved++;
        } catch (error) { failure = `${file.name} · ${uploadError(error)}`; break; }
      }
      if (operation !== active || !modal.open) return;
      operation = undefined;
      if (!failure && files.length > 16) failure = tr("每次最多上传 16 个文件。", "Upload up to 16 files at a time.");
      const receipt = [saved ? tr(`已上传 ${saved} 个文件`, `Uploaded ${saved} ${saved === 1 ? "file" : "files"}`) : "", failure].filter(Boolean).join(" · ");
      void request("browse", "browse", { path }, data => {
        paint(data);
        message(receipt, Boolean(failure));
        if (!upload.hidden) upload.focus({ preventScroll: true });
      }, () => message([receipt, tr("未能刷新目录。", "Couldn't refresh the folder.")].filter(Boolean).join(" · "), true));
    })();
  });
  folderCancel.addEventListener("click", stopNaming);
  folderForm.addEventListener("submit", event => {
    event.preventDefault();
    createFolder();
  });
  folderName.addEventListener("input", () => message());
  removeFolder.addEventListener("click", removeCurrent);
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
    render();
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
        render();
        message(tr("连接已变更，请重新选择目录。", "Connection changed. Choose the directory again."), true);
        input.focus();
      }
    },
  };
}
