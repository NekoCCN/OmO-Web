import { expect, test } from "bun:test";
import { seedOpenedSessions } from "./opened-session-fixture.ts";

const chrome = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");
const browserTest = test.skipIf(!chrome || typeof Bun.WebView !== "function");
const evidence = process.env.EXECUTION_UI_SCREENSHOTS;
const laneEvidence = process.env.EXECUTION_LANE_EVIDENCE ?? evidence;
const session = { id: "execution-ui", cwd: "/fixture/workbench", name: "Release verification", active: true };
const base = `/api/sessions/${session.id}`;
const taskKey = "b".repeat(64);
const otherKey = "c".repeat(64);
const runKey = "a".repeat(64);
const cursor = `6.${"d".repeat(64)}`;
const assistantOutput = "Inspecting the release archive.";
const finalOutput = "Archive matches the manifest.";
const olderOutput = "Manifest entries match.\nLiteral text: <strong>verified</strong>.";
const outputRows = (language = "en") => [
  { kind: "final", text: language === "zh" ? "归档与清单一致。" : finalOutput },
  { kind: "assistant", text: language === "zh" ? "正在核对归档。" : assistantOutput },
  { kind: "tool", text: "read" },
  { kind: "tool", text: "bash", failed: true },
];
const createdAt = Date.UTC(2026, 10, 29, 8);
const updatedAt = createdAt + 83_000;
const tasks = [
  { key: taskKey, title: "Review artifact", status: "running", createdAt, updatedAt, agent: "delivery-worker",
    executionMode: "in-process", description: "Check the release archive against the manifest.",
    configuredModel: "fixture/requested", effectiveModel: { provider: "fixture", modelId: "review-v2", reasoning: "high" } },
  { key: otherKey, title: "Review artifact", status: "completed", createdAt, updatedAt, category: "quick",
    executionMode: "process", configuredModel: "fixture/fast" },
  { key: "d".repeat(64), title: "Check platform signatures", status: "failed", createdAt, updatedAt, agent: "delivery-worker" },
  { key: "e".repeat(64), title: "Compare the published checksums with the release manifest", status: "pending",
    createdAt, updatedAt, category: "quick" },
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
async function clickInPane(browser: Bun.WebView, selector: string, scroll = true) {
  await wait(browser, visible(selector));
  const query = `document.querySelector(${JSON.stringify(selector)})`;
  const scrolled = await browser.evaluate(`(() => {
    const node = ${query};
    if (${scroll}) node.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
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
  setTaskStatuses: (states: Readonly<Record<string, string>>) => void,
) => Promise<void>, output?: (query: string) => Response | Promise<Response> | undefined, language = "en",
  readBackground?: () => Promise<Response>, transcript?: (query: string) => Response) {
  const bundle = Bun.file(process.env.OMO_EXECUTION_UI_BUNDLE ?? "dist/app.js");
  if (!(await bundle.exists())) throw new Error("Run bun run build before the execution UI gate.");
  const requests: string[] = [];
  const writes: unknown[] = [];
  let cancelled = false;
  let states: Readonly<Record<string, string>> = {};
  let monitorSnapshot: object | undefined;
  let endedSnapshot: object | undefined;
  let shellSnapshot: object | undefined;
  let shellRoster: object | undefined;
  let stream: ReadableStreamDefaultController<string> | undefined;
  const roster = () => ({ status: "ok", omittedCount: 0,
    rows: tasks.map(task => ({ ...task, status: cancelled && task.key === taskKey ? "cancelled" : states[task.key] ?? task.status })) });
  using server = Bun.serve({
    hostname: "127.0.0.1", port: 0, idleTimeout: 0,
    routes: {
      "/": () => new Response(Bun.file("public/index.html"), {
        headers: { "Content-Type": "text/html",
          "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'" },
      }),
      "/app.js": () => new Response(bundle),
      ...Object.fromEntries(["styles.css", "workbench.css", "context-controls.css", "acp-placement.css", "tool-ledger.css", "dag-graph.css", "agent-journal.css", "icons.svg", "favicon.svg"]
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
        case `GET ${base}/background`: return readBackground ? readBackground() : Response.json({ tasks: roster(),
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
          childTranscript: Boolean(transcript),
          tasks: roster(), dag: { status: "ok", coverage: "native_window", limitReached: false, rows: [run] },
        });
        case `GET ${base}/native-runtime/dag/${runKey}`:
          return search === "?scope=current" ? Response.json(graph) : new Response(null, { status: 400 });
        case `GET ${base}/native-runtime/task/${taskKey}/transcript`: return transcript?.(search) ?? new Response(null, { status: 404 });
        case `GET ${base}/native-runtime/task/${taskKey}/output`: return (await output?.(search)) ?? Response.json({
          status: "ok", taskStatus: "running", coverage: "full", next: search ? undefined : cursor,
          previous: search ? `0.${"e".repeat(64)}` : undefined,
          effectiveModel: { provider: "fixture", modelId: "review-v3", reasoning: "high" },
          rows: search ? [{ kind: "assistant", text: olderOutput }] : outputRows(),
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
    localStorage.setItem("omo-web-language", ${JSON.stringify(language)});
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
  }, next => { states = next; });
}

async function capture(browser: Bun.WebView, pane: string, width: number, theme: string, destination = evidence) {
  if (!destination) return;
  await browser.evaluate(`document.fonts.ready.then(() => true)`);
  await frames(browser);
  await Bun.write(`${destination}/${pane}-${width}-${theme}.png`, await browser.screenshot());
}

browserTest("agent rows show live diffusion and settle once on real state changes", async () => {
  for (const [width, theme] of [[1440, "light"], [390, "dark"]] as const) {
    const failedKey = "d".repeat(64);
    await workbench(width, 780, theme, async (browser, requests, _writes, _monitor, _shell, _ended, _roster, setStates) => {
      setStates({ [failedKey]: "running" });
      await browser.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
      await clickInPane(browser, "#runtime-open-subagents");
      const row = (key: string) => `.task-run[data-task-key="${key}"]`;
      const main = row(taskKey);
      const secondary = row(failedKey);
      await wait(browser, visible(`${main} [data-state=running]`));
      await wait(browser, visible(`${secondary} [data-state=running]`));
      const motion = (selector: string, running = false) => browser.evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(`${selector} > summary${running ? " .execution-heading" : ""}`)}), "::after").animationName`);
      expect(await motion(main, true)).toBe("journal-run-wave");
      expect(await motion(row(otherKey))).toBe("none");
      await capture(browser, "agent-roster-live", width, theme);
      await clickInPane(browser, `${main} > summary`);
      await clickInPane(browser, ".task-output-open");
      await wait(browser, visible(".task-reader-open"));
      await clickInPane(browser, ".task-reader-open");
      await wait(browser, visible('#task-reader-dialog[data-task-state="running"]'));
      expect(await browser.evaluate(`getComputedStyle(document.querySelector(".task-reader-header"), "::after").animationName`)).toBe("journal-run-wave");
      await browser.evaluate(`Promise.allSettled(document.querySelector("#task-reader-dialog").getAnimations({subtree:true})
        .filter(a => Number.isFinite(a.effect.getComputedTiming().endTime)).map(a => a.finished))`);
      await capture(browser, "agent-window-live", width, theme);
      await browser.press("Escape");
      await clickInPane(browser, ".task-back");
      setStates({ [taskKey]: "completed", [failedKey]: "failed" });
      await clickInPane(browser, "#details-refresh");
      await wait(browser, visible(`${main}[data-task-arrival=done]`));
      await wait(browser, visible(`${secondary}[data-task-arrival=failed]`));
      expect(await motion(main)).toBe("journal-receipt-wave");
      expect(await motion(secondary)).toBe("journal-refusal-wave");
      await capture(browser, "agent-roster-resolved", width, theme);
      const reads = requests.filter(path => path.endsWith("/native-runtime")).length;
      await clickInPane(browser, "#details-refresh");
      await wait(browser, `!document.querySelector(${JSON.stringify(`${main}[data-task-arrival]`)})`);
      expect(requests.filter(path => path.endsWith("/native-runtime"))).toHaveLength(reads + 1);
      expect(await motion(main, true)).toBe("none");
      await browser.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      setStates({ [taskKey]: "running" });
      await clickInPane(browser, "#details-refresh");
      await wait(browser, visible(`${main} [data-state=running]`));
      expect(await motion(main)).toBe("none");
    });
  }
}, 25000);

