import { expect, test } from "bun:test";
import { join } from "node:path";

const chrome = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");
const browserTest = test.skipIf(process.platform !== "linux" || !chrome || typeof Bun.WebView !== "function");

async function mount() {
  const built = await Bun.build({ entrypoints: ["./src/web/acp-backends.ts"], target: "browser" });
  const script = built.outputs[0];
  if (!script) throw new Error("ACP backends bundle is missing");
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/fixture.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
    if (["/styles.css", "/workbench.css"].includes(path)) return new Response(Bun.file(`public${path}`));
    return new Response(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1">
      <link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/workbench.css">
      <style>@media (max-width: 760px) { main { grid-template-columns: 0 minmax(0, 1fr) !important; } }</style>
      <main style="display:grid;grid-template-columns:minmax(0,1fr) min(100%,var(--inspector-width));block-size:100dvh">
        <div></div><div class="details-scroll" id="details-scroll"><div class="runtime-panel stack" id="host"></div></div>
      </main><script>localStorage.setItem('omo-web-language', 'en')</script>`, { headers: { "Content-Type": "text/html" } });
  } });
  const browser = new Bun.WebView({ backend: { type: "chrome", path: chrome ?? undefined, url: false }, width: 390, height: 740 });
  const dispose = async () => { try { await browser.close(); } finally { await server.stop(true); } };
  try {
    await browser.navigate(server.url.href);
    await browser.evaluate(`(async () => {
      const { createAcpBackends } = await import('/fixture.js');
      window.calls = []; window.inserted = [];
      window.available = 'ready'; window.listMode = 'normal';
      window.agents = [
        { role:'external-codex', backend:'codex', registered:true, enabled:true, managed:true, managedModel:'model-a', boundRoles:['delivery-worker'], boundCategories:[] },
        { role:'external-claude', backend:'claude', registered:true, enabled:false, managed:false, managedModel:null, boundRoles:[], boundCategories:['deep-low'] },
        { role:'external-broken', backend:'broken', registered:true, enabled:true, managed:false, managedModel:null, boundRoles:[], boundCategories:[] }
      ];
      const receipt = { scope:'next_staged_runtime', restartRequired:true };
      const choices = [{ id:'model-a',label:'Model Alpha' }, { id:'vendor/model-b',label:'Model Beta' }, { id:'bad model',label:'Nonportable Example' }];
      function models(a) {
        const ready = a.role !== 'external-broken';
        return { ...a, supportsModelOverride:ready, status:ready ? 'ready' : 'unavailable', auth:'unknown',
          configured:a.managedModel, selected:ready ? 'model-a' : null, models:ready ? choices.map(m => ({ ...m,
            selectable:a.enabled && m.id !== 'bad model', ref:m.id === 'bad model' ? null : 'acp:' + a.role + '/' + m.id,
            reason:!a.enabled ? 'backend_disabled' : m.id === 'bad model' ? 'non_portable_model_id' : undefined
          })) : [] };
      }
      window.host = document.querySelector('#host');
      window.acp = createAcpBackends(host, {
        availability: () => available,
        insertRef: ref => { inserted.push(ref); return true; },
        async send(invocation, input, signal) {
          calls.push({ invocation, input, signal });
          const a = agents.find(a => a.role === input.role);
          switch (input.action) {
            case 'list':
              if (listMode === 'held') return new Promise(resolve => { window.resolveList = resolve; });
              if (listMode === 'error') throw Object.assign(new Error('The configured external subagent manifest is unavailable or invalid.'), { code:'manifest_unavailable' });
              if (listMode === 'absent') return { ...receipt, manifestConfigured:false, agents:[] };
              return { ...receipt, manifestConfigured:true, agents:listMode === 'empty' ? [] : agents };
            case 'models': return a ? models(a) : { roles:agents.filter(a => a.enabled).map(models) };
            case 'health': return { ...a, supportsModelOverride:true, health:{ status:'ready', auth:'unknown',
              verification:input.verify ? 'passed' : 'not_run', model:{ configured:a.managedModel, selected:'model-a', choices } } };
            case 'set': a.managedModel = input.model; break;
            case 'enable': case 'disable': a.enabled = input.action === 'enable'; break;
            default: throw Error('Unexpected action');
          }
          return { ...receipt, role:a.role, enabled:a.enabled, managed:a.managed, managedModel:a.managedModel, changed:true };
        }
      });
      window.control = (label) => [...host.querySelectorAll('button')].find(b => !b.closest('[hidden]') && b.textContent.trim() === label);
      window.row = (role) => [...host.querySelectorAll('button')].find(b => b.textContent.includes(role));
      window.query = (text) => {
        const search = host.querySelector('input[type=search]');
        search.value = text; search.dispatchEvent(new Event('input', { bubbles:true }));
      };
    })()`);
    return { browser, [Symbol.asyncDispose]: dispose };
  } catch (error) { await dispose(); throw error; }
}

async function capture(browser: Bun.WebView, state: string) {
  const dir = process.env.OMO_ACP_BACKENDS_EVIDENCE;
  if (!dir) return;
  for (const [width, height] of [[320, 700], [390, 740], [1440, 900]] as const) {
    await browser.resize(width, height);
    for (const theme of ["light", "dark"]) {
      await browser.evaluate(`(() => { document.documentElement.dataset.theme = '${theme}';
        return document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
          document.querySelector('.acp-confirm')?.scrollIntoView({ block:'nearest' }); resolve(true);
        })))); })()`);
      expect(await browser.evaluate(`(() => {
        const controls = [...document.querySelectorAll('#host button, #host input')].filter(c => c.getClientRects().length);
        const scroller = document.querySelector('#details-scroll');
        return [scroller.scrollWidth === scroller.clientWidth, controls.every(c => {
          const box = c.getBoundingClientRect(); return box.height >= 44 && box.width >= 44;
        })];
      })()`)).toEqual([true, true]);
      await Bun.write(join(dir, `${state}-${width}-${theme}.png`), await browser.screenshot());
    }
  }
  await browser.resize(390, 740);
}

browserTest("opens only the manifest, filters rows, and searches exact model refs without sending a prompt", async () => {
  await using fixture = await mount();
  const { browser } = fixture;
  const run = (source: string) => browser.evaluate(`eval(${JSON.stringify(source)})`);
  expect(await run("calls.length")).toBe(0);
  await run("acp.open()");
  expect(await run("calls.map(c => [c.invocation, c.input, !!c.signal])")).toEqual([["/acp-model", { action: "list" }, true]]);
  expect(await run("row('external-claude').textContent")).toContain("Disabled");
  expect(await run("row('external-codex').textContent")).toContain("model-a");
  await capture(browser, "list");
  await run("query('deep-low')");
  expect(await run("[!!row('external-claude'), !!row('external-codex')] ")).toEqual([true, false]);
  await run("query(''); row('external-codex').focus()");
  await browser.press("Enter");
  expect(await run("[calls.length, document.activeElement.textContent]")).toEqual([1, "Back to backends"]);
  await run("control('Back to backends').click()");
  expect(await run("document.activeElement === row('external-codex')")).toBe(true);
  await run("control('Search all models').click()");
  expect(await run("calls.map(c => c.input)")).toEqual([{ action: "list" }, { action: "models" }]);
  expect(await run("host.textContent.includes('external-broken') && !host.textContent.includes('external-claude')")).toBe(true);
  await run("query('Nonportable')");
  expect(await run("[host.textContent.includes('Nonportable Example'), !!control('Insert into draft')]")).toEqual([true, false]);
  await run("query('vendor/model-b')");
  await capture(browser, "catalogue");
  await run("control('Insert into draft').click()");
  expect(await run("[inserted, calls.length]")).toEqual([["acp:external-codex/vendor/model-b"], 2]);
});

browserTest("applies only confirmed actions and keeps the selection and focused control through availability changes", async () => {
  await using fixture = await mount();
  const { browser } = fixture;
  const run = (source: string) => browser.evaluate(`eval(${JSON.stringify(source)})`);
  await run("acp.open()");
  await run("row('external-codex').click(); control('Run preflight').click()");
  expect(await run("calls.at(-1).input")).toEqual({ action: "health", role: "external-codex", verify: false });
  expect(await run("host.textContent.includes('Reported model') && host.textContent.includes('model-a')")).toBe(true);
  await run("control('Verify (may cost)').click()");
  expect(await run("calls.length")).toBe(2);
  await browser.resize(320, 640);
  await run("control('Cancel').click(); control('Verify (may cost)').click()");
  expect(await run(`(() => {
    const box = control('Confirm verification').getBoundingClientRect();
    const closest = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return box.bottom <= innerHeight && closest === control('Confirm verification');
  })()`)).toBe(true);
  await capture(browser, "confirm");
  await browser.press("Escape");
  expect(await run("[!!control('Confirm verification'), document.activeElement === control('Verify (may cost)')] ")).toEqual([false, true]);
  await run(`control('Verify (may cost)').click(); control('Confirm verification').focus();
    window.confirmNode = document.activeElement; available = 'busy'; acp.sync(); control('Confirm verification').click()`);
  expect(await run("[calls.length, document.activeElement === confirmNode, confirmNode.getAttribute('aria-disabled')]")).toEqual([2, true, "true"]);
  await run("available = 'ready'; acp.sync(); control('Confirm verification').click(); control('Confirm verification')?.click()");
  expect(await run("calls.map(c => c.input).filter(c => c.verify)")).toEqual([{ action: "health", role: "external-codex", verify: true, confirm: true }]);
  expect(await run("host.textContent.includes('Verification passed')")).toBe(true);
  await capture(browser, "detail");
  await run("control('Browse models').click()");
  await run("control('Set as default: Model Beta').click(); control('Confirm save').click()");
  expect(await run("calls.at(-1).input")).toEqual({ action: "set", role: "external-codex", model: "vendor/model-b", confirm: true });
  expect(await run("host.textContent.includes('Next Native runtime')")).toBe(true);
  await run("control('Clear saved default').click(); control('Confirm clear').click()");
  expect(await run("calls.at(-1).input")).toEqual({ action: "set", role: "external-codex", model: null, confirm: true });
  await run("control('Disable backend').click(); control('Confirm disable').click()");
  expect(await run("calls.at(-1).input")).toEqual({ action: "disable", role: "external-codex", confirm: true });
  await run("control('Enable backend').click(); control('Confirm enable').click()");
  expect(await run("calls.at(-1).input")).toEqual({ action: "enable", role: "external-codex", confirm: true });
  await run("control('Back to backends').click(); row('external-claude').click(); control('Browse models').click()");
  expect(await run("[host.textContent.includes('Model Beta'), !!control('Set as default: Model Beta'), !!control('Insert into draft')]")).toEqual([true, false, false]);
});

browserTest("cancels and fences stale reads; unavailable, no manifest, and empty manifests remain distinct", async () => {
  await using fixture = await mount();
  const run = (source: string) => fixture.browser.evaluate(`eval(${JSON.stringify(source)})`);
  await run("available = 'offline'; acp.open()");
  expect(await run("calls.length")).toBe(0);
  await run("available = 'ready'; listMode = 'held'; acp.sync(); acp.close()");
  expect(await run("[host.childElementCount, calls[0].signal.aborted]")).toEqual([0, true]);
  await run("listMode = 'absent'; acp.open(); resolveList({ manifest:'/stale.json', agents });");
  expect(await run("[!!row('external-codex'), host.textContent.includes('No ACP manifest')]")).toEqual([false, true]);
  await run("acp.close(); listMode = 'empty'; acp.open()");
  expect(await run("host.textContent.includes('No ACP backends configured')")).toBe(true);
  await run("acp.close(); listMode = 'error'; acp.open()");
  expect(await run("[!!control('Retry'), host.textContent.includes('No ACP backends configured')]")).toEqual([true, false]);
  await run("listMode = 'normal'; control('Retry').click()");
  expect(await run("[!!row('external-codex'), !!control('Retry')]")).toEqual([true, false]);
});
