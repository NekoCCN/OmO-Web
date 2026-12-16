"use strict";

// This document never parses the target page. Only our fixed bootstrap goes into
// srcdoc; all target bytes travel as structured data to a fresh opaque context.
const policy = "default-src 'none'; script-src 'unsafe-inline' data: blob:; style-src 'unsafe-inline' data: blob:; " +
  "img-src data: blob:; media-src data: blob:; font-src data: blob:; connect-src 'none'; frame-src 'none'; " +
  "worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
const prefix = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">` +
  '<meta name="referrer" content="no-referrer">';

function start(event) {
  if (parent === window || event.source !== parent || event.origin !== location.origin ||
    event.data?.type !== "view" || event.ports.length !== 1) return;
  window.removeEventListener("message", start);
  const workbench = event.ports[0];
  const { origin, entry, title, standalone } = event.data;
  const root = document.getElementById("link-viewer");
  let active;
  let sequence = 0;
  const pending = new Map();
  workbench.onmessage = ({ data }) => {
    if (data.type === "restore") return active.postMessage(data);
    const id = pending.get(data.id);
    if (id === undefined) return;
    pending.delete(data.id);
    active.postMessage({ id, response: data.response, error: data.error });
  };
  function open(input, replace = false, storage) {
    active?.close();
    const streams = new MessageChannel();
    workbench.postMessage({ type: "streams" }, [streams.port1]);
    for (const id of pending.keys()) workbench.postMessage({ type: "cancel", id });
    pending.clear();
    const channel = new MessageChannel();
    const port = active = channel.port1;
    const frame = document.createElement("iframe");
    frame.title = title;
    frame.setAttribute("sandbox", "allow-scripts");
    frame.referrerPolicy = "no-referrer";
    frame.srcdoc = `${prefix}<script>${linkRuntime.replace(/<\/script/gi, "<\\/script")}\n;(${bootstrap.toString()})(${installLinkStreams.toString()})</script>`;
    let initialized = false;
    frame.addEventListener("load", () => {
      if (port !== active || initialized) return;
      initialized = true;
      frame.contentWindow.postMessage({ origin, input, prefix, standalone, replace, storage }, "*", [channel.port2, streams.port2]);
    });
    port.onmessage = ({ data }) => {
      if (port !== active) return;
      switch (data?.type) {
        case "cancel": {
          for (const [id, local] of pending) if (local === data.id) {
            pending.delete(id);
            workbench.postMessage({ type: "cancel", id });
          }
          return;
        }
        case "navigate": return open(data.input, false, data.storage);
        case "route": case "traverse":
          if (standalone) workbench.postMessage(data);
          return;
        case "ready": case "error": return workbench.postMessage({ type: data.type });
        case "request": {
          if (!Number.isSafeInteger(data.id)) return;
          if (pending.size >= 8) return port.postMessage({ id: data.id, error: true });
          const id = ++sequence;
          pending.set(id, data.id);
          workbench.postMessage({ type: "request", id, input: data.input });
        }
      }
    };
    root.replaceChildren(frame);
  }
  open({ url: origin + entry, method: "GET" }, true);
}
window.addEventListener("message", start);

