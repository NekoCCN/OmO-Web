import { Api, RequestError, sessionPath } from "./api.ts";
import { button, el, str } from "./dom.ts";
import { tr, uiLocale } from "./locale.ts";
import { mountViewer } from "./link-viewer.ts";

const id = location.pathname.split("/")[2];
const prefix = `/link/${id}`;
const viewport = el("main", "link-viewport");
const home = el("a", "button", tr("返回 OmO Web", "Back to OmO Web"));
home.href = "/";
const bar = el("nav", "link-home");
const toggle = button("‹", () => {
  home.hidden = !home.hidden;
  toggle.textContent = home.hidden ? "›" : "‹";
  toggle.setAttribute("aria-expanded", String(!home.hidden));
});
toggle.setAttribute("aria-label", tr("显示或收起返回按钮", "Toggle return link"));
toggle.setAttribute("aria-expanded", "true");
bar.append(toggle, home);
document.documentElement.lang = uiLocale;
document.body.append(viewport, bar);

const api = new Api(() => location.reload());
const controller = new AbortController();
const { signal } = controller;
let timer: number | undefined;
let started = false;
let busy = false;
function dismiss() {
  controller.abort();
  clearTimeout(timer);
}
function expired() {
  dismiss();
  const message = el("p", "", tr("链接已失效，请重新分享。", "Link expired. Request a new link."));
  message.dataset.expired = "";
  viewport.replaceChildren(message);
}
async function refresh() {
  if (busy || signal.aborted) return;
  busy = true;
  clearTimeout(timer);
  try {
    const data = await api.request(`/api/links/${id}`, undefined, AbortSignal.any([signal, AbortSignal.timeout(10000)]));
    if (started || signal.aborted) return;
    api.token = str(data.token);
    document.title = str(data.title) + " · OmO Web";
    const path = location.pathname.slice(prefix.length) + location.search + location.hash;
    const entry = path === "/" && !history.state?.link ? str(data.entryPath) + str(data.entryHash) : path;
    mountViewer(viewport, { api, path: `${sessionPath(str(data.session))}/links/${id}`, origin: str(data.origin),
      entry, title: str(data.title), signal, expired, refresh, dismiss, prefix });
    started = true;
  } catch (error) {
    if (signal.aborted) return;
    if (error instanceof RequestError && [403, 404].includes(error.status)) return expired();
    if (error instanceof RequestError && error.status === 401) return location.reload();
    if (!started) viewport.replaceChildren(button(tr("重试", "Retry"), refresh));
  } finally {
    busy = false;
    if (!signal.aborted) timer = window.setTimeout(refresh, 5000);
  }
}
window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
void refresh();
