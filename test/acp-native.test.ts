import { expect, test } from "bun:test";
import { join } from "node:path";

const chrome = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");
const browserTest = test.skipIf(!chrome || typeof Bun.WebView !== "function");

async function mount(width = 390, theme = "light") {
  const targets = new Map(["agents", "categories"].map((section, index) => [section, {
    kind: "native", section, name: "reviewer", status: "ready", primary: "native/default", description: "Review changes",
    acpBackendEnabled: true, acpBinding: { backend: index ? "external-category" : "external-fixture", model: null },
    dag: { source: "acp", model: "acp", backend: index ? "external-category" : "external-fixture" },
  }]));
  const [entry] = (await Bun.build({ entrypoints: ["./src/web/acp-native.ts"], target: "browser" })).outputs;
  if (!entry) throw new Error("Missing ACP browser entry");
  const html = (await Bun.file("public/index.html").text()).replace("</body>", '<script type="module" src="/fixture.js"></script></body>');
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, routes: {
    "/": new Response(html, { headers: { "Content-Type": "text/html" } }),
    "/entry.js": new Response(entry, { headers: { "Content-Type": "text/javascript" } }),
    "/fixture.js": new Response(`localStorage.setItem('omo-web-language', 'en');
      const { mountAcpNative } = await import('/entry.js');
      document.documentElement.dataset.theme = ${JSON.stringify(theme)};
      document.documentElement.lang = 'en';
      document.querySelectorAll('[data-en]').forEach(node => node.textContent = node.dataset.en);
      window.calls = []; window.accepted = []; window.viewKey = {};
      const clone = (value) => JSON.parse(JSON.stringify(value));
      window.acp = mountAcpNative({
        async request(path, body, signal) {
          calls.push({ path, body: clone(body), signal });
          if (window.hold) { window.hold = false; return new Promise(resolve => window.reply = resolve); }
          const response = await fetch(path, { method:'POST', body:JSON.stringify(body), signal });
          return response.json();
        },
        async readOptions(path, signal) {
          calls.push({ path, signal, body: { surface: 'options' } });
          if (window.holdOptions) { window.holdOptions = false; return new Promise(resolve => window.replyOptions = resolve); }
          return { models: [{ provider: 'native', id: 'vendor/override', name: 'Native override' }] };
        },
        onAccepted: (surface, id) => accepted.push([surface, id]),
      });
      const inspector = document.querySelector('#details-dialog');
      inspector.${width <= 760 ? "showModal" : "show"}();
      window.openTab = (tab, sessionId = 'session:a', availability = 'ready') => {
        for (const button of inspector.querySelectorAll('[role=tab]')) {
          const selected = button.id === 'runtime-open-' + ({agents:'subagents',dag:'dag',tools:'capabilities'}[tab] || 'overview');
          button.setAttribute('aria-selected', String(selected));
          document.getElementById(button.getAttribute('aria-controls')).hidden = !selected;
        }
        acp.sync(tab ? { tab, sessionId, viewKey, availability } : undefined);
      };
      document.querySelector('#prompt').value = 'Original conversation draft';
      window.control = label => [...inspector.querySelectorAll('button')].find(x => !x.closest('[hidden]') && x.textContent.trim() === label);`,
    { headers: { "Content-Type": "text/javascript" } }),
    "/api/sessions/:id/acp": { async POST(request) {
      const { surface, input } = await request.json();
      if (request.params.id === "unsupported") return Response.json({ ok: false, code: "unsupported" });
      if (request.params.id === "unconfigured" && surface === "backends") return Response.json({ ok: true, result: { manifestConfigured: false, agents: [] } });
      if (surface === "routes") {
        if (request.params.id === "unconfigured" || request.params.id === "mixed") return Response.json({ ok: true, result: { routes: [
          { kind: "native", section: "categories", name: "ordinary", status: "ready", primary: "native/ordinary",
            dag: { source: "native", model: "route" } },
          { kind: "native", section: "agents", name: "custom", primary: "native/custom", dag: { source: "native", model: "native" } },
          ...(request.params.id === "mixed" ? [{ kind: "external", name: "external-fixture",
            dag: { source: "acp", model: "acp", backend: "external-fixture" } }] : []),
        ] } });
        const { action, kind, section, name, field, value, confirm } = input;
        if (action === "list" && kind === undefined) return Response.json({ ok: true, result: { routes: [
          ...["external-fixture", ...(request.params.id === "native-routes" ? ["external-category"] : [])].map(role => ({
            kind: "external", name: role, dag: { source: "acp", model: "acp", backend: role },
          })), ...(request.params.id === "native-routes" ? targets.values() : []),
        ] } });
        if (request.params.id !== "native-routes") return Response.json({ ok: true, result: { routes: [] } });
        if (action === "list") return Response.json({ ok: true, result: { routes: [...targets.values(), {
          kind: "native", section: "categories", name: "disabled-example", status: "disabled",
          acpBinding: { backend: "external-category", model: null }, acpBackendEnabled: true,
        }] } });
        if (action === "show") return Response.json({ ok: true, result: targets.get(section) });
        if (action === "create" && confirm === true) return Response.json({ ok: true, result: {
          kind, section, name, changed: true, scope: "user_config", restartRequired: true,
        } });
        if (action === "set" && confirm === true) return Response.json({ ok: true, result: {
          kind, section, name, field, value, changed: true, scope: "user_config",
        } });
      }
      if (surface === "agent") return Response.json({ ok: true, result: { accepted: true } });
      if (surface === "dag") return Response.json(request.params.id === "reject" ? { ok: false, code: "dispatch_rejected" }
        : { ok: true, result: { accepted: true } });
      if (input.action === "models") return Response.json({ ok: true, result: {
        role: input.role, enabled: true, supportsModelOverride: true,
        status: request.params.id === "adapter-default" ? "unsupported" : "ready", models: [
          { id: input.role === "external-category" ? "category/precise" : "provider/precise", label: "Precise model",
            ref: `acp:${input.role}/${input.role === "external-category" ? "category/precise" : "provider/precise"}`, selectable: true },
          { id: "read-only", label: "Read-only model", ref: `acp:${input.role}/read-only`, selectable: false },
        ],
      } });
      return Response.json({ ok: true, result: { manifestConfigured: true, agents: [
        { role: "external-fixture", enabled: true, registered: true, managed: true, managedModel: null,
          ...(request.params.id === "native-routes" ? { boundRoles: ["reviewer"] } : {}) },
        ...(request.params.id === "native-routes" ? [{ role: "external-category", enabled: true, registered: true,
          managed: true, managedModel: null, boundCategories: ["reviewer", "disabled-example"] }] : []),
        { role: "external-disabled", enabled: false, registered: false, managed: false, managedModel: null },
        { role: "external-missing", enabled: true, registered: false, managed: false, managedModel: null },
      ] } });
    } },
    "/app.js": new Response("", { headers: { "Content-Type": "text/javascript" } }),
  }, fetch(request) {
    const path = new URL(request.url).pathname;
    return /^\/[\w-]+\.(css|svg)$/u.test(path) ? new Response(Bun.file(`public${path}`)) : new Response(null, { status: 404 });
  } });
  const browser = new Bun.WebView({ backend: { type: "chrome", path: chrome ?? undefined, url: false }, width, height: width < 500 ? 740 : 900 });
  const run = <T = unknown>(code: string) => browser.evaluate<T>(`eval(${JSON.stringify(code)})`);
  const wait = (condition: string) => run(`new Promise((resolve, reject) => {
    const deadline = performance.now() + 3500;
    function check() {
      if (${condition}) return resolve(true);
      if (performance.now() > deadline) return reject(Error(${JSON.stringify(`Missing state: ${condition}`)}));
      requestAnimationFrame(check);
    }
    check();
  })`);
  const dispose = async () => { try { await browser.close(); } finally { server.stop(true); } };
  const capture = async (name: string) => {
    await run("document.fonts.ready.then(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))");
    expect(await run(`(() => {
      const scroll = document.querySelector('#details-scroll');
      const controls = [...scroll.querySelectorAll('.acp-context :is(button,select,textarea,input:not([type=checkbox]),.acp-dependency)')];
      return [scroll.scrollWidth === scroll.clientWidth, controls.filter(c => c.getClientRects().length).every(c => {
        const box = c.getBoundingClientRect(); return box.height >= 44 && box.width >= 44 && box.left >= 0 && box.right <= innerWidth;
      })];
    })()`)).toEqual([true, true]);
    if (!process.env.ACP_NATIVE_CAPTURE) return;
    await Bun.write(join(process.env.ACP_NATIVE_CAPTURE, `${name}-${width}-${theme}.png`), await browser.screenshot());
  };
  try {
    await browser.navigate(server.url.href);
    await wait("window.openTab");
    return { run, wait, capture, browser, [Symbol.asyncDispose]: dispose };
  } catch (error) { await dispose(); throw error; }
}

