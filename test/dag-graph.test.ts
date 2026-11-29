import { expect, test } from "bun:test";
import { seedOpenedSessions } from "./opened-session-fixture.ts";

const chrome = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");
const browserTest = test.skipIf(!chrome || typeof Bun.WebView !== "function");
const id = "dag-graph-fixture";
const cwd = "/fixture/dag-graph";
const session = { id, cwd, name: "DAG fixture", active: true };
const base = `/api/sessions/${id}`;
const dagPath = `${base}/native-runtime/dag/${"a".repeat(64)}`;
const currentDagRead = `GET ${dagPath}?scope=current`;
const run = { key: "a".repeat(64), status: "running", nodeCount: 6, createdAt: 1, updatedAt: 2 };
const branch = {
  status: "ok",
  runStatus: "running",
  waves: [{ index: 0, nodes: [0] }, { index: 1, nodes: [1, 2, 3, 4] }, { index: 2, nodes: [5] }],
  nodes: [[], [0], [0], [], [], [0, 1, 2]].map((upstream, id) => ({
    id, upstream, attempt: 1, state: id === 5 ? "skipped" : "completed",
    privatePrompt: "not projected into the DOM",
  })),
};
const invalid = {
  ...branch,
  nodes: branch.nodes.map(node => node.id === 5 ? { ...node, upstream: [999] } : node),
};
const taskKey = "b".repeat(64);
const sameTitleKey = "c".repeat(64);
const outputPath = `${base}/native-runtime/task/${taskKey}/output`;
const cursor = `6.${"d".repeat(64)}`;
const previousCursor = `0.${"e".repeat(64)}`;
const workbenchGraph = {
  ...branch,
  name: "Release checks",
  nodes: branch.nodes.map(node => node.id === 1 ? { ...node, state: "running", taskKey,
    label: "Review release archive and the platform checksums", agent: "delivery-worker", configuredModel: "fixture/configured" }
    : { ...node, label: ["Prepare build", "", "Verify checksum", "Check dependencies", "Check signatures", "Publish check"][node.id],
      ...(node.id === 2 ? { configuredModel: "fixture/checksum" } : {}) }),
};
const taskTitle = workbenchGraph.nodes[1]!.label;
const nodeCap = 64;
const taskRoster = { status: "ok", omittedCount: 0, rows: [
  { key: taskKey, title: taskTitle, status: "running", agent: "delivery-worker", executionMode: "in-process",
    description: "Check the release archive against the manifest.", createdAt: 1, updatedAt: 83001,
    configuredModel: "fixture/requested", effectiveModel: { provider: "fixture", modelId: "observed", reasoning: "high" } },
  { key: sameTitleKey, title: taskTitle, status: "completed", category: "quick", createdAt: 1, updatedAt: 3 },
] };
type Fixture = {
  readonly height?: number;
  readonly theme?: string;
  readonly motion?: "reduce" | "no-preference";
  readonly output?: (query: string) => Promise<unknown> | unknown;
  readonly action?: (body: Record<string, unknown>) => Promise<Response> | Response;
};

