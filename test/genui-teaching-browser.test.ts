import { expect, test } from "bun:test";
import { genuiV2Fallback } from "../native/web-genui-v2-fallback.mjs";
import { parseGenuiV2Surface } from "../native/web-genui-v2.mjs";
import { teachingCatalog } from "./genui-teaching-fixture.ts";

const chrome = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");
const evidence = process.env.OMO_GENUI_TEACHING_EVIDENCE;
const variants = ["math", "derivation", "flowchart", "algorithm-trace", "quiz", "flashcard"];
const block = (type: string) => `.genui-lesson[data-lesson=${type}]`;

test.skipIf(!chrome || typeof Bun.WebView !== "function")("Chrome explores and reloads the Teaching Lab without a submission or network write", async () => {
  const build = await Bun.build({ entrypoints: ["src/web/transcript.ts"], target: "browser" });
  if (!build.success || build.outputs.length !== 1) throw new Error("Teaching transcript did not bundle");
  const requests: string[] = [];
  using server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const path = new URL(request.url).pathname;
    requests.push(`${request.method} ${path}`);
    if (request.method !== "GET") return new Response(null, { status: 405 });
    if (path === "/transcript.js") return new Response(build.outputs[0], { headers: { "Content-Type": "text/javascript" } });
    if (["/styles.css", "/workbench.css", "/tool-ledger.css"].includes(path)) return new Response(Bun.file(`public${path}`));
    if (path !== "/") return new Response(null, { status: 404 });
    return new Response(`<!doctype html><html lang="en" data-theme="light"><meta name="viewport" content="width=device-width,initial-scale=1">
      <link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/workbench.css"><link rel="stylesheet" href="/tool-ledger.css">
      <main class="main"><div id="conversation"><div id="transcript" class="transcript" tabindex="-1"><div class="conversation">
        <section id="active-session"><div class="messages" id="messages"></div><p hidden></p></section>
      </div></div></div></main>
      <form id="composer-fixture" hidden><textarea aria-label="Draft">Leave this draft alone.</textarea><button type="submit">Send</button></form>
      <script>localStorage.setItem('omo-web-language', 'en');</script>
      <script type="module">
        import { Transcript } from '/transcript.js';
        window.attempts = 0; window.submits = 0;
        document.querySelector('#composer-fixture').addEventListener('submit', event => { event.preventDefault(); window.submits++; });
        window.view = new Transcript(document.querySelector('#messages'), document.querySelector('#transcript'),
          document.querySelector('main p'), false, 'web', undefined, () => { window.attempts++; return true; });
      </script>`, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  } });
  await using browser = new Bun.WebView({ backend: { type: "chrome", path: chrome ?? undefined, url: false }, width: 1440, height: 850 });
  const run = <T>(source: string) => browser.evaluate<T>(`(() => {${source}})()`);
  const ready = () => browser.evaluate("document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))");
  const mount = async () => {
    await browser.navigate(server.url.href);
    await browser.evaluate(`window.view ? true : new Promise(resolve => addEventListener('load', () => resolve(true), { once: true }))`);
  };
  const expected = parseGenuiV2Surface(teachingCatalog);
  const fallback = expected ? genuiV2Fallback(expected) : "Readable lesson fallback";
  const paint = async (session = "lab", payload: unknown = teachingCatalog, callId = "lesson", live = false) => {
    const name = "render_genui";
    const content = [{ type: "text", text: fallback }];
    const call = { key: "call", message: { role: "assistant", content: [{ type: "toolCall", name, id: callId }] } };
    const result = { key: "result", message: { role: "toolResult", toolCallId: callId, toolName: name, isError: false, genui: payload, content } };
    const trace = { id: callId, name, stage: "done", genui: payload, output: content };
    await run(`window.view.render(${JSON.stringify(live ? [call] : [call, result])}, '', new Map(${JSON.stringify([[callId, trace]])}),
      false, undefined, undefined, ${JSON.stringify(session)});`);
    await ready();
  };
  const scroll = (selector: string) => run(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'start'});`);
  const click = async (selector: string) => { await scroll(selector); await browser.click(selector); };
  const focus = (selector: string) => run(`document.querySelector(${JSON.stringify(selector)}).focus();`);
  const capture = async (name: string, selector: string) => {
    if (!evidence) return;
    await scroll(selector);
    await ready();
    await Bun.write(`${evidence}/${name}.png`, await browser.screenshot());
  };
  const snapshot = () => run(`return {
    math: document.querySelectorAll('.genui-lesson math').length,
    step: document.querySelector('${block("derivation")} select')?.value,
    node: document.querySelector('${block("flowchart")} button[aria-pressed=true]')?.dataset.node,
    frame: document.querySelector('${block("algorithm-trace")} input')?.value,
    code: document.querySelector('${block("algorithm-trace")} [aria-current=step] code')?.textContent,
    result: document.querySelector('${block("quiz")} [role=status]')?.textContent,
    reveal: document.querySelector('${block("flashcard")} details')?.open,
  };`);

  await mount();
  await paint("lab", teachingCatalog, "lesson", true);
  const defaults = { math: 2, step: "0", node: "opened", frame: "0", code: "mid ← floor((lo + hi) / 2)", result: "", reveal: false };
  expect(await snapshot()).toEqual(defaults);
  const navigationEnd = requests.length;
  const derivation = block("derivation"), flow = block("flowchart"), trace = block("algorithm-trace");
  const quiz = block("quiz"), card = block("flashcard");
  for (const theme of ["light", "dark"]) for (const width of [320, 390, 1440]) {
    await browser.cdp("Emulation.setDeviceMetricsOverride", { width, height: 850, mobile: width < 760, deviceScaleFactor: 2 });
    await run(`document.documentElement.dataset.theme = ${JSON.stringify(theme)};`);
    for (const type of variants) {
      await scroll(block(type));
      await ready();
      expect(await run(`const root = document.querySelector('${block(type)}'); const transcript = document.querySelector('#transcript');
        return { page: document.documentElement.scrollWidth <= innerWidth,
          transcript: transcript.scrollWidth <= transcript.clientWidth, block: root.scrollWidth <= root.clientWidth,
          touch: [...root.querySelectorAll('button,input,select,summary')].filter(x => x.getClientRects().length)
            .every(x => x.getBoundingClientRect().height >= 44), links: root.querySelectorAll('a,img,iframe,script').length };`))
        .toEqual({ page: true, transcript: true, block: true, touch: true, links: 0 });
      await capture(`${theme}-${width}-${type}`, block(type));
    }
    expect(await run(`const root = document.querySelector('${flow}');
      const diagram = root.querySelector('svg.genui-flow-diagram');
      if (!diagram) return null;
      const box = diagram.getBoundingClientRect();
      const edges = [...diagram.querySelectorAll('.genui-flow-link')];
      return { fits: box.width <= root.clientWidth, content: diagram.querySelectorAll('.genui-flow-shape').length,
        directions: edges.map(edge => [edge.dataset.from, edge.dataset.to, edge.dataset.loop === 'true']),
        routes: new Set(edges.map(edge => edge.querySelector('path').getAttribute('d'))).size,
        arrows: edges.every(edge => !!edge.querySelector('polygon')),
        labels: [...diagram.querySelectorAll('.genui-flow-edge-label')].map(label => label.textContent),
        exact: [...root.querySelectorAll('.genui-flow-exits li')].map(item => item.textContent) };`)).toEqual({
      fits: true, content: 4, directions: [["opened", "check", false], ["check", "merge", false],
        ["check", "fix", false], ["fix", "check", true]], routes: 4, arrows: true,
      labels: ["Pass", "Fail", "↺ Rerun"],
      exact: ["→ 2. Checks pass?", "Pass → 4. Ready to merge", "Fail → 3. Fix failures", "Rerun → 2. Checks pass?"],
    });
    expect(await run(`return getComputedStyle(document.querySelector('${flow} .genui-flow-map')).gridTemplateColumns.split(' ').length;`))
      .toBe(width < 760 ? 1 : 2);
    expect(await run(`return [['check', 'Checks'], ['fix', 'failures']].map(([id, word]) => {
      const label = document.querySelector('${flow} button[data-node=' + id + '] .plain');
      const text = label.firstChild;
      const start = text.textContent.indexOf(word);
      const range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, start + word.length);
      return [...range.getClientRects()].map(rect => rect.height);
    }).map(lines => lines.length === 1 && lines[0] > 0);`)).toEqual([true, true]);
    await click(`${flow} button[data-node=check]`);
    expect(await run(`return document.querySelector('${flow} .genui-flow-shape[data-selected=true]')?.dataset.node;`)).toBe("check");
    await capture(`${theme}-${width}-flowchart-connected`, flow);
    await capture(`${theme}-${width}-flowchart-decision`, `${flow} .genui-lesson-work`);
    await click(`${flow} button[data-edge=fix]`);
    expect(await snapshot()).toMatchObject({ node: "fix" });
    expect(await run(`return [document.querySelector('${flow} .genui-flow-shape[data-selected=true]')?.dataset.node,
      document.querySelector('${flow} .genui-flow-current')?.textContent, document.activeElement.dataset.node];`))
      .toEqual(["fix", "3. Fix failures", "fix"]);
    await click(`${flow} button[data-node=opened]`);
    const next = `${trace} .genui-lesson-next`;
    const previous = `${trace} .genui-lesson-previous`;
    const size = (selector: string) => run(`const { width, height } = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [width, height];`);
    const previousSize = await size(previous);
    await click(next);
    expect(await snapshot()).toMatchObject({ frame: "1", code: "if a[mid] < target: lo ← mid + 1" });
    expect(await size(previous)).toEqual(previousSize);
    await click(previous);
  }
  await click(`${derivation} .genui-lesson-next`);
  await focus(`${derivation} select`);
  await browser.press("End");
  expect(await run(`return document.querySelector('${derivation} math').textContent;`)).toContain("2x");
  await click(`${flow} button[data-node=check]`);
  await focus(`${flow} button[data-edge=fix]`);
  await browser.press("Enter");
  expect(await snapshot()).toMatchObject({ node: "fix" });
  expect(await run(`return document.activeElement.dataset.node;`)).toBe("fix");
  await click(`${flow} button[data-edge=check]`);
  await focus(`${flow} button[data-edge=merge]`);
  await browser.press("Space");
  await click(`${trace} .genui-lesson-next`);
  await focus(`${trace} input[type=range]`);
  await browser.press("End");
  expect(await run(`return document.querySelector('${trace} dl').innerText;`)).toContain("11");
  await click(`${quiz} button[data-answer=three]`);
  expect(await snapshot()).toMatchObject({ result: expect.stringContaining("Not quite") });
  await focus(`${quiz} button[data-answer=six]`);
  await browser.press("Enter");
  await focus(`${card} summary`);
  await browser.press("Enter");
  const edited = { math: 2, step: "2", node: "merge", frame: "2", code: "if a[mid] = target: return mid",
    result: "Correct. The slope is 2x, so at x = 3 it equals 6.", reveal: true };
  expect(await snapshot()).toEqual(edited);
  for (const type of variants.slice(1)) await capture(`edited-${type}`, block(type));
  expect(requests.slice(navigationEnd)).toEqual([]);
  expect(await run(`return [window.attempts, window.submits, document.querySelector('textarea').value, document.querySelectorAll('.genui-lesson [type=submit]').length];`))
    .toEqual([0, 0, "Leave this draft alone.", 0]);

  await paint("other");
  expect(await snapshot()).toEqual(defaults);
  await paint("lab", teachingCatalog, "another-call");
  expect(await snapshot()).toEqual(defaults);
  await paint("lab", { ...teachingCatalog, summary: "A different payload" });
  expect(await snapshot()).toEqual(defaults);
  await mount();
  await paint();
  expect(await snapshot()).toEqual(edited);
  expect(await run(`return [document.querySelector('${flow} .genui-flow-shape[data-selected=true]')?.dataset.node,
    document.querySelector('${flow} .genui-flow-current')?.textContent];`)).toEqual(["merge", "4. Ready to merge"]);
  const [formula] = teachingCatalog.blocks;
  await paint("lab", { ...teachingCatalog, blocks: [{ ...formula, latex: String.raw`\badCommand{` }] });
  expect(await run(`return document.querySelector('${block("math")} code')?.textContent;`)).toBe(String.raw`\badCommand{`);
  await capture("invalid-math-source", block("math"));
  await browser.cdp("Emulation.setDeviceMetricsOverride", { width: 320, height: 850, mobile: true, deviceScaleFactor: 2 });
  await paint("lab", { ...teachingCatalog, blocks: [{ ...formula, latex: "x+".repeat(50) + "x" }] });
  const mathRegion = `${block("math")} [role=region]`;
  await focus(mathRegion);
  await browser.press("End");
  expect(await run(`const region = document.querySelector('${mathRegion}');
    return [document.activeElement === region, region.scrollWidth > region.clientWidth, document.documentElement.scrollWidth <= innerWidth,
      [...region.querySelectorAll('math annotation')].map(x => x.textContent).join('').length];`)).toEqual([true, true, true, 101]);
  await capture("light-320-long-math", block("math"));
  await paint("lab", { ...teachingCatalog, blocks: [{ ...formula, latex: String.raw`\href{/api/messages}{Click}` }] });
  expect(await run(`return !!document.querySelector('.genui-card');`)).toBe(false);
  expect(requests.filter(request => request.startsWith("POST "))).toEqual([]);
}, 90_000);
