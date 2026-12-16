import { expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp } from "../src/server.ts";
import { linkReturn } from "../src/web-login.ts";

test("link login only returns to canonical same-site preview paths", () => {
  const prefix = `/link/${crypto.randomUUID()}/`;
  for (const bad of ["//example.org", "/auth/logout", prefix + "/outside", prefix + "../../", prefix + "%2e%2e/other", prefix + "\\outside", prefix + "\r\n"]) {
    expect(linkReturn(bad)).toBeUndefined();
  }
  expect(linkReturn(prefix + "a?tag=b&x=1")).toBe(prefix + "a?tag=b&x=1");
});

const chrome = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");

const script = `
  const denied = fn => { try { fn(); return false; } catch { return true; } };
  const report = data => top.postMessage({ probe: data }, '*');
  document.querySelector('button').onclick = async () => {
    const answer = await fetch('/api/score', { method:'POST', body:'add' }).then(r => r.json());
    const xhr = new XMLHttpRequest();
    xhr.open('GET', './score');
    xhr.onload = () => {
      document.querySelector('output').value = answer.score + ' / ' + xhr.responseText;
      report({ score:answer.score, xhr:xhr.responseText, css:getComputedStyle(document.body).getPropertyValue('--loaded').trim(),
        image:document.images[0].naturalWidth, parent:denied(() => parent.document), top:denied(() => top.document),
        cookie:denied(() => document.cookie), storage:denied(() => parent.localStorage.length),
        nativeStorage:denied(() => { delete window.localStorage; return window.localStorage.length; }) });
    };
    xhr.send();
  };
  window.addEventListener('load', () => {
    document.querySelector('button').click();
    const blocked = new Image(); blocked.src = window.direct + '/direct';
    document.querySelector('#away').click();
  });
  const controller = new AbortController();
  window.addEventListener('message', e => {
    if (e.data === 'hold') {
      fetch('/slow', {signal:controller.signal}).catch(err => report(err.name));
      fetch('/pending').catch(() => {});
    }
    if (e.data === 'cancel') controller.abort();
    if (e.data === 'next') document.querySelector('#next').click();
    if (e.data === 'direct') {
      report('attempting navigation');
      location.replace(window.direct + '/direct-navigation');
    }
  });`;

