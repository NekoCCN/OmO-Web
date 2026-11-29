import { expect, test } from "bun:test";
import { seedOpenedSessions } from "./opened-session-fixture.ts";

const chrome = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");
const browserTest = test.skipIf(!chrome || typeof Bun.WebView !== "function");
const evidence = process.env.EXECUTION_UI_SCREENSHOTS;
const session = { id: "execution-ui", cwd: "/fixture/workbench", name: "Release verification", active: true };
const base = `/api/sessions/${session.id}`;
const taskKey = "b".repeat(64);
const otherKey = "c".repeat(64);
const runKey = "a".repeat(64);
const cursor = `6.${"d".repeat(64)}`;
const createdAt = Date.UTC(2026, 10, 29, 8);
const updatedAt = createdAt + 83_000;
const tasks = [
  { key: taskKey, title: "Review artifact", status: "running", createdAt, updatedAt, agent: "delivery-worker",
    executionMode: "in-process", description: "Check the release archive against the manifest.",
    configuredModel: "fixture/requested", effectiveModel: { provider: "fixture", modelId: "review-v2", reasoning: "high" } },
  { key: otherKey, title: "Review artifact", status: "completed", createdAt, updatedAt, category: "quick",
    executionMode: "process", configuredModel: "fixture/fast" },
];
const run = { key: runKey, name: "Release checks", status: "running", nodeCount: 4, createdAt, updatedAt,
  counts: { running: 1, blocked: 1, completed: 2 } };
const monitors = { activeCount: 2, truncated: false, monitors: [
  { id: "build", description: "Build completion", paused: false, startedAtMs: createdAt },
  { id: "release", description: "Release readiness", paused: true, startedAtMs: updatedAt },
] };
const graph = {
  status: "ok", name: run.name, startedAt: createdAt, runStatus: "running",
  waves: [{ index: 0, nodes: [0] }, { index: 1, nodes: [1, 2] }, { index: 2, nodes: [3] }],
  nodes: [
    { id: 0, label: "Prepare build", upstream: [], state: "completed" },
    { id: 1, label: "Review artifact", upstream: [0], state: "running", taskKey, attempt: 1,
      agent: "delivery-worker", configuredModel: "fixture/node", startedAt: createdAt },
    { id: 2, label: "Check checksum", upstream: [0], state: "completed" },
    { id: 3, label: "Publish check", upstream: [1, 2], state: "blocked" },
  ],
};

const wait = (browser: Bun.WebView, condition: string) => browser.evaluate(`new Promise((resolve, reject) => {
  const timer = setTimeout(() => { observer.disconnect(); reject(new Error(${JSON.stringify(condition)})); }, 4500);
  const observer = new MutationObserver(check);
  function check() {
    if (!(${condition})) return;
    clearTimeout(timer); observer.disconnect(); resolve(true);
  }
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true }); check();
})`);
const visible = (selector: string) => `document.querySelector(${JSON.stringify(selector)})?.getClientRects().length`;
const text = (selector: string, value: string) =>
  `document.querySelector(${JSON.stringify(selector)})?.innerText.includes(${JSON.stringify(value)})`;