browserTest("Agents browses routes and models while busy without saving or dispatching", async () => {
  await using fixture = await mount(320);
  const { run, wait, capture, browser } = fixture;
  const ledger = "document.querySelector('.acp-route-ledger')";
  await run("openTab('agents','unconfigured')");
  await wait(`${ledger}?.innerText.includes('native/ordinary')`);
  await wait("document.querySelector('#acp-agent-directory').innerText.includes('No ACP manifest')");
  expect(await run(`${ledger}.innerText`)).toContain("Not bound");
  await run("openTab('agents','native-routes','busy')");
  await wait(`${ledger}?.innerText.includes('external-category')`);
  expect(await run(`${ledger}.innerText`)).toContain("native/default");
  await capture("agents-ledger");
  const edit = `document.querySelector('[data-route-key="categories:reviewer"] button')`;
  await run(`${edit}.focus(); ${edit}.click()`);
  await wait("control('Edit native model')");
  expect(await run("calls.filter(c => c.body.input.action === 'show').at(-1).body.input")).toEqual({
    action: "show", kind: "native", section: "categories", name: "reviewer",
  });
  await run("control('Edit native model').click(); control('Save changes').click()");
  expect(await run("control('Save changes').getAttribute('aria-disabled')")).toBe("true");
  await browser.press("Escape");
  await browser.press("Escape");
  expect(await run(`document.activeElement === ${edit}`)).toBe(true);
  expect(await run(`(() => { const scroller = document.querySelector('#details-scroll').getBoundingClientRect();
    const focus = document.activeElement.getBoundingClientRect(); return focus.top >= scroller.top && focus.bottom <= scroller.bottom; })()`)).toBe(true);
  await run(`document.querySelector('[aria-label="Run reviewer (Category)"]').click()`);
  await wait(`document.querySelector('#acp-agent-model option[value="category/precise"]')`);
  await run("document.querySelector('#acp-agent-prompt').value = 'Preview this'; control('Review run').click(); control('Confirm run').click()");
  expect(await run("control('Confirm run').getAttribute('aria-disabled')")).toBe("true");
  expect(await run("[calls.filter(c => c.body.surface === 'agent' || c.body.input?.action === 'set'), document.querySelector('#prompt').value]"))
    .toEqual([[], "Original conversation draft"]);
});

