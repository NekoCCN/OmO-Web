import { expect, test } from "bun:test";
import { join } from "node:path";
import { webAcpRequest, webAcpWrites, type WebAcpRequest } from "../src/web-acp.ts";
import { seedOpenedSessions } from "./opened-session-fixture.ts";

const chrome = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");
const browserTest = test.skipIf(!chrome || typeof Bun.WebView !== "function");
const id = "acp-workbench", cwd = "/fixture/acp", base = `/api/sessions/${id}`;
const session = { id, cwd, name: "ACP workbench fixture", active: true };
const key = "a".repeat(64);
const roleModel = "role/Exact:V2", categoryModel = "category/Exact:V2";
const registeredModel = `fixture/${"registered-model-identifier-".repeat(4)}v2`;
const agent = { kind: "native", section: "agents", name: "audit", status: "ready", acpBackendEnabled: true,
  primary: "fixture/ordinary-role", acpBinding: { backend: "external-role", model: null },
  dag: { source: "acp", model: "acp", backend: "external-role" } };
const category = { ...agent, section: "categories", primary: "fixture/ordinary-category", acpBinding: { backend: "external-category", model: null },
  dag: { source: "acp", model: "acp", backend: "external-category" } };
const ordinary = { kind: "native", section: "categories", name: "local-check", primary: "fixture/inherited", status: "ready",
  dag: { source: "native", model: "route" } };
const unconfigured = Array.from({ length: 23 }, (_, index) => ({
  kind: "native", section: "agents", name: `unconfigured-${String(index + 1).padStart(2, "0")}`, status: "ready", primary: null,
}));
const roster = { manifestConfigured: true, agents: [
  { role: "external-role", boundRoles: ["audit"], enabled: true, registered: true, managed: false, managedModel: null },
  { role: "external-category", boundCategories: ["audit"], enabled: true, registered: true, managed: false, managedModel: null },
] };

