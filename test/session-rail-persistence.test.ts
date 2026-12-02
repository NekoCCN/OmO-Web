import { expect, test } from "bun:test";
import { WorkbenchFixture } from "./workbench-state-fixture.ts";

const chromium = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");
const browserTest = test.skipIf(!chromium || typeof Bun.WebView !== "function");
const session = { id: "persisted", name: "Retained session", cwd: "/fixture/rail", active: true, running: false, updatedAt: 1 };
const sibling = { ...session, id: "sibling", name: "Other session", cwd: "/fixture/other" };

async function waitFor(browser: Bun.WebView, condition: string): Promise<void> {
  await browser.evaluate(`new Promise((resolve, reject) => {
    const observer = new MutationObserver(check);
    const timer = setTimeout(() => { observer.disconnect(); reject(Error(${JSON.stringify(condition)})); }, 5000);
    function check() { if (${condition}) { clearTimeout(timer); observer.disconnect(); resolve(true); } }
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    check();
  })`);
}

browserTest("explicit membership survives a fresh tab and an absent server row", async () => {
  const built = await Bun.build({ entrypoints: ["src/web/app.ts"], target: "browser" });
  const bundle = built.outputs[0];
  if (!built.success || !bundle) throw new Error("Could not bundle workbench");
  let present = true;
  let directoryAvailable = true;
  let resumeFails = true;
  const requests: string[] = [];
  const actions: string[] = [];
  const targets: string[] = [];
  using workbench = new WorkbenchFixture();
  const catalog = () => Response.json({ token: "fixture-token", workbenchState: true, sessions: present ? [session, sibling] : [sibling],
    workspaces: directoryAvailable ? [session.cwd, sibling.cwd] : [sibling.cwd], engine: { online: true } });
  using server = Bun.serve({
    hostname: "127.0.0.1", port: 0, idleTimeout: 0,
    routes: {
      "/": () => new Response(Bun.file("public/index.html")),
      "/app.js": () => new Response(bundle),
      "/api/bootstrap": catalog,
      "/api/workbench-state": request => workbench.request(request),
      "/api/sessions": catalog,
      "/api/events": () => workbench.stream(),
      "/api/sessions/:id": request => {
        requests.push(request.params.id);
        return Response.json({ session, state: {}, messages: [] });
      },
      "/api/sessions/:id/actions": { POST: async request => {
        const body = await request.json() as { action: string };
        actions.push(body.action);
        targets.push(request.params.id);
        if (body.action === "resume" && resumeFails) return Response.json({ error: "Resume refused" }, { status: 409 });
        return Response.json({ session: { ...session, active: body.action === "resume", running: false }, result: {} });
      } },
      "/api/sessions/:id/options": () => Response.json({}),
      "/api/sessions/:id/details": () => Response.json({}),
      "/api/sessions/:id/workbench-status": () => Response.json({}),
    },
    fetch(request) {
      const pathname = new URL(request.url).pathname;
      return new Response(Bun.file(`public${pathname}`));
    },
  });
  await using browser = new Bun.WebView({ backend: { type: "chrome", path: chromium ?? undefined, url: false }, width: 1440, height: 900 });
  await browser.navigate("about:blank");
  await browser.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
    if (location.origin === ${JSON.stringify(server.url.origin)} && !sessionStorage.getItem("seeded")) {
      sessionStorage.setItem("seeded", "1");
      sessionStorage.setItem("omo-web-open-sessions", '["persisted"]');
    }
  ` });
  await browser.navigate(server.url.href);
  const row = '#session-list [data-session="persisted"]';
  const retry = '[data-session-row="persisted"] .session-rail-retry';
  await waitFor(browser, `document.querySelector(${JSON.stringify(row)})`);
  await browser.click(row);
  await waitFor(browser, `!document.querySelector("#prompt").disabled`);
  await browser.click("#prompt");
  await browser.type("Unsaved draft");
  expect(await browser.evaluate(`Boolean(document.querySelector('[data-pause-session="persisted"]'))`)).toBe(true);
  await browser.click('[data-pause-session="persisted"]');
  await waitFor(browser, `!document.querySelector("#resume").hidden`);
  expect(await browser.evaluate(`Boolean(document.querySelector(${JSON.stringify(row)}))`)).toBe(true);
  expect(await browser.evaluate(`document.querySelector("#prompt").value`)).toBe("Unsaved draft");
  expect(actions).toEqual(["close"]);
  await browser.click("#resume");
  await waitFor(browser, `document.querySelector(${JSON.stringify(retry)})?.checkVisibility()`);
  expect(await browser.evaluate(`document.querySelector('[data-session-row="persisted"]').textContent`)).toContain("Resume refused");
  resumeFails = false;
  await browser.click(retry);
  await waitFor(browser, `!document.querySelector("#prompt").disabled`);
  expect(await browser.evaluate(`document.querySelector("#prompt").value`)).toBe("Unsaved draft");
  expect(actions).toEqual(["close", "resume", "resume"]);
  expect(targets).toEqual(["persisted", "persisted", "persisted"]);
  await using otherTab = new Bun.WebView({ backend: { type: "chrome", path: chromium ?? undefined, url: false }, width: 1440, height: 900 });
  await otherTab.navigate(server.url.href);
  await otherTab.evaluate(`(async () => {
    const state = await (await fetch("/api/workbench-state")).json();
    await fetch("/api/workbench-state", { method: "POST", headers: { "Content-Type": "application/json", "X-OmO-Token": "fixture-token" },
      body: JSON.stringify({ type: "open", id: "sibling", base: state.revision }) });
  })()`);
  await waitFor(browser, `document.querySelector('#session-list [data-session="sibling"]')`);
  await browser.evaluate(`(() => { sessionStorage.clear(); sessionStorage.setItem("seeded", "1"); })()`);
  present = false;
  await browser.reload();
  await waitFor(browser, `document.querySelector("#connection").dataset.state === "online"`);
  expect(await browser.evaluate(`Boolean(document.querySelector(${JSON.stringify(row)}))`)).toBe(true);
  expect(await browser.evaluate(`document.querySelector(${JSON.stringify(row)})?.textContent`)).toContain(session.id);
  expect(requests).toEqual(["persisted", "persisted"]);
  await browser.click(retry);
  expect(requests).toEqual(["persisted", "persisted"]);
  directoryAvailable = false;
  await browser.reload();
  await waitFor(browser, `document.querySelector("#connection").dataset.state === "online"`);
  expect(await browser.evaluate(`document.querySelector(${JSON.stringify(row)})?.textContent`)).toContain(session.id);
  expect(await browser.evaluate(`document.querySelector(${JSON.stringify(row)})?.closest("[data-cwd]").dataset.cwd`)).toBe("");
  await browser.click('[data-remove-session="persisted"]');
  expect(await browser.evaluate(`Boolean(document.querySelector(${JSON.stringify(row)}))`)).toBe(false);
  expect(await browser.evaluate(`Boolean(document.querySelector('#session-list [data-session="sibling"]'))`)).toBe(true);
  expect(actions).toEqual(["close", "resume", "resume"]);
}, 30000);
