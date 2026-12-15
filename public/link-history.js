// Location is unforgeable on Window. The parser redirects location reads and
// assignments here; History itself can be shadowed, including on window aliases.
export function installHistory({ initial, resolve, navigate, update, follow, traverse }) {
  const entries = [{ url: initial, state: null }];
  let index = 0;
  const current = () => entries[index].url;
  function commit(url, state, replace) {
    const entry = { url, state: structuredClone(state) };
    if (replace) entries[index] = entry;
    else entries.splice(++index, Infinity, entry);
    update(url, replace, index);
  }
  function changed(previous, url) {
    dispatchEvent(new PopStateEvent("popstate", { state: entries[index].state }));
    if (previous.hash !== url.hash) {
      dispatchEvent(new HashChangeEvent("hashchange", { oldURL: previous.href, newURL: url.href }));
      document.getElementById(url.hash.slice(1))?.scrollIntoView();
    }
  }
  function visit(value, replace) {
    // Keep scripted absolute redirects blocked, as in the original sandbox.
    // Router paths and fragment changes stay relative to the virtual page.
    if (typeof value === "string" && /^(?:[a-z][\w+.-]*:|\/\/)/i.test(value.trim())) return;
    const url = resolve(value);
    const previous = current();
    if (previous.pathname !== url.pathname || previous.search !== url.search || (!url.hash && !previous.hash)) return navigate(url);
    if (url.href === previous.href) return;
    commit(url, null, replace);
    setTimeout(() => changed(previous, url));
  }
  function restore(target) {
    if (!entries[target] || target === index) return;
    const previous = current();
    index = target;
    update(current(), true, index, true);
    changed(previous, current());
  }
  follow(restore);
  function go(delta = 0) {
    if (!delta) return navigate(current());
    setTimeout(() => {
      const target = index + Math.trunc(delta);
      if (!entries[target]) return;
      if (traverse) traverse(target - index);
      else restore(target);
    });
  }
  Object.defineProperties(history, {
    length: { get: () => entries.length }, state: { get: () => entries[index].state },
    pushState: { value: (state, title, url) => commit(url == null ? current() : resolve(url), state, false) },
    replaceState: { value: (state, title, url) => commit(url == null ? current() : resolve(url), state, true) },
    go: { value: go }, back: { value: () => go(-1) }, forward: { value: () => go(1) },
  });
  const location = {
    assign: value => visit(value, false), replace: value => visit(value, true),
    reload: () => navigate(current()), toString: () => current().href,
    get origin() { return current().origin; },
  };
  for (const key of ["href", "pathname", "search", "hash", "host", "hostname", "port", "protocol"]) {
    Object.defineProperty(location, key, {
      enumerable: true, get: () => current()[key],
      set(value) {
        if (key === "href") return location.assign(value);
        const url = new URL(current());
        url[key] = value;
        location.assign(url);
      },
    });
  }
  Object.defineProperties(document, {
    URL: { get: () => current().href }, documentURI: { get: () => current().href },
    baseURI: { get: () => resolve("").href },
  });
  for (const kind of [HTMLAnchorElement, HTMLAreaElement]) {
    const descriptor = Object.getOwnPropertyDescriptor(kind.prototype, "href");
    Object.defineProperty(kind.prototype, "href", { ...descriptor, get() {
      const href = this.getAttribute("href");
      if (href === null) return "";
      return new URL(href, document.baseURI).href;
    } });
  }
  // Routers often obtain the window indirectly from document.defaultView.
  const view = new Proxy(window, {
    get(target, key) {
      if (key === "location") return location;
      if (key === "window" || key === "self") return view;
      const value = target[key];
      if (typeof value === "function" && !value.prototype) return value.bind(target);
      return value;
    },
    set(target, key, value) {
      if (key === "location") location.assign(value);
      else target[key] = value;
      return true;
    },
  });
  Object.defineProperty(document, "defaultView", { get: () => view });
  return { view, location };
}
