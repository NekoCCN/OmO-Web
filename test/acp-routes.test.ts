import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Wire } from "../src/web/dom.ts";
import type { createAcpRoutes } from "../src/web/acp-routes.ts";

const chrome = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");
const browserTest = test.skipIf(!chrome || typeof Bun.WebView !== "function");
const otherModel = `provider/${"unbroken-long-id".repeat(7)}`;

function fixture(create: typeof createAcpRoutes, otherModel: string) {
  const host = document.querySelector<HTMLElement>("#routes");
  if (!host) throw new Error("Missing fixture host");
  const category = { kind: "native", section: "categories", name: "Research and review", primary: "openai/native-model" };
  const role = { kind: "native", section: "agents", name: "Research and review", primary: "anthropic/native-model" };
  const disabled = { kind: "native", section: "agents", name: "Legacy reviewer", status: "disabled", missing: true,
    acpBackendEnabled: false, acpIncompatibility: "This native route is disabled or missing.",
    acpBinding: { backend: "external-disabled", model: "old/model", reasoning: "high" } };
  const calls: { surface: string; input: Wire; signal?: AbortSignal }[] = [];
  const saved = new Map<string, unknown>([[disabled.name, disabled.acpBinding]]);
  let availability: "ready" | "busy" = "ready";
  let holdList: (() => void) | undefined;
  let failList = false;
  let rejectWrite = false;
  let wrongModel = false;
  const panel = create(host, {
    availability: () => availability,
    async request(surface, input, signal) {
      calls.push({ surface, input, signal });
      if (surface === "backends" && input.action === "list") return { agents: [
        { role: "external-codex", backend: "codex", enabled: true, managedModel: "not-for-route-picker" },
        { role: "external-disabled", backend: "disabled", enabled: false },
      ] };
      if (surface !== "routes") throw new Error("Unexpected surface");
      if (input.action === "list") {
        if (failList) throw new Error("Manifest unavailable");
        if (holdList) await new Promise<void>(resolve => { holdList = resolve; });
        return { routes: [category, role, { ...disabled, acpBinding: saved.get(disabled.name) }] };
      }
      const route = input.section === "categories" ? category : input.name === disabled.name ? disabled : role;
      if (input.action === "show") return { ...route, reasoning: "minimal", acpBinding: saved.get(route.name) ?? null };
      if (input.action === "probe") return {
        kind: "native", section: route.section, name: route.name,
        acpBinding: { backend: input.backend, model: input.model ?? null },
        supportsModelOverride: true, supportsReasoningOverride: true,
        health: { status: "ready", model: { selected: wrongModel ? "other/model" : input.model ?? "provider/default",
          match: input.model && !wrongModel ? "advertised" : "unknown",
          choices: [{ id: "provider/precise-model", label: "Precision model" }, { id: otherModel, label: "Other model" }] },
        ...(input.model ? { reasoning: { selected: "low", choices: [{ id: "low", label: "Low" }, { id: "high", label: "High" }] } } : {}) },
      };
      if (input.action !== "set" || input.confirm !== true) throw new Error("Unexpected route request");
      if (rejectWrite) throw new Error("Configuration changed; no configuration was saved.");
      saved.set(route.name, input.value);
      return { kind: "native", section: route.section, name: route.name, acpBinding: input.value, changed: true, scope: "next_staged_runtime" };
    },
  });
  return { ...panel, calls,
    busy(on: boolean) { availability = on ? "busy" : "ready"; panel.sync(); },
    hold() { holdList = () => {}; }, release() { const release = holdList; holdList = undefined; release?.(); },
    fail(on: boolean) { failList = on; }, reject(on: boolean) { rejectWrite = on; }, mismatch() { wrongModel = true; },
  };
}

