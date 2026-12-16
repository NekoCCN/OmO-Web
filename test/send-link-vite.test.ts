import { expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "vite";
import { startApp } from "../src/server.ts";

const chrome = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");
const browserTest = test.skipIf(!chrome || typeof Bun.WebView !== "function");

async function preview(root: string, url: URL, exercise: (browser: Bun.WebView) => Promise<void>) {
  const password = crypto.randomUUID();
  const passwordFile = join(root, "password");
  const cwd = join(root, "workspace");
  await mkdir(cwd);
  await writeFile(passwordFile, password, { mode: 0o600 });
  const app = await startApp({ dataDir: join(root, "data"), workspaces: [cwd], port: 0,
    engineCommand: [process.execPath, join(import.meta.dir, "send-link-fixture.ts")],
    webEnv: { OMO_WEB_PASSWORD_FILE: passwordFile, OMO_WEB_LINK_ORIGINS: url.origin } });
  try {
    const headers = new Headers({ Authorization: `Basic ${btoa(`omo:${password}`)}`, Origin: app.url.origin, "Content-Type": "application/json" });
    const api = async (path: string, body?: object) => {
      const response = await fetch(new URL(path, app.url), { headers, method: body ? "POST" : "GET", body: JSON.stringify(body) });
      if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
      return response.json();
    };
    headers.set("X-OmO-Token", (await api("/api/bootstrap")).token);
    const id = (await api("/api/sessions", { cwd, name: "Module preview" })).session.id;
    await api(`/api/sessions/${id}/actions`, { action: "prompt", message: `LINK_REGISTER ${JSON.stringify({ url, title: "Module preview" })}` });
    await using browser = new Bun.WebView({ backend: { type: "chrome", path: chrome ?? undefined, url: false } });
    await browser.navigate(app.url.href);
    await browser.evaluate(`(async () => {
      await fetch('/auth/login', {method:'POST', body:new URLSearchParams({password:${JSON.stringify(password)}})});
      localStorage.setItem('omo-web-open-sessions',JSON.stringify(['${id}'])); sessionStorage.setItem('omo-web-selected-session','${id}');
    })()`);
    await browser.navigate(app.url.href);
    await browser.evaluate(`(() => {
      window.probes=[];
      addEventListener('message',e=>{ if(e.data?.probe) {window.target=e.source; probes.push([e.origin,e.data.probe]);} });
    })()`);
    await wait(browser, "document.querySelector('.tool-link-open:enabled')");
    await browser.click(".tool-link-open");
    await exercise(browser);
  } finally { await app.stop(); }
}

function wait(browser: Bun.WebView, expression: string) {
  return browser.evaluate(`new Promise((resolve,reject)=>{
    const end=performance.now()+8000;
    function check(){ if (${expression}) resolve(true); else if(performance.now()>end) reject(Error(${JSON.stringify(expression)}+': '+JSON.stringify(probes)+' '+document.body.innerText.slice(-240))); else requestAnimationFrame(check); }
    check(); })`);
}

const diagnostics = `<script>
  addEventListener('error',e=>top.postMessage({probe:'Error: '+e.message},'*'));
  addEventListener('unhandledrejection',e=>top.postMessage({probe:'Rejected: '+e.reason},'*'));
</script>`;

browserTest("send_link gives modules private storage without exposing the workbench", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omo-link-storage-")));
  using site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    if (new URL(request.url).pathname === "/next") return new Response(`<!doctype html>${diagnostics}<script>
      top.postMessage({probe:[localStorage.book, sessionStorage.chapter]}, '*');
    </script>`, { headers: { "Content-Type": "text/html" } });
    return new Response(`<!doctype html>${diagnostics}<script type="module">
      const before = [localStorage.length, sessionStorage.length, localStorage.getItem('omo-web-open-sessions')];
      localStorage.setItem('page', 42);
      sessionStorage.page = 'draft';
      const values = [window.localStorage.page, document.defaultView.sessionStorage.getItem('page'), localStorage.key(0)];
      localStorage.removeItem('page');
      sessionStorage.clear();
      top.postMessage({probe:[...before, ...values, localStorage.getItem('page'), sessionStorage.length]}, '*');
      localStorage.book = 'algebra';
      sessionStorage.chapter = 5;
      location.assign('/next');
    </script>`, { headers: { "Content-Type": "text/html" } });
  } });
  try {
    await preview(root, site.url, async browser => {
      await wait(browser, "probes.length === 2");
      expect(await browser.evaluate("probes[0]")).toEqual(["null", [0, 0, null, "42", "draft", "page", null, 0]]);
      expect(await browser.evaluate("probes[1]")).toEqual(["null", ["algebra", "5"]]);
      expect(await browser.evaluate("!!localStorage.getItem('omo-web-open-sessions')")).toBe(true);
      expect(await browser.evaluate("[localStorage.book, sessionStorage.chapter].every(v => v === undefined)")).toBe(true);
      await browser.click(".link-return");
      await wait(browser, "!document.querySelector('.link-viewer')");
      await browser.click(".tool-link-open");
      await wait(browser, "probes.length === 4");
      expect(await browser.evaluate("probes[2]")).toEqual(await browser.evaluate("probes[0]"));
    });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 15000);

