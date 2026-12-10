import { expect, test } from "bun:test";
import { WorkbenchFixture } from "./workbench-state-fixture.ts";

const chromium = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable") ?? Bun.which("google-chrome");
const browserTest = test.skipIf(!chromium || typeof Bun.WebView !== "function");
const evidence = process.env.OMO_SESSION_RAIL_EVIDENCE;
const roots = ["/fixture/workbench/alpha", "/fixture/workbench/beta"] as const;
const entries = [
  { id: "alpha-one", name: "Alpha one", cwd: roots[0], active: true, running: false, updatedAt: Date.UTC(2026, 10, 27, 12) },
  { id: "alpha-two", name: "Alpha two", cwd: roots[0], active: true, running: true, updatedAt: Date.UTC(2026, 10, 27, 11) },
  { id: "beta-one", name: "Beta one", cwd: roots[1], active: true, running: false, updatedAt: Date.UTC(2026, 10, 27, 10) },
  { id: "web-only", name: "Native title", cwd: roots[0], active: true, running: false, updatedAt: Date.UTC(2026, 10, 27, 9) },
];
const [first, second] = entries;
const firstHistory = "1".repeat(64);
const secondHistory = "2".repeat(64);
const unlinkedHistory = "3".repeat(64);
const draft = "Draft in Alpha two, not sent";
const sessionLink = ".session-link[data-session]";
const railLink = `#session-list ${sessionLink}`;
const fileRow = (id: string) => `#cli-history-list button[data-history="${id}"]`;
const disclosure = `#session-list [data-cwd="${roots[0]}"] button[aria-expanded]`;
const row = (selector: string, id: string) => `${selector}[data-session="${id}"]`;
const close = (id: string) =>
  `#session-list :is([data-close-session="${id}"], li:has(${row(sessionLink, id)}) [data-close-session])`;
const welcome = `!document.querySelector("#welcome").hidden && document.querySelector("#composer-shell").hidden`;
const ready = `document.querySelector("#connection").dataset.state === "online" && !document.querySelector("#new-sidebar").disabled`;
const transcript = (id: string) => `Snapshot for ${id}`;
const query = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;

async function waitFor(browser: Bun.WebView, condition: string): Promise<void> {
  await browser.evaluate(`new Promise((resolve, reject) => {
    const observer = new MutationObserver(check);
    const timeout = setTimeout(() => { observer.disconnect(); reject(Error(${JSON.stringify(condition)})); }, 4000);
    function check() { if (${condition}) { clearTimeout(timeout); observer.disconnect(); resolve(true); } }
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    check();
  })`);
}

function sessionIds(browser: Bun.WebView, selector: string): Promise<string[]> {
  return browser.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].map(node => node.dataset.session).sort()`);
}

function visibleConversation(id: string): string {
  return `${query(`${row(railLink, id)}[aria-current="true"]`)}
    && !document.querySelector("#composer-shell").hidden
    && document.querySelector("#messages").textContent.includes(${JSON.stringify(transcript(id))})`;
}

function waitForTransitions(browser: Bun.WebView) {
  return browser.evaluate(`Promise.allSettled(document.getAnimations()
    .filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime))
    .map(animation => animation.finished))`);
}

async function showRail(browser: Bun.WebView, mobile: boolean): Promise<void> {
  if (mobile && !await browser.evaluate(`document.querySelector("#open-navigation").getAttribute("aria-expanded") === "true"`)) {
    await browser.click("#open-navigation");
    await waitFor(browser, `document.querySelector("#open-navigation").getAttribute("aria-expanded") === "true"`);
    await waitForTransitions(browser);
  }
}

async function capture(browser: Bun.WebView, width: number, state: string): Promise<void> {
  if (!evidence) return;
  for (const color of ["light", "dark"]) {
    await browser.evaluate(`(() => {
      const field = document.querySelector("#theme");
      field.value = ${JSON.stringify(color)};
      field.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await waitForTransitions(browser);
    await Bun.write(`${evidence}/${width}-${state}-${color}.png`, await browser.screenshot());
  }
}

