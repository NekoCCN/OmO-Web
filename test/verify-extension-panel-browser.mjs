// Run with the same owned Chrome/OmOWright paths as verify-command-keys.mjs.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startApp } from "../src/server.ts";
import { openedSessionsOnFirstLoad } from "./opened-session-fixture.ts";

const { OMO_HANDOFF_OMOWRIGHT: loader, OMO_HANDOFF_CHROMIUM: browserPath, OMO_EXTENSION_FRAMES: frames } = process.env;
assert(loader && browserPath, "Set OMO_HANDOFF_OMOWRIGHT and OMO_HANDOFF_CHROMIUM");
const { loadOmowright } = await import(pathToFileURL(resolve(loader)).href);
const { omowright } = await loadOmowright();
async function capture(cdp, name) {
  if (!frames) return;
  await mkdir(frames, { recursive: true });
  const { data } = await cdp("Page.captureScreenshot", { format: "png", fromSurface: true });
  await writeFile(join(frames, `${name}.png`), Buffer.from(data, "base64"));
}
const root = await mkdtemp(join(homedir(), ".cache", "ow-ext-"));
const cwd = join(root, "work");
let app, browser;
try {
  await mkdir(cwd);
  app = await startApp({ dataDir: join(root, "data"), workspaces: [cwd], port: 0,
    engineCommand: [process.execPath, fileURLToPath(new URL("./command-engine-fixture.ts", import.meta.url)), "--machine-catalog",
      ...(process.argv.includes("--mode-history") ? ["--mode-history"] : [])] });
  const { token } = await (await fetch(new URL("/api/bootstrap", app.url))).json();
  const create = async name => {
    const response = await fetch(new URL("/api/sessions", app.url), { method: "POST",
      headers: { "Content-Type": "application/json", "X-OmO-Token": token, Origin: app.url.origin }, body: JSON.stringify({ cwd, name }) });
    assert.equal(response.status, 201, await response.clone().text());
    return (await response.json()).session.id;
  };
  const ids = [await create("Extension panel"), await create("Other session")];
  browser = await omowright.connectPipe({ browserPath, storageRoot: join(root, "chrome"), browserArgs: ["--headless", "--no-first-run"] });
  const page = await browser.newTab("about:blank");
  const sid = await page.resolveSessionId();
  const cdp = (method, params) => page.cdp.send(method, params, sid);
  const initialize = source => cdp("Page.addScriptToEvaluateOnNewDocument", { source });
  await initialize(openedSessionsOnFirstLoad(app.url, ids));
  if (process.argv.includes("--mode-history")) await initialize(`window.EventSource = class extends EventSource {
    constructor(...args) { super(...args); window.fixtureEvents = this; }
  }`);
  if (process.argv.includes("--mode-english")) await initialize('localStorage.setItem("omo-web-language", "en")');
  const bundle = await Bun.build({ entrypoints: ["src/web/app.ts"], target: "browser" });
  assert(bundle.success);
  const body = Buffer.from(await bundle.outputs[0].arrayBuffer()).toString("base64");
  page.cdp.on("Fetch.requestPaused", ({ requestId }) => cdp("Fetch.fulfillRequest", {
    requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "text/javascript" }], body,
  }));
  await cdp("Fetch.enable", { patterns: [{ urlPattern: `${app.url.origin}/app.js` }] });
  await initialize(`(${() => {
    const original = window.fetch.bind(window);
    window.extensionFixture = { calls: [], extraCalls: [], acpCalls: [], runtimeReads: [], aborts: 0, options: [], legacyOptions: [] };
    const fixture = window.extensionFixture;
    const modes = new Map();
    window.fetch = (url, init) => {
      const path = String(url);
      if (path.includes("/model-preview?")) return Promise.resolve(Response.json({ status: "ok", source: "clamped", level: "high", availableLevels: ["off", "high"] }));
      if (path.endsWith("/api/bootstrap")) fixture.boots = (fixture.boots ?? 0) + 1;
      if (path.endsWith("/api/bootstrap")) return original(url, init).then(async response =>
        Response.json({ ...await response.json(), extraManagement: true }));
      if (path.endsWith("/native-runtime")) fixture.runtimeReads.push(path);
      if (path.endsWith("/options")) {
        fixture.options.push(path);
        if (fixture.legacy || path === fixture.legacyPath) return original(url, init).then(async response => {
          const data = await response.json();
          for (const command of data.commands) delete command.machine;
          fixture.legacyOptions.push(path);
          return Response.json(data);
        });
      }
      if (init?.method !== "POST") return original(url, init);
      if (path === "/api/sessions" && fixture.creates) {
        fixture.creates.push(JSON.parse(init.body));
        if (fixture.holdCreate) return new Promise(resolve => {
          fixture.finishCreate = session => resolve(Response.json({ session }, { status: 201 }));
        });
        return original(url, init);
      }
      if (path.endsWith("/extra")) {
        const body = JSON.parse(init.body);
        fixture.extraCalls.push({ path, body });
        const { surface, input } = body;
        if (surface === "mode") {
          if (fixture.rejectMode) {
            fixture.rejectMode = false;
            return Promise.resolve(Response.json({ code: "token_refused" }, { status: 403 }));
          }
          if (fixture.holdMode) return new Promise(resolve => {
            fixture.holdMode = false;
            fixture.finishMode = receipt => resolve(Response.json(receipt));
          });
          const previous = modes.get(path) ?? "omo";
          const mode = input.value ?? previous;
          modes.set(path, mode);
          return Response.json({ ok: true, result: { mode, previous, changed: previous !== mode } });
        }
        const result = surface === "prompts" && input.action === "list" ? { prompts: [] }
          : surface === "auto-compact" && input.action === "show" ? { action: "show", model: "local/fixture", window: 128000, baseline: 85,
            override: null, trigger: 108800, limit: 111616, scope: "user" } : undefined;
        return Response.json(result ? { ok: true, result } : { ok: false, code: "invalid_arguments" });
      }
      if (path.endsWith("/acp")) {
        const body = JSON.parse(init.body);
        if (!fixture.scopedAcp) return Response.json({ ok: false, code: "unsupported" });
        fixture.acpCalls.push({ path, body });
        const result = body.surface === "routes" && body.input.action === "list"
          ? { routes: [{ kind: "native", section: "agents", name: "web-fixture", status: "available", primary: "test/model",
            dag: { source: "native", model: "native" } }, ...(body.input.kind === "native" ? [] : [
              { kind: "external", section: "agents", name: "external-fixture", dag: { source: "acp", model: "acp", backend: "external-fixture" } },
            ])] }
          : body.surface === "backends" && body.input.action === "list"
            ? { manifestConfigured: true, agents: [{ role: "external-fixture", backend: "fixture", registered: true, enabled: true, managed: true, managedModel: null }] }
            : body.surface === "backends" && body.input.action === "models" && body.input.role === "external-fixture"
              ? { role: "external-fixture", enabled: true, supportsModelOverride: true, status: "ready", models: [
                { id: "provider/Precise:Exact@2", label: "Exact model", ref: "acp:external-fixture/provider/Precise:Exact@2", selectable: true },
              ] }
              : body.surface === "dag" ? { accepted: true } : undefined;
        return Response.json(result ? { ok: true, result } : { ok: false, code: "invalid_arguments" });
      }
      if (!path.endsWith("/actions")) return original(url, init);
      const body = JSON.parse(init.body);
      fixture.calls.push({ path, body });
      if (body.action === "compact" && fixture.rejectCompact) return Response.json({ error: "fixture: too short" }, { status: 409 });
      if (body.action === "compact" && fixture.noEvent) {
        return Response.json({ session: { id: path.split("/")[3], cwd: fixture.noEvent }, result: { success: true } });
      }
      if (body.action === "compact" && fixture.abortCompact) {
        const id = path.split("/")[3];
        window.fixtureEvents.dispatchEvent(new MessageEvent("omo", {
          data: JSON.stringify({ type: "compaction_end", aborted: true, sessionId: id }),
        }));
        return Response.json({ session: { id, cwd: fixture.abortCompact }, result: {} });
      }
      if (!body.input) return original(url, init);
      return new Promise(resolve => {
        init.signal?.addEventListener("abort", () => fixture.aborts++, { once: true });
        fixture.reply = value => resolve(Response.json(value, { status: value.code ? 502 : 200 }));
      });
    };
  }})()`);
  await omowright.emulate(page, "desktop-1440");
  await page.goto(app.url.origin);
  if (process.argv.includes("--acp-placement-only")) {
    const id = ids[0];
    await page.locator(`.session-link[data-session="${id}"]`).waitFor();
    await page.locator(`.session-link[data-session="${id}"]`).click();
    assert.deepEqual(await page.evaluate(() => ({
      backendOwner: document.querySelector("#acp-settings")?.closest('[role="tabpanel"]')?.id,
      routeOwner: document.querySelector("#subagent-route-panel")?.closest('[role="tabpanel"]')?.id,
    })), { backendOwner: "runtime-capabilities", routeOwner: "runtime-subagent" });
  } else await verify(page, cdp, ids);
} finally {
  try { await browser?.close(); } finally {
    try { await app?.stop(); } finally { await rm(root, { recursive: true, force: true }); }
  }
}