browserTest("Agents opens the roster and only dispatches the selected raw model after explicit confirmation", async () => {
  await using fixture = await mount();
  const { run, wait, capture } = fixture;
  await run("openTab('agents')");
  await wait("control('Run')");
  expect(await run("calls.filter(c => c.body.surface === 'backends').map(c => [c.path,c.body])")).toEqual([["/api/sessions/session%3Aa/acp", { surface: "backends", input: { action: "list" } }]]);
  expect(await run("[...document.querySelectorAll('#acp-agent-directory li')].map(row => row.innerText.replace(/\\s+/g,' '))"))
    .toEqual([expect.stringContaining("Enabled"), expect.stringContaining("Disabled"), expect.stringContaining("Not registered")]);
  await capture("agents");
  await run("control('Run').click()");
  await wait("document.querySelector('#acp-agent-model option[value=\"provider/precise\"]')");
  expect(await run("[...document.querySelector('#acp-agent-model').options].map(x => x.value)")).toEqual(["", "provider/precise"]);
  await run("document.querySelector('#acp-agent-model').value='provider/precise'; document.querySelector('#acp-agent-prompt').value='Do the work'; control('Review run').click()");
  await wait("control('Confirm run')");
  await capture("agent-confirm");
  expect(await run("calls.filter(c=>c.body.surface==='agent').length")).toBe(0);
  await run("control('Confirm run').click(); control('Confirm run')?.click()");
  await wait("accepted.length === 1");
  expect(await run("calls.filter(c=>c.body.surface==='agent').map(c=>c.body.input)")).toEqual([
    { role: "external-fixture", model: "provider/precise", prompt: "Do the work", requestId: expect.any(String) },
  ]);
  expect(await run("[accepted,document.querySelector('#prompt').value]")).toEqual([[['agent', 'session:a']], "Original conversation draft"]);
  await wait("document.querySelector('#subagent-route-panel').textContent.includes('No native routes reported')");
  expect(await run("calls.filter(c => c.body.surface === 'routes').map(c => c.body.input)")).toEqual([{ action: "list", kind: "native" }]);
  await capture("routes");
  await run("openTab('tools'); document.querySelector('#acp-settings').click()");
  await wait("document.querySelector('#acp-backend-panel [data-role=external-fixture]')");
  await capture("tools");
  expect(await run("document.querySelector('#acp-agent-directory').childElementCount")).toBe(0);
});

