import { expect, test } from "bun:test";
import { parseGenuiSurface } from "../src/web/genui-schema.ts";
import { exerciseGenuiCatalog } from "./genui-catalog-browser.ts";

const chart = { type: "chart", chart: "bar", title: "Checks by region", categories: ["North", "West", "South"],
  series: [{ label: "Passed", values: [18, 12, 16] }, { label: "Queued", values: [2, 6, 4] }] };
const table = { type: "table", id: "runs", columns: ["Region", "Environment", "Checks passed", "Last reviewed"],
  rows: [["North", "Sandbox", "2", "Dec 07"], ["North", "Production", "18", "Dec 09"], ["West", "Production", "12", "Dec 08"]],
  rowDetails: ["Sandbox review", "North review is ready", "West review is queued"],
  searchable: true, sortable: true, filter: { fieldId: "region", column: 0 } };
const dashboard = { version: 2, title: "Release readiness", summary: "Compare regional checks and prepare a handoff for the next review.", blocks: [
  { type: "metrics", items: [{ label: "Checks passed", value: 46, detail: "Across three regions" },
    { label: "Queued", value: 12, detail: "Awaiting review" }, { label: "Ready", value: "79%", detail: "Of all checks" }] },
  { type: "tabs", id: "review", tabs: [
    { id: "overview", label: "Overview", blocks: [chart] },
    { id: "runs", label: "Check runs", blocks: [table] },
    { id: "notes", label: "Review notes", blocks: [
      { type: "timeline", title: "Review sequence", items: [{ label: "Validation", status: "done" }, { label: "Regional review", status: "active" }] },
      { type: "section", id: "evidence", title: "Review output", blocks: [{ type: "diff", text: "- Pending\n+ Ready" }] },
      { type: "group", title: "Alternatives", blocks: [{ type: "comparison", title: "Review path", options: ["Routine", "Escalate"],
        features: [{ label: "Owner", values: ["Regional team", "Release lead"] }] },
      { type: "chart", chart: "line", title: "Trend", categories: ["Monday", "Tuesday"], series: [{ label: "Passed", values: [-1, 2] }] },
      { type: "chart", chart: "scatter", title: "Samples", series: [{ label: "Sample", values: [[-1, 2], [3, 2]] }] }] },
    ] },
  ] },
  { type: "form", id: "handoff", title: "Prepare handoff", submitLabel: "Add to draft", fields: [
    { type: "text", id: "owner", label: "Owner", required: true },
    { type: "select", id: "region", label: "Region", options: [{ value: "North", label: "North team" }, { value: "West", label: "West team" }], default: "North" },
    { type: "number", id: "count", label: "Review count", min: 1, max: 10, step: 2, default: 3 },
    { type: "date", id: "date", label: "Review date", default: "2026-12-10" },
    { type: "slider", id: "priority", label: "Priority", min: 0, max: 10, step: 2, default: 4 },
    { type: "toggle", id: "details", label: "Include details", required: true, default: false },
    { type: "multiselect", id: "channels", label: "Channels", options: [{ value: "ops", label: "Operations" }, { value: "qa", label: "Quality" }] },
  ] },
  { type: "preview", fieldId: "region", label: "Assigned to", visibleWhen: { fieldId: "details", op: "eq", value: true } },
  { type: "choices", label: "Review order", options: ["Start in the north", "Start in the west"] },
] };

const chrome = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");