async function verifyToolbar(page, mobile) {
  assert(await page.evaluate(mobile => {
    const bar = document.querySelector(".compose-toolbar");
    const selectors = mobile ? ["#composer-mode", "#compose-options-button", "#attach", "#send"]
      : ["#composer-mode", "#model", "#thinking", "#prompt-mode", "#prompt-library-button", "#attach", "#send"];
    const rects = selectors.map(selector => bar.querySelector(selector)?.getBoundingClientRect());
    return bar.scrollWidth <= bar.clientWidth && rects.every((rect, i) => rect && rect.width >= 44 &&
      rect.height >= (mobile ? 44 : 24) && rect.bottom > rects[0].top && rect.top < rects[0].bottom &&
      (!i || rect.left >= rects[i - 1].right - 1));
  }, mobile), "Mode and composer controls must share one usable toolbar row");
}

async function verify(page, cdp, ids) {
  const locate = selector => page.locator(selector);
  const wait = selector => page.evaluate(selector => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { observer.disconnect(); reject(new Error(`Not visible: ${selector}`)); }, 5500);
    const check = () => {
      if (!document.querySelector(selector)?.getClientRects().length) return;
      clearTimeout(timer);
      observer.disconnect();
      resolve(true);
    };
    const observer = new MutationObserver(check);
    observer.observe(document, { subtree: true, childList: true, attributes: true });
    check();
  }), selector);
  const click = async selector => { await wait(selector); await locate(selector).click(); };
  const press = async (name, windowsVirtualKeyCode) => {
    const key = { key: name, code: name, windowsVirtualKeyCode };
    await cdp("Input.dispatchKeyEvent", name === "Enter" ? { ...key, type: "keyDown", text: "\r" } : { ...key, type: "rawKeyDown" });
    await cdp("Input.dispatchKeyEvent", { ...key, type: "keyUp" });
  };
  const escape = () => press("Escape", 27);
  const text = selector => page.evaluate(selector => document.querySelector(selector)?.textContent, selector);
  const value = selector => page.evaluate(selector => document.querySelector(selector)?.value, selector);
  const calls = () => page.evaluate(() => window.extensionFixture.calls);
  const select = id => page.evaluate(id => {
    const select = document.querySelector("#extension-operation");
    select.value = id;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }, id);
  const managerCompatibility = async () => {
    if (!await page.evaluate(() => document.querySelector("#manage-dialog").open)) await click("#manage-button");
    if (!await page.evaluate(() => document.querySelector("#command-compatibility").open)) await click("#command-compatibility summary");
  };
  const picker = async () => { await managerCompatibility(); await click("#command-picker:not(:disabled)"); };
  const toggleCommand = async () => { await managerCompatibility(); await click("#command-mode:not(:disabled)"); };
  const choose = async invocation => {
    await locate("#command-search").fill(invocation);
    await click(`#command-list [data-invocation="${invocation}"]`);
  };
  const openAcpCompatibilityPanel = async () => {
    const row = '#command-list [data-invocation="/acp-model"]';
    await locate("#command-search").fill("/acp-model");
    await wait(row);
    assert.equal(await page.evaluate(() => document.querySelector("#command-management").hidden), true);
    await press("ArrowDown", 40);
    await wait(`${row}:focus`);
    await press("Enter", 13);
    await wait("#extension-operation:focus");
  };
  const reply = value => page.evaluate(value => window.extensionFixture.reply(value), value);
  const receipt = (command, fields) => reply({ result: { extension: { version: 1, command, ...fields } } });
  const state = state => wait(`#extension-status[data-state="${state}"]`);
  const path = `/api/sessions/${ids[0]}/actions`;
  const link = i => `#session-list .session-link[data-session="${ids[i]}"]`;
  const prompt = locate("#prompt");
  await click(link(0));
  const switchFromCommand = async () => {
    await choose("/mode");
    assert.equal(await page.evaluate(() => document.activeElement.id), "extension-operation");
    await select("switch");
    await page.evaluate(() => document.querySelector('.session-mode-card[data-mode-id="senpi"]').click());
    const previous = await page.evaluate(() => document.querySelector("#composer-mode").dataset.mode);
    assert(previous && previous !== "senpi");
    await click("#extension-run");
    await state("pending");
    assert.deepEqual((await calls()).at(-1).body.input, { value: "senpi" });
    await receipt("mode", { ok: true, result: { mode: "senpi", previous, changed: true } });
    await state("success");
    assert.match(await text("#extension-result"), /Senpi/);
    assert.match(await text("#extension-result"), /原生编码工具面|Native coding surface/);
    await wait('#composer-mode[data-mode="senpi"]');
    await wait('#session-mode-settings[data-mode="senpi"]');
  };
  if (process.argv.includes("--mode-recovery")) {
    await wait('#composer-mode[data-mode="omo"]');
    const boots = await page.evaluate(() => { window.extensionFixture.rejectMode = true; return window.extensionFixture.boots; });
    await click("#composer-mode");
    await press("End", 35);
    await press("Enter", 13);
    await page.waitForFunction(before => window.extensionFixture.boots > before, boots, { timeout: 4000 });
    await wait('#composer-mode[aria-disabled="false"]');
    if (!await page.evaluate(() => document.querySelector('#composer-mode').dataset.mode)) await click('#composer-mode');
    await wait('#composer-mode[data-mode="omo"][aria-disabled="false"]');
    assert.equal(await page.evaluate(() => window.extensionFixture.extraCalls.filter(({body}) => body.input.value === 'chat').length), 1);
    console.log("MODE_AUTH_GREEN");
    await page.waitForFunction(() => document.querySelector('#thinking').value === 'high');
    await click("#manage-button");
    await wait('#manage-dialog[open] #manage-thinking');
    assert.equal(await text('#manage-thinking'), await page.evaluate(() => document.querySelector('#thinking').selectedOptions[0].textContent.split(/：|: /).at(-1)));
    console.log("MODE_LEVEL_GREEN");
    return;
  }
  if (process.argv.includes("--mode-command-only")) {
    await wait('#composer-mode[data-mode="omo"]');
    await picker();
    await switchFromCommand();
    await escape();
    await wait('#session-mode-settings[data-mode="senpi"]:not([hidden])');
    await click("#manage-dialog [data-close]");
    await click("#composer-mode");
    await wait('#session-mode-menu:popover-open [data-mode-id="senpi"][aria-checked="true"]:focus');
    await capture(cdp, "command-mode-senpi");
    console.log("MODE_COMMAND_GREEN · /mode → Manage → composer");
    return;
  }
  if (process.argv.includes("--mode-english")) {
    await wait('#composer-mode[data-mode="omo"]');
    await verifyToolbar(page, false);
    await cdp("Emulation.setDeviceMetricsOverride", { width: 320, height: 480, deviceScaleFactor: 1, mobile: true });
    await verifyToolbar(page, true);
    await click("#composer-mode");
    await wait('#session-mode-menu:popover-open [aria-checked="true"]:focus');
    assert.match(await text("#session-mode-menu"), /Questions and read-only search/);
    assert(await page.evaluate(() => {
      const menu = document.querySelector("#session-mode-menu");
      const rect = menu.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= innerHeight && menu.scrollWidth === menu.clientWidth;
    }));
    await capture(cdp, "five-modes-320-en");
    await press("ArrowDown", 40);
    await press("Enter", 13);
    await wait('#composer-mode[data-mode="standard"]');
    assert.equal(await text("#composer-mode"), "Standard");
    await verifyToolbar(page, true);
    await capture(cdp, "composer-320-en");
    await click("#manage-button");
    await wait("#manage-dialog[open] #session-mode-settings");
    await page.evaluate(() => Promise.allSettled(document.querySelector("#manage-dialog").getAnimations().map(a => a.finished)));
    await capture(cdp, "manage-320-en");
    console.log("MODE_ENGLISH_GREEN");
    return;
  }
  await verifyFirstClassSurfaces({ page, cdp, wait, click, locate, escape, value, text, calls, press, link, prompt, ids, toggleCommand });
  if (process.argv.includes("--surfaces-only") || process.argv.includes("--mode-history")) return;
  await prompt.fill("Untouched message draft");
  await picker();
  await wait('#command-management [data-invocation="/actions"]');
  assert.equal(await page.evaluate(() => document.querySelector("#command-mode").getAttribute("aria-pressed")), "false");
  assert.deepEqual(await page.evaluate(() => Array.from(document.querySelectorAll("#command-management [data-invocation]"), node => node.dataset.invocation).sort()),
    ["/actions", "/agent-detail", "/background"]);
  assert.equal(await page.evaluate(() => document.querySelectorAll('#command-list :is([data-invocation="/acp-model"],[data-invocation="/subagent-model"])').length), 0);
  await openAcpCompatibilityPanel();
  assert.deepEqual(await calls(), []);
  await click("#extension-back");
  await wait('#command-list [data-invocation="/acp-model"]:focus');
  await escape();
  await wait("#command-picker:focus");
  assert.equal(await value("#prompt"), "Untouched message draft");
  if (frames) {
    for (const [width, device] of [[1440, "desktop-1440"], [390, "iphone-14"], [320, "iphone-14"]]) {
      await omowright.emulate(page, device);
      if (width === 320) await cdp("Emulation.setDeviceMetricsOverride", { width, height: 640, deviceScaleFactor: 1, mobile: true });
      for (const theme of ["light", "dark"]) {
        await managerCompatibility();
        await page.evaluate(async theme => {
          document.documentElement.dataset.theme = theme;
          await document.fonts.ready;
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }, theme);
        const controls = await page.evaluate(() => {
          const picker = document.querySelector("#command-picker").getBoundingClientRect();
          const mode = document.querySelector("#command-mode").getBoundingClientRect();
          return [innerWidth, picker.left >= 0 && picker.right <= innerWidth, mode.left >= 0 && mode.right <= innerWidth];
        });
        assert.deepEqual(controls, [width, true, true]);
        await capture(cdp, `command-entry-${width}-${theme}`);
        await picker();
        await wait('#command-management [data-invocation="/actions"]');
        const layout = await page.evaluate(async () => {
          const modal = document.querySelector("#command-dialog");
          await Promise.allSettled(modal.getAnimations().map(animation => animation.finished));
          return {
            overflow: modal.scrollWidth - modal.clientWidth,
            tooSmall: [...modal.querySelectorAll("#command-management button")].filter(button =>
              button.getBoundingClientRect().height < 44 || button.scrollWidth > button.clientWidth).map(button => button.textContent),
          };
        });
        assert.deepEqual(layout, { overflow: 0, tooSmall: [] }, `${width}px ${theme}`);
        await capture(cdp, `management-${width}-${theme}`);
        await escape();
        await wait("#command-picker:focus");
      }
    }
    await omowright.emulate(page, "desktop-1440");
  }
  await toggleCommand();
  await prompt.fill("/echo untouched draft");
  await picker();
  await openAcpCompatibilityPanel();
  assert.deepEqual(await calls(), []);
  await select("models");
  await click("#extension-run");
  await state("pending");
  assert.deepEqual((await calls()).map(({ path, body }) => [path, body.invocation, body.input]),
    [[path, "/acp-model", { action: "models" }]]);
  const ref = "acp:external-fixture/Precision:Exact@2";
  const role = { role: "external-fixture", status: "ready", reasoning: [{ id: "high", label: "High" }], models: [
    { id: "one", label: "Precision One", ref: "acp:external-fixture/one", selectable: true },
    { id: "Precision:Exact@2", label: "<b>Literal model</b>", ref, selectable: true },
  ] };
  await receipt("acp-model", { ok: true, result: { roles: [role] } });
  await state("success");
  const search = locate("#extension-result-search");
  await search.fill("exact@2");
  await wait(`[data-extension-ref="${ref}"]`);
  assert.deepEqual(await page.evaluate(() => Array.from(document.querySelectorAll("[data-extension-ref]"), el => el.textContent)), [ref]);
  assert.match(await text("#extension-result"), /<b>Literal model<\/b>/);
  assert.equal(await page.evaluate(() => Boolean(document.querySelector("#extension-result b"))), false);

  if (frames) {
    await search.fill("");
    for (const [width, device] of [[1440, "desktop-1440"], [390, "iphone-14"], [320, "iphone-14"]]) {
      await omowright.emulate(page, device);
      if (width === 320) await cdp("Emulation.setDeviceMetricsOverride", { width, height: 640, deviceScaleFactor: 1, mobile: true });
      for (const theme of ["light", "dark"]) {
        await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
        const geometry = await page.evaluate(() => {
          const modal = document.querySelector("#command-dialog");
          const run = document.querySelector("#extension-run");
          return [innerWidth, modal.scrollWidth <= modal.clientWidth, run.getBoundingClientRect().height];
        });
        assert.equal(geometry[0], width);
        assert.equal(geometry[1], true);
        assert(geometry[2] >= (width <= 390 ? 44 : 24));
        await capture(cdp, `acp-${width}-${theme}`);
      }
    }
    await omowright.emulate(page, "desktop-1440");
  }
  await locate("#extension-field-role").fill(role.role);
  await click("#extension-run");
  await receipt("acp-model", { ok: true, result: role });
  await state("success");
  await locate("#extension-result-search").fill("exact@2");
  await wait(`[data-extension-ref="${ref}"]`);
  await select("verify");
  await locate("#extension-field-role").fill(role.role);
  await click("#extension-run");
  await state("confirm");
  assert.equal((await calls()).length, 2);
  assert.equal(await page.evaluate(() => document.activeElement.id), "extension-cancel");
  await escape();
  await wait("#extension-form:not([aria-busy]) #extension-run:not(:disabled)");
  assert.equal(await page.evaluate(() => document.activeElement.id), "extension-run");
  assert.equal((await calls()).length, 2);
  await click("#extension-run");
  await click("#extension-confirm");
  await state("pending");
  assert.deepEqual((await calls()).at(-1).body.input, { action: "health", verify: true, role: role.role, confirm: true });
  await receipt("acp-model", { ok: false, error: { code: "fixture_denied", message: "Backend declined fixture verification" } });
  await state("failure");
  assert.match(await text("#extension-status"), /fixture_denied.*Backend declined/s);
  assert.equal(await value("#extension-field-role"), role.role);
  await click("#extension-run");
  await click("#extension-confirm");
  await reply({ code: "extension_receipt_missing", error: "Native hot reload: verify current state before resubmitting." });
  await state("failure");
  assert.match(await text("#extension-status"), /extension_receipt_missing.*Native hot reload/s);
  assert.equal(await value("#extension-field-role"), role.role);
  assert.equal((await calls()).length, 4);

  await click("#extension-back");
  await switchFromCommand();
  await select("show");
  await click("#extension-run");
  await state("pending");
  await page.evaluate(selector => document.querySelector(selector).click(), link(1));
  await wait('#session-title');
  assert.equal(await page.evaluate(() => document.querySelector("#command-dialog").open), false);
  assert.equal(await page.evaluate(() => window.extensionFixture.aborts), 1);
  await receipt("mode", { ok: true, result: { mode: "late" } });
  await click(link(0));
  assert.equal(await value("#prompt"), "/echo untouched draft");
  await page.evaluate(() => { window.extensionFixture.legacy = true; });
  await picker();
  await locate("#command-search").fill("/acp-model");
  await wait('#command-list [data-invocation="/acp-model"]');
  assert.equal(await page.evaluate(() => document.querySelectorAll("#command-management [data-invocation]").length), 0);
  await choose("/acp-model");
  assert.equal(await page.evaluate(() => document.querySelector("#command-dialog").open), false);
  assert.equal(await value("#prompt"), "/acp-model untouched draft");
  assert.equal((await calls()).length, 6);

  await page.evaluate(() => { window.extensionFixture.legacy = false; });
  await picker();
  await choose("/prompts");
  await select("remove");
  await locate("#extension-field-name").fill("Keep my input");
  await click("#extension-run");
  await state("confirm");
  await cdp("Network.enable");
  await cdp("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await state("offline");
  assert.equal(await value("#extension-field-name"), "Keep my input");
  assert.equal(await page.evaluate(() => document.querySelector("#extension-confirmation").hidden), true);
  assert.equal(await page.evaluate(() => document.querySelector("#extension-run").disabled), true);
  assert.equal((await calls()).length, 6);
  await escape();
  await page.waitForFunction(() => !document.querySelector("#command-dialog").open, { timeout: 5500 });
  await click("#manage-dialog [data-close]");
  await page.waitForFunction(() => !document.querySelector("#manage-dialog").open, undefined, { timeout: 5500 });
  // Reassert browser offline on the same CDP target after the compatibility dialog closes.
  await cdp("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await page.waitForFunction(() => !navigator.onLine, undefined, { timeout: 5500 });
  await click("#prompt-library-button");
  try { await wait("#prompt-library-dialog[open] #extension-panel #extension-run:disabled"); }
  catch (error) {
    const state = await page.evaluate(() => ({
      libraryOpen: document.querySelector('#prompt-library-dialog').open,
      managerOpen: document.querySelector('#manage-dialog').open,
      panelOwner: document.querySelector('#extension-panel').closest('dialog')?.id,
      panelState: document.querySelector('#extension-status').dataset.state,
      buttonDisabled: document.querySelector('#extension-run').disabled,
      focus: document.activeElement.id,
      online: navigator.onLine, connection: document.querySelector('#connection').dataset.state,
    }));
    throw new Error(`${error.message}: ${JSON.stringify(state)}`, { cause: error });
  }
  await state("offline");
  assert.equal((await calls()).length, 6);
  await escape();
  await wait("#prompt-library-button:focus");
  console.log("EXTENSION_BROWSER_GREEN · discovery · ACP catalogue shapes · confirmation · failures · restart · abort · legacy draft");
}

async function verifyFirstClassSurfaces({ page, cdp, wait, click, locate, escape, value, text, calls, press, link, prompt, ids, toggleCommand }) {
  const library = "#prompt-library-dialog";
  const manager = "#manage-dialog";
  const details = "#details-dialog";
  const libraryEntry = `#compose-options #prompt-library-button`;
  const modeEntry = `${manager} #session-mode-settings`;
  const contextEntry = "#runtime-context-controls";
  const routesEntry = '#subagent-route-panel [data-acp-choice="agents:web-fixture"]';
  const acpEntry = `${details} #runtime-capabilities #acp-settings`;
  const run = "#extension-run";
  const options = () => page.evaluate(() => window.extensionFixture.options);
  const settle = selector => page.evaluate(async selector => {
    const root = document.querySelector(selector);
    await document.fonts.ready;
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    await frame();
    const finite = root.getAnimations({ subtree: true }).filter(animation =>
      animation.playState === "running" && Number.isFinite(animation.effect?.getComputedTiming().endTime));
    await Promise.allSettled(finite.map(animation => animation.finished));
    await frame();
    await frame();
  }, selector);
  const open = async (trigger, owner) => {
    await click(trigger);
    await wait(`${owner}[open]`);
    await settle(owner);
  };
  const reachable = async (selector, scroller = selector) => {
    const geometry = await page.evaluate(({ selector, scroller }) => {
      const el = document.querySelector(selector);
      el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      const { left, right, top, bottom, width, height } = el.getBoundingClientRect();
      const hit = document.elementFromPoint(left + width / 2, top + height / 2);
      const scroll = document.querySelector(scroller);
      return {
        inside: left >= -1 && right <= innerWidth + 1 && top >= -1 && bottom <= innerHeight + 1,
        hit: Boolean(hit && el.contains(hit)),
        overflow: scroll.scrollWidth - scroll.clientWidth,
      };
    }, { selector, scroller });
    assert.deepEqual(geometry, { inside: true, hit: true, overflow: 0 }, selector);
  };
  const formIn = async (owner, slot, invocation, operation) => {
    const scope = `${owner}[open] ${slot} #extension-panel:not([hidden])`;
    await wait(`${scope} #extension-form`);
    await settle(owner);
    assert.deepEqual(await page.evaluate(() => ({
      forms: document.querySelectorAll("#extension-form").length,
      commandDialogOpen: document.querySelector("#command-dialog").open,
      focus: document.activeElement.id,
    })), { forms: 1, commandDialogOpen: false, focus: "extension-operation" }, invocation);
    assert(await page.evaluate(scope => document.querySelector(`${scope} #extension-invocation`).hidden &&
      document.querySelector(`${scope} #extension-raw`).hidden, scope));
    assert.equal(await value(`${scope} #extension-operation`), operation);
    await reachable(`${scope} ${run}`, owner === details ? "#details-scroll" : owner);
    const before = await page.evaluate(() => window.extensionFixture.extraCalls.length);
    await click(`${scope} ${run}`);
    await wait(`${scope} #extension-status[data-state="success"]`);
    const actual = await page.evaluate(() => window.extensionFixture.extraCalls.slice(-1)[0]);
    assert.equal(await page.evaluate(() => window.extensionFixture.extraCalls.length), before + 1);
    assert.deepEqual(actual, { path: `/api/sessions/${ids[0]}/extra`, body: {
      surface: invocation.slice(1), input: operation === "list" ? { action: "list" }
        : invocation === "/auto-compact" ? { action: "show" } : {},
    } });
  };
  const composerMode = "#composer-mode";
  const menu = '#session-mode-menu:popover-open';
  const item = mode => `${menu} [data-mode-id="${mode}"]`;
  // Omowright's checkbox assertion assumes synchronous selection; only Native confirms a mode.
  const clickMode = async mode => {
    await wait(item(mode));
    const point = await page.evaluate(selector => {
      const rect = document.querySelector(selector).getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }, item(mode));
    for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { ...point, type, button: "left", clickCount: 1 });
  };
  const modeCalls = () => page.evaluate(() => window.extensionFixture.extraCalls.filter(({ body }) => body.surface === "mode"));
  const hold = () => page.evaluate(() => { window.extensionFixture.holdMode = true; });
  const finish = receipt => page.evaluate(value => window.extensionFixture.finishMode(value), receipt);
  async function verifyMenu(trigger, mode, name) {
    await click(`${trigger}[data-mode="${mode}"]`);
    await wait(`${item(mode)}[aria-checked="true"]:focus`);
    await settle(menu);
    assert.deepEqual(await page.evaluate(selector => [...document.querySelectorAll(`${selector} [role="menuitemradio"]`)].map(node =>
      [node.dataset.modeId, node.getAttribute("aria-checked"), node.getBoundingClientRect().height >= 44]), menu),
    ["omo", "standard", "bot", "senpi", "chat"].map(id => [id, String(id === mode), true]));
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("#session-mode-menu strong")].map(node => node.textContent)),
      ["OmO", "Standard", "Bot", "Senpi", "Chat"]);
    assert(await page.evaluate(() => !document.querySelector('#manage-dialog :is(#extension-panel, .session-mode-card, .session-mode-summary)')));
    await reachable(menu);
    await capture(cdp, name);
  }
  const openAgents = async () => {
    if (!(await page.evaluate(() => document.querySelector("#details-dialog").open))) await open("#details-button", details);
    await click("#runtime-open-subagents");
    await wait(`${details}[open] #runtime-subagent:not([hidden])`);
    await settle(details);
  };
  const openRoutes = async () => {
    await openAgents();
    await wait(routesEntry);
  };
  const dagWrites = () => page.evaluate(() => window.extensionFixture.acpCalls.filter(({ body }) => body.surface === "dag"));
  const startDag = async () => {
    const panel = "#dag-acp-panel";
    const rawModel = "provider/Precise:Exact@2";
    const set = (selector, value) => page.evaluate(({ selector, value }) => {
      const control = document.querySelector(selector);
      control.value = value;
      control.dispatchEvent(new Event("change", { bubbles: true }));
    }, { selector, value });
    const clickLabel = async label => {
      const selector = await page.evaluate(({ panel, label }) => {
        const button = [...document.querySelectorAll(`${panel} button`)].find(node => node.textContent.trim() === label);
        if (!button) return null;
        button.dataset.fixtureChoice = label;
        return `${panel} [data-fixture-choice="${label}"]`;
      }, { panel, label });
      assert(selector, label);
      await reachable(selector, "#details-scroll");
      await click(selector);
    };
    await click("#runtime-open-dag");
    await click("#dag-acp-models");
    await wait("#acp-dag-name");
    assert.equal(await value("#prompt"), commandDraft);
    await locate("#acp-dag-name").fill("ACP fixture DAG");
    await clickLabel("添加节点");
    await set("#acp-dag-role-1", "external-fixture");
    await set("#acp-dag-role-2", "external-fixture");
    await page.waitForFunction(model => [...document.querySelectorAll('#acp-dag-model-2 option')].some(option => option.value === model), rawModel, { timeout: 5500 });
    await set("#acp-dag-model-2", rawModel);
    await locate("#acp-dag-prompt-1").fill("Analyze the fixture");
    await locate("#acp-dag-prompt-2").fill("Summarize the finding");
    await click('label:has(#acp-dag-dep-2-1)');
    const review = `${panel} button[type="submit"]`;
    await reachable(review, "#details-scroll");
    await click(review);
    const confirm = `${panel} .acp-confirm:not([hidden]) .button--primary`;
    await wait(confirm);
    assert.deepEqual(await dagWrites(), [], "Review alone does not submit a DAG");
    await escape();
    await wait(`${review}:focus`);
    assert.equal(await value("#acp-dag-model-2"), rawModel);
    assert.deepEqual(await dagWrites(), [], "Cancel does not submit a DAG");
    await click(review);
    await reachable(confirm, "#details-scroll");
    const runtimeReads = () => page.evaluate(() => window.extensionFixture.runtimeReads.length);
    const before = await runtimeReads();
    await click(confirm);
    await wait(`${panel} .acp-success:not([hidden])`);
    assert.match(await text(`${panel} .acp-success`), /Native 已接受/);
    const calls = await dagWrites();
    assert.equal(calls.length, 1);
    const [{ path, body: { surface, input: { requestId, ...input } } }] = calls;
    assert.equal(path, `/api/sessions/${ids[0]}/acp`);
    assert.equal(surface, "dag");
    assert.match(requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu);
    assert.deepEqual(input, { name: "ACP fixture DAG", nodes: [
      { id: "node-1", role: "external-fixture", kind: "agent", source: "acp", prompt: "Analyze the fixture", dependsOn: [] },
      { id: "node-2", role: "external-fixture", kind: "agent", source: "acp", model: rawModel, prompt: "Summarize the finding", dependsOn: ["node-1"] },
    ] });
    assert.equal(await runtimeReads(), before + 1, "Accepted DAG refreshes the current run list");
    assert.equal(await value("#prompt"), commandDraft);
    await noActions();
    await capture(cdp, "native-acp-dag-accepted-320");
    console.log("EXTENSION_ACP_DAG_GREEN · review/cancel/confirm · exact model ID · no command relay · activity refreshed");
  };
  const noActions = async () => assert.deepEqual(await calls(), []);
  const normalDraft = "Normal draft survives first-class features";
  const commandDraft = "/echo Command draft survives first-class features";
  await page.evaluate(() => { window.extensionFixture.scopedAcp = true; });
  await wait(`${libraryEntry}:not([hidden])`);
  await prompt.fill(normalDraft);
  await wait(`${composerMode}[data-mode="omo"]`);
  const modePath = `/api/sessions/${ids[0]}/extra`;
  assert.deepEqual(await modeCalls(), [{ path: modePath, body: { surface: "mode", input: {} } }]);
  if (process.argv.includes("--mode-history")) {
    const selected = mode => wait(`${composerMode}[data-mode="${mode}"][aria-busy="false"]`);
    const history = strategy => `${menu} input[name="mode-history"][value="${strategy}"]`;
    const writes = async () => (await modeCalls()).filter(call => call.body.input.value);
    const choose = async (strategy, mode, trigger = composerMode) => {
      await click(trigger);
      await wait(`${history("keep")}:checked`);
      if (strategy !== "keep") await click(history(strategy));
      await clickMode(mode);
    };
    await page.evaluate(() => {
      const fixture = window.extensionFixture;
      fixture.creates = [];
      fixture.questions = [];
      window.confirm = message => { fixture.questions.push(message); return fixture.accept === true; };
    });
    await click(composerMode);
    assert.deepEqual(await page.evaluate(() => Array.from(document.querySelectorAll('input[name="mode-history"]'), node => node.value)),
      ["keep", "compact", "fresh"]);
    await press("Tab", 9);
    await wait(`${history("keep")}:focus`);
    await press("ArrowRight", 39);
    await wait(`${history("compact")}:focus:checked`);
    await settle(menu);
    await capture(cdp, "history-compact-1440");
    await escape();
    await choose("keep", "omo");
    await choose("compact", "omo");
    await choose("compact", "bot");
    await choose("fresh", "chat");
    const questions = await page.evaluate(() => window.extensionFixture.questions);
    assert.equal(questions.length, 2);
    assert.match(questions[0], /模型.*计费/);
    assert.match(questions[1], /项目.*记忆/);
    assert.deepEqual(await writes(), []);
    await noActions();
    assert.deepEqual(await page.evaluate(() => window.extensionFixture.creates), []);
    await choose("keep", "standard");
    await selected("standard");
    await noActions();
    await page.evaluate(() => { window.extensionFixture.accept = true; });
    await hold();
    await choose("compact", "chat");
    await wait(`${composerMode}[aria-disabled="true"]`);
    await page.evaluate(() => document.querySelector("#composer-mode").click());
    assert.equal(await page.evaluate(() => document.querySelector("#composer-mode").getAttribute("aria-expanded")), "false");
    await finish({ ok: true, result: { mode: "standard", restartRequired: true } });
    await selected("standard");
    assert.match(await text("#composer-mode-error"), /--session-mode/);
    await noActions();
    await hold();
    await choose("compact", "chat");
    await click(link(1));
    await selected("omo");
    await finish({ ok: true, result: { mode: "chat", changed: true } });
    await settle("#composer");
    await noActions();
    await click(link(0));
    await selected("standard");
    await page.evaluate(() => { window.extensionFixture.rejectCompact = true; });
    await open("#manage-button", manager);
    await choose("compact", "bot", modeEntry);
    await wait("#session-mode-settings-error:not([hidden])");
    assert.match(await text("#session-mode-settings-error"), /Bot.*压缩.*too short/);
    await capture(cdp, "history-partial-1440");
    await click(`${manager} [data-close]`);
    await selected("bot");
    assert.match(await text("#composer-mode-error"), /too short/);
    const compact = { path: `/api/sessions/${ids[0]}/actions`, body: { action: "compact" } };
    assert.deepEqual(await calls(), [compact]);
    await page.evaluate(cwd => { window.extensionFixture.rejectCompact = false; window.extensionFixture.noEvent = cwd; }, cwd);
    await choose("compact", "senpi");
    await selected("senpi");
    assert.equal(await text("#composer-mode-error"), "");
    assert.deepEqual(await calls(), [compact, compact]);
    await page.evaluate(id => {
      window.extensionFixture.noEvent = undefined;
      window.fixtureEvents.dispatchEvent(new MessageEvent("omo", {
        data: JSON.stringify({ type: "compaction_end", aborted: true, sessionId: id }),
      }));
    }, ids[0]);
    await settle("#composer");
    assert.equal(await text("#composer-mode-error"), "");
    await page.evaluate(cwd => { window.extensionFixture.abortCompact = cwd; }, cwd);
    await choose("compact", "bot");
    await selected("bot");
    assert.match(await text("#composer-mode-error"), /Bot.*压缩.*取消/);
    await choose("keep", "senpi");
    await selected("senpi");
    await toggleCommand();
    await prompt.fill(commandDraft);
    await toggleCommand();
    const before = (await writes()).length;
    await choose("fresh", "senpi");
    await selected("senpi");
    const fresh = await page.evaluate(() => document.querySelector('.session-link[aria-current="true"]').dataset.session);
    assert(!ids.includes(fresh));
    assert.deepEqual(await page.evaluate(() => window.extensionFixture.creates), [{ cwd }]);
    assert.deepEqual((await writes()).slice(before), [{ path: `/api/sessions/${fresh}/extra`, body: { surface: "mode", input: { value: "senpi" } } }]);
    assert.equal(await value("#prompt"), "");
    await click(link(0));
    await selected("senpi");
    assert.equal(await value("#prompt"), normalDraft);
    await toggleCommand();
    assert.equal(await value("#prompt"), commandDraft);
    await toggleCommand();
    await hold();
    await choose("fresh", "bot");
    await page.waitForFunction(count => window.extensionFixture.extraCalls.filter(call => call.body.surface === "mode" && call.body.input.value).length === count,
      before + 2, { timeout: 5500 });
    const pendingId = (await writes()).at(-1).path.split("/")[3];
    assert.equal(await page.evaluate(id => !!document.querySelector(`.session-link[data-session="${id}"]`), pendingId), false);
    await finish({ ok: false, code: "fixture_refused" });
    await wait(`.session-link[data-session="${pendingId}"]`);
    await wait("#composer-mode-error:not([hidden])");
    assert.match(await text("#composer-mode-error"), /已创建.*fixture_refused/);
    await wait(`${link(0)}[aria-current="true"]`);
    await selected("senpi");
    assert.equal(await value("#prompt"), normalDraft);
    await capture(cdp, "history-fresh-partial-1440");
    const afterPartial = await writes();
    assert.notEqual(afterPartial.at(-1).path, modePath);
    await page.evaluate(() => { window.extensionFixture.holdCreate = true; });
    await choose("fresh", "chat");
    await wait(`${composerMode}[aria-busy="true"]`);
    await page.evaluate(session => window.extensionFixture.finishCreate(session), { id: ids[0], cwd, active: true, running: false, archived: false });
    await selected("senpi");
    assert.match(await text("#composer-mode-error"), /未确认/);
    assert.deepEqual(await writes(), afterPartial);
    await choose("fresh", "chat");
    await wait(`${composerMode}[aria-busy="true"]`);
    await click(link(1));
    await selected("omo");
    await page.evaluate(cwd => window.extensionFixture.finishCreate({ id: "late", cwd, active: true, running: false, archived: false }), cwd);
    await settle("#composer");
    await wait(`${link(1)}[aria-current="true"]`);
    assert.deepEqual(await writes(), afterPartial);
    assert.deepEqual(await calls(), [compact, compact, compact]);
    console.log("MODE_HISTORY_GREEN · keep, cancel, busy, lock, partial, compact, fresh, drafts, stale");
    return;
  }
  await click(composerMode);
  await press("End", 35);
  await wait(`${item("chat")}:focus`);
  await press("Home", 36);
  await press("ArrowDown", 40);
  await wait(`${item("standard")}:focus`);
  assert.equal((await modeCalls()).length, 1);
  await press("Enter", 13);
  await wait(`${composerMode}[data-mode="standard"]:focus`);
  assert.deepEqual((await modeCalls()).slice(1), [{ path: modePath, body: { surface: "mode", input: { value: "standard" } } }]);
  await hold();
  await click(composerMode);
  await clickMode("chat");
  await wait(`${composerMode}[aria-busy="true"][data-mode="standard"]`);
  await wait("#send:disabled");
  await finish({ ok: true, result: { mode: "standard", restartRequired: true, requestedMode: "chat" } });
  await wait('#composer-mode-error:not([hidden])');
  await wait(`${composerMode}[data-mode="standard"]`);
  assert.equal(await value("#prompt"), normalDraft);
  await toggleCommand();
  await prompt.fill(commandDraft);
  await toggleCommand();

  for (const [width, device] of [[1440, "desktop-1440"], [390, "iphone-14"], [320, "iphone-14"]]) {
    const mobile = width < 1440;
    await omowright.emulate(page, device);
    if (width === 320) await cdp("Emulation.setDeviceMetricsOverride", { width, height: 420, deviceScaleFactor: 1, mobile: true });
    await settle("#workspace-shell");
    assert.equal(await page.evaluate(() => innerWidth), width);
    if (width === 320) assert.equal(await page.evaluate(() => innerHeight), 420);
    const initialOptions = await options();

    if (mobile) await click('#compose-options-button[aria-expanded="false"]');
    assert.equal(await page.evaluate(() => Boolean(document.querySelector("#navigation #prompt-library-button"))), false);
    await reachable(libraryEntry, "#compose-options");
    await open(libraryEntry, library);
    await formIn(library, "#prompt-library-slot", "/prompts", "list");
    await click(`${library} [data-close]`);
    await wait(libraryEntry + ":focus");
    if (mobile) {
      await click('#compose-options-button[aria-expanded="true"]');
      await wait('#compose-options-button[aria-expanded="false"]:focus');
    }
    assert.equal(await value("#prompt"), normalDraft);

    await click(composerMode);
    await clickMode("omo");
    await wait(`${composerMode}[data-mode="omo"]`);
    await verifyToolbar(page, mobile);
    for (const theme of ["light", "dark"]) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      await settle("#composer");
      await capture(cdp, `composer-${width}-${theme}`);
      await verifyMenu(composerMode, "omo", `five-modes-${width}-${theme}`);
      await escape();
      await wait(`${composerMode}[aria-expanded="false"]:focus`);
    }
    await toggleCommand();
    await open("#manage-button", manager);
    await page.evaluate(() => { document.querySelector("#command-compatibility").open = false; });
    for (const theme of ["light", "dark"]) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      await settle(manager);
      await capture(cdp, `manage-${width}-${theme}`);
      await verifyMenu(modeEntry, "omo", `manage-menu-${width}-${theme}`);
      await escape();
      await wait(`${modeEntry}[aria-expanded="false"]:focus`);
    }
    await click(modeEntry);
    await clickMode("bot");
    await wait(`${modeEntry}[data-mode="bot"]`);
    await wait(`${composerMode}[data-mode="bot"]`);
    assert.deepEqual((await modeCalls()).at(-1), { path: modePath, body: { surface: "mode", input: { value: "bot" } } });
    assert.equal(await page.evaluate(() => Boolean(document.querySelector("#manage-dialog #auto-compaction-settings"))), false);
    await reachable(`${manager} #manage-compact-slot [data-key="compact"]`, manager);
    await click(`${manager} [data-close]`);
    await wait("#manage-button:focus");
    assert.equal(await value("#prompt"), commandDraft);
    const setting = mobile ? "thinking" : "model";
    await open("#manage-button", manager);
    await click(`#manage-${setting}:enabled`);
    await wait(`#${setting}:focus`);
    if (mobile) await escape();

    if (!await page.evaluate(() => document.querySelector("#details-dialog").open)) await open("#details-button", details);
    await click("#runtime-open-overview");
    if (!await page.evaluate(selector => document.querySelector(selector)?.open, `${contextEntry} details.context-compaction`)) {
      await click(`${contextEntry} details.context-compaction > summary`);
    }
    await wait(`${contextEntry} details.context-compaction[open]`);
    await wait(`${contextEntry} input`);
    await page.waitForFunction(selector => [...document.querySelectorAll(`${selector} input`)].some(input => input.value === "85"),
      contextEntry, { timeout: 5500 });
    await settle(details);
    await reachable(`${contextEntry} input`, "#details-scroll");
    assert.equal(await page.evaluate(() => Boolean(document.querySelector("#details-dialog #extension-form"))), false);

    await openRoutes();
    await reachable(routesEntry, "#details-scroll");
    await click("#runtime-open-capabilities");
    assert.equal(await page.evaluate(() => document.querySelector("#runtime-subagent").hidden), true);
    await click(acpEntry);
    const backendRow = '#acp-backend-panel [data-role="external-fixture"]';
    await wait(backendRow);
    await noActions();
    await settle(details);
    await reachable(backendRow, "#details-scroll");
    assert.equal(await page.evaluate(() => Boolean(document.querySelector("#details-dialog #extension-form") ||
      document.querySelector("#command-dialog[open]"))), false);
    if (width !== 390) await capture(cdp, `native-acp-${width}`);
    if (width === 320) await startDag();
    await click(`${details} [data-close]`);
    await wait("#details-button:focus");
    assert.equal(await value("#prompt"), commandDraft);
    await toggleCommand();
    assert.equal(await value("#prompt"), normalDraft);
    await noActions();
    assert.deepEqual(await options(), initialOptions, `${width}px: native entries reuse the loaded /options`);
    console.log(`EXTENSION_SURFACES · ${width}px · library · mode · compaction · routes · ACP capability · drafts · no command relay or options refetch`);
  }

  await omowright.emulate(page, "desktop-1440");
  await settle("#workspace-shell");
  await openRoutes();
  const legacyPath = `/api/sessions/${ids[1]}/options`;
  await page.evaluate(path => { window.extensionFixture.legacyPath = path; }, legacyPath);
  await hold();
  await click(composerMode);
  await clickMode("senpi");
  await wait(`${composerMode}[aria-busy="true"]`);
  await click(link(1));
  await wait(`${link(1)}[aria-current="true"]`);
  await wait(`${composerMode}[data-mode="omo"]`);
  await finish({ ok: true, result: { mode: "senpi", changed: true } });
  await settle("#composer");
  assert.equal(await page.evaluate(() => document.querySelector("#composer-mode").dataset.mode), "omo");
  assert(await page.evaluate(() => !!document.querySelector("#command-dialog:not([open]) #extension-panel[hidden]")));
  await page.waitForFunction(path => window.extensionFixture.legacyOptions.includes(path), legacyPath, { timeout: 5500 });
  assert.equal(await value("#prompt"), "");
  await open("#manage-button", manager);
  assert(await page.evaluate(() => !document.querySelector("#session-extra").hidden));
  await click(`${manager} [data-close]`);
  await openAgents();
  assert.deepEqual(await page.evaluate(selectors => selectors.filter(selector => !document.querySelector(selector).hidden),
    [libraryEntry, modeEntry, "#acp-capability"]), [libraryEntry, modeEntry]);
  await wait('#acp-agent-directory [aria-label="运行 external-fixture"]');
  await hold();
  await click(link(0));
  await wait(`${link(0)}[aria-current="true"]`);
  await wait(`${composerMode}[aria-busy="true"]`);
  await finish({ ok: false, code: "unavailable" });
  await wait("#composer-mode-error:not([hidden])");
  assert.equal(await page.evaluate(() => document.querySelector("#composer-mode").hasAttribute("data-mode")), false);
  await click(composerMode);
  await wait(`${composerMode}[data-mode="bot"]`);
  await wait(`${libraryEntry}:not([hidden])`);
  assert.equal(await value("#prompt"), normalDraft);
  await prompt.fill("");
  await toggleCommand();
  assert.equal(await value("#prompt"), commandDraft);
  await prompt.fill("");
  await toggleCommand();
  await noActions();
  const acpReads = await page.evaluate(() => window.extensionFixture.acpCalls.filter(({ body }) => body.surface !== "dag"));
  for (const id of ids) {
    const scoped = acpReads.filter(({ path }) => path === `/api/sessions/${id}/acp`);
    assert(scoped.some(({ body }) => body.surface === "backends"));
    assert(scoped.some(({ body }) => body.surface === "routes" && body.input.kind === "native" && body.input.action === "list"));
  }
  assert(acpReads.every(({ body }) => !Object.hasOwn(body, "invocation") && ["list", "models"].includes(body.input.action)));
  await page.evaluate(() => { window.extensionFixture.scopedAcp = false; });
  console.log("EXTENSION_SURFACES_GREEN · Extra and ACP independent of /options · drafts restored");
}