// This function is serialized into srcdoc. It deliberately has no shell bindings.
function bootstrap(installStreams) {
  window.addEventListener("message", function initialize(event) {
    if (event.source !== parent || event.ports.length !== 2) return;
    window.removeEventListener("message", initialize);
    const port = event.ports[0];
    const streams = event.ports[1];
    const { origin, input, prefix, standalone, replace } = event.data;
    let restore;
    let base = new URL(input.url);
    let serial = 0;
    const waiting = new Map();
    const send = port.postMessage.bind(port);
    port.onmessage = ({ data }) => {
      if (data.type === "restore") return restore?.(data.index);
      const job = waiting.get(data.id);
      if (!job) return;
      waiting.delete(data.id);
      if (data.error) job.reject(new TypeError("Link request failed"));
      else job.resolve(data.response);
    };
    function resolve(value, relative = base) {
      const url = new URL(value, relative);
      if (url.origin !== origin || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.pathname.startsWith("//")) {
        throw new TypeError("Outside this link");
      }
      return url;
    }
    function request({ url, method, headers = {}, bodyBase64 = "" }, signal) {
      const { pathname, search } = resolve(url);
      signal?.throwIfAborted();
      const id = ++serial;
      function cancel() {
        const job = waiting.get(id);
        if (!job) return;
        waiting.delete(id);
        send({ type: "cancel", id });
        job.reject(signal.reason);
      }
      return new Promise((fulfill, reject) => {
        waiting.set(id, { resolve: fulfill, reject });
        signal?.addEventListener("abort", cancel, { once: true });
        send({ type: "request", id, input: { method, path: pathname + search, headers, bodyBase64 } });
      }).finally(() => signal?.removeEventListener("abort", cancel));
    }
    const decode = text => Uint8Array.from(atob(text), char => char.charCodeAt(0));
    const text = result => new TextDecoder().decode(decode(result.bodyBase64));
    function encode(bytes) {
      if (bytes.length > 1048576) throw new TypeError("Body too large");
      let value = "";
      for (let i = 0; i < bytes.length; i += 8192) value += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return btoa(value);
    }
    async function prepare(value, options) {
      const req = new Request(value instanceof Request ? value : resolve(value), options);
      return { url: resolve(req.url).href, method: req.method, headers: Object.fromEntries(req.headers),
        bodyBase64: req.body ? encode(new Uint8Array(await req.arrayBuffer())) : "" };
    }
    async function fetchLink(value, options) {
      const signal = options?.signal ?? value?.signal;
      signal?.throwIfAborted();
      const req = await prepare(value, options);
      const result = await request(req, signal);
      signal?.throwIfAborted();
      const body = req.method === "HEAD" || [204, 205, 304].includes(result.status) ? null : decode(result.bodyBase64);
      const response = new Response(body, { status: result.status, headers: result.headers });
      Object.defineProperty(response, "url", { value: origin + result.path });
      return response;
    }

    class LinkXHR extends EventTarget {
      readyState = 0;
      responseType = "";
      status = 0;
      response = null;
      responseText = "";
      headers = new Headers();
      emit(name) {
        const event = new Event(name);
        this.dispatchEvent(event);
        this[`on${name}`]?.(event);
      }
      state(value) { this.readyState = value; this.emit("readystatechange"); }
      open(method, url, async = true) {
        if (!async) throw new TypeError("Async requests only");
        this.method = method;
        this.url = resolve(url);
        this.headers = new Headers();
        this.state(1);
      }
      setRequestHeader(key, value) { this.headers.append(key, value); }
      getResponseHeader(key) { return this.result?.headers.get(key) ?? null; }
      getAllResponseHeaders() { return this.result ? Array.from(this.result.headers, ([k,v]) => `${k}: ${v}\r\n`).join("") : ""; }
      abort() { this.controller?.abort(); }
      async send(body) {
        const controller = this.controller = new AbortController();
        try {
          const result = this.result = await fetchLink(this.url, { body, headers: this.headers, method: this.method, signal: controller.signal });
          this.status = result.status;
          this.responseURL = result.url;
          this.state(2);
          this.state(3);
          switch (this.responseType) {
            case "arraybuffer": this.response = await result.arrayBuffer(); break;
            case "blob": this.response = await result.blob(); break;
            case "json": this.response = await result.json(); break;
            default: this.response = this.responseText = await result.text();
          }
        } catch {
          this.state(4);
          this.emit(controller.signal.aborted ? "abort" : "error");
          this.emit("loadend");
          return;
        }
        this.state(4);
        this.emit("load");
        this.emit("loadend");
      }
    }

    function navigate(value, options) {
      prepare(value, options).then(input => send({ type: "navigate", input, storage: stores }), () => {});
    }
    // Only a navigation within this viewer carries these maps into a new frame.
    // Never read the shell's storage or grant the frame a same-origin identity.
    const stores = event.data.storage ?? { localStorage: new Map(), sessionStorage: new Map() };
    function installNavigation(location) {
      // Without allow-forms Chrome drops native submissions *before* dispatching
      // submit. Preserve validation and cancellable submit handlers, never allow
      // the browser itself to transmit a form, even after a script changes it.
      function submit(form, target) {
        const action = target?.getAttribute("formaction") ?? form.getAttribute("action") ?? "";
        const fields = new FormData(form, target);
        const params = new URLSearchParams(fields);
        if ((target?.getAttribute("formmethod") || form.method) === "post") {
          navigate(action, { method: "POST", body: form.enctype === "multipart/form-data" ? fields : params });
        } else {
          const url = new URL(action, base);
          url.search = params;
          navigate(url);
        }
      }
      HTMLFormElement.prototype.submit = function () { submit(this); };
      HTMLFormElement.prototype.requestSubmit = function (submitter = null) {
        if (!this.noValidate && !submitter?.formNoValidate && !this.reportValidity()) return;
        this.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter }));
      };
      window.addEventListener("click", e => {
        const control = e.target.closest?.("button,input");
        if (control?.form && control.type === "submit" && !e.defaultPrevented) {
          e.preventDefault();
          control.form.requestSubmit(control);
          return;
        }
        const anchor = e.target.closest?.("a[href],area[href]");
        if (!anchor || e.defaultPrevented) return;
        e.preventDefault();
        const href = anchor.getAttribute("href");
        if (href.startsWith("#")) location.hash = href;
        else navigate(href);
      });
      window.addEventListener("submit", e => {
        if (e.defaultPrevented) return;
        e.preventDefault();
        submit(e.target, e.submitter);
      });
    }

    const assets = new Map();
    async function asset(path, relative, kind, depth = 0) {
      if (/^(?:data:|blob:|#)/i.test(path)) return path;
      const url = resolve(path, relative);
      if (depth > 4 || assets.size > 128) throw new Error("Asset limit reached");
      const key = url.href;
      if (!assets.has(key)) assets.set(key, request({ url, method: "GET", headers: kind === "css" ? { accept: "text/css" } : {} }));
      const result = await assets.get(key);
      if (result.status < 200 || result.status >= 300) throw new Error("Missing asset");
      const mime = result.headers["content-type"]?.split(";")[0];
      if (kind === "css") {
        const css = await rewriteCss(text(result), origin + result.path, depth);
        return URL.createObjectURL(new Blob([css], { type: "text/css" }));
      }
      const type = mime || "application/octet-stream";
      return URL.createObjectURL(new Blob([decode(result.bodyBase64)], { type })) + url.hash;
    }
    async function rewriteCss(source, relative, depth = 0) {
      const pattern = /(@import\s+)?(?:url\(\s*(['"]?)([^'"()]+?)\2\s*\)|(['"])([^'"]+)\4)/gi;
      let output = "", cursor = 0;
      for (const match of source.matchAll(pattern)) {
        if (!match[1] && match[4]) continue;
        output += source.slice(cursor, match.index);
        const url = await asset(match[3] ?? match[5], relative, match[1] ? "css" : "media", depth + 1).catch(() => "");
        output += `${match[1] ?? ""}url(${JSON.stringify(url)})`;
        cursor = match.index + match[0].length;
      }
      return output + source.slice(cursor);
    }
    async function load() {
      const result = await request({ ...input, headers: { ...input.headers, accept: "text/html,*/*" } });
      const initial = base = resolve(origin + result.path + base.hash);
      const html = result.headers["content-type"]?.split(";")[0].trim().toLowerCase() === "text/html";
      const doc = new DOMParser().parseFromString(html ? text(result) : "<pre></pre>", "text/html");
      if (!html) doc.querySelector("pre").textContent = text(result);
      const href = doc.querySelector("base[href]")?.getAttribute("href");
      if (href) base = resolve(href);
      doc.querySelectorAll('base,meta[http-equiv],iframe,object,embed,link:not([rel~="stylesheet"])').forEach(n => n.remove());
      doc.querySelectorAll("[srcset]").forEach(n => n.removeAttribute("srcset"));
      const runtime = window.createLinkRuntime({ resolve, request, text, rewriteCss });
      await runtime.scripts(doc, base);
      for (const node of doc.querySelectorAll("link[href],img[src],source[src],video[src],audio[src],[poster],style,[style]")) {
        if (node.localName === "style") node.textContent = await rewriteCss(node.textContent, base);
        if (node.hasAttribute("style")) node.setAttribute("style", await rewriteCss(node.getAttribute("style"), base));
        for (const key of ["src", "href", "poster"]) {
          if (!node.hasAttribute(key) || key === "href" && node.localName !== "link") continue;
          if (node.localName === "script") continue;
          const kind = node.localName === "link" ? "css" : "media";
          const source = node.getAttribute(key);
          const url = await asset(source, base, kind).catch(() => null);
          if (url && kind === "css" && url.startsWith("blob:")) node.dataset.linkSource = resolve(source).href;
          if (url) node.setAttribute(key, url);
          else node.removeAttribute(key);
          if (kind === "css") node.removeAttribute("integrity");
        }
      }
      // Rebuild only the sandbox document, never its same-origin embedding shell.
      document.open();
      window.fetch = fetchLink;
      window.XMLHttpRequest = LinkXHR;
      installStreams(streams, resolve);
      // Vite finds and replaces stylesheet links by their original URL. Keep
      // the DOM attribute local, including while a replacement is loading.
      const hrefProperty = Object.getOwnPropertyDescriptor(HTMLLinkElement.prototype, "href");
      Object.defineProperty(HTMLLinkElement.prototype, "href", {
        ...hrefProperty,
        get() { return this.dataset.linkSource || hrefProperty.get.call(this); },
        set(value) {
          if (!this.relList.contains("stylesheet")) return hrefProperty.set.call(this, value);
          const next = resolve(value).href;
          this.dataset.linkSource = next;
          this.removeAttribute("href");
          asset(next, base, "css").then(url => {
            if (this.dataset.linkSource === next) hrefProperty.set.call(this, url);
          }, () => this.dispatchEvent(new Event("error")));
        },
      });
      function update(url, replace, index, restoring) {
        if (!href) base = url;
        if (standalone && !restoring) send({ type: "route", path: url.pathname + url.search + url.hash, replace, index });
      }
      const virtual = runtime.install({ initial, stores, navigate, update, follow: fn => { restore = fn; },
        traverse: standalone ? delta => send({ type: "traverse", delta }) : undefined });
      update(initial, replace, 0);
      installNavigation(virtual);
      window.addEventListener("load", () => send({ type: "ready" }), { once: true });
      document.write(prefix + doc.documentElement.outerHTML);
      document.close();
    }
    load().catch(() => send({ type: "error" }));
  });
}