test.skipIf(!chrome || typeof Bun.WebView !== "function")("v2 inline transcript edits, views and reloads locally; only valid submit appends to the active draft", async () => {
  expect(parseGenuiSurface(dashboard)?.version).toBe(2);
  const bundle = await Bun.build({ entrypoints: ["src/web/transcript.ts", "src/web/composer-drafts.ts"], target: "browser" });
  if (!bundle.success || bundle.outputs.length !== 2) throw new Error("Transcript browser fixture did not bundle");
  const scripts = new Map(bundle.outputs.map(script => [script.path.replace(/^.*\//u, "/"), script]));
  const unexpected: string[] = [];
  let watching = false;
  using server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const path = new URL(request.url).pathname;
    if (watching && path !== "/favicon.ico") unexpected.push(`${request.method} ${path}`);
    const script = scripts.get(path);
    if (script) return new Response(script, { headers: { "Content-Type": "text/javascript" } });
    if (["/styles.css", "/workbench.css", "/tool-ledger.css"].includes(path)) return new Response(Bun.file(`public${path}`));
    if (path !== "/" || request.method !== "GET") {
      return new Response(null, { status: 404 });
    }
    return new Response(`<!doctype html><html lang="en" data-theme="light"><meta name="viewport" content="width=device-width,initial-scale=1">
      <link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/workbench.css"><link rel="stylesheet" href="/tool-ledger.css">
      <main class="main"><div id="conversation"><div id="transcript" class="transcript" tabindex="-1"><div class="conversation">
        <section id="active-session"><div class="messages" id="messages"></div><p hidden></p></section>
      </div></div></div></main>
      <form id="composer-fixture" class="row" hidden><textarea aria-label="Draft"></textarea><button type="submit">Send</button></form>
      <script>localStorage.setItem('omo-web-language', 'en');</script>
      <script type="module">
        import { Transcript } from "/transcript.js";
        import { restoreComposerDraft, saveComposerDraft } from "/composer-drafts.js";
        window.Transcript = Transcript;
        window.restoreComposerDraft = restoreComposerDraft;
        window.saveComposerDraft = saveComposerDraft;
      </script>`,
    { headers: { "Content-Type": "text/html; charset=utf-8" } });
  } });
  await using browser = new Bun.WebView({ backend: { type: "chrome", path: chrome ?? undefined, url: false }, width: 1440, height: 850 });
  const run = <T>(body: string) => browser.evaluate<T>(`(() => { ${body} })()`);
  const ready = () => browser.evaluate("document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))");
  const mount = async () => {
    watching = false;
    await browser.navigate(server.url.href);
    await browser.evaluate(`window.Transcript ? true : new Promise(resolve => addEventListener("load", () => resolve(true), { once: true }))`);
    await run(`
      window.attempts = [];
      window.sends = 0;
      window.activateDraft = id => window.restoreComposerDraft(id) || 'Existing ' + id + ' draft';
      window.draft = document.querySelector('textarea');
      document.querySelector('#composer-fixture').onsubmit = event => { window.sends++; event.preventDefault(); };
      window.view = new window.Transcript(document.querySelector('#messages'), document.querySelector('#transcript'),
        document.querySelector('main p'), false, 'web', undefined, (id, value) => {
          window.attempts.push(id);
          if (window.session !== id) return false;
          const next = window.activateDraft(id) + ${JSON.stringify("\n\n")} + value;
          window.saveComposerDraft(id, next);
          window.draft.value = next;
          return true;
        });
    `);
    watching = true;
  };
  const paint = async (session = "alpha", payload: unknown = dashboard, id = "rich-dashboard", saved = true) => {
    const name = "render_genui";
    const content = [{ type: "text", text: "Readable review fallback" }];
    const messages = [{ key: "call", message: { role: "assistant", content: [{ type: "toolCall", name, id }] } }];
    const result = { key: `result:${id}`, message: { role: "toolResult", toolCallId: id, toolName: name, isError: false, genui: payload, content } };
    const traces = [[id, { id, name, stage: "done", genui: payload, output: content }]];
    await run(`window.session = ${JSON.stringify(session)}; window.draft.value = window.activateDraft(window.session);
      window.view.render(${JSON.stringify(saved ? [...messages, result] : messages)}, "", new Map(${JSON.stringify(traces)}),
        false, undefined, undefined, window.session);`);
    await ready();
  };
  const click = (selector: string) => run(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const edit = (selector: string, value: string) => run(`const field = document.querySelector(${JSON.stringify(selector)});
    field.value = ${JSON.stringify(value)}; field.dispatchEvent(new Event('input', { bubbles: true }));`);
  const visibleRuns = () => run<string[]>(`return [...document.querySelectorAll('.genui-card [role="tabpanel"]:not([hidden]) .genui-results-table tbody tr')]
    .map(row => row.cells[2].textContent);`);
  const current = () => run(`return { owner: document.querySelector('.genui-card input[name="owner"]').value,
    tab: document.querySelector('.genui-card [aria-selected="true"]').textContent,
    choice: document.querySelector('.genui-card [aria-pressed="true"]')?.textContent.trim() ?? '',
    region: document.querySelector('.genui-card select[name="region"]').value };`);

  await mount();
  await paint("alpha", dashboard, "rich-dashboard", false);
  const evidence = process.env.OMO_GENUI_RICH_EVIDENCE;
  if (evidence && process.env.OMO_GENUI_BASELINE === "1") {
    await Bun.write(`${evidence}/before-v2.png`, await browser.screenshot());
  }
  expect(await run(`return document.querySelector('.genui-card .genui-metrics dd')?.textContent;`)).toBe("46");
  expect(await run(`return !!document.querySelector('.genui-card svg') &&
    document.querySelector('.genui-card details').textContent.includes('Queued');`)).toBe(true);
  await click('.genui-card .genui-figure summary');
  expect(await run(`return [...document.querySelectorAll('.genui-card .genui-figure details[open] tbody tr:first-child > *')]
    .map(cell => cell.textContent);`)).toEqual(["North", "18", "2"]);
  await click('.genui-card .genui-figure summary');

  for (const theme of ["light", "dark"]) for (const width of [1440, 390, 320]) {
    await browser.resize(width, 850);
    await run(`document.documentElement.dataset.theme = '${theme}'; document.querySelector('.genui-card').scrollIntoView();`);
    await ready();
    if (evidence) await Bun.write(`${evidence}/${theme}-${width}.png`, await browser.screenshot());
    await click('.genui-card [role="tab"]:nth-child(2)');
    await ready();
    expect(await run(`const table = document.querySelector('.genui-card [role="tabpanel"]:not([hidden]) .genui-table-scroll');
      return { page: document.documentElement.scrollWidth > innerWidth,
        transcript: document.querySelector('#transcript').scrollWidth > document.querySelector('#transcript').clientWidth,
        table: table.scrollWidth > table.clientWidth,
        touch: document.querySelector('.genui-card [role="tab"]').getBoundingClientRect().height >= 44 };`)).toEqual({
      page: false, transcript: false, table: width !== 1440, touch: true,
    });
    if (evidence) {
      await run(`document.querySelector('.genui-card [role="tablist"]').scrollIntoView();`);
      await ready();
      await Bun.write(`${evidence}/${theme}-${width}-table.png`, await browser.screenshot());
      await run(`document.querySelector('.genui-card .genui-form').scrollIntoView();`);
      await ready();
      await Bun.write(`${evidence}/${theme}-${width}-form.png`, await browser.screenshot());
    }
    await click('.genui-card [role="tab"]:first-child');
  }

  await run(`const tab = document.querySelector('.genui-card [role="tab"]'); tab.focus();
    tab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));`);
  expect(await run(`return document.activeElement.textContent;`)).toBe("Check runs");
  expect(await visibleRuns()).toEqual(["2", "18"]);
  await click('.genui-card .genui-table-scroll th:nth-child(3) button');
  await click('.genui-card .genui-table-scroll th:nth-child(3) button');
  expect(await visibleRuns()).toEqual(["18", "2"]);
  await edit('.genui-card input[type="search"]', "sandbox");
  expect(await visibleRuns()).toEqual(["2"]);
  await edit('.genui-card input[type="search"]', "");
  await click('.genui-card .genui-table-scroll tbody summary');
  expect(await run(`return document.querySelector('.genui-card .genui-table-scroll tbody details[open]').textContent;`)).toContain("North review is ready");
  await click('.genui-card [role="tab"]:nth-child(3)');
  await click('.genui-card [role="tabpanel"]:not([hidden]) summary');
  expect(await run(`const panel = document.querySelector('.genui-card [role="tabpanel"]:not([hidden])');
    return { diff: panel.querySelector('details[open] code').textContent,
      timeline: panel.querySelector('li[data-status="active"]').innerText,
      line: panel.querySelectorAll('svg polyline').length, scatter: panel.querySelectorAll('svg circle').length };`)).toEqual({
    diff: "- Pending\n+ Ready", timeline: "Regional review\nIn progress", line: 1, scatter: 4,
  });
  await click('.genui-card [role="tab"]:nth-child(2)');
  await edit('.genui-card select[name="region"]', "West");
  expect(await visibleRuns()).toEqual(["12"]);
  await click('.genui-card input[name="details"]');
  expect(await run(`return document.querySelector('.genui-preview').innerText;`)).toContain("West team");
  await click('.genui-card input[name="channels"][value="ops"]');
  await click('.genui-card .genui-choice:nth-child(2)');
  await click('.genui-card button[type="submit"]');
  await edit('.genui-card input[name="owner"]', "Morgan");
  await edit('.genui-card input[name="count"]', "4");
  await click('.genui-card button[type="submit"]');
  expect(await run(`return [window.draft.value, window.attempts, window.sends];`)).toEqual(["Existing alpha draft", [], 0]);
  await edit('.genui-card input[name="count"]', "5");
  await run(`window.owner = document.querySelector('.genui-card input[name="owner"]'); window.owner.focus();`);
  await paint();
  expect(await run(`return document.activeElement === window.owner && window.owner.isConnected;`)).toBe(true);
  await click('.genui-card button[type="submit"]');
  const submitted = "Existing alpha draft\n\nForm: Prepare handoff\nOwner: Morgan\nRegion: West team\nReview count: 5\nReview date: 2026-12-10\nPriority: 4\nInclude details: Yes\nChannels: Operations";
  expect(await run(`return [window.draft.value, window.attempts, window.sends];`)).toEqual([
    submitted, ["alpha"], 0,
  ]);
  const edited = { owner: "Morgan", tab: "Check runs", choice: "Start in the west", region: "West" };
  const initial = { owner: "", tab: "Overview", choice: "", region: "North" };
  expect(await current()).toEqual(edited);
  await paint("beta");
  expect(await current()).toEqual(initial);
  expect(await run(`return window.draft.value;`)).toBe("Existing beta draft");
  await paint("alpha", dashboard, "another-call");
  expect(await current()).toEqual(initial);
  await paint("alpha", { ...dashboard, summary: "Revised review checks" });
  expect(await current()).toEqual(initial);
  expect(await run(`return window.draft.value;`)).toBe(submitted);
  await mount();
  await paint();
  expect(await current()).toEqual(edited);
  expect(await run(`return { checked: document.querySelector('.genui-card input[value="ops"]').checked,
    draft: window.draft.value, submits: window.attempts, sends: window.sends };`)).toEqual({
    checked: true, draft: submitted, submits: [], sends: 0,
  });
  await run(`const key = Object.keys(localStorage).find(key => key.startsWith('omo-web-genui:v2:["alpha","rich-dashboard",') &&
      JSON.parse(localStorage.getItem(key)).values.owner === 'Morgan');
    const saved = JSON.parse(localStorage.getItem(key));
    saved.values = { owner: 4, region: 'undeclared' };
    for (const path in saved.local) saved.local[path] = { invalid: true };
    localStorage.setItem(key, JSON.stringify(saved));`);
  await mount();
  await paint();
  expect(await current()).toEqual(initial);
  expect(await run(`return [window.draft.value, window.attempts, window.sends];`)).toEqual([submitted, [], 0]);
  await edit('.genui-card input[name="owner"]', "Riley");
  await click('.genui-card button[type="submit"]');
  expect(await run(`return [window.draft.value.split(${JSON.stringify("\n")}).at(-1), window.attempts, window.sends];`))
    .toEqual(["Include details: No", ["alpha"], 0]);
  await exerciseGenuiCatalog({ browser, mount, paint, ready, run }, evidence);
  expect(unexpected).toEqual([]);
}, 45_000);