browserTest("DAG validates dependencies, sends per-node selection, and does not replay a rejected start", async () => {
  await using fixture = await mount(1440, "dark");
  const { run, wait, capture } = fixture;
  await run("openTab('dag','reject'); document.querySelector('#dag-acp-models').click()");
  await wait("document.querySelector('#acp-dag-name')");
  await run(`window.setField = (id, value) => { const input = document.getElementById(id); input.value = value; input.dispatchEvent(new Event('change',{bubbles:true})); };
    setField('acp-dag-name', 'Audit'); control('Add node').click();
    setField('acp-dag-role-1', 'external-fixture'); setField('acp-dag-role-2', 'external-fixture');
    setField('acp-dag-prompt-1', 'Inspect'); setField('acp-dag-prompt-2', 'Report');`);
  await wait("document.querySelector('#acp-dag-model-2 option[value=\"provider/precise\"]')");
  await run("setField('acp-dag-model-2','provider/precise'); document.querySelector('#acp-dag-dep-1-2').click(); document.querySelector('#acp-dag-dep-2-1').click(); control('Review DAG').click()");
  await wait("document.querySelector('#dag-acp-panel').innerText.includes('cycle')");
  expect(await run("calls.filter(c=>c.body.surface==='dag').length")).toBe(0);
  await run("document.querySelector('#acp-dag-dep-1-2').click(); control('Review DAG').click()");
  await capture("dag-confirm");
  await run("control('Confirm start').click()");
  await wait("document.querySelector('#dag-acp-panel').innerText.includes('Native rejected')");
  expect(await run("calls.filter(c=>c.body.surface==='dag').map(c=>c.body.input)")).toEqual([{ name: "Audit", requestId: expect.any(String), nodes: [
    { id: "node-1", source: "acp", kind: "agent", role: "external-fixture", prompt: "Inspect", dependsOn: [] },
    { id: "node-2", source: "acp", kind: "agent", role: "external-fixture", model: "provider/precise", prompt: "Report", dependsOn: ["node-1"] },
  ] }]);
  await run("openTab('dag','reject','busy'); openTab('dag','reject')");
  expect(await run("[calls.filter(c=>c.body.surface==='dag').length,accepted.length,document.querySelector('#prompt').value]")).toEqual([1, 0, "Original conversation draft"]);
  await capture("dag-rejected");
});