browserTest("send_link rejects cross-origin streams and ambiguous WebSocket protocols before opening", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omo-link-bounds-")));
  using site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
    return new Response(`<!doctype html>${diagnostics}<script>
      const attempts = [()=>new WebSocket('ws://127.0.0.1:1/'),()=>new EventSource('http://127.0.0.1:1/'),
        ()=>new WebSocket('/app',['chat','chat']),()=>new WebSocket('/app#bad')];
      top.postMessage({probe:attempts.map(fn=>{try{fn();return 'opened'}catch(e){return e.name}})},'*');
    </script>`, {headers:{'content-type':'text/html'}});
  } });
  try {
    await preview(root, site.url, async browser => {
      await wait(browser, "probes.length");
      expect(await browser.evaluate("probes[0]")).toEqual(["null", ["TypeError", "TypeError", "SyntaxError", "SyntaxError"]]);
    });
  } finally { await rm(root, {recursive:true,force:true}); }
}, 30000);

browserTest("send_link Chrome relays WebSocket text, binary, close and named SSE reconnects without a direct connection", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omo-link-live-")));
  const ids: (string|null)[] = [];
  const credentials: string[] = [];
  const page = `<!doctype html>${diagnostics}<script>
    const report = probe => top.postMessage({probe}, '*');
    for (const open of [()=>new WebSocket('ws://127.0.0.1:1'),()=>new EventSource('http://127.0.0.1:1')]) {
      try { open(); report('accepted'); } catch { report('refused'); }
    }
    const ws = new WebSocket('/socket?room=2', 'chat');
    ws.binaryType='arraybuffer';
    ws.onopen=()=>{ report(ws.protocol); ws.send('你好');ws.send(new Uint8Array([0,255,2])); };
    ws.onmessage=e=>{ if(typeof e.data==='string') report(e.data); else {report(Array.from(new Uint8Array(e.data)));ws.close(1000,'done');} };
    ws.onclose=e=>report(['closed',e.code,e.reason]);
    const source=new EventSource('./events');
    source.addEventListener('score',e=>{report([e.lastEventId,e.data]);if(e.data==='reset')source.close()});
  </script>`;
  using site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request, server) {
    const url = new URL(request.url);
    if (url.pathname === "/") return new Response(page, { headers: { "Content-Type": "text/html" } });
    for (const key of ["cookie", "authorization", "x-omo-token"]) if (request.headers.has(key)) credentials.push(key);
    if (url.pathname === "/socket" && url.search === "?room=2" && request.headers.get("sec-websocket-protocol") === "chat" &&
      server.upgrade(request, { headers: { "Sec-WebSocket-Protocol": "chat" } })) return;
    if (url.pathname === "/events") {
      ids.push(request.headers.get("last-event-id"));
      return new Response(`retry: 50\r\nid: ${ids.length}\r\nevent: score\r\ndata: a\r\ndata: b\r\n\r\n` +
        (ids.length === 2 ? "id:\nevent: score\ndata: reset\n\n" : ""),
        { headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
    }
    return new Response(null,{status:404});
  }, websocket: { message(ws, data) { ws.send(data); } } });
  try {
    await preview(root, site.url, async browser => {
      await wait(browser, "probes.length >= 9");
      const reports = await browser.evaluate("probes.map(p=>p[1])");
      if (!Array.isArray(reports)) throw new Error("Missing browser messages");
      expect(reports).toEqual(expect.arrayContaining(["chat", "你好", [0,255,2], ["closed",1000,"done"], ["1","a\nb"], ["2","a\nb"]]));
      expect(reports.slice(0,2)).toEqual(["refused","refused"]);
      expect(reports).toContainEqual(["", "reset"]);
      expect(ids).toEqual([null,"1"]);
      expect(credentials).toEqual([]);
    });
  } finally { await rm(root, { recursive:true, force:true }); }
}, 30000);

