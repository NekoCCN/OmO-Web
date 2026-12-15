import { RequestError, sessionPath } from "./api.ts";
import type { Api } from "./api.ts";
import { button, el, object, str } from "./dom.ts";
import { tr, uiLocale } from "./locale.ts";
import { mountViewer } from "./link-viewer.ts";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
type Receipt = { path: string; id: string; title: string };

export function linkReceipt(session: string | undefined, output: unknown): Receipt | undefined {
  if (!session || !uuid.test(session) || !Array.isArray(output) || output.length !== 1) return;
  const part = object(output[0]);
  const text = str(part.text);
  if (part.type !== "text" || !text || text.length > 2048) return;
  let receipt;
  try { receipt = object(JSON.parse(text)); }
  catch (error) {
    if (error instanceof SyntaxError) return;
    throw error;
  }
  const { id, title } = receipt;
  if (Object.keys(receipt).length !== 2 || typeof id !== "string" || !uuid.test(id) || typeof title !== "string" ||
    !title.trim() || title.length > 120 || /[\p{Cc}\p{Cf}]/u.test(title)) return;
  return { id, title, path: `${sessionPath(session)}/links/${id}` };
}

export function renderLink(api: Api, receipt: Receipt): HTMLElement {
  const card = el("section", "tool-link");
  const dialog = el("dialog", "link-viewer");
  dialog.setAttribute("aria-label", receipt.title);
  const viewport = el("div", "link-viewport");
  const url = new URL(`/link/${receipt.id}/`, location.origin).href;
  const external = el("a", "button button--primary tool-link-page", tr("打开网页", "Open page"));
  external.target = "_blank";
  external.rel = "noopener noreferrer";
  external.hidden = true;
  const open = button(tr("内嵌预览", "Preview"), () => void update("open"), "button--quiet tool-link-open");
  const copy = button(tr("复制链接", "Copy link"), async () => {
    try {
      await navigator.clipboard.writeText(url);
      copy.textContent = tr("已复制", "Copied");
      window.setTimeout(() => { copy.textContent = tr("复制链接", "Copy link"); }, 1800);
    } catch {
      window.prompt(tr("复制此链接", "Copy this link"), url);
    }
  }, "button--quiet tool-link-copy");
  const back = button(tr("返回聊天", "Back to chat"), dismiss, "link-return");
  const retry = button(tr("重试", "Retry"), () => void update("read"), "button--primary");
  const statuses: HTMLElement[] = [];
  const controls: HTMLButtonElement[] = [open, copy, retry];
  let busy = false;
  let ended = false;
  let deadline = 0;
  let expiryTimer: number | undefined;
  let refreshTimer: number | undefined;
  let viewer: AbortController | undefined;
  let extended = false;

  function toolbar(node: HTMLElement, primary: HTMLButtonElement) {
    const info = el("div", "link-info");
    const status = el("span", "small muted numerical");
    status.setAttribute("role", "status");
    statuses.push(status);
    info.append(el("bdi", "", receipt.title), status);
    const actions = el("div", "link-actions");
    const extend = button(tr("续期", "Extend"), () => void update("extend"), "button--quiet tool-link-extend");
    const close = button(tr("关闭链接", "Close link"), () => void update("close"), "button--quiet button--danger tool-link-close");
    controls.push(extend, close);
    if (node === card) actions.append(external, copy);
    actions.append(primary, extend, close);
    if (node === card) actions.append(retry);
    node.append(info, actions);
  }
  toolbar(card, open);
  const header = el("div", "link-header");
  toolbar(header, back);
  dialog.append(header, viewport);
  dialog.addEventListener("close", dismiss);

  function status(text: string) {
    for (const label of statuses) if (label.textContent !== text) label.textContent = text;
  }
  function dismiss() {
    window.clearTimeout(refreshTimer);
    viewer?.abort();
    viewer = undefined;
    viewport.replaceChildren();
    if (dialog.open) dialog.close();
    dialog.remove();
  }
  function end(closed = false) {
    ended = true;
    external.hidden = true;
    external.removeAttribute("href");
    window.clearTimeout(expiryTimer);
    dismiss();
    for (const control of controls) control.hidden = true;
    status(closed ? tr("链接已关闭", "Closed") : tr("链接已失效，请重新分享", "Expired · Share a new link"));
  }
  function schedule() {
    window.clearTimeout(refreshTimer);
    if (dialog.open) refreshTimer = window.setTimeout(() => void update("read"), 5000);
  }
  async function update(action: "read" | "extend" | "close" | "open") {
    if (busy || ended || !card.isConnected) return;
    busy = true;
    for (const control of controls) control.disabled = true;
    const post = action === "extend" || action === "close";
    try {
      const data = await api.request(receipt.path + (post ? `/${action}` : ""), post ? {} : undefined, AbortSignal.timeout(10000));
      if (ended || !card.isConnected) return;
      if (data.id !== receipt.id) throw new Error("Invalid link");
      if (action === "close") {
        if (data.closed !== true) throw new Error("Unconfirmed close");
        return end(true);
      }
      if (typeof data.idleExpiresAt !== "number" || typeof data.expiresAt !== "number" || data.title !== receipt.title ||
        typeof data.origin !== "string" || typeof data.entryPath !== "string" || typeof data.entryHash !== "string") throw new Error("Invalid metadata");
      deadline = Math.min(data.idleExpiresAt, data.expiresAt);
      window.clearTimeout(expiryTimer);
      if (deadline <= Date.now()) return end();
      external.href = url;
      external.hidden = false;
      expiryTimer = window.setTimeout(() => end(), deadline - Date.now());
      if (action === "extend") extended = true;
      const time = new Date(deadline).toLocaleTimeString(uiLocale, { hour: "2-digit", minute: "2-digit" });
      status((extended ? tr("已续期 · ", "Extended · ") : "") + tr(`${time} 到期`, `Expires ${time}`));
      retry.hidden = true;
      if (action === "open") {
        document.body.append(dialog);
        dialog.showModal();
        viewer = new AbortController();
        mountViewer(viewport, { api, path: receipt.path, title: receipt.title, origin: data.origin,
          entry: data.entryPath + data.entryHash, signal: viewer.signal, expired: end,
          refresh: () => void update("read"), dismiss });
      }
    } catch (error) {
      if (ended) return;
      if (error instanceof RequestError && error.status === 404) return end();
      if (action !== "extend" && action !== "close" || error instanceof RequestError && error.status === 401) dismiss();
      status(tr("请求失败，请重试", "Request failed. Try again."));
      retry.hidden = false;
    } finally {
      busy = false;
      if (!ended) {
        for (const control of controls) control.disabled = !deadline && control !== retry;
        schedule();
      }
    }
  }

  retry.hidden = true;
  status(tr("正在检查链接…", "Checking link…"));
  for (const control of controls) control.disabled = true;
  const observer = new MutationObserver(() => {
    if (card.isConnected) return;
    observer.disconnect();
    window.clearTimeout(expiryTimer);
    dismiss();
  });
  queueMicrotask(() => {
    if (!card.isConnected) return;
    observer.observe(document.body, { subtree: true, childList: true });
    void update("read");
  });
  return card;
}