async function testPage(run: (browser: Bun.WebView) => Promise<void>, width = 390, dark = false) {
  const build = await Bun.build({ entrypoints: ["./src/web/acp-routes.ts"], target: "browser" });
  const [entry] = build.outputs;
  if (!entry) throw new Error("ACP routes browser entry was not built");
  using server = Bun.serve({ hostname: "127.0.0.1", port: 0, routes: {
    "/": new Response(`<!doctype html><html lang="en" data-theme="${dark ? "dark" : "light"}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
       <link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/workbench.css"><link rel="stylesheet" href="/acp-placement.css">
      <div class="workspace" data-rail-collapsed><main aria-label="Workspace"></main><dialog id="details-dialog" aria-labelledby="details-title">
        <header class="details-toolbar"><h2 id="details-title">Run details</h2></header>
        <div class="runtime-index" role="tablist" aria-label="Session runtime views"><button class="button" role="tab" aria-label="Agents" aria-selected="true">
          <svg class="icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><use href="/icons.svg#agents"/></svg><span>Agents</span></button></div>
        <div id="details-scroll" class="details-scroll"><div class="runtime-panel stack"><div id="routes"></div></div></div>
      </dialog></div><script type="module" src="/fixture.js"></script>`,
      { headers: { "Content-Type": "text/html" } }),
    "/styles.css": Bun.file("public/styles.css"), "/workbench.css": Bun.file("public/workbench.css"),
    "/acp-placement.css": Bun.file("public/acp-placement.css"), "/icons.svg": Bun.file("public/icons.svg"),
     "/entry.js": new Response(entry, { headers: { "Content-Type": "text/javascript" } }),
    "/fixture.js": new Response(`localStorage.setItem("omo-web-language", "en");
      const { createAcpRoutes } = await import("/entry.js");
      document.querySelector('dialog').${width < 500 ? "showModal" : "show"}();
      window.panel = (${fixture.toString()})(createAcpRoutes, ${JSON.stringify(otherModel)});`,
      { headers: { "Content-Type": "text/javascript" } }),
  } });
  await using browser = new Bun.WebView({ backend: { type: "chrome", path: chrome ?? undefined, url: false }, width, height: width < 500 ? 740 : 900 });
  await browser.navigate(server.url.href);
  await wait(browser, "window.panel");
  await run(browser);
}

const quoted = JSON.stringify;
const buttons = `Array.from(document.querySelectorAll('#routes button')).filter(b => !b.closest('[hidden]'))`;
const match = (text: string) => `${buttons}.find(b => b.textContent.trim().startsWith(${quoted(text)}))`;
const text = (value: string) => `document.querySelector('#routes').textContent.includes(${quoted(value)})`;
const calls = (browser: Bun.WebView) => browser.evaluate<readonly { surface: string; input: Wire }[]>("panel.calls.map(({surface,input}) => ({surface,input}))");
const writes = async (browser: Bun.WebView) => (await calls(browser)).filter(call => call.input.action === "set").map(call => call.input);
const target = { kind: "native", section: "categories", name: "Research and review" };
const change = (forRoute: Wire, value: unknown) => ({ action: "set", ...forRoute, field: "acpBinding", value, confirm: true });

function wait(browser: Bun.WebView, condition: string) {
  return browser.evaluate(`new Promise((resolve, reject) => {
    let deadline = performance.now() + 4000;
    function check() {
      if (${condition}) return resolve(true);
      if (performance.now() > deadline) return reject(Error(${quoted(`Missing state: ${condition}`)}));
      requestAnimationFrame(check);
    }
    check();
  })`);
}

async function click(browser: Bun.WebView, label: string) {
  await wait(browser, match(label));
  await browser.evaluate(`${match(label)}.click()`);
}

const routeEdit = (key: string) => `document.querySelector('.acp-routes__page:not([hidden]) [data-acp-choice=${quoted(key)}]')`;
async function openRoute(browser: Bun.WebView, key: string) {
  const edit = routeEdit(key);
  await wait(browser, edit);
  await browser.evaluate(`${edit}.click()`);
}

function filter(browser: Bun.WebView, query: string) {
  return browser.evaluate(`(() => { const input = document.querySelector('#routes .acp-routes__page:not([hidden]) input[type=search]');
    input.focus(); input.value = ${quoted(query)}; input.dispatchEvent(new Event('input', {bubbles: true})); })()`);
}