async function withWorkbench(size: number, snapshots: (() => Promise<unknown> | unknown)[],
  check: (browser: Bun.WebView, requests: string[]) => Promise<void>, fixture: Fixture = {}) {
  const result = await Bun.build({ entrypoints: ["src/web/app.ts"], target: "browser", minify: true });
  const script = result.outputs[0];
  if (!result.success || !script) throw new Error("Could not build the DAG fixture");
  const requests: string[] = [];
  let snapshotRead = 0;
  using server = Bun.serve({
    hostname: "127.0.0.1", port: 0, idleTimeout: 0,
    routes: {
      "/": () => new Response(Bun.file("public/index.html"), {
        headers: { "Content-Type": "text/html",
          "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'" },
      }),
      "/app.js": () => new Response(script),
      ...Object.fromEntries(["styles.css", "workbench.css", "tool-ledger.css", "dag-graph.css", "icons.svg", "favicon.svg"]
        .map(file => [`/${file}`, async () => {
          const asset = Bun.file(`public/${file}`);
          return await asset.exists() ? new Response(asset) : new Response("", { status: 404 });
        }])),
      "/api/bootstrap": Response.json({ sessions: [session], workspaces: [cwd], engine: { online: true }, token: "fixture" }),
      "/api/cli-history": Response.json({ available: true, sessions: [] }),
      "/api/events": () => new Response(new ReadableStream<string>({
        start(controller) { controller.enqueue(": fixture\n\n"); },
      }).pipeThrough(new TextEncoderStream()), { headers: { "Content-Type": "text/event-stream" } }),
      [base]: Response.json({ session, state: {}, messages: [{ role: "user", content: "fixture" }] }),
      [`${base}/options`]: Response.json({}),
      [`${base}/workbench-status`]: Response.json({ status: "empty" }),
      [`${base}/details`]: Response.json({ stats: {} }),
      [`${base}/native-runtime`]: Response.json({
        tasks: fixture.output || fixture.action ? taskRoster : { status: "empty" }, memory: { status: "ok", totalSteps: 0, reflectedSteps: 0 },
        dag: { status: "ok", coverage: "native_window", rows: [{ ...run, name: workbenchGraph.name }], limitReached: false },
      }),
      [dagPath]: async (request: Request) => {
        const url = new URL(request.url);
        requests.push(`${request.method} ${url.pathname}${url.search}`);
        return Response.json(await (snapshots[snapshotRead++]?.() ?? { status: "malformed" }));
      },
      ...(fixture.output ? { [outputPath]: async (request: Request) => {
        const { search } = new URL(request.url);
        requests.push(`GET ${outputPath}${search}`);
        return Response.json(await fixture.output?.(search));
      } } : {}),
    },
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (fixture.action && pathname === `${base}/background/actions`) {
        expect(request.method).toBe("POST");
        expect(request.headers.get("X-OmO-Token")).toBe("fixture");
        return fixture.action(await request.json());
      }
      requests.push(`${request.method} ${pathname}`);
      return new Response("Unexpected fixture request", { status: 404 });
    },
  });
  const width = size === 400 ? 1440 : size;
  const height = fixture.height ?? 700;
  await using browser = new Bun.WebView({ backend: { type: "chrome", path: chrome ?? undefined, url: false }, width, height });
  await seedOpenedSessions(browser, server.url, [id]);
  if (fixture.theme) {
    await browser.cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width <= 390 });
    if (width <= 390) await browser.cdp("Emulation.setTouchEmulationEnabled", { enabled: true });
    await browser.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: fixture.motion ?? "reduce" }] });
    await browser.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
      if (location.origin === ${JSON.stringify(server.url.origin)}) {
        localStorage.setItem("omo-web-language", "en");
        localStorage.setItem("omo-web-theme", ${JSON.stringify(fixture.theme)});
      }` });
  }
  await browser.navigate(server.url.href);
  if (fixture.theme) expect(await browser.evaluate("[innerWidth, innerHeight]")).toEqual([width, height]);
  else if (await browser.evaluate("innerWidth") !== width) await browser.resize(width, height);
  await visible(browser, width < 760 ? "#open-navigation" : "#session-list .session-link");
  const click = fixture.theme ? clickAt : (browser: Bun.WebView, selector: string) => browser.click(selector);
  if (width < 760) await click(browser, "#open-navigation");
  await visible(browser, "#session-list .session-link");
  await click(browser, "#session-list .session-link");
  await visible(browser, "#messages article");
  expect(await browser.evaluate("document.activeElement.id")).toBe("conversation");
  if (width <= 1000) {
    expect(await browser.evaluate(`document.querySelector("#details-dialog").open`)).toBe(false);
    await click(browser, "#details-button");
    expect(await browser.evaluate(`[
      document.querySelector("#details-dialog").matches(":modal"), document.activeElement.id
    ]`)).toEqual([true, "runtime-open-overview"]);
  } else {
    expect(await browser.evaluate(`document.querySelector("#details-dialog").matches("[open]:not(:modal)")`)).toBe(true);
  }
  await click(browser, "#runtime-open-dag");
  expect(await browser.evaluate("document.activeElement.id")).toBe("runtime-open-dag");
  await visible(browser, ".dag-run > summary");
  await click(browser, ".dag-run > summary");
  await check(browser, requests);
}

const visible = (browser: Bun.WebView, selector: string, text?: string) => browser.evaluate(`new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(${JSON.stringify(`Not visible: ${selector}${text ? ` with ${text}` : ""}`)})), 4000);
  const observer = new MutationObserver(check);
  function check() {
    const node = document.querySelector(${JSON.stringify(selector)});
    if (!node?.getClientRects().length ${text ? `|| !node.innerText.includes(${JSON.stringify(text)})` : ""}) return;
    clearTimeout(timer); observer.disconnect(); resolve(true);
  }
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true }); check();
})`);

const raf = (browser: Bun.WebView) => browser.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
async function clickAt(browser: Bun.WebView, selector: string, scroll = true) {
  await visible(browser, selector);
  const query = `document.querySelector(${JSON.stringify(selector)})`;
  if (scroll) await browser.evaluate(`(() => {
    ${query}.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    return true;
  })()`);
  await raf(browser);
  const { x, y, hit } = await browser.evaluate<{ x: number; y: number; hit: boolean }>(`(() => {
    const node = ${query};
    const {x, y, width, height} = node.getBoundingClientRect();
    const cx = x + width / 2, cy = y + height / 2;
    return {x: cx, y: cy, hit: node.contains(document.elementFromPoint(cx, cy))};
  })()`);
  if (!hit) throw new Error(`Covered at (${x}, ${y}): ${selector}`);
  await browser.cdp("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
  await browser.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
}

for (const width of [390, 1440]) browserTest(`keeps subagent actions in the exact task reader at ${width}px`, async () => {
  const writes: Record<string, unknown>[] = [];
  await withWorkbench(width, [() => workbenchGraph], async browser => {
    await clickAt(browser, "#runtime-open-subagents");
    const reader = `.task-run[data-task-key="${taskKey}"]`;
    await clickAt(browser, `${reader} > summary`);
    await clickAt(browser, `${reader} .task-send`);
    await browser.type("Check the archive.");
    await clickAt(browser, `${reader} form button[type=submit]`);
    await visible(browser, `${reader} .task-action-feedback`, "Delivery unconfirmed");
    expect(await browser.evaluate(`document.querySelector('${reader} textarea') === null`)).toBe(true);
    await clickAt(browser, `${reader} .task-cancel`);
    expect(writes).toEqual([{ action: "send", key: taskKey, message: "Check the archive." }]);
    await clickAt(browser, `${reader} form button[type=submit]`);
    await visible(browser, `${reader} .task-action-feedback`, "Cancel requested");
    expect(writes).toEqual([{ action: "send", key: taskKey, message: "Check the archive." },
      { action: "cancel", key: taskKey }]);
    await clickAt(browser, `${reader} .task-back`);
    const other = `.task-run[data-task-key="${sameTitleKey}"]`;
    await clickAt(browser, `${other} > summary`);
    expect(await browser.evaluate(`document.querySelector('${other} .task-send, ${other} .task-cancel') === null`)).toBe(true);
  }, { height: 844, theme: "light", action(body) {
    writes.push(body);
    return body.action === "send" ? Response.json({ code: "background_delivery_uncertain", error: "Unconfirmed" }, { status: 409 })
      : Response.json({ status: "ok", action: body.action, key: body.key, kind: "cancel_pending" });
  } });
}, 15_000);

browserTest("routes the real fan-in through separate ports and brings the selected arrows forward", async () => {
  await withWorkbench(1440, [() => workbenchGraph], async browser => {
    await visible(browser, ".dag-graph-map");
    await clickAt(browser, ".dag-canvas-open");
    const geometry = await browser.evaluate(`(() => {
      const map = document.querySelector(".dag-graph-map");
      const edges = [...map.querySelectorAll("path[data-from][data-to]")];
      const fromPrepare = edges.filter(edge => edge.dataset.from === "0");
      const toPublish = edges.filter(edge => edge.dataset.to === "5");
      const skip = toPublish.find(edge => edge.dataset.from === "0");
      const middleCard = map.querySelector('[data-node="1"]');
      const bridgeY = Array.from({length: 101}, (_, i) => skip.getPointAtLength(skip.getTotalLength() * i / 100))
        .find(point => point.x > middleCard.offsetLeft + middleCard.offsetWidth / 2).y;
      const wave = map.querySelectorAll(".dag-graph-wave")[1];
      return [
        edges.map(edge => edge.dataset.from + ":" + edge.dataset.to).sort(),
        new Set(fromPrepare.map(edge => edge.getPointAtLength(0).y)).size,
        new Set(toPublish.map(edge => edge.getPointAtLength(edge.getTotalLength()).y)).size,
        bridgeY > wave.offsetTop + wave.offsetHeight && bridgeY < middleCard.offsetTop,
      ];
    })()`);
    expect(geometry).toEqual([["0:1", "0:2", "0:5", "1:5", "2:5"], 3, 3, true]);
    await clickAt(browser, '.dag-graph-node[data-node="1"]');
    expect(await browser.evaluate(`(() => {
      const edges = [...document.querySelectorAll(".dag-graph-edges path[data-from]")];
      return edges.slice(-2).map(edge => {
        const marker = document.querySelector(edge.getAttribute("marker-end").slice(4, -1) + " path");
        return [edge.dataset.from + ":" + edge.dataset.to, getComputedStyle(marker).fill === getComputedStyle(edge).stroke];
      });
    })()`)).toEqual([["0:1", true], ["1:5", true]]);
  }, { theme: "light" });
});

browserTest("keeps all validated edges finite and in bounds at the 64-node cap", async () => {
  const graph = {
    ...branch,
    waves: Array.from({ length: nodeCap }, (_, index) => ({ index, nodes: [index] })),
    nodes: Array.from({ length: nodeCap }, (_, id) => ({
      id, state: "completed", upstream: Array.from({ length: id }, (_, parent) => parent),
    })),
  };
  await withWorkbench(1440, [() => graph], async browser => {
    const outOfBounds = () => browser.evaluate(`(() => {
      const svg = document.querySelector(".dag-graph-edges");
      const {width, height} = svg.viewBox.baseVal;
      const edges = [...svg.querySelectorAll("path[data-from]")];
      return [edges.length, edges.filter(edge => {
        const box = edge.getBBox();
        return !(edge.getTotalLength() > 0 && box.x >= 0 && box.y >= 0 &&
          box.x + box.width <= width && box.y + box.height <= height);
      }).length];
    })()`);
    await visible(browser, ".dag-graph-map");
    expect(await outOfBounds()).toEqual([2016, 0]);
    await clickAt(browser, ".dag-canvas-open");
    expect(await outOfBounds()).toEqual([2016, 0]);
  }, { theme: "light" });
}, 15_000);

for (const [width, height, theme] of [[1440, 900, "light"], [1440, 900, "dark"], [390, 844, "light"],
  [390, 844, "dark"], [390, 420, "light"]] as const) {
  browserTest(`expanded DAG and focused agent reading at ${width}×${height} (${theme})`, async () => {
    let hold!: (value: unknown) => void;
    let started!: () => void;
    const firstRead = new Promise<void>(resolve => { started = resolve; });
    let requested = 0;
    const output = (query: string) => {
      if (++requested === 1) return new Promise(resolve => { hold = resolve; started(); });
      if (requested === 2) return { status: "unavailable" };
      const secondPage = query === `?cursor=${cursor}`;
      return { status: "ok", coverage: "full", taskStatus: "running",
        effectiveModel: { provider: "fixture", modelId: "output-observed", reasoning: "high" },
        next: secondPage ? undefined : cursor, previous: secondPage ? previousCursor : undefined,
        rows: [{ kind: "assistant", text: secondPage ? "Manifest entries match." : "Inspecting the release archive." }] };
    };
    await withWorkbench(width, [() => workbenchGraph, () => workbenchGraph, () => workbenchGraph], async (browser, requests) => {
      const evidence = process.env.EXECUTION_LANE_EVIDENCE;
      const capture = async (name: string) => {
        if (!evidence) return;
        await browser.evaluate("document.fonts.ready.then(() => true)");
        await raf(browser);
        await Bun.write(`${evidence}/${name}-${width}x${height}-${theme}.png`, await browser.screenshot());
      };
      await visible(browser, ".dag-graph-node[data-node='1']");
      await capture("dag-preview");
      await clickAt(browser, ".dag-canvas-open");
      await visible(browser, "#dag-canvas-back");
      const layout = await browser.evaluate(`(() => {
        const inspector = document.querySelector("#details-dialog");
        const scroll = document.querySelector("#details-scroll");
        const map = scroll.querySelector(".dag-graph-map");
        const x = id => map.querySelector('[data-node="' + id + '"]').offsetLeft;
        const arrows = [...map.querySelectorAll("path[data-from][data-to]")];
        return [inspector.clientWidth >= innerWidth - 2, x(0) < x(1) && x(1) === x(2) && x(2) < x(5),
          arrows.length === 5 && arrows.every(path => path.getPointAtLength(path.getTotalLength()).x > path.getPointAtLength(0).x),
          document.documentElement.scrollWidth === innerWidth, scroll.scrollWidth === scroll.clientWidth,
          map.scrollWidth > map.clientWidth];
      })()`);
      expect(layout).toEqual([true, true, true, true, true, width === 390]);
      expect(await browser.evaluate(`document.querySelector(".dag-graph-node[data-node='1']").innerText`)).toContain("fixture/observed");
      expect(await browser.evaluate(`document.querySelector(".dag-graph-node[data-node='1']").innerText`)).toContain("delivery-worker");
      expect(await browser.evaluate(`document.querySelector(".dag-graph-node[data-node='2']").innerText`)).toContain("Configured");
      expect(await browser.evaluate(`(() => {
        const graph = document.querySelector(".dag-graph-map");
        const card = graph.querySelector('[data-node="1"]');
        const title = card.querySelector("strong");
        const model = card.querySelector(".dag-graph-node-model");
        const route = card.querySelector(".dag-graph-node-route");
        const id = model.querySelector("bdi");
        return [
          getComputedStyle(graph.querySelector(".dag-graph-wave-progress")).fontVariantNumeric,
          getComputedStyle(title).fontSize, getComputedStyle(title).webkitLineClamp,
          model.scrollWidth <= model.clientWidth && route.scrollWidth <= route.clientWidth,
          id?.textContent, id?.dir, id && getComputedStyle(id).unicodeBidi
        ];
      })()`)).toEqual(["tabular-nums", "13px", "2", true, "fixture/observed", "ltr", "isolate"]);
      expect(requests).toEqual([currentDagRead]);
      await capture("dag-canvas");
      await clickAt(browser, ".dag-graph-node[data-node='1']");
      await visible(browser, ".dag-selected-node", "fixture/observed");
      expect(await browser.evaluate(`[
        document.activeElement.matches(".dag-selected-node summary"),
        [...document.querySelectorAll("path[data-related]")].map(edge => edge.dataset.from + ":" + edge.dataset.to)
      ]`)).toEqual([true, ["0:1", "1:5"]]);
      expect(await browser.evaluate(`document.querySelector(".dag-selected-node").innerText`)).toContain(taskTitle!);
      expect(await browser.evaluate(`(() => {
        const detail = document.querySelector(".dag-selected-node");
        const title = detail.querySelector(".execution-heading strong");
        const id = [...detail.querySelectorAll("dd bdi[dir=ltr]")].find(node => node.textContent === "fixture/observed");
        return [title.textContent, title.querySelector("bdi")?.dir, getComputedStyle(title).webkitLineClamp,
          id?.textContent, id && getComputedStyle(id).userSelect !== "none", detail.scrollWidth === detail.clientWidth];
      })()`)).toEqual([taskTitle, "auto", "none", "fixture/observed", true, true]);
      await capture("dag-node");
      const previousScroll = await browser.evaluate(`(() => {
        window.savedWideMap = document.querySelector(".dag-graph-map");
        const location = [window.savedWideMap.scrollLeft, window.savedWideMap.scrollTop];
        document.querySelector("#details-refresh").click();
        return location;
      })()`);
      await browser.evaluate(`new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Wide graph refresh did not settle")), 4000);
        const observer = new MutationObserver(check);
        function check() {
          if (window.savedWideMap.isConnected || document.querySelector(".dag-selected-node summary") !== document.activeElement) return;
          clearTimeout(timer); observer.disconnect(); resolve(true);
        }
        observer.observe(document.querySelector("#runtime-dag"), {subtree:true, childList:true, attributes:true});
        check();
      })`);
      expect(await browser.evaluate(`(() => {
        const map = document.querySelector(".dag-graph-map");
        return [map.scrollLeft, map.scrollTop];
      })()`)).toEqual(previousScroll);
      await browser.press("Escape");
      expect(await browser.evaluate(`[
        document.querySelector("#details-dialog").open,
        document.querySelector("#dag-canvas-back").hidden,
        document.activeElement.matches(".dag-canvas-open")
      ]`)).toEqual([true, true, true]);
      await clickAt(browser, ".dag-canvas-open");
      await clickAt(browser, ".node-task-jump");
      const agent = `.task-run[data-task-key="${taskKey}"][open]`;
      await visible(browser, `${agent} .task-dag-jump`);
      await visible(browser, agent, "Check the release archive against the manifest.");
      expect(await browser.evaluate(`document.activeElement.closest(".task-run").dataset.taskKey`)).toBe(taskKey);
      expect(requests.filter(path => path.includes("/output"))).toEqual([]);
      await visible(browser, `${agent} .task-back`);
      expect(await browser.evaluate(`document.querySelector('.task-run[data-task-key="${sameTitleKey}"]').getClientRects().length`)).toBe(0);
      await capture("agent-reader");
      await clickAt(browser, `${agent} .task-output-open`);
      await firstRead;
      await visible(browser, ".task-output", "Loading");
      await clickAt(browser, ".task-output-actions button:first-child");
      expect(requests.filter(path => path.includes("/output"))).toHaveLength(1);
      await capture("agent-output-held");
      await browser.press("Escape");
      expect(await browser.evaluate(`document.activeElement.closest(".task-run").dataset.taskKey`)).toBe(taskKey);
      await visible(browser, `.task-run[data-task-key="${sameTitleKey}"]`);
      await capture("agent-roster");
      hold({ status: "ok", coverage: "full", taskStatus: "running", rows: [{ kind: "assistant", text: "Discard this response." }] });
      await clickAt(browser, `.task-run[data-task-key="${sameTitleKey}"] > summary`);
      expect(await browser.evaluate(`document.querySelector(".task-output") === null && !document.querySelector("#runtime-subagent").innerText.includes("Discard this response.")`)).toBe(true);
      await clickAt(browser, `.task-run[data-task-key="${sameTitleKey}"][open] .task-back`);
      await clickAt(browser, `.task-run[data-task-key="${taskKey}"] > summary`);
      await clickAt(browser, ".task-output-open");
      await visible(browser, ".task-output", "Could not read task output");
      await capture("agent-output-error");
      const refreshOutput = '.task-output-actions button:first-child[aria-disabled="false"]';
      if (height === 420) {
        await visible(browser, refreshOutput);
        expect(await browser.evaluate(`(() => {
          const scroll = document.querySelector("#details-scroll").getBoundingClientRect();
          const status = document.querySelector(".task-output [role=status]");
          const retry = document.querySelector(${JSON.stringify(refreshOutput)});
          const notice = status.getBoundingClientRect(), hit = retry.getBoundingClientRect();
          const fits = box => box.top >= scroll.top && box.bottom <= Math.min(innerHeight, scroll.bottom);
          return [fits(notice), fits(hit), hit.height >= 44 && hit.width >= 44,
            notice.right <= hit.left && notice.top < hit.bottom && hit.top < notice.bottom];
        })()`)).toEqual([true, true, true, true]);
      }
      await clickAt(browser, refreshOutput, height !== 420);
      await visible(browser, ".task-output", "Inspecting the release archive.");
      await visible(browser, agent, "fixture/output-observed");
      expect(await browser.evaluate(`document.activeElement.matches(${JSON.stringify(refreshOutput)})`)).toBe(true);
      await clickAt(browser, '[aria-label="Next page"]');
      await visible(browser, ".task-output", "Manifest entries match.");
      await capture("agent-output-page");
      await clickAt(browser, '[aria-label="Previous page"][aria-disabled="false"]');
      await visible(browser, ".task-output", "Inspecting the release archive.");
      expect(await browser.evaluate(`[
        document.activeElement.getAttribute("aria-label"), document.querySelector('[aria-label="Previous page"]').getAttribute("aria-disabled")
      ]`)).toEqual(["Previous page", "true"]);
      await clickAt(browser, ".task-dag-jump");
      await visible(browser, ".dag-selected-node", taskTitle);
      expect(await browser.evaluate(`[
        document.activeElement.closest("[data-selected-node]")?.dataset.selectedNode,
        document.querySelector("#dag-canvas-back").hidden
      ]`)).toEqual(["1", true]);
      expect(requests).toEqual([currentDagRead, currentDagRead, ...Array(3).fill(`GET ${outputPath}`),
        `GET ${outputPath}?cursor=${cursor}`, `GET ${outputPath}?cursor=${previousCursor}`, currentDagRead]);
    }, { height, theme, output });
  }, 20_000);
}

for (const motion of ["no-preference", "reduce"] as const) {
  browserTest(`keeps the selected DAG anchor at 390px without motion (${motion})`, async () => {
    const label = "مراجعة حزمة الإصدار Release-42 والتحقق من البصمات";
    const model = "fixture/vendor-release-audit-2026-11/review-v42";
    const graph = { ...workbenchGraph, nodes: workbenchGraph.nodes.map(node => node.id === 5
      ? { ...node, label, configuredModel: model } : node) };
    const settled = { ...graph, nodes: graph.nodes.map(node => node.id === 5 ? { ...node, state: "completed" } : node) };
    await withWorkbench(390, [() => graph, () => settled], async (browser, requests) => {
      await visible(browser, ".dag-graph-map");
      expect(await browser.evaluate(`[
        matchMedia("(prefers-reduced-motion: reduce)").matches,
        getComputedStyle(document.querySelector("#runtime-dag")).animationName,
        getComputedStyle(document.querySelector(".dag-run .dag-content")).animationName
      ]`)).toEqual([motion === "reduce", "none", "none"]);
      await clickAt(browser, ".dag-graph-node[data-node='5']");
      const capture = async (name: string) => {
        const evidence = process.env.EXECUTION_LANE_EVIDENCE;
        if (!evidence || motion === "reduce") return;
        await browser.evaluate("document.fonts.ready.then(() => true)");
        await raf(browser);
        await Bun.write(`${evidence}/${name}-390x844-light.png`, await browser.screenshot());
      };
      expect(await browser.evaluate(`(() => {
        const detail = document.querySelector(".dag-selected-node");
        const title = detail.querySelector(".execution-heading strong bdi");
        const value = [...detail.querySelectorAll("dd bdi")].find(node => node.textContent === ${JSON.stringify(model)});
        return [title?.textContent, title && getComputedStyle(title).direction, value?.textContent, value?.dir,
          value && getComputedStyle(value).unicodeBidi, detail.scrollWidth === detail.clientWidth];
      })()`)).toEqual([label, "rtl", model, "ltr", "isolate", true]);
      await capture("dag-bidi-detail");
      const compact = await browser.evaluate(`(() => {
        document.querySelector(".dag-canvas-open").scrollIntoView({block:"center",behavior:"instant"});
        document.querySelector(".dag-graph-map").scrollLeft = 32;
        const map = document.querySelector(".dag-graph-map");
        return [map.scrollLeft,map.scrollTop,document.querySelector("#details-scroll").scrollTop];
      })()`);
      await clickAt(browser, ".dag-canvas-open");
      expect(await browser.evaluate(`(() => {
        const map = document.querySelector(".dag-graph-map");
        const card = map.querySelector('[data-node="5"][aria-pressed=true]');
        const cardBox = card.getBoundingClientRect(), mapBox = map.getBoundingClientRect();
        return [document.activeElement.id, cardBox.left >= mapBox.left && cardBox.right <= mapBox.left + map.clientWidth + 1,
          getComputedStyle(map).direction, map.getAnimations({subtree:true}).length];
      })()`)).toEqual(["dag-canvas-back", true, "ltr", 0]);
      await capture("dag-anchor-expanded");
      const previousLeft = await browser.evaluate(`(() => {
        const left = document.querySelector(".dag-graph-map").scrollLeft;
        document.querySelector("#details-refresh").click();
        return left;
      })()`);
      await visible(browser, ".dag-graph-node[data-node='5'][data-state='completed'][aria-pressed=true]");
      expect(await browser.evaluate(`(() => {
        const flow = document.querySelector("#runtime-dag");
        return [document.activeElement.id, flow.querySelector(".dag-graph-map").scrollLeft,
          [...flow.querySelectorAll(".dag-content, .dag-graph-map, .dag-selected-node .fold-body")]
            .every(element => getComputedStyle(element).animationName === "none"),
          flow.getAnimations({subtree:true}).filter(animation => animation instanceof CSSAnimation).length];
      })()`)).toEqual(["dag-canvas-back", previousLeft, true, 0]);
      await capture("dag-anchor-refreshed");
      if (motion === "reduce") await browser.press("Escape");
      else await clickAt(browser, "#dag-canvas-back");
      expect(await browser.evaluate(`(() => {
        const map = document.querySelector(".dag-graph-map");
        return [document.querySelector("#details-dialog").open, document.activeElement.matches(".dag-canvas-open"),
          map.querySelector('[aria-pressed=true]').dataset.node, [map.scrollLeft,map.scrollTop,document.querySelector("#details-scroll").scrollTop]];
      })()`)).toEqual([true, true, "5", compact]);
      await capture("dag-anchor-returned");
      expect(await browser.evaluate(`(() => {
        const open = document.querySelector(".dag-canvas-open"), back = document.querySelector("#dag-canvas-back");
        open.click();
        const entered = !back.hidden && document.activeElement === back;
        back.click();
        return entered && back.hidden && document.activeElement === open;
      })()`)).toBe(true);
      await raf(browser);
      expect(await browser.evaluate(`(() => {
        const map = document.querySelector(".dag-graph-map"), flow = document.querySelector("#details-scroll");
        return [document.activeElement.matches(".dag-canvas-open"), map.hasAttribute("data-wide"),
          map.querySelector('[aria-pressed="true"]').dataset.node, [map.scrollLeft, map.scrollTop, flow.scrollTop]];
      })()`)).toEqual([true, false, "5", compact]);
      expect(requests).toEqual([currentDagRead, currentDagRead]);
    }, { height: 844, theme: "light", motion });
  });
}

for (const size of [320, 400]) {
  browserTest(`draws exactly the branch, merge and cross-wave edges in a ${size}px panel`, async () => {
    await withWorkbench(size, [() => branch], async (browser, requests) => {
      await visible(browser, ".dag-graph-map");
      const graph = await browser.evaluate<{
        edges: number[][]; directions: boolean[]; ys: number[]; states: string[];
        collapsed: boolean; outsideOverflow: boolean; localOverflow: boolean;
        panelWidth: number; mapFits: boolean; firstNodeFits: boolean; privateText: boolean;
      }>(`(() => {
        const map = document.querySelector(".dag-graph-map");
        const panel = document.querySelector("#details-dialog");
        const readout = document.querySelector("#runtime-dag");
        const edges = [...map.querySelectorAll("path[data-from][data-to]")];
        const nodes = [...map.querySelectorAll("[data-node]")];
        return {
          edges: edges.map(path => [+path.dataset.from, +path.dataset.to]),
          directions: edges.map(path => {
            const length = path.getTotalLength();
            const marker = document.querySelector(path.getAttribute("marker-end").slice(4, -1));
            return marker?.getAttribute("orient") === "auto" &&
              path.getPointAtLength(length).y > path.getPointAtLength(0).y;
          }),
          ys: nodes.map(node => node.getBoundingClientRect().top),
          states: nodes.map(node => node.innerText),
          collapsed: !document.querySelector(".dag-graph-text").open &&
            !document.querySelector(".dag-wave li").getClientRects().length,
          outsideOverflow: document.querySelector("#details-scroll").scrollWidth >
            document.querySelector("#details-scroll").clientWidth || document.documentElement.scrollWidth > innerWidth,
          localOverflow: map.scrollWidth > map.clientWidth,
          panelWidth: panel.getBoundingClientRect().width,
          mapFits: map.getBoundingClientRect().right <= panel.getBoundingClientRect().right,
          firstNodeFits: nodes[0].getBoundingClientRect().right <= map.getBoundingClientRect().right,
          privateText: readout.textContent.includes("not projected into the DOM"),
        };
      })()`);
      expect(graph.edges).toEqual([[0, 1], [0, 2], [0, 5], [1, 5], [2, 5]]);
      expect(graph.directions).not.toContain(false);
      expect(graph.ys[0]!).toBeLessThan(graph.ys[1]!);
      expect(graph.ys.slice(1, 5)).toEqual(Array(4).fill(graph.ys[1]));
      expect(graph.ys[1]!).toBeLessThan(graph.ys[5]!);
      expect(graph.states[5]).toContain("已跳过");
      expect(graph.panelWidth).toBe(size);
      expect(graph.collapsed).toBe(true);
      expect(graph.outsideOverflow).toBe(false);
      expect(graph.localOverflow).toBe(true);
      expect(graph.mapFits).toBe(true);
      expect(graph.firstNodeFits).toBe(true);
      expect(graph.privateText).toBe(false);
      if (process.env.OMO_DAG_GRAPH_EVIDENCE) {
        await Bun.write(`${process.env.OMO_DAG_GRAPH_EVIDENCE}/dag-graph-${size}.png`, await browser.screenshot());
      }
      expect(await browser.evaluate(`document.activeElement.matches(".dag-run > summary")`)).toBe(true);
      await browser.press("Tab");
      expect(await browser.evaluate(`document.activeElement.matches(".dag-canvas-open")`)).toBe(true);
      await browser.press("Tab");
      expect(await browser.evaluate(`document.activeElement.matches(".dag-graph-text > summary")`)).toBe(true);
      await browser.press("Enter");
      await visible(browser, ".dag-wave:last-child li");
      expect(await browser.evaluate(`document.querySelectorAll("[data-selected-node]").length`)).toBe(0);
      await browser.press("Tab");
      expect(await browser.evaluate(`document.activeElement.matches('.dag-wave:first-of-type li:first-child button')`)).toBe(true);
      for (let i = 0; i < 6; i++) await browser.press("Tab");
      expect(await browser.evaluate(`document.activeElement.matches(".dag-graph-map")`)).toBe(true);
      expect(await browser.evaluate(`[
        document.activeElement.matches(":focus-visible"), getComputedStyle(document.activeElement).outlineStyle
      ]`)).toEqual([true, "solid"]);
      await browser.press("ArrowRight");
      await browser.evaluate(`new Promise(resolve => {
        const map = document.querySelector(".dag-graph-map");
        if (map.scrollLeft) return resolve(true);
        const timer = setTimeout(() => resolve(false), 1000);
        map.addEventListener("scroll", () => { clearTimeout(timer); resolve(true); }, { once: true });
      })`);
      expect(await browser.evaluate(`document.querySelector(".dag-graph-map").scrollLeft`)).toBeGreaterThan(0);
      await browser.click('.dag-node-choice[data-node-select="5"]');
      await visible(browser, '.runtime-execution[open][data-selected-node="5"] > summary');
      expect(await browser.evaluate(`document.querySelector('[data-selected-node="5"]').innerText`))
        .toContain("依赖：节点 1、节点 2、节点 3");
      expect(await browser.evaluate(`document.querySelectorAll("[data-selected-node]").length`)).toBe(1);
      expect(requests).toEqual([currentDagRead]);
    });
  });
}

browserTest("invalid topology draws no edges and the old fenced response cannot overwrite a fresh run", async () => {
  let release!: (snapshot: unknown) => void;
  let started!: () => void;
  const firstRead = new Promise<void>(resolve => { started = resolve; });
  const pending = new Promise(resolve => { release = resolve; });
  await withWorkbench(320, [() => { started(); return pending; }, () => branch, () => invalid,
    () => ({ status: "ownership_changed", private: "other owner" })],
    async (browser, requests) => {
      // Hold the first per-run response until the second fenced read has already rendered.
      await firstRead;
      expect(requests).toEqual([currentDagRead]);
      await browser.click("#details-refresh");
      await visible(browser, ".dag-graph-map");
      release({ ...branch, nodes: branch.nodes.map(node => ({ ...node, state: "failed" })) });
      await browser.evaluate(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
      expect(await browser.evaluate(`document.querySelector(".dag-graph-map").innerText`)).toContain("已跳过");
      await clickAt(browser, ".dag-canvas-open");
      expect(await browser.evaluate(`document.querySelector("#details-dialog").hasAttribute("data-dag-wide")`)).toBe(true);
      expect(await browser.evaluate("document.activeElement.id")).toBe("dag-canvas-back");
      await browser.evaluate(`document.querySelector("#details-refresh").click()`);
      await visible(browser, ".dag-graph-view > p:first-child:not(.dag-verified-roster)");
      expect(await browser.evaluate(`document.querySelector(".dag-graph-view > p:first-child").innerText`)).toContain("无法验证完整拓扑");
      expect(await browser.evaluate(`document.querySelector(".dag-graph-text[open] .dag-wave") !== null`)).toBe(true);
      expect(await browser.evaluate(`document.querySelector("#runtime-dag .dag-content").innerText`)).not.toContain("节点 1000");
      expect(await browser.evaluate(`document.querySelector(".dag-graph-map, path[data-from][data-to]") === null`)).toBe(true);
      expect(await browser.evaluate(`[
        document.querySelector("#details-dialog").open,
        document.querySelector("#dag-canvas-back").hidden,
        document.activeElement.id
      ]`)).toEqual([true, true, "runtime-open-dag"]);
      if (process.env.EXECUTION_LANE_EVIDENCE) {
        await raf(browser);
        await Bun.write(`${process.env.EXECUTION_LANE_EVIDENCE}/dag-topology-unverified-320.png`, await browser.screenshot());
      }
      await browser.click("#details-refresh");
      await visible(browser, ".dag-content > .dag-readout");
      expect(await browser.evaluate(`document.querySelector(".dag-content").innerText`)).toContain("会话归属已变化");
      expect(await browser.evaluate(`document.querySelector("#runtime-dag").textContent`)).not.toContain("other owner");
      expect(requests).toEqual(Array(4).fill(currentDagRead));
      if (process.env.EXECUTION_LANE_EVIDENCE) {
        await raf(browser);
        await Bun.write(`${process.env.EXECUTION_LANE_EVIDENCE}/dag-ownership-changed-320.png`, await browser.screenshot());
      }
    });
}, 15_000);