async function openPicker(browser: Bun.WebView, mobile: boolean): Promise<void> {
  await showRail(browser, mobile);
  await browser.click("#cli-history-button");
  await waitFor(browser, `document.querySelector("#cli-history-dialog").open
    && document.activeElement.dataset.directory === ${JSON.stringify(roots[0])}
    && document.querySelectorAll("#cli-history-tree button[data-directory]").length === ${roots.length}`);
  await browser.press("Enter");
  await waitFor(browser, `document.querySelector('#cli-history-tree > li > button[aria-expanded="true"]').dataset.directory === ${JSON.stringify(roots[0])}
    && ${query(fileRow(firstHistory))} && ${query(fileRow(secondHistory))}
    && !document.querySelector("#cli-history-refresh").hasAttribute("aria-disabled")`);
}

async function openFileSession(browser: Bun.WebView, historyId: string, content: string): Promise<void> {
  await browser.click(fileRow(historyId));
  await waitFor(browser, `document.querySelector("#cli-history-messages article") && !document.querySelector("#cli-history-resume").disabled`);
  await browser.click("#cli-history-resume");
  await waitFor(browser, `!document.querySelector("#cli-history-dialog").open && (${content})`);
}

function focusOn(browser: Bun.WebView, selector: string): Promise<boolean> {
  return browser.evaluate(`document.activeElement.matches(${JSON.stringify(selector)})
    && document.activeElement.getClientRects().length > 0 && !document.activeElement.closest("[inert]")`);
}