async function capture(browser: Bun.WebView, frame: string) {
  if (process.env.ACP_ROUTES_CAPTURE) await Bun.write(join(process.env.ACP_ROUTES_CAPTURE, `${frame}.png`), await browser.screenshot());
}

browserTest("searches native categories, probes only the chosen backend and exact model, and saves only after confirmation", async () => {
  await testPage(async browser => {
    expect(await calls(browser)).toEqual([]);
    await browser.evaluate("(() => { panel.busy(true); panel.open(); })()");
    await wait(browser, routeEdit(`categories:${target.name}`));
    expect(await calls(browser)).toEqual([{ surface: "routes", input: { action: "list", kind: "native" } }]);
    await capture(browser, "mobile-list");
    await filter(browser, "category openai");
    expect(await browser.evaluate("[...document.querySelectorAll('[data-route-key]')].map(row => row.dataset.routeKey)"))
      .toEqual([`categories:${target.name}`]);
    await openRoute(browser, `categories:${target.name}`);
    await wait(browser, match("Choose ACP backend"));
    expect((await calls(browser)).at(-1)?.input).toEqual({ action: "show", ...target });
    await click(browser, "Choose ACP backend");
    expect(await wait(browser, match("external-codex"))).toBe(true);
    expect((await calls(browser)).at(-1)).toEqual({ surface: "backends", input: { action: "list" } });
    expect(await browser.evaluate(`!${match("external-disabled")}`)).toBe(true);
    await click(browser, "external-codex");
    await wait(browser, match("Adapter default"));
    expect((await calls(browser)).at(-1)?.input).toEqual({ action: "probe", ...target, backend: "external-codex" });
    await filter(browser, "precision");
    await click(browser, "provider/precise-model");
    await wait(browser, match("high"));
    expect((await calls(browser)).at(-1)?.input).toEqual({ action: "probe", ...target, backend: "external-codex", model: "provider/precise-model" });
    await capture(browser, "mobile-thinking");
    await click(browser, "high");
    await wait(browser, match("Confirm"));
    expect(await writes(browser)).toEqual([]);
    await capture(browser, "mobile-confirm");
    await browser.press("Escape");
    expect(await writes(browser)).toEqual([]);
    expect(await browser.evaluate(`document.activeElement === ${match("high")}`)).toBe(true);
    await click(browser, "high");
    await browser.evaluate(`(() => { (${match("Confirm")}).focus(); panel.busy(true); })()`);
    expect(await browser.evaluate(`document.activeElement === ${match("Confirm")}`)).toBe(true);
    await click(browser, "Confirm");
    expect(await writes(browser)).toEqual([]);
    await browser.evaluate("panel.busy(false)");
    await click(browser, "Confirm");
    await wait(browser, text("Saved · next OmO runtime"));
    expect(await writes(browser)).toEqual([change(target, { backend: "external-codex", model: "provider/precise-model", reasoning: "high" })]);
    expect(await browser.evaluate(`!${match("Insert model reference")}`)).toBe(true);
    await browser.press("Escape");
    expect(await browser.evaluate(`document.activeElement === ${routeEdit(`categories:${target.name}`)} && document.querySelector('#routes input').value === 'category openai'`)).toBe(true);
    await capture(browser, "mobile-saved-list");
  });
});