browserTest("DAG reads options lazily, fences a stale model read and sends distinct Native and ACP nodes", async () => {
  await using fixture = await mount(390, "dark");
  const { run, wait, capture, browser } = fixture;
  await run(`window.setField = (id, value) => { const control = document.getElementById(id); control.value=value;
    control.dispatchEvent(new Event('change',{bubbles:true})); }; openTab('dag','unconfigured','busy')`);
  expect(await run("calls.length")).toBe(0);
  await run("document.querySelector('#dag-acp-models').click()");
  await wait("document.querySelector('#acp-dag-role-1 option[value=\"categories:ordinary\"]')");
  await run("setField('acp-dag-role-1','categories:ordinary')");
  expect(await run("document.querySelector('#dag-acp-panel').innerText")).toContain("native/ordinary");
  expect(await run("calls.some(c => c.body.surface === 'options' || c.body.surface === 'backends')")).toBe(false);
  await run("window.holdOptions = true; setField('acp-dag-role-1','agents:custom')");
  await wait("window.replyOptions");
  await run(`openTab('dag','mixed','busy'); document.querySelector('#dag-acp-models').focus(); document.querySelector('#dag-acp-models').click();
    replyOptions({models:[{provider:'stale',id:'should-not-appear'}]});`);
  expect(await run("calls.find(c => c.body.surface === 'options').signal.aborted")).toBe(true);
  await wait("document.querySelector('#acp-dag-role-1 option[value=\"agents:custom\"]')");
  expect(await run("document.activeElement.id")).toBe("acp-dag-name");
  await run(`setField('acp-dag-name','Mixed DAG'); setField('acp-dag-role-1','agents:custom'); control('Add node').click();
    setField('acp-dag-role-2','external-fixture'); setField('acp-dag-prompt-1','Check locally'); setField('acp-dag-prompt-2','Review via ACP');`);
  await wait(`document.querySelector('#acp-dag-model-1-native option[value="native/vendor/override"]') &&
    document.querySelector('#acp-dag-model-2 option[value="provider/precise"]')`);
  expect(await run("!!document.querySelector('#acp-dag-model-1-native option[value^=stale]')")).toBe(false);
  await run(`setField('acp-dag-model-1-native','native/vendor/override'); setField('acp-dag-model-2','provider/precise');
    document.querySelector('#acp-dag-dep-2-1').click()`);
  await capture("dag-mixed-editor");
  await run("control('Review DAG').click()");
  expect(await run("control('Confirm start').getAttribute('aria-disabled')")).toBe("true");
  await run("control('Confirm start').click()");
  expect(await run("[calls.filter(c => c.body.surface === 'dag'), document.querySelector('#prompt').value]"))
    .toEqual([[], "Original conversation draft"]);
  expect(await run("document.activeElement.textContent")).toBe("Cancel");
  await browser.press("Escape");
  expect(await run("document.activeElement.textContent")).toBe("Review DAG");
  expect(await run("calls.filter(c => c.body.surface === 'dag').length")).toBe(0);
  await run("openTab('dag','mixed'); control('Review DAG').click(); control('Confirm start').click()");
  await wait("accepted.length === 1");
  expect(await run("calls.at(-1).body.input.nodes")).toEqual([
    { id: "node-1", source: "native", kind: "agent", role: "custom", model: "native/vendor/override", prompt: "Check locally", dependsOn: [] },
    { id: "node-2", source: "acp", kind: "agent", role: "external-fixture", model: "provider/precise", prompt: "Review via ACP", dependsOn: ["node-1"] },
  ]);
});

