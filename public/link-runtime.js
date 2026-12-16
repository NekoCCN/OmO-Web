import { transform } from "./link-transform.js";
import { installHistory } from "./link-history.js";

function privateStorage(entries) {
  let size = 0;
  for (const [key, value] of entries) size += key.length + value.length;
  function setItem(key, value) {
    key = String(key);
    value = String(value);
    const next = size + value.length + (entries.has(key) ? -entries.get(key).length : key.length);
    if (next > 5 * 1024 * 1024) throw new DOMException("Storage quota exceeded", "QuotaExceededError");
    entries.set(key, value);
    size = next;
  }
  function removeItem(key) {
    key = String(key);
    if (entries.has(key)) size -= key.length + entries.get(key).length;
    entries.delete(key);
  }
  const api = {
    get length() { return entries.size; },
    key: index => Array.from(entries.keys())[index >>> 0] ?? null,
    getItem: key => entries.get(String(key)) ?? null,
    setItem, removeItem,
    clear() { entries.clear(); size = 0; },
  };
  return new Proxy(Object.create(api), {
    get: (target, key) => key in target ? target[key] : entries.get(key),
    has: (target, key) => key in target || entries.has(key),
    set(_, key, value) { setItem(key, value); return true; },
    deleteProperty(_, key) { removeItem(key); return true; },
    ownKeys: () => [...entries.keys()],
    getOwnPropertyDescriptor(_, key) {
      if (entries.has(key)) return { configurable: true, enumerable: true, writable: true, value: entries.get(key) };
    },
  });
}

// The bridge returns bytes, never executable URLs. Native ESM still owns
// evaluation, live bindings, cycles, top-level await and module identity.
window.createLinkRuntime = function ({ resolve, request, text, rewriteCss }) {
  const modules = new Map();
  const aliases = new Map();
  const script = source => URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  function address(name, parent) {
    const mapped = aliases.get(name);
    if (!mapped && !/^(?:\.{0,2}\/|https?:)/i.test(name)) throw new TypeError(`Unmapped module: ${name}`);
    return resolve(mapped ?? name, parent).href;
  }
  async function source(url) {
    const response = await request({ url, method: "GET", headers: { accept: "*/*" } });
    if (response.status < 200 || response.status >= 300) throw new TypeError(`Script unavailable: ${url}`);
    const href = resolve(response.path, url).href + new URL(url).hash;
    return { href, code: text(response), mime: response.headers["content-type"]?.split(";")[0].trim() };
  }

  // Assign stable specifiers before following edges. Never recursively await a
  // pending module: a back edge must refer to the same native module record.
  async function graph(entry, inline, module, doc) {
    const imports = Object.create(null);
    const queue = new Set();
    function dependency(name, parent) {
      const url = address(name, parent);
      if (!modules.has(url)) queue.add(url);
      return url;
    }
    let result;
    if (inline !== undefined || !module) {
      const { code, href } = inline === undefined ? await source(entry) : { code: inline, href: entry };
      result = script(transform(code, href, module, dependency));
    } else queue.add(entry);
    for (const url of queue) {
      if (modules.has(url)) continue;
      const { href, code, mime } = await source(url);
      let body;
      if (mime === "text/css") {
        const css = await rewriteCss(code, href);
        body = `const style=document.createElement('style');style.textContent=${JSON.stringify(css)};document.head.append(style);export default style;`;
      } else {
        body = transform(code, href, true, dependency);
      }
      imports[url] = script(body);
    }
    if (Object.keys(imports).length) {
      const map = doc.createElement("script");
      map.type = "importmap";
      map.textContent = JSON.stringify({ imports }).replaceAll("<", "\\u003c");
      doc.head.prepend(map);
      // Failed dynamic graphs must not leave unresolved entries in the cache.
      for (const [url, blob] of Object.entries(imports)) modules.set(url, blob);
    }
    return result ?? modules.get(entry);
  }

  let linking = Promise.resolve();
  async function load(parent, name, options) {
    const url = address(String(name), parent);
    const next = linking.then(() => graph(url, undefined, true, document));
    // Serialize linking only; evaluation can itself await another import().
    linking = next.then(() => undefined, () => undefined);
    return import(await next, options);
  }
  async function scripts(doc, base) {
    const nodes = Array.from(doc.querySelectorAll("script"));
    for (const node of nodes) {
      if (node.type !== "importmap") continue;
      const map = JSON.parse(node.textContent);
      for (const [name, target] of Object.entries(map.imports ?? {})) aliases.set(name, resolve(target, base).href);
      node.remove();
    }
    for (const node of nodes) {
      const type = node.type.trim().toLowerCase();
      if (node.noModule || (type && type !== "module" && !/^(?:text|application)\/(?:java|ecma)script$/.test(type))) continue;
      const src = node.getAttribute("src");
      const module = type === "module";
      const entry = src === null ? base.href : resolve(src, base).href;
      if (!module && src === null) {
        node.textContent = transform(node.textContent, entry, false);
        continue;
      }
      const blob = await graph(entry, src === null ? node.textContent : undefined, module, doc);
      node.textContent = "";
      node.removeAttribute("integrity");
      node.src = blob;
    }
  }
  function install(options) {
    for (const name of ["localStorage", "sessionStorage"]) {
      Object.defineProperty(window, name, { configurable: true, enumerable: true, value: privateStorage(options.stores[name]) });
    }
    const { view, location } = installHistory({ ...options, resolve });
    // Vite installs imported CSS through updateStyle(), including later HMR
    // replacements. External images/fonts must still go through the HTTP bridge.
    new MutationObserver(records => {
      const styles = new Set();
      for (const record of records) {
        if (record.target.localName === "style") styles.add(record.target);
        for (const node of record.addedNodes) if (node.localName === "style") styles.add(node);
      }
      for (const style of styles) {
        const before = style.textContent;
        if (!style.hasAttribute("data-vite-dev-id") || !/url\(|@import/i.test(before)) continue;
        rewriteCss(before, options.initial).then(after => {
          if (before !== after && style.textContent === before) style.textContent = after;
        });
      }
    }).observe(document, { subtree: true, childList: true });
    Object.defineProperty(window, "__omoLink", { value: {
      view, load, get location() { return location; }, set location(value) { location.assign(value); },
    } });
    return location;
  }
  return { scripts, install };
};