browserTest("keeps the 320px model picker operable with long IDs, and the adapter default skips Thinking", async () => {
  await testPage(async browser => {
    await browser.evaluate("panel.open()");
    await openRoute(browser, `categories:${target.name}`);
    await click(browser, "Choose ACP backend");
    await click(browser, "external-codex");
    await wait(browser, match(otherModel));
    expect(await browser.evaluate(`(() => {
      const scroller = document.querySelector('#details-scroll');
      const controls = [...document.querySelectorAll('.acp-routes__page:not([hidden]) :is(button,input)')];
      return scroller.clientWidth === scroller.scrollWidth && controls.every(control => {
        const rect = control.getBoundingClientRect(); return rect.height >= 44 && rect.width >= 44 && rect.left >= 0 && rect.right <= innerWidth;
      });
    })()`)).toBe(true);
    await capture(browser, "mobile-320-models-dark");
    await browser.evaluate(`(${match("Adapter default")}).focus()`);
    await browser.press("Enter");
    await wait(browser, match("Confirm"));
    expect((await calls(browser)).filter(call => call.input.action === "probe").map(call => call.input))
      .toEqual([{ action: "probe", ...target, backend: "external-codex" }]);
    expect(await writes(browser)).toEqual([]);
    await click(browser, "Confirm");
    await wait(browser, text("Saved · next OmO runtime"));
    expect(await writes(browser)).toEqual([change(target, { backend: "external-codex", model: null })]);
  }, 320, true);
});

browserTest("clears Thinking and the binding independently on a disabled incompatible role without probing", async () => {
  await testPage(async browser => {
    await browser.evaluate("panel.open()");
    await openRoute(browser, "agents:Legacy reviewer");
    await wait(browser, match("Clear Thinking"));
    await capture(browser, "desktop-incompatible-dark");
    expect(await browser.evaluate(`!${match("Choose ACP backend")} && !${match("Change Thinking")}`)).toBe(true);
    await click(browser, "Clear Thinking");
    expect(await writes(browser)).toEqual([]);
    await click(browser, "Confirm");
    await wait(browser, `${text("Saved · next OmO runtime")} && !${match("Clear Thinking")}`);
    await click(browser, "Clear binding");
    await click(browser, "Confirm");
    await wait(browser, `${text("Saved · next OmO runtime")} && !${match("Clear binding")}`);
    const legacy = { kind: "native", section: "agents", name: "Legacy reviewer" };
    expect(await writes(browser)).toEqual([change(legacy, { backend: "external-disabled", model: "old/model" }), change(legacy, null)]);
    expect((await calls(browser)).map(call => call.input.action)).toEqual(["list", "show", "set", "set"]);
  }, 1440, true);
});

browserTest("distinguishes failed list reads and ignores an aborted late receipt after reopening", async () => {
  await testPage(async browser => {
    await browser.evaluate("(() => { panel.fail(true); panel.open(); })()");
    await wait(browser, text("Manifest unavailable"));
    expect(await browser.evaluate(`!${text("No native routes")}`)).toBe(true);
    await browser.evaluate("(() => { panel.fail(false); panel.hold(); })()");
    await click(browser, "Retry");
    await browser.evaluate("(() => { panel.close(); panel.fail(true); panel.open(); panel.release(); })()");
    await wait(browser, text("Manifest unavailable"));
    expect(await browser.evaluate(`panel.calls[1].signal.aborted && !${routeEdit("agents:Legacy reviewer")}`)).toBe(true);
    await browser.evaluate("panel.close()");
    expect(await browser.evaluate("document.querySelector('#routes').childElementCount")).toBe(0);
  }, 320);
});

browserTest("does not offer unconfirmed Thinking, and a failed save neither mutates the saved view nor replays", async () => {
  await testPage(async browser => {
    await browser.evaluate("(() => { panel.open(); panel.mismatch(); panel.reject(true); })()");
    await openRoute(browser, `categories:${target.name}`);
    await click(browser, "Choose ACP backend");
    await click(browser, "external-codex");
    await click(browser, "provider/precise-model");
    await wait(browser, text("did not confirm the selected model"));
    expect(await browser.evaluate(`!${match("high")}`)).toBe(true);
    await click(browser, "Continue without Thinking");
    await click(browser, "Confirm");
    await wait(browser, text("Configuration changed; no configuration was saved."));
    await browser.evaluate("(() => { panel.busy(true); panel.busy(false); })()");
    expect(await writes(browser)).toEqual([change(target, { backend: "external-codex", model: "provider/precise-model" })]);
    expect(await browser.evaluate(`!${text("Saved · next OmO runtime")}`)).toBe(true);
    await capture(browser, "desktop-refused-light");
  }, 1440);
});