browserTest("unsupported model discovery still permits an explicitly confirmed adapter default", async () => {
  await using fixture = await mount(320, "light");
  const { run, wait, capture } = fixture;
  await run("openTab('dag','adapter-default'); document.querySelector('#dag-acp-models').click()");
  await wait("document.querySelector('#acp-dag-role-1')");
  await run(`document.querySelector('#acp-dag-name').value='Default backend';
    const role = document.querySelector('#acp-dag-role-1'); role.value='external-fixture'; role.dispatchEvent(new Event('change'));
    document.querySelector('#acp-dag-prompt-1').value='Check the default';`);
  await wait("document.querySelector('#dag-acp-panel').textContent.includes('Adapter default only')");
  expect(await run("[...document.querySelector('#acp-dag-model-1').options].map(x=>x.value)")).toEqual([""]);
  await capture("dag-default");
  await run("control('Review DAG').click(); control('Confirm start').click()");
  await wait("accepted.length === 1");
  expect(await run("[calls.at(-1).body.input.nodes,accepted,document.querySelector('#prompt').value]")).toEqual([
    [{ id: "node-1", source: "acp", kind: "agent", role: "external-fixture", prompt: "Check the default", dependsOn: [] }], [["dag", "adapter-default"]], "Original conversation draft",
  ]);
  await capture("dag-accepted");
});

browserTest("fences receipts when the latest view no longer owns the request, and distinguishes missing ACP from an empty roster", async () => {
  await using fixture = await mount(320, "dark");
  const { run, wait, capture } = fixture;
  await run(`window.hold = true; openTab('agents'); window.viewKey = {}; openTab('agents','unsupported');
    reply({ok:true,result:{manifestConfigured:true,agents:[{role:'external-stale',enabled:true,registered:true}]}})`);
  await wait("document.querySelector('#acp-agent-directory').innerText.includes('does not support ACP')");
  expect(await run("[calls[0].signal.aborted,document.querySelector('#acp-agent-directory').innerText.includes('external-stale')]")).toEqual([true, false]);
  await capture("unsupported");
  await run("openTab('agents','unconfigured')");
  await wait("document.querySelector('#acp-agent-directory').innerText.includes('No ACP manifest')");
  await run("openTab('agents');");
  await wait("control('Run')");
  await run("control('Run').click(); document.querySelector('#acp-agent-prompt').value = 'Stale prompt'");
  await wait("document.querySelector('#acp-agent-model option[value=\"provider/precise\"]')");
  await run("control('Review run').click(); window.stale = control('Confirm run'); openTab(); stale.click()");
  expect(await run("[calls.filter(c=>c.body.surface==='agent').length,document.querySelector('#acp-agent-directory').childElementCount]")).toEqual([0, 0]);
});

browserTest("ordinary Agents creates a category and edits a role only on explicit save", async () => {
  await using fixture = await mount(390, "dark");
  const { run, wait, capture } = fixture;
  await run("openTab('agents','native-routes')");
  await wait("control('New route')");
  await run(`window.editControl = (label) => [...document.querySelectorAll('#subagent-route-panel .acp-routes__page:not([hidden]) label')]
    .find(node => node.firstElementChild.textContent === label).lastElementChild;
    control('New route').click(); editControl('Type').value='categories'; editControl('Name').value='new-review';
    editControl('Description').value='A new review'; document.querySelector('.acp-native-model summary').click();
    editControl('Native model ID').value='native/precise';`);
  await capture("route-create");
  const writes = "calls.filter(c=>['create','set'].includes(c.body.input?.action)).map(c=>c.body.input)";
  expect(await run(writes)).toEqual([]);
  await run("control('Create route').click()");
  await wait("document.querySelector('#subagent-route-panel').innerText.includes('next OmO runtime')");
  await run("control('← Back').click(); document.querySelector('[data-acp-choice=\"agents:reviewer\"]').click()");
  await wait("control('Edit native model')");
  for (const [action, label, value] of [["Edit native model", "Native model ID", "native/other"],
    ["Edit native Thinking", "Native Thinking", "high"], ["Edit description", "Description", "Revised review"]]) {
    await run(`control(${JSON.stringify(action)}).click();
      if (${JSON.stringify(label)} === 'Native model ID') document.querySelector('.acp-native-model summary').click();
      editControl(${JSON.stringify(label)}).value=${JSON.stringify(value)};`);
    if (label === "Native model ID") await capture("route-edit");
    await run("control('Save changes').click()");
    await wait("control('Edit native model')");
  }
  const target = { kind: "native", name: "reviewer", section: "agents", confirm: true };
  expect(await run(writes)).toEqual([
    { action: "create", kind: "native", name: "new-review", section: "categories", description: "A new review", model: "native/precise", confirm: true },
    { action: "set", ...target, field: "model", value: "native/other" }, { action: "set", ...target, field: "reasoning", value: "high" },
    { action: "set", ...target, field: "description", value: "Revised review" },
  ]);
  expect(await run("document.querySelector('#prompt').value")).toBe("Original conversation draft");
});