for (const [width, theme] of [[320, "light"], [320, "dark"], [390, "light"], [390, "dark"], [1440, "light"], [1440, "dark"]] as const) {
  browserTest(`mixed routes and the read-only DAG preserve the conversation at ${width}px (${theme})`, async () => {
    const build = await Bun.build({ entrypoints: ["src/web/app.ts"], target: "browser" });
    const bundle = build.outputs[0];
    if (!bundle) throw new Error("Missing workbench bundle");
    const requests: WebAcpRequest[] = [], writes: string[] = [];
    const saved = new Map<string, string>();
    const messages = [{ role: "assistant", content: "The previous reply stays in this conversation." }];
    let routeList: "normal" | "failed" | "empty" = "normal", optionsReads = 0;
    let holdModel: ReturnType<typeof Promise.withResolvers<void>> | undefined, modelUnavailable = false;
    let running = false, eventStream: ReadableStreamDefaultController<string> | undefined;
    const turn = (active: boolean) => {
      running = active;
      if (!eventStream) throw new Error("No workbench event stream");
      eventStream.enqueue(`event: omo\ndata: ${JSON.stringify({ type: active ? "agent_start" : "agent_settled", sessionId: id })}\n\n`);
    };
    const response = (result: unknown) => Response.json({ ok: true, result });
    using server = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 0, routes: {
      "/": () => new Response(Bun.file("public/index.html"), { headers: { "Content-Type": "text/html" } }),
      "/app.js": () => new Response(bundle, { headers: { "Content-Type": "text/javascript" } }),
      "/api/bootstrap": Response.json({ sessions: [session], workspaces: [cwd], engine: { online: true }, token: "fixture" }),
      "/api/sessions": { GET: () => Response.json({ sessions: [session], workspaces: [cwd] }) },
      "/api/cli-history": Response.json({ available: true, sessions: [] }),
      "/api/events": () => new Response(new ReadableStream<string>({ start(controller) {
        eventStream = controller;
        controller.enqueue(`event: omo\ndata: ${JSON.stringify({ type: "ready", engine: { online: true } })}\n\n`);
      } })
        .pipeThrough(new TextEncoderStream()), { headers: { "Content-Type": "text/event-stream" } }),
      [base]: () => Response.json({ session, messages, state: { isStreaming: running } }),
      [`${base}/options`]: async () => {
        optionsReads++;
        await holdModel?.promise;
        return modelUnavailable ? Response.json({ code: "model_unavailable" }, { status: 503 }) : Response.json({
          commands: [{ invocation: "/acp-model" }, { invocation: "/subagent-model" }],
          models: [{ provider: "fixture", id: registeredModel.split("/")[1], name: "Registered option" }],
        });
      },
      [`${base}/details`]: Response.json({ stats: {} }),
      [`${base}/workbench-status`]: Response.json({ status: "empty" }),
      [`${base}/native-runtime`]: Response.json({ tasks: { status: "empty" }, dag: { status: "ok", coverage: "native_window", limitReached: false,
        rows: [{ key, name: "Existing DAG run", status: "running", nodeCount: 1, createdAt: 1, updatedAt: 2 }] } }),
      [`${base}/native-runtime/dag/${key}`]: Response.json({ status: "ok", name: "Existing DAG run", runStatus: "running",
        waves: [{ index: 0, nodes: [0] }], nodes: [{ id: 0, state: "running", attempt: 1, upstream: [], label: "Read-only fixture node" }] }),
      [`${base}/acp`]: { async POST(request) {
        const envelope = webAcpRequest.parse(await request.json());
        requests.push(envelope);
        if (running && webAcpWrites(envelope)) return Response.json({ ok: false, code: "session_busy" });
        if (envelope.surface === "backends") {
          const { input } = envelope;
          if (input.action === "list") return response(roster);
          if (input.action === "models" && input.role) {
            const model = input.role === "external-role" ? roleModel : categoryModel;
            return response({ role: input.role, enabled: true, status: "ready", supportsModelOverride: true,
              models: [{ id: model, label: model, ref: `acp:${input.role}/${model}`, selectable: true }] });
          }
        } else if (envelope.surface === "routes") {
          const { input } = envelope;
          if (input.action === "list") return input.kind && routeList === "failed" ? Response.json({ ok: false, code: "native_routes_unavailable" })
            : response({ routes: input.kind && routeList === "empty" ? [] : [...unconfigured, agent, category, ordinary] });
          if (input.action === "show") return response({ ...(input.name === ordinary.name ? ordinary : input.section === "agents" ? agent : category),
            ...saved.has(`${input.section}:${input.name}`) ? { primary: saved.get(`${input.section}:${input.name}`) } : {} });
          if (input.action === "set" && input.field === "model") {
            saved.set(`${input.section}:${input.name}`, String(input.value));
            return response({ kind: input.kind, section: input.section, name: input.name, field: input.field,
              value: input.value, scope: "user_config", changed: true });
          }
          if (input.action === "create") {
            saved.set(`${input.section}:${input.name}`, input.description ?? "");
            return response({ kind: "native", section: input.section, name: input.name, scope: "user_config", changed: true, restartRequired: true });
          }
        } else return response({ accepted: true });
        return Response.json({ ok: false, code: "invalid_arguments" });
      } },
    }, fetch(request) {
      const path = new URL(request.url).pathname;
      if (request.method === "POST" && path === `${base}/extra`) {
        return request.json().then(({ surface, input }) => {
          if ((surface === "context" || surface === "auto-compact") && input?.action === "show") {
            return Response.json({ ok: false, code: "unsupported" });
          }
          writes.push(path);
          return Response.json({}, { status: 404 });
        });
      }
      if (request.method === "POST") writes.push(path);
      if (/^\/[\w-]+\.(css|svg)$/u.test(path)) return new Response(Bun.file(`public${path}`));
      return Response.json({}, { status: 404 });
    } });
    const height = width === 320 ? 650 : width === 390 ? 740 : 900;
    await using browser = new Bun.WebView({ backend: { type: "chrome", path: chrome ?? undefined, url: false }, width, height });
    await seedOpenedSessions(browser, server.url, [id]);
    await browser.cdp("Emulation.setDeviceMetricsOverride", { width, height, mobile: width < 760, deviceScaleFactor: 1 });
    await browser.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await browser.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
      localStorage.setItem('omo-web-language','en'); localStorage.setItem('omo-web-theme',${JSON.stringify(theme)});` });
    const wait = (selector: string) => browser.evaluate(`new Promise((resolve,reject) => {
      const check = () => document.querySelector(${JSON.stringify(selector)})?.getClientRects().length;
      const timer = setTimeout(() => { observer.disconnect(); reject(Error(${JSON.stringify(`Not visible: ${selector}`)})); }, 5000);
      const observer = new MutationObserver(ready);
      function ready() { if (check()) { clearTimeout(timer); observer.disconnect(); resolve(true); } }
      observer.observe(document, { subtree: true, attributes: true, childList: true }); ready();
    })`);
    const set = async (selector: string, value: string) => {
      await wait(selector);
      await browser.evaluate(`(() => {
      const control = document.querySelector(${JSON.stringify(selector)}); control.value = ${JSON.stringify(value)};
      control.dispatchEvent(new Event('input', {bubbles:true})); control.dispatchEvent(new Event('change', {bubbles:true}));
      })()`);
    };
    const click = async (selector: string) => {
      await wait(selector);
      const point = await browser.evaluate<{ x: number; y: number; hit: boolean }>(`(() => {
        const target = document.querySelector(${JSON.stringify(selector)});
        target.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
        const { x, y, width, height } = target.getBoundingClientRect(), cx = x + width / 2, cy = y + height / 2;
        return { x: cx, y: cy, hit: target.contains(document.elementFromPoint(cx,cy)) };
      })()`);
      if (!point.hit) throw new Error(`Covered at ${width}px: ${selector}`);
      const { x, y } = point;
      await browser.cdp("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
      await browser.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
    };
    const chooseNext = async (selector: string) => {
      await click(selector);
      await browser.press("ArrowDown");
      await browser.press("Enter");
    };
    const capture = async (name: string) => {
      await browser.evaluate("document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))");
      expect(await browser.evaluate(`(() => { const scroller = document.querySelector('#details-scroll');
        return innerWidth === ${width} && document.documentElement.scrollWidth === innerWidth && scroller.scrollWidth === scroller.clientWidth; })()`)).toBe(true);
      const frames = process.env.ACP_NATIVE_CAPTURE;
      if (frames) await Bun.write(join(frames, `workbench-${name}-${width}-${theme}.png`), await browser.screenshot());
    };

    await browser.navigate(server.url.href);
    if (width < 760) await click("#open-navigation");
    await click(`.session-link[data-session="${id}"]`);
    await wait("#messages article");
    const draft = "Conversation draft must survive ACP.";
    await set("#prompt", draft);
    if (width < 760) await click("#details-button");
    await click("#runtime-open-subagents");
    await wait(".acp-route-ledger__row");
    await wait("#acp-agent-directory button");
    expect(await browser.evaluate("document.querySelector('.acp-route-ledger').innerText")).toContain("fixture/ordinary-role");
    await capture("agents-ledger");
    if (width <= 390) {
      const firstScreen = await browser.evaluate(`(() => {
        const scroll = document.querySelector('#details-scroll');
        const list = document.querySelector('.acp-route-ledger');
        const jump = document.querySelector('.acp-route-agents').getBoundingClientRect();
        const view = scroll.getBoundingClientRect();
        return { routes: list.childElementCount, scrollable: list.scrollHeight > list.clientHeight,
          accessibleWithoutScroll: scroll.scrollTop === 0 && jump.top >= view.top && jump.bottom <= view.bottom };
      })()`);
      expect(firstScreen).toEqual({ routes: 3, scrollable: false, accessibleWithoutScroll: true });
      await click('.acp-route-agents');
      expect(await browser.evaluate(`(() => {
        const run = document.querySelector('#acp-agent-directory button').getBoundingClientRect();
        const view = document.querySelector('#details-scroll').getBoundingClientRect();
        return [document.activeElement.id, run.top >= view.top && run.bottom <= view.bottom];
      })()`)).toEqual(['acp-agent-heading', true]);
      await click('.acp-route-pages button[aria-label="Next route page"]');
      expect(await browser.evaluate("document.querySelector('.acp-route-ledger').innerText")).toContain("unconfigured-01");
      await set(".acp-route-tools input", "unconfigured-23");
      expect(await browser.evaluate(`Array.from(document.querySelectorAll('[data-route-key]'), row => row.dataset.routeKey)`))
        .toEqual(["agents:unconfigured-23"]);
      await set(".acp-route-tools input", "audit category");
      await click('[aria-label="Edit audit (Category)"]');
      await wait(".acp-routes__saved");
      expect(requests.at(-1)).toEqual({ surface: "routes", input: { action: "show", kind: "native", section: "categories", name: "audit" } });
      await browser.press("Escape");
      expect(await browser.evaluate("[document.activeElement.getAttribute('aria-label'), document.querySelector('.acp-route-tools input').value]"))
        .toEqual(["Edit audit (Category)", "audit category"]);
      await set(".acp-route-tools input", "");
    }

    await set(".acp-route-tools input", "audit role");
    if (width === 390) turn(true);
    const initialOptionsReads = optionsReads;
    await click('[aria-label="Edit audit (Role)"]');
    await wait('.acp-route-switch select:has(option[value="categories:audit"])');
    await wait('.acp-routes__saved');
    expect(optionsReads).toBe(initialOptionsReads);
    await capture("route-detail");
    await chooseNext('.acp-route-switch select');
    await wait('.acp-routes__saved');
    expect(await browser.evaluate(`document.querySelector('.acp-route-switch select').value`)).toBe("categories:audit");
    expect(requests.at(-1)).toEqual({ surface: "routes", input: { action: "show", kind: "native", section: "categories", name: "audit" } });
    await click('.acp-routes__native-model-action');
    await wait(`.acp-native-model select:has(option[value="${registeredModel}"])`);
    expect(optionsReads).toBe(initialOptionsReads + 1);
    expect(await browser.evaluate("document.querySelector('.acp-native-model select').value")).toBe("fixture/ordinary-category");
    await chooseNext('.acp-native-model select');
    expect(await browser.evaluate("document.querySelector('.acp-native-model select').value")).toBe(registeredModel);
    await browser.evaluate("document.querySelector('.acp-route-switch').scrollIntoView({block:'nearest',behavior:'instant'})");
    await capture("route-model");
    if (width === 390) {
      await click('.acp-routes__editor button[type="submit"][aria-disabled="true"]');
      expect(requests.filter(webAcpWrites)).toEqual([]);
      turn(false);
      await wait('.acp-routes__editor button[type="submit"][aria-disabled="false"]');
    }
    await click('.acp-routes__editor button[type="submit"]');
    await wait('.acp-routes__success:not([hidden])').catch(async error => {
      throw new Error(`Model save: ${JSON.stringify({ last: requests.at(-1), page: await browser.evaluate(
        "document.querySelector('#subagent-route-panel').innerText",
      ) })}`, { cause: error });
    });
    expect(saved.get("categories:audit")).toBe(registeredModel);
    if (width === 390 && theme === "dark") {
      holdModel = Promise.withResolvers<void>();
      modelUnavailable = true;
      await click('.acp-routes__native-model-action');
      await wait('.acp-native-model .notice:not([hidden])');
      await click('.acp-routes__page:not([hidden]) .acp-routes__back');
      holdModel.resolve();
      holdModel = undefined;
      await wait('.acp-routes__saved');
      expect(await browser.evaluate("document.activeElement.classList.contains('acp-routes__native-model-action')")).toBe(true);
      await click('.acp-routes__native-model-action');
      await wait('.acp-native-model .notice.error:not([hidden])');
      await click('.acp-native-model summary');
      await wait('.acp-native-model input');
      await capture('route-model-fallback');
      await browser.press('Escape');
      modelUnavailable = false;
    }
    await browser.press("Escape");
    expect(await browser.evaluate("[document.activeElement.getAttribute('aria-label'), document.querySelector('.acp-route-tools input').value]"))
      .toEqual(["Edit audit (Role)", "audit role"]);
    await set(".acp-route-tools input", "");
    await click('[aria-label="Run audit (Role)"]');
    await wait(`#acp-agent-model:has(option[value="${roleModel}"])`);
    await set("#acp-agent-model", roleModel);
    await set("#acp-agent-prompt", "Review the role.");
    await click("#acp-agent-run button[type=submit]");
    await capture("agent");
    expect(requests.filter(webAcpWrites)).toHaveLength(1);
    await click("#acp-agent-run .acp-confirm .button--primary");
    await wait("#acp-agent-run .acp-success:not([hidden])");

    if (width === 390) holdModel = Promise.withResolvers<void>();
    await click("#subagent-route-panel .acp-route-tools > .button--primary");
    await set(".acp-routes__editor select", "agents");
    await set(".acp-routes__editor input[required]", "new-role");
    await set(".acp-routes__editor textarea", "A local role.");
    expect(saved.has("agents:new-role")).toBe(false);
    if (holdModel) {
      const buttonTop = `document.querySelector('.acp-routes__editor button[type=submit]').getBoundingClientRect().top`;
      const before = await browser.evaluate<number>(buttonTop);
      holdModel.resolve();
      holdModel = undefined;
      await wait(`.acp-native-model select:has(option[value="${registeredModel}"]):not(:disabled)`);
      expect(await browser.evaluate<number>(buttonTop)).toBe(before);
    }
    await click('.acp-routes__editor button[type=submit][aria-disabled="false"]');
    await wait("#subagent-route-panel .acp-routes__success:not([hidden])").catch(async error => {
      throw new Error(`Create route: ${JSON.stringify({ last: requests.at(-1), page: await browser.evaluate(
        "document.querySelector('#subagent-route-panel').innerText",
      ) })}`, { cause: error });
    });
    expect(saved.get("agents:new-role")).toBe("A local role.");

    if (width === 390) turn(true);
    await click("#runtime-open-dag");
    await click("#dag-acp-models");
    await set("#acp-dag-name", "Category dispatch");
    await set("#acp-dag-role-1", "categories:audit");
    await wait(`#acp-dag-model-1:has(option[value="${categoryModel}"])`);
    await set("#acp-dag-model-1", categoryModel);
    await set("#acp-dag-prompt-1", "Review the category.");
    await click(".acp-dag-actions .button--quiet");
    await set("#acp-dag-role-2", "categories:local-check");
    await set("#acp-dag-prompt-2", "Run a local check.");
    expect(await browser.evaluate(`document.querySelector('#acp-dag-role-2').closest('fieldset')
      .querySelector('.acp-dag-route-kind').textContent`)).toBe("Category");
    await capture("dag-editor");
    await click("#dag-acp-panel button[type=submit]");
    expect(requests.filter(request => request.surface === "dag")).toEqual([]);
    await capture("dag-confirm");
    if (width === 390) {
      await click('#dag-acp-panel .acp-confirm .button--primary[aria-disabled="true"]');
      expect(requests.filter(request => request.surface === "dag")).toEqual([]);
      expect(await browser.evaluate("document.querySelector('#prompt').value")).toBe(draft);
      turn(false);
      await wait('#dag-acp-panel .acp-confirm .button--primary[aria-disabled="false"]');
    }
    await click("#dag-acp-panel .acp-confirm .button--primary");
    await wait("#dag-acp-panel .acp-success:not([hidden])");
    expect(requests.filter(webAcpWrites)).toEqual([
      { surface: "routes", input: { action: "set", kind: "native", section: "categories", name: "audit", field: "model", value: registeredModel, confirm: true } },
      { surface: "agent", input: { kind: "agent", role: "audit", model: roleModel, prompt: "Review the role.", requestId: expect.any(String) } },
      { surface: "routes", input: { action: "create", kind: "native", section: "agents", name: "new-role", description: "A local role.", confirm: true } },
      { surface: "dag", input: { name: "Category dispatch", requestId: expect.any(String), nodes: [
        { id: "node-1", source: "acp", kind: "category", role: "audit", model: categoryModel, prompt: "Review the category.", dependsOn: [] },
        { id: "node-2", source: "native", kind: "category", role: "local-check", prompt: "Run a local check.", dependsOn: [] },
      ] } },
    ]);
    await click("#runtime-dag-current .dag-run > summary");
    await click(".dag-canvas-open");
    await wait("#dag-canvas-back");
    expect(await browser.evaluate("[...document.querySelectorAll('#dag-acp-actions,#dag-acp-panel')].map(n => n.getClientRects().length)")).toEqual([0, 0]);
    await capture("read-only-dag");
    await click("#dag-canvas-back");
    await wait("#dag-acp-panel:not([hidden])");
    if (width === 390 && theme === "dark") {
      routeList = "failed";
      await click('#runtime-open-subagents');
      await wait('#subagent-route-panel .notice.error:not([hidden])');
      expect(await browser.evaluate("document.querySelector('#subagent-route-panel').innerText")).toContain('Could not load native routes.');
      await capture('routes-failed');
      routeList = "empty";
      await click('#subagent-route-panel .acp-routes__back');
      await wait('#subagent-route-panel .acp-route-count:not([hidden])');
      expect(await browser.evaluate("document.querySelector('.acp-route-count').textContent")).toBe('No native routes reported.');
      await capture('routes-empty');
      await click('[aria-label="Run external-role"]');
      await wait('#acp-agent-model');
    }
    expect(writes).toEqual([]);
    expect(await browser.evaluate("document.querySelector('#prompt').value")).toBe(draft);

    await browser.navigate(server.url.href);
    await wait("#messages article");
    expect(await browser.evaluate("[document.querySelector('#prompt').value, document.querySelector('#messages').innerText]")).toEqual([
      draft, expect.stringContaining("The previous reply stays in this conversation."),
    ]);
    expect(writes).toEqual([]);
    expect(requests.filter(webAcpWrites)).toHaveLength(4);
  }, 25_000);
}