const frames = (browser: Bun.WebView) => browser.evaluate(`new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`);
async function clickInPane(browser: Bun.WebView, selector: string) {
  await wait(browser, visible(selector));
  const query = `document.querySelector(${JSON.stringify(selector)})`;
  const scrolled = await browser.evaluate(`(() => {
    const node = ${query};
    node.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    const pane = node.closest("#details-scroll");
    return [node.getBoundingClientRect().top, pane?.scrollTop, pane?.scrollHeight, pane?.clientHeight];
  })()`);
  await frames(browser);
  const point = await browser.evaluate<{ x: number; y: number; hit: boolean; obstruction: string | null }>(`(() => {
    const node = ${query};
    const rect = node.getBoundingClientRect();
    const x = rect.x + rect.width / 2;
    const y = rect.y + rect.height / 2;
    const target = document.elementFromPoint(x, y);
    return { x, y, hit: node.contains(target), obstruction: target?.outerHTML.slice(0, 120) ?? null };
  })()`);
  if (!point.hit) throw new Error(`${selector} is covered at (${point.x}, ${point.y}): ${point.obstruction}; after scroll: ${JSON.stringify(scrolled)}`);
  const { x, y } = point;
  await browser.cdp("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
  await browser.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
}

async function workbench(width: number, height: number, theme: string, check: (
  browser: Bun.WebView, requests: string[], writes: unknown[],
  monitorEvent: (data: object, owner?: string) => void,
  shellEvent: (data: object, owner?: string) => void,
  endedEvent: (data: object, owner?: string) => void,
  shellRosterEvent: (data: object, owner?: string) => void,
) => Promise<void>) {
  const bundle = Bun.file("dist/app.js");
  if (!(await bundle.exists())) throw new Error("Run bun run build before the execution UI gate.");
  const requests: string[] = [];
  const writes: unknown[] = [];
  let cancelled = false;
  let monitorSnapshot: object | undefined;
  let endedSnapshot: object | undefined;
  let shellSnapshot: object | undefined;
  let shellRoster: object | undefined;
  let stream: ReadableStreamDefaultController<string> | undefined;
  const roster = () => ({ status: "ok", omittedCount: 0,
    rows: tasks.map(task => cancelled && task.key === taskKey ? { ...task, status: "cancelled" } : task) });
  using server = Bun.serve({
    hostname: "127.0.0.1", port: 0, idleTimeout: 0,
    routes: {
      "/": () => new Response(Bun.file("public/index.html"), { headers: {
        "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'",
      } }),
      "/app.js": () => new Response(bundle),
      ...Object.fromEntries(["styles.css", "workbench.css", "tool-ledger.css", "dag-graph.css", "icons.svg", "favicon.svg"]
        .map(file => [`/${file}`, () => new Response(Bun.file(`public/${file}`))])),
      "/api/bootstrap": Response.json({ sessions: [session], workspaces: [session.cwd], engine: { online: true }, token: "fixture" }),
      "/api/cli-history": Response.json({ available: true, sessions: [] }),
      "/api/events": () => new Response(new ReadableStream<string>({
        start(controller) { stream = controller; controller.enqueue(": fixture\n\n"); },
        cancel() { stream = undefined; },
      }).pipeThrough(new TextEncoderStream()), { headers: { "Content-Type": "text/event-stream" } }),
      [base]: Response.json({ session, state: {}, messages: [{ role: "user", content: "Verify the release artifacts." }] }),
      [`${base}/options`]: Response.json({}),
      [`${base}/workbench-status`]: Response.json({ status: "empty" }),
      [`${base}/details`]: Response.json({ stats: {} }),
    },
    async fetch(request) {
      const { pathname, search } = new URL(request.url);
      requests.push(`${request.method} ${pathname}${search}`);
      switch (`${request.method} ${pathname}`) {
        case `GET ${base}/background`: return Response.json({ tasks: roster(),
          monitors: monitorSnapshot ? { status: "ok", ...monitorSnapshot } : { status: "unavailable", reason: "no_snapshot" },
          ended: endedSnapshot ? { status: "ok", ended: [endedSnapshot] } : { status: "unavailable", reason: "no_snapshot" },
          shell: shellRoster ? { status: "ok", ...shellRoster, age: shellSnapshot ? [shellSnapshot] : [] }
            : { status: "unavailable", reason: "no_snapshot" } });
        case `POST ${base}/background/actions`: {
          const body = await request.json();
          writes.push([request.headers.get("X-OmO-Token"), body]);
          if (body.key !== taskKey) return Response.json({ code: "task_not_found" }, { status: 404 });
          if (body.action === "cancel") cancelled = true;
          return Response.json({ status: "ok", action: body.action, key: body.key, kind: cancelled ? "cancelled" : "queued" });
        }
        case `GET ${base}/native-runtime`: return Response.json({
          tasks: roster(), dag: { status: "ok", coverage: "native_window", limitReached: false, rows: [run] },
        });
        case `GET ${base}/native-runtime/dag/${runKey}`:
          return search === "?scope=current" ? Response.json(graph) : new Response(null, { status: 400 });
        case `GET ${base}/native-runtime/task/${taskKey}/output`: return Response.json({
          status: "ok", taskStatus: "running", coverage: "full", next: search ? undefined : cursor,
          previous: search ? `0.${"e".repeat(64)}` : undefined,
          effectiveModel: { provider: "fixture", modelId: "review-v3", reasoning: "high" },
          rows: [{ kind: "assistant", text: search ? "Manifest entries match." : "Inspecting the release archive." }],
        });
        default: return new Response(null, { status: 404 });
      }
    },
  });
  await using browser = new Bun.WebView({ backend: { type: "chrome", path: chrome ?? undefined, url: false },
    width, height });
  await seedOpenedSessions(browser, server.url, [session.id]);
  await browser.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await browser.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    if (location.origin !== ${JSON.stringify(server.url.origin)}) return;
    localStorage.setItem("omo-web-language", "en");
    localStorage.setItem("omo-web-theme", ${JSON.stringify(theme)});
  })()` });
  await browser.navigate(server.url.href);
  const viewport = await browser.evaluate<[number, number]>("([innerWidth, innerHeight])");
  if (viewport[0] !== width || viewport[1] !== height) await browser.resize(width, height);
  expect(await browser.evaluate("([innerWidth, innerHeight])")).toEqual([width, height]);
  if (width < 760) await clickInPane(browser, "#open-navigation");
  await clickInPane(browser, "#session-list .session-link");
  await wait(browser, text("#messages", "Verify the release artifacts."));
  if (width <= 1000) await clickInPane(browser, "#details-button");
  await check(browser, requests, writes, (data, owner = session.id) => {
    if (owner === session.id) monitorSnapshot = data;
    if (!stream) throw new Error("No fixture event stream");
    stream.enqueue(`event: omo\ndata: ${JSON.stringify({ type: "extension_event", name: "terminal_monitor_state",
      sessionId: owner, data })}\n\n`);
  }, (data, owner = session.id) => {
    if (owner === session.id) shellSnapshot = data;
    if (!stream) throw new Error("No fixture event stream");
    stream.enqueue(`event: omo\ndata: ${JSON.stringify({ type: "extension_event", name: "terminal_background_age",
      sessionId: owner, data })}\n\n`);
  }, (data, owner = session.id) => {
    if (owner === session.id) endedSnapshot = data;
    if (!stream) throw new Error("No fixture event stream");
    stream.enqueue(`event: omo\ndata: ${JSON.stringify({ type: "extension_event", name: "terminal_monitor_ended",
      sessionId: owner, data })}\n\n`);
  }, (data, owner = session.id) => {
    if (owner === session.id) shellRoster = data;
    if (!stream) throw new Error("No fixture event stream");
    stream.enqueue(`event: omo\ndata: ${JSON.stringify({ type: "extension_event", name: "omo.terminal.background",
      sessionId: owner, data })}\n\n`);
  });
}

async function capture(browser: Bun.WebView, pane: string, width: number, theme: string) {
  if (!evidence) return;
  await browser.evaluate(`document.fonts.ready.then(() => true)`);
  await frames(browser);
  await Bun.write(`${evidence}/${pane}-${width}-${theme}.png`, await browser.screenshot());
}

for (const [width, height] of [[390, 844], [1440, 900]] as const) {
  for (const theme of evidence ? ["light", "dark"] : ["light"]) {
    browserTest(`seeded execution views at ${width}px (${theme})`, async () => {
      await workbench(width, height, theme, async (browser, requests, writes, monitorEvent, shellEvent, endedEvent, shellRosterEvent) => {
        expect(requests.filter(path => /background|native-runtime/u.test(path))).toEqual([]);
        await clickInPane(browser, "#runtime-open-subagents");
        await wait(browser, visible(".task-run > summary"));
        await clickInPane(browser, ".task-run > summary");
        expect(await browser.evaluate(text(".task-run[open]", "fixture/review-v2"))).toBe(true);
        expect(await browser.evaluate(text(".task-run[open]", "1m 23s"))).toBe(true);
        expect(requests.filter(path => /\/output|\/native-runtime\/dag\//u.test(path))).toEqual([]);
        await clickInPane(browser, ".task-output-open");
        await wait(browser, text(".task-output", "Inspecting the release archive."));
        expect(await browser.evaluate(text(".task-run[open]", "fixture/review-v3"))).toBe(true);
        await capture(browser, "agents", width, theme);
        await clickInPane(browser, '[aria-label="Next page"]');
        await wait(browser, text(".task-output", "Manifest entries match."));
        await capture(browser, "agents-output", width, theme);
        expect(requests.filter(path => /\/output/u.test(path))).toEqual([
          `GET ${base}/native-runtime/task/${taskKey}/output`,
          `GET ${base}/native-runtime/task/${taskKey}/output?cursor=${cursor}`,
        ]);
        await clickInPane(browser, "#runtime-open-dag");
        await wait(browser, visible(".dag-run > summary"));
        expect(requests.some(path => path.includes("/dag/"))).toBe(false);
        await clickInPane(browser, ".dag-run > summary");
        await wait(browser, visible(".dag-graph-node[data-node='1']"));
        await capture(browser, "dag", width, theme);
        await browser.evaluate(`document.querySelector(".dag-graph-node[data-node='1']").focus()`);
        await browser.press("Enter");
        await wait(browser, text(".dag-selected-node", "fixture/node"));
        expect(await browser.evaluate(`Array.from(document.querySelectorAll(".dag-graph-edges path[data-from]"),
          edge => [edge.dataset.from, edge.dataset.to]).sort()`)).toEqual([["0", "1"], ["0", "2"], ["1", "3"], ["2", "3"]]);
        expect(await browser.evaluate(text(".dag-selected-node", "Prepare build"))).toBe(true);
        expect(await browser.evaluate(`document.activeElement.matches(".dag-selected-node summary")`)).toBe(true);
        await capture(browser, "dag-node", width, theme);
        await browser.evaluate(`(() => {
          window.executionOldGraph = document.querySelector(".dag-graph-map");
          document.querySelector("#details-refresh").click();
        })()`);
        await wait(browser, `!window.executionOldGraph.isConnected && document.activeElement.matches(".dag-selected-node summary") &&
          document.querySelector(".dag-graph-node[data-node='1']").getAttribute("aria-pressed") === "true"`);
        await clickInPane(browser, ".node-task-jump");
        await wait(browser, visible(`.task-run[data-task-key="${taskKey}"][open] .task-dag-jump`));
        expect(await browser.evaluate(`document.activeElement.closest(".task-run").dataset.taskKey`)).toBe(taskKey);
        await clickInPane(browser, ".task-dag-jump");
        await wait(browser, `document.activeElement.closest("[data-selected-node]")?.dataset.selectedNode === "1"`);
        expect(requests.filter(path => /\/output/u.test(path))).toHaveLength(2);
        await clickInPane(browser, "#runtime-open-background");
        await wait(browser, text("#runtime-background h3", "Shell"));
        await wait(browser, text("#runtime-background", "Monitor status unavailable"));
        await wait(browser, text("#runtime-background", "Not reported"));
        shellRosterEvent({ activeCount: 1, truncated: false, sessions: [
          { id: "bash_9", description: "Foreign shell", startedAtMs: createdAt },
        ] }, "another-session");
        shellRosterEvent({ activeCount: 1, truncated: false, sessions: [
          { id: "bash_7", description: "Local build shell", startedAtMs: createdAt },
        ] });
        await wait(browser, text("#runtime-background", "Local build shell"));
        expect(await browser.evaluate(text("#runtime-background", "Foreign shell"))).toBe(false);
        monitorEvent({ activeCount: 1, truncated: false, monitors: [
          { id: "foreign", description: "Foreign monitor", paused: false, startedAtMs: createdAt },
        ] }, "another-session");
        monitorEvent(monitors);
        await wait(browser, text("#runtime-background", "Release readiness"));
        expect(await browser.evaluate(text("#runtime-background", "Foreign monitor"))).toBe(false);
        shellEvent({ kind: "running", id: "bash_999", description: "sleep 60", startedAtMs: createdAt,
          ageMinutes: 10, autoReapMinutes: null, stopBashId: "bash_999" }, "another-session");
        shellEvent({ kind: "running", id: "bash_7", description: "sleep 60", startedAtMs: createdAt,
          ageMinutes: 10, autoReapMinutes: 30, stopBashId: "bash_7" });
        await wait(browser, text("#runtime-background", "kill_bash bash_7"));
        expect(await browser.evaluate(text("#runtime-background", "bash_999"))).toBe(false);
        expect(await browser.evaluate(text("#runtime-background", "kill_bash bash_7"))).toBe(true);
        expect(await browser.evaluate(`[...document.querySelectorAll("#runtime-background li strong")]
          .filter(label => label.textContent === "bash_7").length`)).toBe(1);
        endedEvent({ id: "old_1", description: "Old build watch", startedAtMs: createdAt,
          endedAtMs: updatedAt, reason: "exit", exitCode: 0, fireCount: 2 }, "another-session");
        endedEvent({ id: "old_2", description: "Drained watch", startedAtMs: createdAt,
          endedAtMs: updatedAt, reason: "timeout", exitCode: null, fireCount: 0 });
        await wait(browser, text("#runtime-background", "Drained watch"));
        expect(await browser.evaluate(text("#runtime-background", "Old build watch"))).toBe(false);
        await capture(browser, "background", width, theme);
        expect(await browser.evaluate(`document.querySelectorAll("#runtime-background button").length`)).toBe(0);
        expect(writes).toEqual([]);
        monitorEvent({ activeCount: 0, monitors: [], truncated: false });
        await wait(browser, text("#runtime-background", "No monitors"));
        shellRosterEvent({ activeCount: 0, sessions: [], truncated: false });
        await wait(browser, text("#runtime-background", "No background Shell"));
        expect(await browser.evaluate(text("#runtime-background", "kill_bash bash_7"))).toBe(false);
        expect(await browser.evaluate(`document.querySelector("#details-scroll").scrollWidth ===
          document.querySelector("#details-scroll").clientWidth`)).toBe(true);
      });
    }, 30_000);
  }
}

browserTest("keyboard reaches the background tab in a short 390px inspector", async () => {
  await workbench(390, 420, "light", async browser => {
    await browser.press("ArrowRight");
    await wait(browser, text("#runtime-background h3", "Shell"));
    expect(await browser.evaluate(`document.activeElement.id`)).toBe("runtime-open-background");
    expect(await browser.evaluate(`(() => {
      const node = document.activeElement;
      const { x, y, width, height } = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    })()`)).toBe(true);
    await capture(browser, "background-short", 390, "light");
    await browser.press("Escape");
    expect(await browser.evaluate("document.activeElement.id")).toBe("details-button");
  });
}, 15_000);