browserTest("Agents and DAG distinguish equal-named bound routes and use the selected backend catalogue", async () => {
  await using fixture = await mount(320, "light");
  const { run, wait, capture } = fixture;
  await run("openTab('agents','native-routes')");
  const categoryRun = `document.querySelector('[aria-label="Run reviewer (Category)"]')`;
  await wait(categoryRun);
  await run(`${categoryRun}.click()`);
  await wait(`document.querySelector('#acp-agent-model option[value="category/precise"]')`);
  await run(`window.setField = (id, value) => { const input = document.getElementById(id); input.value = value; input.dispatchEvent(new Event('change',{bubbles:true})); };
    setField('acp-agent-model','category/precise'); setField('acp-agent-prompt','Review categories'); control('Review run').click()`);
  await capture("agent-category-review");
  expect(await run("calls.filter(c=>c.body.surface==='agent').length")).toBe(0);
  await run("control('Confirm run').click()");
  await wait("accepted.length === 1");
  expect(await run("calls.at(-1).body")).toEqual({ surface: "agent", input: { kind: "category", role: "reviewer", model: "category/precise",
    prompt: "Review categories", requestId: expect.any(String) } });
  await run("openTab('dag','native-routes'); document.querySelector('#dag-acp-models').click()");
  await wait("document.querySelector('#acp-dag-role-1')");
  expect(await run("[...document.querySelector('#acp-dag-role-1').options].map(x=>x.label)")).toEqual([
    "Choose a route", "external-fixture", "external-category", "reviewer · Role", "reviewer · Category",
  ]);
  await run(`setField('acp-dag-name','Route parity'); control('Add node').click();
    setField('acp-dag-role-1','agents:reviewer'); setField('acp-dag-role-2','categories:reviewer');
    setField('acp-dag-prompt-1','Inspect'); setField('acp-dag-prompt-2','Report');`);
  await wait(`document.querySelector('#acp-dag-model-1 option[value="provider/precise"]') &&
    document.querySelector('#acp-dag-model-2 option[value="category/precise"]')`);
  await capture("dag-bound-edit");
  await run(`setField('acp-dag-model-1','provider/precise'); setField('acp-dag-model-2','category/precise');
    document.querySelector('#acp-dag-dep-2-1').click(); control('Review DAG').click()`);
  expect(await run("calls.filter(c=>c.body.surface==='dag').length")).toBe(0);
  await run("control('Confirm start').click()");
  await wait("accepted.length === 2");
  expect(await run("[calls.at(-1).body, document.querySelector('#prompt').value]")).toEqual([
    { surface: "dag", input: { name: "Route parity", requestId: expect.any(String), nodes: [
      { id: "node-1", source: "acp", kind: "agent", role: "reviewer", model: "provider/precise", prompt: "Inspect", dependsOn: [] },
      { id: "node-2", source: "acp", kind: "category", role: "reviewer", model: "category/precise", prompt: "Report", dependsOn: ["node-1"] },
    ] } }, "Original conversation draft",
  ]);
});