test.skipIf(!chrome || typeof Bun.WebView !== "function")("send_link runs only inside an opaque Chrome frame, proxies assets and HTTP, dismisses, extends and revokes", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omo-link-chrome-")));
  const workspace = join(root, "workspace");
  const passwordFile = join(root, "password");
  const password = crypto.randomUUID();
  const hits: string[] = [];
  const leak: string[] = [];
  using site = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const url = new URL(request.url);
    hits.push(url.pathname);
    for (const header of ["authorization", "x-omo-token", "cookie"]) if (request.headers.has(header)) leak.push(header);
    const html = (body: string) => new Response(body, { headers: { "content-type": "text/html" } });
    switch (url.pathname) {
      case "/detail": return html(`<h1>Detail</h1><script>
        const report=()=>top.postMessage({route:location.pathname+location.search+location.hash},'*');
        addEventListener('popstate',report); addEventListener('message',e=>{
          if(e.data==='push'){history.pushState({n:1},'', '/next?q=2#b');report()}
        });report()</script>`);
      case "/slow": case "/pending":
        await new Promise<void>(resolve => request.signal.addEventListener("abort", () => resolve(), { once: true }));
        return new Response("done");
      case "/demo/index.html": return html(`<!doctype html><html><head><link rel="stylesheet" href="./theme.css"></head>
        <body><img src="/mark.svg" alt=""><h1>Reading list</h1><button>Mark as read</button> <output></output>
        <p><a id="next" href="./next">Next page</a></p><a hidden id="away" href="http://127.0.0.1:1/">away</a>
        <script>window.direct=${JSON.stringify(url.origin)}</script><script src="/app.js"></script></body></html>`);
      case "/demo/theme.css": return new Response("body { --loaded: yes; font: menu; padding: 2em; }", { headers: { "content-type": "text/css" } });
      case "/mark.svg": return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36"><circle cx="18" cy="18" r="18" fill="teal"/></svg>', { headers: { "content-type": "image/svg+xml" } });
      case "/app.js": return new Response(script, { headers: { "content-type": "text/javascript" } });
      case "/api/score": return Response.json({ score: request.method === "POST" && await request.text() === "add" ? 7 : 0 });
      case "/demo/score": return new Response("12");
      case "/demo/next": return html('<form action="/finish" method="post"><input name="q" value="ok"></form><script>document.forms[0].requestSubmit()</script>');
      case "/finish": return html(`<script>top.postMessage({probe:${JSON.stringify(await request.text())}}, '*')</script>`);
      default: return new Response(null, { status: 404 });
    }
  } });
  await mkdir(workspace);
  await writeFile(passwordFile, password, { mode: 0o600 });
  const app = await startApp({ dataDir: join(root, "data"), workspaces: [workspace], port: 0,
    engineCommand: [process.execPath, join(import.meta.dir, "send-link-fixture.ts")],
    webEnv: { OMO_WEB_PASSWORD_FILE: passwordFile, OMO_WEB_LINK_ORIGINS: site.url.origin } });
  try {
    const headers = new Headers({ Authorization: `Basic ${btoa(`omo:${password}`)}`, Origin: app.url.origin, "Content-Type": "application/json" });
    const api = async (path: string, body?: object) => {
      const response = await fetch(new URL(path, app.url), { headers, method: body ? "POST" : "GET", body: JSON.stringify(body) });
      if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
      return response.json();
    };
    headers.set("X-OmO-Token", (await api("/api/bootstrap")).token);
    const id = (await api("/api/sessions", { cwd: workspace, name: "Reading list" })).session.id;
    const session = `/api/sessions/${id}`;
    await api(`${session}/actions`, { action: "prompt", message: `LINK_REGISTER ${JSON.stringify({ url: new URL("demo/index.html", site.url), title: "Reading list" })}` });
    const receipt = JSON.parse((await api(session)).messages.at(-1).content[0].text);
    const lease = `${session}/links/${receipt.id}`;
    const prefix = `/link/${receipt.id}`;
    const deep = new URL(`${prefix}/detail?q=1&x=2#a`, app.url);
    const signedOut = await fetch(deep);
    expect(await signedOut.text()).toContain('name="password"');
    expect((await fetch(new URL(`/api/links/${receipt.id}`, app.url))).status).toBe(401);
    expect((await api(lease)).status).toBe("pending");
    await using browser = new Bun.WebView({ backend: { type: "chrome", path: chrome ?? undefined, url: false }, width: 1440, height: 900 });
    const wait = (expression: string) => browser.evaluate(`new Promise((resolve, reject) => {
      const end = performance.now() + 5000;
      function check() { if (${expression}) resolve(true); else if (performance.now() > end) reject(Error(${JSON.stringify(expression)} + ': ' + document.body.innerText.slice(-600))); else requestAnimationFrame(check); }
      check(); })`);
    const capture = async (name: string) => {
      if (!process.env.OMO_LINK_SCREENSHOTS) return;
      await browser.evaluate('document.fonts.ready.then(() => Promise.all(document.getAnimations().filter(a => a.effect.getTiming().iterations === 1).map(a => a.finished.catch(() => {}))))');
      await Bun.write(join(tmpdir(), `omo-link-${name}.png`), await browser.screenshot());
    };
    await browser.navigate(deep.href);
    await browser.evaluate(`document.querySelector('input[name=password]').value=${JSON.stringify(password)}`);
    await browser.click('button[type=submit]');
    const loginDeadline = Date.now() + 7000;
    while (Date.now() < loginDeadline && !await browser.evaluate(`!!document.querySelector('iframe:not([hidden])')`).catch(() => false)) await Bun.sleep(40);
    expect(await browser.evaluate('location.href')).toBe(deep.href);
    expect(hits).toEqual(['/detail']);
    hits.length = 0;
    await browser.evaluate(`(async () => {
      localStorage.setItem('omo-web-open-sessions',JSON.stringify(['${id}'])); sessionStorage.setItem('omo-web-selected-session','${id}');
      localStorage.setItem('omo-web-language','en');
    })()`);
    await browser.navigate(app.url.href);
    await wait(`document.querySelector('.message--tool')`);
    await capture("desktop");
    await wait(`document.querySelector('.tool-link-open:enabled')`);
    expect(await browser.evaluate(`document.querySelector('.tool-link-page').href`)).toBe(new URL(prefix + '/', app.url).href);
    expect(await browser.evaluate(`document.querySelector('.tool-link-page').target`)).toBe('_blank');
    await browser.evaluate(`Object.defineProperty(navigator,'clipboard',{value:{writeText:async url=>{window.copied=url}}}) && true`);
    await browser.click('.tool-link-copy');
    expect(await browser.evaluate('window.copied')).toBe(new URL(prefix + '/', app.url).href);
    expect(hits).toEqual([]);
    await browser.evaluate(`(() => { window.probes=[]; addEventListener('message',e=>{ if(e.data?.probe) {window.target=e.source; probes.push([e.origin,e.data.probe])} }); })()`);
    await browser.click(".tool-link-open");
    await wait("probes.length");
    expect(await browser.evaluate("probes[0]")).toEqual(["null", { score: 7, xhr: "12", css: "yes", image: 36, parent: true, top: true, cookie: true, storage: true, nativeStorage: true }]);
    expect(await browser.evaluate(`document.querySelector('iframe[src="/link-viewer"]').contentDocument.querySelector('iframe').sandbox.value`)).toBe("allow-scripts");
    await capture("viewer");
    const before = (await api(lease)).idleExpiresAt;
    const waitForCount = async (expected: number) => {
      const end = Date.now() + 3000;
      while (Date.now() < end && (await api(`${lease}/activity`)).inFlight !== expected) await Bun.sleep(25);
      expect((await api(`${lease}/activity`)).inFlight).toBe(expected);
    };
    await browser.evaluate("target.postMessage('hold','*')");
    await waitForCount(2);
    await browser.evaluate("target.postMessage('cancel','*')");
    await waitForCount(1);
    await wait("probes.length === 2");
    expect(await browser.evaluate("probes.pop()")).toEqual(["null", "AbortError"]);
    await browser.evaluate("target.postMessage('next','*')");
    await wait("probes.length === 2").catch(error => { throw new Error(`Navigation requests: ${hits.join(", ")}`, { cause: error }); });
    expect(await browser.evaluate("probes[1]")).toEqual(["null", "q=ok"]);
    await waitForCount(0);
    expect((await api(lease)).idleExpiresAt).toBe(before);
    expect(hits).not.toContain("/direct");
    expect(leak).toEqual([]);
    await browser.click(".link-return");
    await wait(`!document.querySelector('.link-viewer')`);
    expect((await api(lease)).status).toBe("active");
    await browser.click(".tool-link-extend");
    await wait(`document.querySelector('.tool-link').innerText.includes('Extended')`);
    expect((await api(lease)).idleExpiresAt).toBeGreaterThan(before);
    await browser.resize(390, 844);
    await browser.evaluate(`document.documentElement.dataset.theme='dark'`);
    await capture("mobile");
    await browser.click(".tool-link-open");
    await wait("probes.length === 3");
    await capture("mobile-viewer");
    await using second = new Bun.WebView({ backend: { type: "chrome", path: chrome ?? undefined, url: false }, width: 390, height: 844 });
    await second.navigate(deep.href);
    const until = async (expr: string) => {
      const end = Date.now() + 9000;
      while (Date.now() < end) {
        if (await second.evaluate(`!!(${expr})`).catch(() => false)) return;
        await Bun.sleep(40);
      }
      throw new Error(expr + ' ' + await second.evaluate('location.href+document.body.innerText.slice(0,200)'));
    };
    await until(`location.href===${JSON.stringify(deep.href)} && document.querySelector('iframe:not([hidden])')`);
    if (process.env.OMO_LINK_SCREENSHOTS) await Bun.write(join(tmpdir(), 'omo-link-page.png'), await second.screenshot());
    expect(await second.evaluate(`document.querySelector('iframe').clientHeight===innerHeight`)).toBe(true);
    await second.click('.link-home button');
    expect(await second.evaluate(`document.querySelector('.link-home a').hidden`)).toBe(true);
    await second.evaluate(`(() => {addEventListener('message',e=>{if(e.data?.route)window.route=e.data.route});document.querySelector('iframe').contentDocument.querySelector('iframe').contentWindow.postMessage('push','*')})()`);
    await until(`location.pathname==='${prefix}/next' && location.search==='?q=2' && location.hash==='#b'`);
    await second.evaluate('history.back()');
    await until(`window.route==='/detail?q=1&x=2#a' && location.pathname==='${prefix}/detail'`);
    await second.evaluate('history.forward()');
    await until(`window.route==='/next?q=2#b' && location.pathname==='${prefix}/next'`);
    await second.navigate(deep.href);
    await until(`document.querySelector('iframe:not([hidden])')`);
    expect(hits.filter(path => path === '/detail')).toHaveLength(2);
    await second.navigate(new URL(`${prefix}/`, app.url).href);
    await until(`location.pathname==='${prefix}/demo/index.html' && document.querySelector('iframe:not([hidden])')`);
    expect(hits.filter(path => path === '/demo/index.html')).toHaveLength(3);
    await browser.evaluate("target.postMessage('direct','*')");
    await wait(`probes.at(-1)?.[1] === 'attempting navigation'`);
    await browser.click(".link-viewer .tool-link-close");
    await wait(`!document.querySelector('.link-viewer') && document.querySelector('.tool-link').innerText.includes('Closed')`);
    expect((await fetch(new URL(lease, app.url), { headers })).status).toBe(404);
    await until(`!document.querySelector('iframe') && document.querySelector('[data-expired]')`);
    // Match the saved language as well as the local preference; otherwise the
    // first sync reloads the page again to restore the saved language.
    await browser.navigate(new URL("/link-viewer", app.url).href);
    await wait(`document.querySelector('#link-viewer')`);
    const state = await api("/api/workbench-state");
    await api("/api/workbench-state", { type: "preference", key: "language", value: "zh-CN", base: state.revision });
    await browser.evaluate(`localStorage.setItem('omo-web-language','zh-CN')`);
    await browser.navigate(app.url.href);
    await wait(`document.querySelector('.tool-link')?.innerText.includes('失效')`);
    expect(await browser.evaluate(`!!document.querySelector('.tool-link-open:enabled')`)).toBe(false);
    await capture("expired");
    expect(hits).not.toContain("/direct-navigation");
  } finally {
    await app.stop();
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
