import { RequestError } from "./api.ts";
import type { Api } from "./api.ts";
import { button, el, object, str } from "./dom.ts";
import { tr } from "./locale.ts";
import { bridgeStreams } from "./link-streams.ts";

type Lease = {
  prefix?: string;
  api: Api; path: string; origin: string; entry: string; title: string; signal: AbortSignal;
  expired(): void; refresh(): void; dismiss(): void;
};

// Never accept an API URL, a lease identifier, or a lifecycle operation from a frame.
// The server independently checks headers, decoded body, redirects and origin.
function transport(value: unknown, origin: string) {
  const { method, path, headers, bodyBase64 } = object(value);
  if (typeof path !== "string" || !/^\/(?!\/)/u.test(path) || /[\\#\p{Cc}]/u.test(path) ||
    path.length > 4096 || new URL(path, origin).origin !== origin ||
    typeof method !== "string" || !/^(GET|POST|HEAD|PUT|DELETE|OPTIONS|PATCH)$/u.test(method) ||
    typeof bodyBase64 !== "string" || bodyBase64.length > 1398104) return;
  const fields = Object.entries(object(headers));
  if (fields.length > 32 || fields.some(([key, v]) => key.length > 64 || typeof v !== "string" || v.length > 8192 ||
    /^(?:authorization$|cookie$|x-omo-|proxy-|sec-|host$|origin$|referer$)/iu.test(key))) return;
  return { method, path, headers: Object.fromEntries(fields), bodyBase64 };
}

export function mountViewer(viewport: HTMLElement, lease: Lease): void {
  const frame = el("iframe");
  frame.src = "/link-viewer";
  frame.referrerPolicy = "no-referrer";
  frame.title = lease.title;
  const channel = new MessageChannel();
  const port = channel.port1;
  let stopStreams: (() => void) | undefined;
  const controller = new AbortController();
  const signal = controller.signal;
  const loading = el("p", "small muted", tr("正在打开网页…", "Opening page…"));
  const timeout = window.setTimeout(fail, 45000);
  lease.signal.addEventListener("abort", () => controller.abort(), { once: true });
  signal.addEventListener("abort", () => {
    window.clearTimeout(timeout);
    stopStreams?.();
    port.close();
    frame.remove();
  });
  function fail() {
    if (signal.aborted) return;
    controller.abort();
    const retry = button(tr("重新打开", "Reopen"), () => mountViewer(viewport, lease));
    viewport.replaceChildren(el("p", "small muted", tr("无法加载此网页。", "Could not load this page.")), retry);
  }
  window.addEventListener("pagehide", lease.dismiss, { signal });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) lease.refresh();
  }, { signal });
  let connected = false;
  frame.addEventListener("load", () => {
    if (connected || frame.contentDocument?.location.href !== new URL("/link-viewer", location.origin).href) return fail();
    connected = true;
    frame.contentWindow?.postMessage({ type: "view", origin: lease.origin, entry: lease.entry, title: lease.title, standalone: !!lease.prefix },
      location.origin, [channel.port2]);
  }, { signal });
  let first = true;
  let page = "";
  let index = 0;
  let last = 0;
  if (lease.prefix) window.addEventListener("popstate", event => {
    if (!page || event.state?.link !== page || event.state?.path !== location.pathname + location.search + location.hash) {
      return location.reload();
    }
    index = event.state.index;
    port.postMessage({ type: "restore", index });
  }, { signal });
  const pending = new Map<number, AbortController>();
  port.onmessage = async event => {
    if (signal.aborted) return;
    const message = object(event.data);
    if (message.type === "streams" && event.ports.length === 1) {
      if (lease.prefix) page = Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
      index = last = 0;
      stopStreams?.();
      stopStreams = bridgeStreams(event.ports[0], lease.api, lease.path);
      return;
    }
    if (lease.prefix && message.type === "route") {
      const path = str(message.path);
      if (!/^\/(?!\/)/u.test(path) || /[\\\p{Cc}]/u.test(path) || path.length > 4096 ||
          new URL(lease.prefix + path, location.origin).pathname.indexOf(lease.prefix + "/") !== 0 ||
          message.index !== (message.replace ? index : index + 1) && !(message.index === 0 && index === 0)) return;
      index = message.index;
      if (!message.replace) last = index;
      const target = lease.prefix + path;
      history[message.replace ? "replaceState" : "pushState"]({ link: page, index, path: target }, "", target);
      return;
    }
    if (lease.prefix && message.type === "traverse") {
      const delta = message.delta;
      if (typeof delta === "number" && Number.isSafeInteger(delta) && delta && index + delta >= 0 && index + delta <= last) history.go(delta);
      return;
    }
    if (message.type === "error") return fail();
    if (message.type === "ready") {
      window.clearTimeout(timeout);
      loading.remove();
      frame.hidden = false;
      return;
    }
    const id = message.id;
    if (typeof id !== "number" || !Number.isSafeInteger(id)) return;
    if (message.type === "cancel") {
      pending.get(id)?.abort();
      pending.delete(id);
      return;
    }
    if (message.type !== "request" || pending.has(id)) return;
    const body = transport(message.input, lease.origin);
    if (!body || pending.size >= 8) return port.postMessage({ id, error: true });
    const request = new AbortController();
    pending.set(id, request);
    const combined = AbortSignal.any([signal, request.signal]);
    try {
      const data = await lease.api.request(`${lease.path}/request`, body, combined);
      if (combined.aborted) return;
      if (first) {
        first = false;
        lease.refresh();
      }
      port.postMessage({ id, response: { status: data.status, path: str(data.path), headers: object(data.headers),
        bodyBase64: str(data.bodyBase64) } });
    } catch (error) {
      if (combined.aborted) return;
      if (error instanceof RequestError && error.status === 404) return lease.expired();
      if (error instanceof RequestError && error.status === 401) return lease.dismiss();
      port.postMessage({ id, error: true });
    } finally {
      pending.delete(id);
    }
  };
  frame.hidden = true;
  viewport.replaceChildren(loading, frame);
}
