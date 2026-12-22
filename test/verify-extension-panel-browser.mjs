// Run with the same owned Chrome/OmOWright paths as verify-command-keys.mjs.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startApp } from "../src/server.ts";
import { openedSessionsOnFirstLoad } from "./opened-session-fixture.ts";

const { OMO_HANDOFF_OMOWRIGHT: loader, OMO_HANDOFF_CHROMIUM: browserPath, OMO_EXTENSION_FRAMES: frames } = process.env;
assert(loader && browserPath, "Set OMO_HANDOFF_OMOWRIGHT and OMO_HANDOFF_CHROMIUM");
const { loadOmowright } = await import(pathToFileURL(resolve(loader)).href);
const { omowright } = await loadOmowright();
const root = await mkdtemp(join(homedir(), ".cache", "ow-ext-"));
const cwd = join(root, "work");
let app, browser;
try {
  await mkdir(cwd);
  app = await startApp({ dataDir: join(root, "data"), workspaces: [cwd], port: 0,
    engineCommand: [process.execPath, fileURLToPath(new URL("./command-engine-fixture.ts", import.meta.url)), "--machine-catalog"] });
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
    window.fetch = (url, init) => {
      const path = String(url);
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
      if (path.endsWith("/extra")) {
        const body = JSON.parse(init.body);
        fixture.extraCalls.push({ path, body });
        const { surface, input } = body;
        const result = surface === "prompts" && input.action === "list" ? { prompts: [] }
          : surface === "mode" && !input.value ? { mode: "omo", changed: false }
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
  await verifyFirstClassSurfaces({ page, cdp, wait, click, locate, escape, value, text, calls, select, state, link, prompt, ids, toggleCommand });
  if (process.argv.includes("--surfaces-only")) return;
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
        await page.screenshot({ path: join(frames, `command-entry-${width}-${theme}.png`) });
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
        await page.screenshot({ path: join(frames, `management-${width}-${theme}.png`) });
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
        await page.screenshot({ path: join(frames, `acp-${width}-${theme}.png`) });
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
  await choose("/mode");
  assert.equal(await page.evaluate(() => document.activeElement.id), "extension-operation");
  await select("switch");
  await page.evaluate(() => document.querySelector('.session-mode-card[data-mode-id="senpi"]').click());
  await click("#extension-run");
  await receipt("mode", { ok: true, result: { mode: "senpi", previous: "standard", changed: true } });
  await state("success");
  assert.match(await text("#extension-result"), /senpi/);
  assert.match(await text("#extension-result"), /原生编码工具面|Native coding surface/);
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

async function verifyFirstClassSurfaces({ page, cdp, wait, click, locate, escape, value, text, calls, select, state, link, prompt, ids, toggleCommand }) {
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
  const collapse = async (owner, origin) => {
    await click(`${owner} #extension-back`);
    await wait(`${origin}[aria-expanded="false"]:focus`);
    assert(await page.evaluate(() => !!document.querySelector("#command-dialog:not([open]) #extension-panel[hidden]")));
  };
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
    if (frames) await page.screenshot({ path: join(frames, "native-acp-dag-accepted-320.png") });
    console.log("EXTENSION_ACP_DAG_GREEN · review/cancel/confirm · exact model ID · no command relay · activity refreshed");
  };
  const noActions = async () => assert.deepEqual(await calls(), []);
  const normalDraft = "Normal draft survives first-class features";
  const commandDraft = "/echo Command draft survives first-class features";
  await page.evaluate(() => { window.extensionFixture.scopedAcp = true; });
  await wait(`${libraryEntry}:not([hidden])`);
  await prompt.fill(normalDraft);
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

    await toggleCommand();
    await open("#manage-button", manager);
    await click(modeEntry);
    await formIn(manager, "#session-extension-slot", "/mode", "show");
    await select("switch");
    await settle(manager);
    assert.doesNotMatch(await text("#extension-operation"), /Plan guidance|规划提示/);
    assert.deepEqual(await page.evaluate(() => Array.from(document.querySelectorAll(".session-mode-card"), o => o.dataset.modeId)), ["omo", "standard", "bot", "senpi", "chat"]);
    assert.equal(await page.evaluate(() => document.querySelector("#extension-field-value").hidden), true);
    await reachable("#extension-run", manager);
    if (frames) await page.screenshot({ path: join(frames, `five-modes-${width}.png`) });
    await collapse(manager, modeEntry);
    assert.equal(await page.evaluate(() => Boolean(document.querySelector("#manage-dialog #auto-compaction-settings"))), false);
    await reachable(`${manager} #manage-compact-slot [data-key="compact"]`, manager);
    await click(`${manager} [data-close]`);
    await wait("#manage-button:focus");
    assert.equal(await value("#prompt"), commandDraft);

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
    if (frames && width !== 390) await page.screenshot({ path: join(frames, `native-acp-${width}.png`) });
    if (width === 320) await startDag();
    await click(`${details} [data-close]`);
    await wait("#details-button:focus");
    assert.equal(await value("#prompt"), commandDraft);
    await toggleCommand();
    assert.equal(await value("#prompt"), normalDraft);
    await noActions();
    assert.deepEqual(await options(), initialOptions, `${width}px: native entries reuse the loaded /options`);
    console.log(`EXTENSION_SURFACES · ${width}px · library · mode · compaction · routes · ACP capability · drafts · no writes or options refetch`);
  }

  await omowright.emulate(page, "desktop-1440");
  await settle("#workspace-shell");
  await openRoutes();
  const legacyPath = `/api/sessions/${ids[1]}/options`;
  await page.evaluate(path => { window.extensionFixture.legacyPath = path; }, legacyPath);
  await click(link(1));
  await wait(`${link(1)}[aria-current="true"]`);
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
  await click(link(0));
  await wait(`${link(0)}[aria-current="true"]`);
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