browserTest("send_link Chrome links cyclic ESM, dynamic imports, CSS and SPA navigation in the opaque frame", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omo-link-esm-")));
  const files: Record<string, string> = {
    "/app/": `<!doctype html>${diagnostics}<a href="./items/2">Next</a>
      <script type="module">import { route } from './router.js'; route();</script>`,
    "/app/router.js": `import './theme.css'; import { label } from './label.js';
      export const title = 'Items';
      export async function route() {
        const report = probe => top.postMessage({probe},'*');
        const anchor = document.querySelector('a');
        history.replaceState({n:1}, '', '?list');
        anchor.onclick = async e => {
          e.preventDefault();
          history.pushState({n:2}, '', anchor.href+'#row');
          const page = await import('./'+location.pathname.split('/').at(-1)+'.js');
          report([label(), page.name, page.url, window.location.href, getComputedStyle(document.body).getPropertyValue('--theme').trim(), (location => location)('shadow')]);
          history.back();
        };
        onpopstate = e => {
          report([document.location.href, e.state.n, history.state.n, document.defaultView.location.href]);
          if (e.state.n===1) history.forward(); else location.assign('../done');
        };
        anchor.click();
      }`,
    "/app/theme.css": "body { --theme: ready }",
    "/app/label.js": `import { title } from './router.js'; export const label = () => title;`,
    "/app/2.js": `export { title as name } from './router.js'; export const url = import.meta.url;`,
    "/app/done": `<script>top.postMessage({probe:location.pathname},'*')</script>`,
  };
  using site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const path = new URL(request.url).pathname;
    const mime = path.endsWith(".js") ? "text/javascript" : path.endsWith(".css") ? "text/css" : "text/html";
    return files[path] ? new Response(files[path], { headers: { "Content-Type": mime } }) : new Response(null, { status: 404 });
  } });
  try {
    const origin = site.url.origin;
    await preview(root, new URL("/app/", origin), async browser => {
      await wait(browser, "probes.length>=4");
      expect(await browser.evaluate("probes")).toEqual([
        ["null", ["Items", "Items", `${origin}/app/2.js`, `${origin}/app/items/2#row`, "ready", "shadow"]],
        ["null", [`${origin}/app/?list`, 1, 1, `${origin}/app/?list`]],
        ["null", [`${origin}/app/items/2#row`, 2, 2, `${origin}/app/items/2#row`]], ["null", "/app/done"],
      ]);
    });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);

browserTest("send_link Chrome Vite HMR accepts a source edit and CSS update without losing SPA state", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omo-link-vite-")));
  const site = join(root, "site");
  await mkdir(site);
  await writeFile(join(site, "index.html"), `<!doctype html>${diagnostics}<link rel="stylesheet" href="/base.css"><button>Next</button><output></output><script type="module" src="/main.js"></script>`);
  await writeFile(join(site, "base.css"), "body { --base: old }");
  await writeFile(join(site, "theme.css"), "body { --theme: original }");
  await writeFile(join(site, "label.js"), `export const label = 'before'`);
  await writeFile(join(site, "route.js"), `export const path = '/items/7'`);
  await writeFile(join(site, "main.js"), `import './theme.css'; import { label } from './label.js';
    const button = document.querySelector('button'), output = document.querySelector('output');
    const report = () => top.postMessage({probe:[output.value, history.state?.clicks ?? 0, location.pathname, getComputedStyle(document.body).getPropertyValue('--theme').trim(), getComputedStyle(document.body).getPropertyValue('--base').trim()]},'*');
    output.value = label;
    button.onclick = async () => {
      const route = await import('./route.js');
      history.pushState({clicks:1}, '', route.path);
      report();
    };
    addEventListener('message', e => { if (e.data==='next') button.click(); });
    import.meta.hot.accept('./label.js', next => { output.value = next.label; });
    import.meta.hot.on('vite:afterUpdate', report);
    import.meta.hot.send('preview:ready');
    report();`);
  const vite = await createServer({ root: site, configFile: false, server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
  try {
    const connected = new Promise<void>(resolve => vite.ws.on("preview:ready", () => resolve()));
    await vite.listen();
    const address = vite.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("Missing Vite server port");
    await preview(root, new URL(`http://127.0.0.1:${address.port}/`), async browser => {
      await wait(browser, "probes.length");
      expect(await browser.evaluate("probes[0]")).toEqual(["null", ["before", 0, "/", "original", "old"]]);
      await browser.evaluate(`target.postMessage('next','*')`);
      await wait(browser, "probes.length>=2");
      expect(await browser.evaluate("probes[1]")).toEqual(["null", ["before", 1, "/items/7", "original", "old"]]);
      // Wait for the actual client handshake before editing the watched file.
      await Promise.race([connected, new Promise<never>((_, reject) => {
        AbortSignal.timeout(8000).onabort = () => reject(new Error("Vite HMR bridge did not connect"));
      })]);
      await writeFile(join(site, "label.js"), `export const label = 'after'`);
      await wait(browser, "probes.length>=3");
      expect(await browser.evaluate("probes[2]")).toEqual(["null", ["after", 1, "/items/7", "original", "old"]]);
      await writeFile(join(site, "theme.css"), "body { --theme: updated }");
      await wait(browser, "probes.length>=4");
      expect(await browser.evaluate("probes[3]")).toEqual(["null", ["after", 1, "/items/7", "updated", "old"]]);
      await writeFile(join(site, "base.css"), "body { --base: new }");
      await wait(browser, "probes.length>=5");
      expect(await browser.evaluate("probes[4]")).toEqual(["null", ["after", 1, "/items/7", "updated", "new"]]);
    });
  } finally {
    await vite.close();
    await rm(root, { recursive: true, force: true });
  }
}, 40000);