browserTest("background loads independent rosters when a monitor ends during the snapshot read", async () => {
  const requested = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  await workbench(1440, 900, "light", async (browser, requests, _writes, _monitor, _shell, ended) => {
    try {
      await clickInPane(browser, "#runtime-open-background");
      await requested.promise;
      ended({ id: "watch-one", description: "Watch finished while loading", startedAtMs: createdAt,
        endedAtMs: updatedAt, reason: "exit", exitCode: 0, fireCount: 1 });
      await wait(browser, text("#runtime-background", "Watch finished while loading"));
      response.resolve(Response.json({
        monitors: { status: "ok", ...monitors },
        ended: { status: "ok", ended: [] },
        shell: { status: "ok", activeCount: 1, truncated: false, age: [],
          sessions: [{ id: "bash_8", description: "Shell from snapshot", startedAtMs: createdAt }] },
      }));
      await wait(browser, ["Watch finished while loading", "Release readiness", "Shell from snapshot"]
        .map(line => text("#runtime-background", line)).join(" && "));
      expect(requests.filter(line => line === `GET ${base}/background`)).toHaveLength(1);
    } finally {
      response.resolve(new Response(null, { status: 500 }));
    }
  }, undefined, "en", () => { requested.resolve(); return response.promise; });
});

for (const [width, height] of [[390, 844], [1440, 900]] as const) {
  for (const theme of evidence ? ["light", "dark"] : ["light"]) {
    browserTest(`seeded execution views at ${width}px (${theme})`, async () => {
      await workbench(width, height, theme, async (browser, requests, writes, monitorEvent, shellEvent, endedEvent, shellRosterEvent) => {
        expect(requests.filter(path => /background|native-runtime/u.test(path))).toEqual([]);
        await clickInPane(browser, "#runtime-open-subagents");
        await wait(browser, visible(".task-run > summary"));
        expect(await browser.evaluate(`[...document.querySelectorAll(".task-run > summary")].map(summary => {
          const state = summary.querySelector(".execution-state").getBoundingClientRect();
          const title = summary.querySelector("strong").getBoundingClientRect();
          return state.bottom <= title.top;
        })`)).toEqual([true, true, true, true]);
        await capture(browser, "journal-roster", width, theme, laneEvidence);
        await clickInPane(browser, ".task-run > summary");
        expect(await browser.evaluate(text(".task-run[open]", "fixture/review-v2"))).toBe(true);
        expect(await browser.evaluate(text(".task-run[open]", "1m 23s"))).toBe(true);
        expect(requests.filter(path => /\/output|\/native-runtime\/dag\//u.test(path))).toEqual([]);
        await capture(browser, "journal-reader", width, theme, laneEvidence);
        await clickInPane(browser, ".task-output-open");
        await wait(browser, text(".task-output", assistantOutput));
        expect(await browser.evaluate(`(() => {
          const activity = document.querySelector(".task-output");
          const context = document.querySelector(".task-run[open] .task-description");
          return {
            context: context?.textContent,
            contextOutsideActivity: !activity.contains(context),
            coverage: activity.querySelector("[role=status]").textContent,
            entries: [...activity.querySelectorAll("li")].map(row => [
              row.dataset.kind, row.querySelector(".metric-label")?.textContent,
              row.querySelector("p, code")?.textContent, row.querySelector(".task-output-tool-state")?.textContent ?? null,
            ]),
            buttons: activity.querySelectorAll("button").length,
          };
        })()`)).toEqual({
          context: "Check the release archive against the manifest.",
          contextOutsideActivity: true,
           coverage: expect.stringContaining("Recorded output"),
          entries: [
            ["final", "Final answer", finalOutput, null],
            ["assistant", "Assistant", assistantOutput, null],
            ["tool", "Tool", "read", null],
            ["tool", "Tool", "bash", "Failed"],
          ],
          buttons: 3,
        });
        if (width === 1440) await capture(browser, "timeline-desktop", width, theme, laneEvidence);
        expect(await browser.evaluate(text(".task-run[open]", "fixture/review-v3"))).toBe(true);
        await capture(browser, "agents", width, theme);
        await clickInPane(browser, '[aria-label="Next page"]');
        await wait(browser, text(".task-output", "Manifest entries match."));
        expect(await browser.evaluate(`(() => {
          const body = document.querySelector(".task-output-row > .prose");
          return [body.querySelector("p").textContent, body.querySelector("strong")];
        })()`)).toEqual([olderOutput, null]);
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

browserTest("Audit: Escape closes the floating reader before the dock without disturbing the composer", async () => {
  await workbench(1440, 900, "light", async (browser, requests, writes) => {
    await clickInPane(browser, "#runtime-open-subagents");
    await clickInPane(browser, ".task-run > summary");
    await clickInPane(browser, ".task-reader-open");
    await wait(browser, text("#task-reader-dialog", assistantOutput));
    const popoverLayers = () => browser.evaluate(`[
      document.querySelector("#workspace-preferences").matches(":popover-open"),
      document.querySelector("#task-reader-dialog").open, document.querySelector("#details-dialog").open,
      document.activeElement.id
    ]`);
    await browser.click("#preferences-button");
    expect(await popoverLayers()).toEqual([true, true, true, "theme"]);
    await browser.press("Escape");
    expect(await popoverLayers()).toEqual([false, true, true, "preferences-button"]);
    await browser.click("#prompt");
    await browser.type("Keep this exact draft.");
    await browser.press("ArrowLeft", { modifiers: ["Shift"] });
    const read = () => browser.evaluate<{
      focus: string; text: string; selection: [number, number, string]; reader: boolean; dock: boolean;
    }>(`(() => {
      const prompt = document.querySelector("#prompt");
      return { focus: document.activeElement.id, text: prompt.value,
        selection: [prompt.selectionStart, prompt.selectionEnd, prompt.selectionDirection],
        reader: document.querySelector("#task-reader-dialog").open, dock: document.querySelector("#details-dialog").open };
    })()`);
    const before = await read();
    expect(before).toEqual({ focus: "prompt", text: "Keep this exact draft.", selection: [21, 22, "backward"],
      reader: true, dock: true });
    await capture(browser, "escape-before", 1440, "light", laneEvidence);
    await browser.press("Escape");
    const after = await read();
    expect(after).toEqual({ ...before, reader: false });
    await capture(browser, "escape-after", 1440, "light", laneEvidence);
    if (laneEvidence) await Bun.write(`${laneEvidence}/reader-escape.json`, JSON.stringify({ before, after }, null, 2));
    expect(requests.filter(path => /\/output/u.test(path))).toEqual([`GET ${base}/native-runtime/task/${taskKey}/output`]);
    expect(writes).toEqual([]);
    await browser.press("Escape");
    expect(await browser.evaluate(`[document.activeElement.id, document.querySelector("#details-dialog").open,
      document.querySelector("#prompt").value]`)).toEqual(["details-button", false, "Keep this exact draft."]);
  });
});

browserTest("Audit: keyboard opens the short phone reader without the pointer entry animation", async () => {
  await workbench(390, 420, "dark", async (browser, requests) => {
    const motion = (value: string) => browser.cdp("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value }],
    });
    await clickInPane(browser, "#runtime-open-subagents");
    await clickInPane(browser, ".task-run > summary");
    await motion("no-preference");
    const activation = async () => {
      await browser.evaluate(`document.addEventListener("click", event => {
        const reader = document.querySelector("#task-reader-dialog");
        window.readerActivation = [event.isTrusted, event.detail, getComputedStyle(reader).animationName,
          getComputedStyle(reader).transform, document.activeElement.id, reader.matches(":modal")];
      }, { once: true })`);
    };
    await activation();
    await wait(browser, visible(".task-output-open"));
    await browser.evaluate(`document.querySelector(".task-output-open").focus()`);
    await browser.press("Tab");
    expect(await browser.evaluate(`document.activeElement.matches(".task-reader-open")`)).toBe(true);
    await browser.press("Enter");
    const keyboard = await browser.evaluate("window.readerActivation");
    expect(keyboard).toEqual([true, 0, "none", "none", "task-reader-close", true]);
    await wait(browser, text("#task-reader-dialog", assistantOutput));
    await capture(browser, "keyboard-reader-420", 390, "dark", laneEvidence);
    await browser.press("Escape");
    expect(await browser.evaluate(`[document.activeElement.matches(".task-reader-open"),
      document.querySelector("#details-dialog").matches(":modal")]`)).toEqual([true, true]);
    await activation();
    await clickInPane(browser, ".task-reader-open");
    const pointer = await browser.evaluate("window.readerActivation");
    expect(pointer).toEqual([true, 1, "dialog-enter", expect.not.stringMatching(/^none$/u), "task-reader-close", true]);
    await browser.press("Escape");
    await motion("reduce");
    await activation();
    await clickInPane(browser, ".task-reader-open");
    const reduced = await browser.evaluate("window.readerActivation");
    expect(reduced).toEqual([true, 1, "none", "none", "task-reader-close", true]);
    if (laneEvidence) await Bun.write(`${laneEvidence}/reader-motion.json`, JSON.stringify({ keyboard, pointer, reduced }, null, 2));
    expect(requests.filter(path => /\/output/u.test(path)).length).toBeGreaterThan(0);
  });
});

for (const [width, height, modal] of [[1440, 900, false], [390, 420, true]] as const) {
  browserTest(`subagent reader floats inside the workbench at ${width}×${height}`, async () => {
    await workbench(width, height, "light", async (browser, requests) => {
      await clickInPane(browser, "#runtime-open-subagents");
      await clickInPane(browser, ".task-run > summary");
      expect(requests.filter(path => /\/output/u.test(path))).toEqual([]);
      await clickInPane(browser, ".task-reader-open");
      await wait(browser, text("#task-reader-dialog[open]", assistantOutput));
      expect(await browser.evaluate(`(() => {
        const reader = document.querySelector("#task-reader-dialog");
        const box = reader.getBoundingClientRect();
        return [location.pathname === "/", reader.matches(":modal"), reader.querySelectorAll("form,input,textarea,.execution-actions").length,
          box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
          document.activeElement.id];
      })()`)).toEqual([true, modal, 0, true, "task-reader-close"]);
      await browser.click('#task-reader-dialog [aria-label="Next page"]');
      await wait(browser, text("#task-reader-dialog", "Manifest entries match."));
      await capture(browser, `floating-reader-${height}`, width, "light", laneEvidence);
      await browser.press("Escape");
      expect(await browser.evaluate(`[
        document.querySelector("#task-reader-dialog").open,
        document.activeElement.matches(".task-reader-open"),
        document.querySelector("#details-dialog").open
      ]`)).toEqual([false, true, true]);
      await browser.evaluate(`(() => {
        const realFetch = window.fetch;
        window.fetch = (input, init) => {
          if (!String(input).endsWith("/output")) return realFetch(input, init);
          window.pendingReaderSignal = init.signal;
          return new Promise(resolve => {
            window.finishReader = () => resolve(Response.json({
              status: "ok", taskStatus: "completed", coverage: "full",
              rows: [{ kind: "assistant", text: "Late task record" }],
            }));
          });
        };
      })()`);
      await clickInPane(browser, ".task-reader-open");
      await wait(browser, text("#task-reader-dialog", "Loading"));
      await browser.click("#task-reader-close");
      expect(await browser.evaluate(`(() => {
        window.finishReader();
        return window.pendingReaderSignal.aborted;
      })()`)).toBe(true);
      expect(await browser.evaluate(`document.querySelector("#task-reader-dialog .task-output") === null`)).toBe(true);
    });
  });
}

for (const [width, height, theme, language] of [[390, 420, "light", "en"], [390, 420, "dark", "zh"],
  [320, 640, "dark", "en"]] as const) {
  browserTest(`task output and local recovery stay reachable at ${width}×${height} (${theme}, ${language})`, async () => {
    const held = Promise.withResolvers<Response>();
    let first = true;
    await workbench(width, height, theme, async (browser, requests) => {
      await clickInPane(browser, "#runtime-open-subagents");
      await clickInPane(browser, ".task-run > summary");
      const opener = ".task-output-open";
      expect(await browser.evaluate(`(() => {
        const open = document.querySelector(".task-run[open]");
        const pane = document.querySelector("#details-scroll");
        const primary = open.querySelector("${opener}").getBoundingClientRect();
        const facts = open.querySelector(".capability-list").getBoundingClientRect();
        const clip = pane.getBoundingClientRect();
        return [primary.bottom <= facts.top, pane.scrollWidth === pane.clientWidth,
          primary.top >= clip.top && primary.bottom <= clip.bottom, primary.height >= 44];
      })()`)).toEqual([true, true, true, true]);
      await capture(browser, `journal-reader-${height}`, width, theme, laneEvidence);
      await clickInPane(browser, opener, false);
      await wait(browser, text(".task-output [role=status]", language === "zh" ? "读取中" : "Loading"));
      const refresh = ".task-output-actions button:first-child";
      const fitsTogether = `(() => {
        const pane = document.querySelector("#details-scroll").getBoundingClientRect();
        const status = document.querySelector(".task-output [role=status]").getBoundingClientRect();
        const retry = document.querySelector("${refresh}").getBoundingClientRect();
        return status.top >= pane.top && status.bottom <= pane.bottom &&
          retry.top >= pane.top && retry.bottom <= pane.bottom;
      })()`;
      expect(await browser.evaluate(fitsTogether)).toBe(true);
      expect(await browser.evaluate(`document.querySelector("${refresh}").getAttribute("aria-disabled")`)).toBe("true");
      await capture(browser, `journal-held-${height}`, width, theme, laneEvidence);
      held.resolve(new Response(null, { status: 500 }));
      await wait(browser, visible(".task-output[data-failed]"));
      expect(await browser.evaluate(fitsTogether)).toBe(true);
      const hit = await browser.evaluate<{ x: number; y: number; target: string | null }>(`(() => {
        const retry = document.querySelector("${refresh}");
        const box = retry.getBoundingClientRect();
        const x = box.x + box.width / 2, y = box.y + box.height / 2;
        return { x, y, target: document.elementFromPoint(x, y)?.closest("button")?.textContent ?? null };
      })()`);
      expect(hit.target).toBe(language === "zh" ? "刷新输出" : "Refresh output");
      await capture(browser, `journal-failed-${height}`, width, theme, laneEvidence);
      if (laneEvidence) await Bun.write(`${laneEvidence}/journal-retry-hit-${width}x${height}-${theme}.json`, JSON.stringify(hit));
      await clickInPane(browser, refresh, false);
      await wait(browser, text(".task-output-rows", outputRows(language)[0]!.text));
      expect(await browser.evaluate(`(() => {
        const button = document.activeElement;
        const pane = document.querySelector("#details-scroll").getBoundingClientRect();
        const output = document.querySelector(".task-output-row p").getBoundingClientRect();
        const control = button.getBoundingClientRect();
        const fits = box => box.top >= pane.top && box.bottom <= pane.bottom;
        return [button.matches("${refresh}"), fits(output), fits(control)];
      })()`)).toEqual([true, true, true]);
      expect(requests.filter(path => path.includes("/output"))).toEqual(Array(2).fill(
        `GET ${base}/native-runtime/task/${taskKey}/output`,
      ));
      await capture(browser, `journal-retried-${height}`, width, theme, laneEvidence);
      if (width === 390) {
         const labels = language === "zh" ? ["助手", "执行失败", "输出记录"] : ["Assistant", "Failed", "Recorded output"];
        expect(await browser.evaluate(`(() => {
          const output = document.querySelector(".task-output");
          return [output.querySelector("[data-kind=assistant] .metric-label")?.textContent,
            output.querySelector(".task-output-tool-state")?.textContent,
            output.querySelector("[role=status]").textContent];
        })()`)).toEqual([labels[0], labels[1], expect.stringContaining(labels[2]!)]);
        await browser.evaluate(`document.querySelector(".task-output-rows").scrollIntoView({ block: "end", behavior: "instant" })`);
        await capture(browser, `timeline-rows-${height}`, width, theme, laneEvidence);
      }
    }, () => {
      if (!first) return Response.json({
        status: "ok", taskStatus: "completed", coverage: "full", rows: outputRows(language),
      });
      first = false;
      return held.promise;
    }, language);
  }, 15_000);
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

browserTest("expanded child journal follows pages and new rows without clicks or duplicate output", async () => {
  const tail = `90.${"a".repeat(64)}`;
  const queries: string[] = [];
  await workbench(390, 844, "dark", async (browser, _, writes) => {
    await clickInPane(browser, "#runtime-open-subagents");
    await clickInPane(browser, ".task-run > summary");
    await clickInPane(browser, ".task-output-open");
    await wait(browser, text(".task-transcript", "live third"));
    expect(await browser.evaluate(`Array.from(document.querySelectorAll('.task-transcript article p'), p => p.textContent)`))
      .toEqual(["first", "second", "live third"]);
    expect(await browser.evaluate(`document.querySelector('.task-output-actions').getClientRects().length`)).toBe(0);
    await clickInPane(browser, ".task-output-open");
    await wait(browser, `!document.querySelector('.task-output')`);
    await browser.evaluate('new Promise(resolve => setTimeout(resolve, 1800))');
    expect(queries).toEqual(["", `?cursor=${cursor}`, `?cursor=${tail}`]);
    expect(writes).toEqual([]);
  }, undefined, "en", undefined, query => {
    queries.push(query);
    return Response.json({ status: "ok", source: "journal", taskStatus: "running", next: query ? undefined : cursor,
      tail: query ? tail : undefined, messages: [{ role: "assistant", content: !query ? "first" : query.endsWith(tail) ? "live third" : "second" }] });
  });
}, 12000);

browserTest("Audit: journal entry motion is paint-only, reachable and stops under reduced motion", async () => {
  await workbench(390, 420, "dark", async (browser, requests, writes) => {
    const motion = (value: string) => browser.cdp("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value }],
    });
    await clickInPane(browser, "#runtime-open-subagents");
    await wait(browser, visible(".task-run > summary"));
    await motion("no-preference");
    expect(await browser.evaluate(`getComputedStyle(
      document.querySelector('.task-run > summary .execution-state[data-state="running"]'), "::before").animationName`))
      .toBe("journal-live");
    await clickInPane(browser, ".task-run > summary");
    await wait(browser, visible(".task-output-open"));
    expect(await browser.evaluate(`getComputedStyle(
      document.querySelector(".task-run[open] > summary"), "::after").animationName`)).toBe("journal-sweep");
    await clickInPane(browser, ".task-output-open");
    await wait(browser, text(".task-output", assistantOutput));
    const probe = () => browser.evaluate<{ rects: number[]; names: string[]; live: number }>(`(() => {
      const output = document.querySelector(".task-output");
      const rows = [...output.querySelectorAll(".task-output-row")];
      const targets = [output, ...rows];
      const origin = output.getBoundingClientRect().top;
      return {
        rects: targets.flatMap(node => {
          const box = node.getBoundingClientRect();
          return [box.x, box.y - origin, box.width, box.height];
        }),
        names: [getComputedStyle(output).animationName, getComputedStyle(output, "::before").animationName,
          ...rows.map(row => getComputedStyle(row).animationName)],
        live: document.getAnimations().filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity).length,
      };
    })()`);
    const moving = await probe();
    expect(moving.names).toEqual(["journal-payload-land", "journal-payload-rule",
      "journal-row-land", "journal-row-land", "journal-row-land", "journal-row-land"]);
    expect(moving.live).toBeGreaterThan(0);
    await browser.evaluate(`document.getAnimations()
      .filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity)
      .forEach(animation => animation.finish())`);
    await frames(browser);
    expect((await probe()).rects).toEqual(moving.rects);
    const controls = await browser.evaluate<{ label: string; height: number; hit: boolean }[]>(`(() => {
      const pane = document.querySelector("#details-scroll").getBoundingClientRect();
      return [...document.querySelectorAll(".task-run[open] button")]
        .filter(node => node.getClientRects().length)
        .map(node => {
          const box = node.getBoundingClientRect();
          const x = box.x + box.width / 2, y = box.y + box.height / 2;
          const clipped = box.top < pane.top || box.bottom > pane.bottom || box.left < 0 || box.right > innerWidth;
          return { label: node.textContent.trim(), height: Math.round(box.height),
            hit: clipped || node.contains(document.elementFromPoint(x, y)) };
        });
    })()`);
    expect(controls.length).toBeGreaterThan(0);
    expect(controls.filter(control => control.height < 44 || !control.hit)).toEqual([]);
    await motion("reduce");
    await clickInPane(browser, ".task-output-actions button:first-child");
    await wait(browser, text(".task-output", finalOutput));
    const reduced = await probe();
    expect(reduced.names).toEqual(Array(6).fill("none"));
    expect(reduced.live).toBe(0);
    expect(reduced.rects).toEqual(moving.rects);
    expect(await browser.evaluate(`getComputedStyle(
      document.querySelector('.task-run > summary .execution-state[data-state="running"]'), "::before").animationName`))
      .toBe("none");
    if (laneEvidence) await Bun.write(`${laneEvidence}/journal-motion.json`,
      JSON.stringify({ moving, reduced, controls }, null, 2));
    expect(requests.filter(path => /\/output/u.test(path))).toEqual([
      `GET ${base}/native-runtime/task/${taskKey}/output`,
      `GET ${base}/native-runtime/task/${taskKey}/output`,
    ]);
    expect(writes).toEqual([]);
  });
}, 30_000);