for (const [width, locale] of [[1440, "en"], [390, "zh-CN"]] as const) {
  browserTest(`Session rail closes only the confirmed target and restores explicit membership (${width}px, ${locale})`, async () => {
    const built = await Bun.build({ entrypoints: ["src/web/app.ts"], target: "browser" });
    const bundle = built.outputs[0];
    if (!built.success || !bundle) throw new Error("Could not bundle the workbench");
    const snapshots: string[] = [];
    const pickedDirectories: string[] = [];
    const sessions = new Map(entries.map(entry => [entry.id, entry]));
    const writes: unknown[] = [];
    const expectedWrites: typeof writes = [];
    let workspaces: readonly string[] = roots;
    let closeResponse: Promise<Response> | undefined;
    let publish: ((event: object) => void) | undefined;
    using workbench = new WorkbenchFixture();
    const asset = (path: string) => () => new Response(Bun.file(`public/${path}`));
    const catalog = () => Response.json({ token: "fixture-token", sessions: [...sessions.values()], workspaces, fileBrowser: { platform: "posix" }, engine: { online: true }, workbenchState: true });
    using server = Bun.serve({
      hostname: "127.0.0.1", port: 0, idleTimeout: 0,
      routes: {
        "/": asset("index.html"),
        "/fixture-locale": () => new Response(`<script>localStorage.setItem("omo-web-language", "${locale}")</script>`, {
          headers: { "Content-Type": "text/html" },
        }),
        "/styles.css": asset("styles.css"), "/workbench.css": asset("workbench.css"),
      "/tool-ledger.css": asset("tool-ledger.css"), "/dag-graph.css": asset("dag-graph.css"),
      "/agent-journal.css": asset("agent-journal.css"),
        "/icons.svg": asset("icons.svg"), "/favicon.svg": asset("favicon.svg"), "/app.js": () => new Response(bundle),
        "/api/bootstrap": catalog,
        "/api/workbench-state": request => workbench.request(request, () => publish?.({ type: "workbench-state-changed" })),
        "/api/events": () => new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(": fixture\n\n");
            publish = event => controller.enqueue(`event: omo\ndata: ${JSON.stringify(event)}\n\n`);
          },
        }).pipeThrough(new TextEncoderStream()), { headers: { "Content-Type": "text/event-stream" } }),
        "/api/cli-history": request => {
          const cwd = new URL(request.url).searchParams.get("cwd") ?? "";
          pickedDirectories.push(cwd);
          return Response.json({ available: true, sessions: cwd === first.cwd ? [
            { id: firstHistory, name: "Native title", cwd, adopted: true, webSessionId: first.id },
            { id: secondHistory, name: "Native title", cwd, adopted: true, webSessionId: second.id },
            { id: unlinkedHistory, name: "Native title", cwd, adopted: false },
          ] : [] });
        },
        "/api/cli-history/:id": { GET: () => Response.json({ session: { name: "Native title" }, messages: [
          { role: "user", content: "On-disk transcript" },
        ] }) },
        "/api/sessions": { GET: catalog },
        "/api/sessions/:id": { GET: request => {
          const id = request.params.id;
          snapshots.push(id);
          const session = sessions.get(id);
          if (!session?.active) return Response.json({ error: "Session is inactive" }, { status: 409 });
          return Response.json({ session, state: {}, messages: [{ role: "user", content: transcript(id) }] });
        } },
        "/api/sessions/:id/actions": { POST: async request => {
          const id = request.params.id;
          const body: unknown = await request.json();
          writes.push({ id, body });
          if (JSON.stringify(body) === '{"action":"close"}' && closeResponse) return closeResponse;
          const session = sessions.get(id);
          if (session && JSON.stringify(body) === '{"action":"resume"}') {
            const resumed = { ...session, active: true, running: false };
            sessions.set(id, resumed);
            return Response.json({ session: resumed, result: {} });
          }
          return Response.json({ error: "Unexpected action" }, { status: 400 });
        } },
        "/api/sessions/:id/options": { GET: () => Response.json({}) },
        "/api/sessions/:id/details": { GET: () => Response.json({ stats: {}, runtime: {} }) },
        "/api/sessions/:id/workbench-status": { GET: () => Response.json({ status: "ok", pendingTodo: 0 }) },
      },
      fetch(request) {
        const path = new URL(request.url).pathname;
        if (path.startsWith("/api/") && !["GET", "HEAD", "OPTIONS"].includes(request.method)) writes.push(`${request.method} ${path}`);
        return new Response(null, { status: 404 });
      },
    });
    const mobile = width < 760;
    await using browser = new Bun.WebView({ backend: { type: "chrome", path: chromium ?? undefined, url: false }, width, height: 844 });
    await browser.navigate(new URL("/fixture-locale", server.url).href);
    await browser.navigate(server.url.href);
    await waitFor(browser, ready);
    expect(await browser.evaluate("document.documentElement.lang")).toBe(locale);
    await showRail(browser, mobile);
    await capture(browser, width, "initial");
    expect(await sessionIds(browser, railLink)).toEqual([]);
    expect(await browser.evaluate(`(${welcome}) && !document.querySelector("#list-empty").hidden`)).toBe(true);
    expect(await browser.evaluate(`Array.from(document.querySelectorAll("#session-list [data-cwd]"), node => node.dataset.cwd).sort()`))
      .toEqual([...roots]);
    expect(snapshots).toEqual([]);

    await openPicker(browser, mobile);
    expect(pickedDirectories).toEqual([roots[0]]);
    expect(await browser.evaluate(`Array.from(document.querySelectorAll("#cli-history-results .session-link"),
      entry => entry.dataset.history ?? entry.dataset.session)`)).toEqual([firstHistory, secondHistory, unlinkedHistory]);
    const historyMark = `[data-cli-history-row="${firstHistory}"] .cli-history-linked`;
    expect(await browser.evaluate(`${query(fileRow(firstHistory))}.querySelector(".cli-history-name").innerText`)).toBe("Native title");
    expect(await browser.evaluate(`${query(historyMark)} === null`)).toBe(true);
    expect(await sessionIds(browser, railLink)).toEqual([]);
    expect(await browser.evaluate(welcome)).toBe(true);
    expect(snapshots).toEqual([]);

    await openFileSession(browser, firstHistory, visibleConversation(first.id));
    expect(await sessionIds(browser, railLink)).toEqual([first.id]);
    expect(snapshots).toEqual([first.id]);
    await openPicker(browser, mobile);
    expect(await browser.evaluate(`${query(historyMark)}.textContent`)).toBe(locale === "en" ? "Opened in Web" : "已在 Web 打开");
    expect(await browser.evaluate(`document.querySelectorAll("#cli-history-list .cli-history-linked").length`)).toBe(1);
    await openFileSession(browser, secondHistory, visibleConversation(second.id));
    const storage = `JSON.parse(localStorage.getItem("omo-web-open-sessions")).map(item => typeof item === "string" ? item : item.id).sort()`;
    expect(await browser.evaluate(storage)).toEqual([first.id, second.id]);
    await browser.click("#prompt");
    await browser.type(draft);
    await showRail(browser, mobile);
    expect(await sessionIds(browser, railLink)).toEqual([first.id, second.id]);
    expect(snapshots).toEqual([first.id, second.id]);
    expect(await browser.evaluate(`${query(disclosure)}.getAttribute("aria-expanded")`)).toBe("true");
    await capture(browser, width, "two-open");

    await browser.click(disclosure);
    expect(await browser.evaluate(`${query(disclosure)}.getAttribute("aria-expanded")`)).toBe("false");
    expect(await browser.evaluate(`!!${query(disclosure)}.closest("[data-cwd]").getClientRects().length
      && [...document.querySelectorAll(${JSON.stringify(railLink)})].every(node => !node.checkVisibility())`)).toBe(true);
    expect(await browser.evaluate(`document.querySelector("#messages").textContent.includes(${JSON.stringify(transcript(second.id))})
      && document.querySelector("#prompt").value === ${JSON.stringify(draft)}`)).toBe(true);
    await capture(browser, width, "directory-collapsed");
    expect(await focusOn(browser, disclosure)).toBe(true);
    await browser.press("Enter");
    await waitFor(browser, `${query(disclosure)}?.getAttribute("aria-expanded") === "true"`);
    expect(await browser.evaluate(`${query(row(railLink, second.id))}.checkVisibility()`)).toBe(true);
    await browser.click(row(railLink, second.id));
    await waitFor(browser, visibleConversation(second.id));
    expect(await browser.evaluate(`document.querySelector("#prompt").value`)).toBe(draft);
    expect(snapshots).toEqual([first.id, second.id]);
    await showRail(browser, mobile);

    const pendingText = locale === "en" ? "Removing…" : "正在移除…";
    const failedText = locale === "en" ? "Couldn't safely remove. Try again." : "无法安全移除，请重试。";
    const pending = (id: string) => `${query(close(id))}?.getAttribute("aria-disabled") === "true"
      && ${query(row(railLink, id))}?.textContent.includes(${JSON.stringify(pendingText)})`;
    const startClose = async (id: string) => {
      const response = Promise.withResolvers<Response>();
      closeResponse = response.promise;
      await browser.click(close(id));
      expectedWrites.push({ id, body: { action: "close" } });
      expect(await sessionIds(browser, railLink)).toContain(id);
      await waitFor(browser, pending(id));
      return response.resolve;
    };
    const firstClose = await startClose(second.id);
    expect(await focusOn(browser, close(second.id))).toBe(true);
    expect(await browser.evaluate(`Boolean(${visibleConversation(second.id)}) && document.querySelector("#prompt").disabled`)).toBe(true);
    expect(await browser.evaluate(`${query(close(first.id))}.getAttribute("aria-disabled") !== "true"`)).toBe(true);
    await browser.press("Enter");
    await browser.evaluate(`document.querySelector("#composer").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))`);
    expect(await browser.evaluate(storage)).toEqual([first.id, second.id]);
    await capture(browser, width, "close-pending");
    const confirmFailure = async (message = failedText) => {
      await waitFor(browser, `!(${pending(second.id)}) && [...document.querySelectorAll('[role="status"], [role="alert"]')]
        .some(node => node.textContent.includes(${JSON.stringify(message)}))`);
      expect(await browser.evaluate(`${query(close(second.id))}?.closest("li").textContent.includes(${JSON.stringify(message)})`)).toBe(true);
      expect(await browser.evaluate(`Boolean(${visibleConversation(second.id)}) &&
        !document.querySelector("#prompt").disabled && document.querySelector("#prompt").value === ${JSON.stringify(draft)}`)).toBe(true);
      expect(await browser.evaluate(storage)).toEqual([first.id, second.id]);
      expect(writes).toEqual(expectedWrites);
    };
    firstClose(Response.json({ code: "session_busy", error: "Close refused" }, { status: 409 }));
    await confirmFailure(locale === "en" ? "The turn or queue is still active. Session kept." : "回合或队列仍在运行，会话已保留。");
    expect(await focusOn(browser, close(second.id))).toBe(true);
    await capture(browser, width, "close-refused");

    const inactive = { ...second, active: false, running: false };
    for (const invalid of [
      Response.json({ session: { ...inactive, id: first.id }, result: {} }),
      Response.json({ session: { ...inactive, cwd: roots[1] }, result: {} }),
      Response.json({ session: { ...inactive, active: undefined }, result: {} }),
      Response.json({ session: { ...inactive, running: true }, result: {} }),
      Response.json({ session: inactive }),
      Response.json({ session: inactive, result: {} }, { status: 202 }),
    ]) {
      const respond = await startClose(second.id);
      respond(invalid);
      await confirmFailure();
    }
    const paused = Promise.withResolvers<string>();
    browser.addEventListener("Fetch.requestPaused", event => {
      if (event instanceof MessageEvent && typeof event.data?.requestId === "string") paused.resolve(event.data.requestId);
    }, { once: true });
    await browser.cdp("Fetch.enable", { patterns: [{ urlPattern: `*/api/sessions/${second.id}/actions`, requestStage: "Response" }] });
    const disconnected = await startClose(second.id);
    disconnected(Response.json({ session: inactive, result: {} }));
    await browser.cdp("Fetch.failRequest", { requestId: await paused.promise, errorReason: "ConnectionReset" });
    await browser.cdp("Fetch.disable");
    await confirmFailure();

    const confirmCurrent = await startClose(second.id);
    await browser.click("#search");
    expect(await focusOn(browser, "#search")).toBe(true);
    const closedSecond = { ...inactive, updatedAt: first.updatedAt + 1 };
    sessions.set(second.id, closedSecond);
    expect(publish).toBeDefined();
    publish?.({ type: "sessions" });
    await waitFor(browser, `${query(railLink)}?.dataset.session === "${second.id}"`);
    expect(await browser.evaluate(`Boolean((${pending(second.id)}) && (${visibleConversation(second.id)}))`)).toBe(true);
    confirmCurrent(Response.json({ session: closedSecond, result: {} }));
    await waitFor(browser, welcome);
    expect(await sessionIds(browser, railLink)).toEqual([first.id]);
    expect(await sessionIds(browser, `${railLink}[aria-current="true"]`)).toEqual([]);
    expect(await focusOn(browser, "#search")).toBe(true);
    expect(snapshots).toEqual([first.id, second.id]);
    await showRail(browser, mobile);
    await capture(browser, width, "active-closed");

    await openPicker(browser, mobile);
    await openFileSession(browser, secondHistory, `!document.querySelector("#resume").hidden && !document.querySelector("#resume").disabled`);
    expect(snapshots).toEqual([first.id, second.id]);
    expect(writes).toEqual(expectedWrites);
    expect(await browser.evaluate(`!document.querySelector("#resume").disabled`)).toBe(true);
    await browser.click("#resume");
    expectedWrites.push({ id: second.id, body: { action: "resume" } });
    await waitFor(browser, visibleConversation(second.id));
    expect(await browser.evaluate(`document.querySelector("#prompt").value`)).toBe(draft);
    expect(await sessionIds(browser, railLink)).toEqual([first.id, second.id]);
    await showRail(browser, mobile);
    const confirmNoncurrent = await startClose(first.id);
    const inactiveFirst = { ...first, active: false, running: false };
    sessions.set(first.id, inactiveFirst);
    confirmNoncurrent(Response.json({ session: inactiveFirst, result: {} }));
    await waitFor(browser, `!${query(row(railLink, first.id))}`);
    expect(await sessionIds(browser, railLink)).toEqual([second.id]);
    expect(await browser.evaluate(`Boolean(${visibleConversation(second.id)}) && document.querySelector("#prompt").value === ${JSON.stringify(draft)}`))
      .toBe(true);
    expect(await focusOn(browser, [row(railLink, second.id), close(second.id), disclosure].join(", "))).toBe(true);
    expect(snapshots).toEqual([first.id, second.id, second.id]);
    expect(writes).toEqual(expectedWrites);
    expect(await browser.evaluate(storage)).toEqual([second.id]);
    await capture(browser, width, "one-remaining");

    workspaces = [roots[0]];
    await browser.evaluate(`sessionStorage.setItem("omo-web-open-sessions", '["alpha-two","beta-one","unknown"]')`);
    await browser.reload();
    await waitFor(browser, ready);
    await waitFor(browser, visibleConversation(second.id));
    await showRail(browser, mobile);
    expect(await sessionIds(browser, railLink)).toEqual([second.id]);
    expect(await sessionIds(browser, `${railLink}[aria-current="true"]`)).toEqual([second.id]);
    expect(snapshots).toEqual([first.id, second.id, second.id, second.id]);
    expect(await browser.evaluate(storage)).toEqual([second.id]);
    expect(writes).toEqual(expectedWrites);
    await capture(browser, width, "same-tab-reload");
  }, 20000);
}
