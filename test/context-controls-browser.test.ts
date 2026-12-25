import { expect, test } from "bun:test";
import { webExtraRequest } from "../src/web-extra-management.ts";

const chrome = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");
const host = "#runtime-context-controls";
const field = `${host} input[type=number]`;

test.skipIf(!chrome || typeof Bun.WebView !== "function")(
  "Overview keeps threshold edits at 320px and shows text shares inside native usage before expansion", async () => {
    const module = await Bun.build({ entrypoints: ["src/web/context-controls.ts", "src/web/details.ts"], target: "browser" });
    const assets = new Map(module.outputs.map(output => [new URL(output.path, "http://localhost/").pathname, output]));
    const calls: [string, string][] = [];
    const overrides = new Map<string, number>();
    let toolBytes = 2048;
    const releasePreview = Promise.withResolvers<void>();
    const previewSent = Promise.withResolvers<void>();
    using app = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
      const path = new URL(request.url).pathname;
      const asset = assets.get(path);
      if (asset) return new Response(asset, { headers: { "content-type": "text/javascript" } });
      if (["/styles.css", "/workbench.css", "/context-controls.css"].includes(path)) return new Response(Bun.file(`public${path}`));
      if (path === "/") return new Response(`<!doctype html><html lang="en" data-theme="dark"><meta name="viewport" content="width=device-width,initial-scale=1">
        <link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/workbench.css"><link rel="stylesheet" href="/context-controls.css">
        <div class="workspace"><aside class="sidebar"></aside><main></main>
        <dialog id="details-dialog" aria-label="Runtime details"><header class="details-toolbar"><h2 id="details-title">Runtime details</h2></header>
        <div class="runtime-index">${["Overview", "Jobs", "Agents", "DAG", "Todo", "Tools"].map((tab, index) =>
          `<button type="button" class="button button--quiet" aria-selected="${index === 0}" aria-label="${tab}"><svg class="icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><use href="/icons.svg#${["overview", "terminal", "agents", "hud-dag", "hud-todo", "hud-tools"][index]}"/></svg><span>${tab}</span></button>`).join("")}</div>
        <div id="details-scroll" class="details-scroll"><div id="runtime-metrics" class="runtime-panel stack" tabindex="0">
        <section id="runtime-context-controls" hidden></section></div></div></dialog></div>
        <script type="module">
          localStorage.setItem("omo-web-language", new URL(location.href).searchParams.get("locale") ?? "en");
          const { mountContextControls } = await import("/context-controls.js");
          const { projectOverviewContext, renderDetails } = await import("/details.js");
          const host = document.querySelector("#runtime-context-controls");
          const queue = document.createElement("div"), tree = document.createElement("div");
          window.overviewHost = host;
          window.overviewQueue = queue;
          const { sync } = mountContextControls(host, { request: (path, body, signal) => {
            if (body.input.action === "preview") window.previewSignal = signal;
            const held = body.input.action === "preview" && body.input.percent === 57;
            return fetch(path, { method: "POST", body: JSON.stringify(body), signal: held ? undefined : signal }).then(res => res.json())
              .then(result => { if (held) window.oldPreviewDelivered = true; return result; });
          } });
          window.showOverview = (id, availability = "ready", percent = 25, extraManagement, userMessages = 3, composition = false) => {
            const state = { model: { provider: "fixture", id }, autoCompactionEnabled: true,
              contextUsage: percent === null ? undefined : { window: 128000, tokens: percent * 1280, percent } };
            const data = { stats: { userMessages, assistantMessages: 5, toolCalls: 0 } };
            renderDetails(data, state, tree, queue);
            sync({sessionId: id, viewKey: id, availability, extraManagement, composition, ...projectOverviewContext(data, state)});
          };
          const dialog = document.querySelector("dialog");
          window.syncDialog = () => {
            dialog.close();
            if (innerWidth <= 1000) dialog.showModal();
            else dialog.open = true;
          };
          syncDialog();
          showOverview("alpha", "ready", 25, false);
        </script></html>`, { headers: { "content-type": "text/html" } });
      if (path === "/icons.svg") return new Response(Bun.file("public/icons.svg"));
      const id = /^\/api\/sessions\/(alpha|beta|wide|small)\/extra$/u.exec(path)?.[1];
      if (!id || request.method !== "POST") {
        if (request.method === "POST") calls.push([path, request.method]);
        return new Response(null, { status: 404 });
      }
      const parsed = webExtraRequest.safeParse(await request.json());
      if (parsed.success && parsed.data.surface === "context") {
        const messages = Object.fromEntries(["user", "assistant", "toolResult", "branchSummary", "compactionSummary", "custom", "bashExecution"]
          .map(role => [role, { entries: role === "toolResult" ? 4 : 0, textBytes: role === "toolResult" ? toolBytes : 0 }]));
        return Response.json({ ok: true, result: { snapshot: id === "alpha" ? { source: "context", capturedAt: 1700000000000,
          model: { provider: "fixture", id }, systemPrompt: { textBytes: 1024 }, messages, activeTools: 5 } : null } });
      }
      if (!parsed.success || parsed.data.surface !== "auto-compact") return Response.json({ ok: false, code: "invalid_arguments" });
      const input = parsed.data.input;
      calls.push([id, input.action]);
      const model = `fixture/${id}`, window = 128000, baseline = id === "wide" ? 85 : id === "small" ? 39 : 60;
      const summary = (override: number | null) => ({ model, window, baseline, override, limit: window - (override ?? 16384),
        trigger: Math.min(window - (override ?? 16384), baseline * 1280) });
      const current = summary(overrides.get(id) ?? null);
      const envelope = { action: input.action, model, window, scope: "user" };
      if (input.action === "show") return Response.json({ ok: true, result: { ...envelope, ...current } });
      if (input.action === "preview") {
        if (input.percent === 57) { previewSent.resolve(); await releasePreview.promise; }
        return Response.json({ ok: true, result: { ...envelope, current, proposed: summary(window - input.percent * 1280) } });
      }
      if (input.action === "set") overrides.set(id, window - input.percent * 1280);
      else overrides.delete(id);
      return Response.json({ ok: true, result: { ...envelope, changed: true, current: summary(overrides.get(id) ?? null) } });
    } });
    await using browser = new Bun.WebView({ backend: { type: "chrome", path: chrome ?? undefined, url: false }, width: 320, height: 820 });
    const q = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
    const input = q(field);
    const wait = (condition: string) => browser.evaluate(`new Promise((resolve, reject) => {
      const end = performance.now() + 6000;
      function tick() {
        if (${condition}) return resolve(true);
        if (performance.now() > end) return reject(Error(${JSON.stringify(condition)}));
        requestAnimationFrame(tick);
      }
      tick();
    })`);
    const click = async (selector: string) => {
      await browser.evaluate(`${q(selector)}.scrollIntoView({block:"center"})`);
      await browser.click(selector);
    };
    const edit = async (value: string) => {
      await browser.evaluate(`(() => { ${input}.focus(); ${input}.value = ${JSON.stringify(value)}; ${input}.dispatchEvent(new Event("input")); })()`);
    };
    try {
      await browser.navigate(app.url.href);
      await wait(`${q(host)}?.querySelector("meter")?.value === 25`);
      expect(await browser.evaluate(`${q(`${host} .context-compaction`)}?.open`)).toBe(false);
      await click(`${host} .context-compaction summary`);
      expect(await browser.evaluate(`[${q(host)} === window.overviewHost, ${q(host)}.hidden, ${input}.readOnly,
        ${q("#context-status")}.textContent]`)).toEqual([true, false, true, "Threshold settings unavailable."]);
      expect(calls).toEqual([]);
      const evidence = process.env.OMO_CONTEXT_CONTROLS_EVIDENCE;
      if (evidence) {
        await browser.evaluate(`(async () => {
          document.activeElement.blur();
          ${q(host)}.scrollIntoView({block:"start"});
          await document.fonts.ready;
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        })()`);
        await Bun.write(`${evidence}/320-no-extra.png`, await browser.screenshot());
      }
      await browser.evaluate(`showOverview("alpha", "busy")`);
      await wait(`${input}?.value === "60"`);
      expect(await browser.evaluate(`${input}.readOnly`)).toBe(true);
      expect(await browser.evaluate(`[${input}.min, ${input}.max, ${q("#context-current")}.textContent,
        ${q(host)}.innerText.includes("fixture/alpha · User settings")]`))
        .toEqual(["20", "60", "Default 60% · Trigger at 76,800 tokens", true]);
      expect(await browser.evaluate(`[${q(host)} === window.overviewHost,
        ${q(host)}.parentElement.firstElementChild === ${q(host)},
        ${q(host)}.nextElementSibling.classList.contains("runtime-metrics"),
        ${q(host)}.nextElementSibling.nextElementSibling === window.overviewQueue]`)).toEqual([true, true, true, true]);
      expect(await browser.evaluate(`document.querySelector('#runtime-metrics .command-list')`)).toBeNull();
      expect(await browser.evaluate(`${q(host)}.innerText`)).toMatch(/25%[\s\S]*32,000[\s\S]*128,000/);
      expect(await browser.evaluate(`(() => {
        const overview = document.querySelector("#runtime-metrics");
        const readings = [...overview.querySelectorAll("meter")].filter(meter => !meter.hidden && !meter.inert);
        return readings.length === 1 && ${q(host)}.contains(readings[0]) && overview.innerText.split("25%").length === 2;
      })()`)).toBe(true);
      await browser.evaluate(`showOverview("alpha")`);
      const slider = q(`${host} input[type=range]`);
      expect(await browser.evaluate(`${slider}?.value`)).toBe("60");
      await browser.evaluate(`${slider}.focus()`);
      await browser.press("ArrowLeft");
      expect(await browser.evaluate(`${input}.value`)).toBe("59");
      const captureThemes = async (suffix: string) => {
        if (!evidence) return;
        for (const width of [320, 390, 1440]) {
          await browser.resize(width, 820);
          for (const theme of ["dark", "light"]) {
            await browser.evaluate(`(async () => {
              document.documentElement.dataset.theme = "${theme}";
              syncDialog();
              document.activeElement.blur();
              ${q(host)}.scrollIntoView({block:"start"});
              await document.fonts.ready;
              await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            })()`);
            await Bun.write(`${evidence}/${width}-${theme}${suffix}.png`, await browser.screenshot());
          }
        }
        await browser.resize(320, 820);
        await browser.evaluate("syncDialog()");
      };
      await captureThemes("");
      const save = `${host} button[type=submit]`;
      expect(await browser.evaluate(`[${slider}.min, ${slider}.max]`)).toEqual(["20", "60"]);
      await edit("61");
      expect(await browser.evaluate(`${q(save)}.disabled`)).toBe(true);
      await edit("55");
      expect(await browser.evaluate(`${slider}.value`)).toBe("55");
      await browser.evaluate(`(() => {
        window.savedInput = ${input};
        window.overviewHost.after(window.overviewQueue);
        showOverview("alpha", "ready", 26, true, 4);
      })()`);
      expect(await browser.evaluate(`[document.activeElement === window.savedInput, ${input} === window.savedInput, ${input}.value,
        ${q(host)}.querySelector("meter").value]`))
        .toEqual([true, true, "55", 26]);
      await browser.evaluate(`(() => {
        showOverview("alpha", "busy", 27);
      })()`);
      expect(await browser.evaluate(`(() => {
        const actionRow = [...${q(host)}.querySelectorAll(".context-actions button")].map(node => node.getBoundingClientRect());
        const meter = ${q(host)}.querySelector("meter"), fill = ${q(host)}.querySelector(".context-gauge rect");
        return [document.activeElement === window.savedInput, ${input} === window.savedInput, ${input}.value,
          ${input}.readOnly, ${q(save)}.disabled, ${q(host)}.scrollWidth <= ${q(host)}.clientWidth,
          actionRow.every(rect => rect.top === actionRow[0].top && rect.height >= 44), meter.value, fill.getAttribute("width"),
          ${q(host)}.nextElementSibling.nextElementSibling === window.overviewQueue];
      })()`)).toEqual([true, true, "55", true, true, true, true, 27, "27", true]);
      expect(calls).toEqual([["alpha", "show"]]);
      await browser.evaluate(`showOverview("alpha")`);
      await click(`${host} [data-context-preview]`);
      await wait(`${q(host)}.innerText.includes("70,400")`);
      expect(overrides.size).toBe(0);
      await click(save);
      await wait(`${q(host)}.innerText.includes("Threshold saved")`);
      expect(overrides.get("alpha")).toBe(57600);
      expect(await browser.evaluate(`${q("#context-current")}.textContent`)).toBe("Override 55% · Trigger at 70,400 tokens");
      await click(`${host} [data-context-reset]`);
      await wait(`${q(host)}.innerText.includes("Default restored")`);
      expect(overrides.size).toBe(0);
      expect(await browser.evaluate(`${input}.value`)).toBe("60");
      expect(await browser.evaluate(`${q("#context-current")}.textContent`)).toBe("Default 60% · Trigger at 76,800 tokens");
      await browser.evaluate(`showOverview("alpha", "ready", 60)`);
      expect(await browser.evaluate(`[${q(".context-usage")}.dataset.tone,
        ${q(".context-usage-state")}.textContent, ${q(".context-gauge line")}.getAttribute("x1")]`))
        .toEqual(["threshold", "At threshold", "60"]);
      await browser.evaluate(`showOverview("alpha", "ready", 102)`);
      expect(await browser.evaluate(`[${q(".context-usage")}.dataset.tone,
        ${q(".context-usage-state")}.textContent, ${q(".context-gauge rect")}.getAttribute("width")]`))
        .toEqual(["full", "Window full", "100"]);

      await edit("57");
      await click(`${host} [data-context-preview]`);
      await previewSent.promise;
      await browser.evaluate(`showOverview("alpha", "ready", 28, false)`);
      expect(await browser.evaluate(`[window.previewSignal.aborted, ${q(host)} === window.overviewHost,
        ${q(host)}.querySelector("meter").value, ${input}.value, ${input}.readOnly]`)).toEqual([true, true, 28, "", true]);
      await browser.evaluate(`showOverview("beta", "busy", null)`);
      expect(await browser.evaluate(`[window.previewSignal.aborted, ${q(save)}.disabled,
        ${q(host)}.innerText.includes("fixture/alpha"), ${q(host)}.querySelector("meter:not([hidden])") === null]`))
        .toEqual([true, true, false, true]);
      await wait(`${input}.value === "60" && ${input}.readOnly`);
      releasePreview.resolve();
      await browser.evaluate(`showOverview("beta", "ready", null)`);
      await wait(`${input}.value === "60"`);
      await wait("window.oldPreviewDelivered === true");
      const beta = await browser.evaluate<string>(`${q(host)}.innerText`);
      expect(beta).toContain("fixture/beta");
      expect(beta).not.toContain("72,960");
      expect(calls).toEqual([["alpha", "show"], ["alpha", "preview"], ["alpha", "set"], ["alpha", "show"],
        ["alpha", "reset"], ["alpha", "show"], ["alpha", "preview"], ["beta", "show"]]);
      await browser.evaluate(`showOverview("wide")`);
      await wait(`${q("#context-current")}.textContent.includes("Default 85%")`);
      expect(await browser.evaluate(`[${input}.value, ${input}.max, ${slider}.max, ${q(".context-slider-limits")}.textContent]`))
        .toEqual(["80", "80", "80", "20%80%"]);
      for (const [value, disabled] of [["19", true], ["20", false], ["39", false], ["80", false], ["81", true]] as const) {
        await edit(value);
        expect(await browser.evaluate(`[${q(save)}.disabled, ${q("[data-context-preview]")}.disabled]`)).toEqual([disabled, disabled]);
        if (!disabled) expect(await browser.evaluate(`${slider}.value`)).toBe(value);
      }
      await browser.evaluate(`showOverview("small")`);
      await wait(`${input}.value === "39"`);
      expect(await browser.evaluate(`[${input}.max, ${slider}.max]`)).toEqual(["39", "39"]);
      await edit("40");
      expect(await browser.evaluate(`${q(save)}.disabled`)).toBe(true);
      await edit("20");
      await click(save);
      await wait(`${q(host)}.innerText.includes("Threshold saved")`);
      expect(await browser.evaluate(`${q("#context-current")}.textContent`)).toBe("Override 20% · Trigger at 25,600 tokens");
      await click(`${host} .context-compaction summary`);
      await browser.evaluate(`showOverview("alpha", "busy", 25, true, 800, true)`);
      await wait(`${q(".context-legend")}.textContent.includes("2 KiB") && ${input}.value === "60"`);
      await captureThemes("-collapsed");
      const paintedShares = () => browser.evaluate(`(() => {
        const gauge = document.querySelector(".context-usage .context-gauge");
        const parts = [...gauge.querySelectorAll("rect[data-context-tone]")];
        return [Boolean(document.querySelector(".context-composition")),
          new Set(parts.map(part => getComputedStyle(part).fill)).size,
          ...parts.map(part => Math.round(1000 * part.getBoundingClientRect().width / gauge.clientWidth))];
      })()`);
      expect(await paintedShares()).toEqual([false, 2, 83, 167]);
      expect(await browser.evaluate(`${q(".context-usage")}.innerText`)).toMatch(/Text size[\s\S]*System prompt[\s\S]*Tool results/);
      await browser.evaluate(`showOverview("alpha", "busy", 60, true, 800, true)`);
      expect(await paintedShares()).toEqual([false, 2, 200, 400]);
      expect(await browser.evaluate(`${q(".context-gauge line")}.getAttribute("x1")`)).toBe("60");
      await browser.evaluate(`showOverview("alpha", "busy", 25, false, 800, true)`);
      expect(await browser.evaluate(`${q(host)}.innerText`)).not.toContain("Context composition");
      expect(await browser.evaluate(`${q(".context-legend")}.innerText`)).toMatch(/System prompt\s*1 KiB[\s\S]*Tool results\s*2 KiB/);
      expect(await browser.evaluate(`document.querySelectorAll(".context-composition-bar rect").length`)).toBe(2);
      expect(await browser.evaluate(`[...document.querySelectorAll(".context-composition-bar rect")]
        .map(segment => Math.round(Number(segment.getAttribute("width"))))`)).toEqual([33, 67]);
      if (evidence) await Bun.write(`${evidence}/320-composition.png`, await browser.screenshot());
      expect(await browser.evaluate(`${q(host)}.innerText`)).not.toContain("800");
      toolBytes = 1024;
      await browser.evaluate(`showOverview("alpha", "ready", 25, false, 800, true)`);
      await wait(`${q(".context-legend")}.textContent.includes("Tool results 1 KiB")`);
      expect(await paintedShares()).toEqual([false, 2, 125, 125]);
      await browser.evaluate(`showOverview("beta", "busy", 25, false, 900, true)`);
      await wait(`${q(".context-legend")}.childElementCount === 0`);
      expect(await browser.evaluate(`${q(host)}.innerText`)).not.toContain("2 KiB");
      expect(await paintedShares()).toEqual([false, 0]);
      expect(await browser.evaluate(`${q(".context-gauge rect")}.getAttribute("width")`)).toBe("25");
      await browser.navigate(`${app.url.href}?locale=zh-CN`);
      await wait(`typeof showOverview === "function"`);
      await browser.evaluate(`showOverview("alpha", "ready", 25, false, 3, true)`);
      await wait(`${q(".context-usage")}.innerText.includes("工具结果")`);
      expect(await browser.evaluate(`${q(".context-usage")}.innerText`)).toMatch(/文本体积[\s\S]*系统提示[\s\S]*工具结果/);
      expect(await paintedShares()).toEqual([false, 2, 125, 125]);
      if (evidence) await Bun.write(`${evidence}/320-zh.png`, await browser.screenshot());
    } finally {
      releasePreview.resolve();
    }
  }, 30000);
