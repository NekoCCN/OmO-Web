import { expect, test } from "bun:test";
import { seedOpenedSessions } from "./opened-session-fixture.ts";

const chrome = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");
const browserTest = test.skipIf(!chrome || typeof Bun.WebView !== "function");
const id = "dag-graph-fixture";
const cwd = "/fixture/dag-graph";
const session = { id, cwd, name: "DAG fixture", active: true };
const base = `/api/sessions/${id}`;
const dagPath = `${base}/native-runtime/dag/${"a".repeat(64)}`;
const historyKey = "f".repeat(64);
const historyListPath: string = `${base}/native-runtime/dag-history`;
const historyDagPath = `${base}/native-runtime/dag/${historyKey}`;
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
// Original release-preview DAG, not the English fixture (its card wrapping differs).
const auditTitle = "核对发行归档与平台校验文件";
const auditGraph = {
  ...branch, name: "发行验收",
  nodes: branch.nodes.map(({ id, upstream, attempt }) => ({
    id, upstream, attempt, state: id === 1 ? "running" : id === 5 ? "pending" : "completed",
    label: ["准备构建", auditTitle, "校验 SHA-256", "检查依赖", "核对签名", "确认发布"][id],
    ...(id === 1 && { taskKey, agent: "delivery-worker", configuredModel: "fixture/reviewer" }),
  })),
};
const auditRoster = { status: "ok", omittedCount: 0, rows: [
  { key: taskKey, status: "running", title: auditTitle, agent: "delivery-worker", createdAt: 1, updatedAt: 83001,
    description: "对照发行清单，逐项核对两个归档、各平台产物与 SHA-256 校验文件。",
    effectiveModel: { provider: "fixture", modelId: "reviewer", reasoning: "high" } },
  { key: sameTitleKey, status: "completed", title: "核对签名", category: "quick", createdAt: 1, updatedAt: 3 },
] };
type Fixture = {
  readonly height?: number;
  readonly theme?: string;
  readonly motion?: "reduce" | "no-preference";
  readonly releaseAudit?: boolean;
  readonly historySnapshots?: (() => Promise<unknown> | unknown)[];
  readonly output?: (query: string) => Promise<unknown> | unknown;
  readonly action?: (body: Record<string, unknown>) => Promise<Response> | Response;
};

async function withWorkbench(size: number, snapshots: (() => Promise<unknown> | unknown)[],
  check: (browser: Bun.WebView, requests: string[]) => Promise<void>, fixture: Fixture = {}) {
  const result = await Bun.build({ entrypoints: ["src/web/app.ts"], target: "browser", minify: true });
  const script = result.outputs[0];
  if (!result.success || !script) throw new Error("Could not build the DAG fixture");
  const requests: string[] = [];
  const name = fixture.releaseAudit ? auditGraph.name : workbenchGraph.name;
  let snapshotRead = 0;
  let historyRead = 0;
  using server = Bun.serve({
    hostname: "127.0.0.1", port: 0, idleTimeout: 0,
    routes: {
      "/": () => new Response(Bun.file("public/index.html"), {
        headers: { "Content-Type": "text/html",
          "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'" },
      }),
      "/app.js": () => new Response(script),
      ...Object.fromEntries(["styles.css", "workbench.css", "context-controls.css", "acp-placement.css", "tool-ledger.css",
        "genui-relations.css", "genui-studio.css", "genui-practice.css", "genui-diagrams.css",
        "dag-graph.css", "agent-journal.css", "icons.svg", "favicon.svg"]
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
        tasks: fixture.releaseAudit ? auditRoster : fixture.output || fixture.action ? taskRoster : { status: "empty" },
        memory: fixture.releaseAudit ? undefined : { status: "ok", totalSteps: 0, reflectedSteps: 0 },
        dag: { status: "ok", coverage: "native_window", rows: [{ ...run, name }], limitReached: false },
      }),
      [dagPath]: async (request: Request) => {
        const url = new URL(request.url);
        requests.push(`${request.method} ${url.pathname}${url.search}`);
        return Response.json(await (snapshots[snapshotRead++]?.() ?? { status: "malformed" }));
      },
      ...(fixture.historySnapshots ? {
        [historyListPath]: () => Response.json({
          status: "ok", coverage: "native_window", limitReached: false,
          rows: [{ key: historyKey, status: "completed", name: "Past release", nodeCount: 6, createdAt: 1, updatedAt: 2 }],
        }),
        [historyDagPath]: async (request: Request) => {
          const url = new URL(request.url);
          requests.push(`${request.method} ${url.pathname}${url.search}`);
          return Response.json(await (fixture.historySnapshots?.[historyRead++]?.() ?? { status: "malformed" }));
        },
      } : {}),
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
  // A reused loopback origin may still have an English preference from a
  // themed fixture. Set the expected locale before the app imports locale.ts.
  const language = fixture.theme && !fixture.releaseAudit ? "en" : "zh-CN";
  await browser.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
    if (location.origin === ${JSON.stringify(server.url.origin)}) {
      localStorage.setItem("omo-web-language", ${JSON.stringify(language)});
    }` });
  if (fixture.theme) {
    await browser.cdp("Emulation.setDeviceMetricsOverride", {
      width, height, deviceScaleFactor: fixture.releaseAudit && width <= 390 ? 3 : 1, mobile: width <= 390,
    });
    if (width <= 390) await browser.cdp("Emulation.setTouchEmulationEnabled", { enabled: true });
    await browser.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: fixture.motion ?? "reduce" }] });
    await browser.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
      if (location.origin === ${JSON.stringify(server.url.origin)}) {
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

const auditCapture = async (browser: Bun.WebView, name: string) => {
  await browser.evaluate("document.fonts.ready.then(() => true)");
  await raf(browser);
  const out = process.env.DAG_AUDIT_EVIDENCE;
  if (out) await Bun.write(`${out}/${name}.png`, await browser.screenshot());
};

const auditReceipt = (name: string, data: unknown) => {
  if (process.env.DAG_AUDIT_EVIDENCE) console.log(`DAG_AUDIT ${name} ${JSON.stringify(data)}`);
};

browserTest("uses one visible row for a short dependency chain in the phone preview", async () => {
  const graph = { ...branch, waves: [{ index: 0, nodes: [0] }, { index: 1, nodes: [1] }], nodes: workbenchGraph.nodes.slice(0, 2) };
  await withWorkbench(390, [() => graph], async browser => {
    await visible(browser, ".dag-graph-map");
    await browser.evaluate(`document.querySelector(".dag-graph-map").scrollIntoView({block: "center", behavior: "instant"})`);
    await auditCapture(browser, "adaptive-short-chain-390x420");
    expect(await browser.evaluate(`(() => {
      const map = document.querySelector(".dag-graph-map");
      const [first, last] = map.querySelectorAll(".dag-graph-node");
      const middle = node => { const box = node.getBoundingClientRect(); return (box.top + box.bottom) / 2; };
      return [first.offsetLeft + first.offsetWidth < last.offsetLeft, middle(first) === middle(last),
        map.scrollWidth === map.clientWidth];
    })()`)).toEqual([true, true, true]);
  }, { height: 420, theme: "light" });
});

for (const [width, horizontal] of [[390, false], [1440, true]] as const) {
  browserTest(`uses the available footprint for the same seven-wave chain at ${width}px`, async () => {
    const graph = { ...branch,
      waves: Array.from({ length: 7 }, (_, index) => ({ index, nodes: [index] })),
      nodes: Array.from({ length: 7 }, (_, id) => ({
        ...workbenchGraph.nodes[0], id, label: `Step ${id + 1}`, upstream: id ? [id - 1] : [],
      })),
    };
    await withWorkbench(width, [() => graph], async browser => {
      await clickAt(browser, ".dag-canvas-open");
      await auditCapture(browser, `adaptive-seven-chain-${width}x900`);
      expect(await browser.evaluate(`(() => {
        const map = document.querySelector(".dag-graph-map");
        const cards = [...map.querySelectorAll(".dag-graph-node")];
        const [first, last] = [cards[0], cards.at(-1)];
        const progress = map.querySelector(".dag-graph-wave-progress");
        return [last.offsetLeft > first.offsetLeft, last.offsetTop > first.offsetTop,
          cards.map(card => +card.dataset.node), map.scrollWidth > map.clientWidth, map.scrollHeight > map.clientHeight,
          progress.offsetWidth > 1 ? progress.textContent : null];
      })()`)).toEqual([horizontal, !horizontal, [0, 1, 2, 3, 4, 5, 6], horizontal, !horizontal, "1/1 complete"]);
    }, { height: 900, theme: "light" });
  });
}

browserTest("aligns unequal waves by their linked cards without obscuring the skip edge", async () => {
  await withWorkbench(1440, [() => workbenchGraph], async browser => {
    await clickAt(browser, ".dag-canvas-open");
    await auditCapture(browser, "adaptive-unequal-waves-1440x900");
    const geometry = await browser.evaluate(`(() => {
      const map = document.querySelector(".dag-graph-map"), svg = map.querySelector("svg");
      const cards = [...map.querySelectorAll(".dag-graph-node")];
      const mid = card => card.offsetTop + card.offsetHeight / 2;
      const linkedMid = (mid(cards[1]) + mid(cards[2])) / 2;
      const paths = [...svg.querySelectorAll("path[data-from]")];
      const boxes = [...cards, ...map.querySelectorAll(".dag-graph-wave")].map(el => el.getBoundingClientRect());
      const canvas = svg.getBoundingClientRect();
      const obscured = paths.filter(path => {
        const length = path.getTotalLength();
        return Array.from({length: 399}, (_, i) => path.getPointAtLength(length * (i + 1) / 400)).some(point =>
          boxes.some(box => point.x + canvas.left > box.left + 0.5 && point.x + canvas.left < box.right - 0.5 &&
            point.y + canvas.top > box.top + 0.5 && point.y + canvas.top < box.bottom - 0.5));
      }).map(path => path.dataset.from + ":" + path.dataset.to);
      return {
        centers: [mid(cards[0]) - linkedMid, mid(cards[5]) - linkedMid],
        order: cards.slice(1, 5).map(card => [card.dataset.node, card.offsetTop]).sort((a,b) => a[1]-b[1]).map(row => row[0]),
        links: paths.map(path => path.dataset.from + ":" + path.dataset.to), obscured,
      };
    })()`);
    expect(geometry).toEqual({ centers: [0, 0], order: ["1", "2", "3", "4"],
      links: ["0:1", "0:2", "0:5", "1:5", "2:5"], obscured: [] });
  }, { height: 900, theme: "light" });
});

browserTest("uses the desktop width instead of stacking eight parallel nodes down one wave", async () => {
  const parallel = [1, 2, 3, 4, 5, 6, 7, 8];
  const graph = { ...branch,
    waves: [[0], parallel, [9]].map((nodes, index) => ({ index, nodes })),
    nodes: Array.from({ length: 10 }, (_, id) => ({
      ...workbenchGraph.nodes[0], id, label: `Check ${id}`, upstream: id === 9 ? [0, ...parallel] : id ? [0] : [],
    })),
  };
  await withWorkbench(1440, [() => graph], async browser => {
    await clickAt(browser, ".dag-canvas-open");
    await auditCapture(browser, "adaptive-wide-wave-1440x900");
    expect(await browser.evaluate(`(() => {
      const map = document.querySelector(".dag-graph-map");
      const [first, ...cards] = [...map.querySelectorAll(".dag-graph-node")].map(node => node.getBoundingClientRect());
      const join = cards.pop();
      const plot = map.querySelector(".dag-graph-canvas").getBoundingClientRect();
      const paths = [...map.querySelectorAll("path[data-from]")];
      const points = path => Array.from({length: 400}, (_, n) => path.getPointAtLength(path.getTotalLength() * n / 400));
      const clear = paths.every(path => points(path).every(({x, y}) => [first, ...cards, join].every(box =>
        x + plot.left <= box.left + 0.1 || x + plot.left >= box.right - 0.1 ||
        y + plot.top <= box.top + 0.1 || y + plot.top >= box.bottom - 0.1)));
      const joinPorts = new Set(paths.filter(path => path.dataset.to === "9")
        .map(path => path.getPointAtLength(path.getTotalLength()).x));
      return [cards.every((box, i) => box.top === cards[0].top && (!i || cards[i - 1].right < box.left)),
        first.bottom < cards[0].top && cards[0].bottom < join.top, map.scrollWidth === map.clientWidth,
        map.scrollHeight === map.clientHeight, joinPorts.size, clear];
    })()`)).toEqual([true, true, true, true, 9, true]);
  }, { height: 900, theme: "light" });
});

browserTest("never paints half a wave heading at either end of the short phone canvas", async () => {
  await withWorkbench(390, [() => workbenchGraph], async browser => {
    await clickAt(browser, ".dag-canvas-open");
    for (const [index, expected] of [[0, "Wave 01"], [2, "Wave 03"]] as const) {
      await browser.evaluate(`(() => {
        const map = document.querySelector(".dag-graph-map");
        map.scrollLeft = ${index ? "map.scrollWidth" : "0"};
      })()`);
      await auditCapture(browser, `adaptive-wave-end-${index}-390x420`);
      const labels = await browser.evaluate<string[]>(`(() => {
        const map = document.querySelector(".dag-graph-map"), left = map.getBoundingClientRect().left + map.clientLeft;
        const right = left + map.clientWidth;
        return [...map.querySelectorAll(".dag-graph-wave strong")].flatMap(label => {
          if (getComputedStyle(label).visibility === "hidden") return [];
          const box = label.getBoundingClientRect();
          if (box.right <= left || box.left >= right) return [];
          return [box.left < left || box.right > right ? "(clipped)" : label.textContent];
        });
      })()`);
      expect(labels).toContain(expected);
      expect(labels).not.toContain("(clipped)");
    }
  }, { height: 420, theme: "light" });
});

browserTest("keeps the phone's compact heading clear of dense inbound routes at both scroll ends", async () => {
  const sources = Array.from({ length: 9 }, (_, i) => i);
  const graph = { ...branch,
    waves: [sources, sources.map(i => i + sources.length)].map((nodes, index) => ({ index, nodes })),
    nodes: Array.from({ length: 18 }, (_, id) => ({
      ...workbenchGraph.nodes[0], id, label: `Step ${id}`, upstream: id < sources.length ? [] : sources,
    })),
  };
  await withWorkbench(390, [() => graph], async browser => {
    await visible(browser, ".dag-graph-map");
    const frames = [];
    for (const end of [false, true]) {
      await browser.evaluate(`(() => {
        const map = document.querySelector(".dag-graph-map");
        map.scrollIntoView({block: "center", behavior: "instant"});
        map.scrollLeft = ${end ? "map.scrollWidth" : "0"};
      })()`);
      await auditCapture(browser, `adaptive-dense-heading-${end ? "right" : "left"}-390x844`);
      frames.push(await browser.evaluate(`(() => {
        const map = document.querySelector(".dag-graph-map"), plot = map.querySelector("svg").getBoundingClientRect();
        const title = map.querySelector(".dag-graph-wave:last-of-type");
        const mapLeft = map.getBoundingClientRect().left + map.clientLeft;
        const box = title.getBoundingClientRect();
        const crossings = [...map.querySelectorAll("path[data-from]")].filter(path => {
          const length = path.getTotalLength();
          return Array.from({length: 600}, (_, i) => path.getPointAtLength(i * length / 600)).some(({x, y}) =>
            x + plot.left > box.left && x + plot.left < box.right && y + plot.top > box.top && y + plot.top < box.bottom);
        });
        return [getComputedStyle(title).visibility, box.left >= mapLeft && box.right <= mapLeft + map.clientWidth, crossings.length];
      })()`));
    }
    expect(frames).toEqual([["visible", true, 0], ["visible", true, 0]]);
  }, { height: 844, theme: "light" });
});

for (const [theme, motion, input] of [
  ["light", "no-preference", "touch"], ["dark", "reduce", "touch"], ["light", "no-preference", "mouse"],
] as const) {
  browserTest(`release audit preserves both phone scroll owners on ${input} (${theme}, ${motion})`, async () => {
    await withWorkbench(390, [() => auditGraph], async (browser, requests) => {
      await clickAt(browser, ".dag-canvas-open");
      const target = '.dag-graph-node[data-node="1"]';
      const measure = () => browser.evaluate<{ scroll: number[]; card: number[]; hit: boolean; focus: string }>(`(() => {
        const node = document.querySelector('${target}');
        const map = node.closest(".dag-graph-map"), flow = document.querySelector("#details-scroll");
        const {top, width, height} = node.getBoundingClientRect();
        return { scroll: [flow.scrollTop, map.scrollLeft, map.scrollTop], card: [top, width, height],
          hit: node.contains(document.elementFromPoint(178, 324)), focus: document.activeElement.className };
      })()`);
      await browser.evaluate(`(() => {
        document.querySelector(".dag-graph-map").scrollTo(240, 0);
        document.querySelector("#details-scroll").scrollTop = 0;
      })()`);
      await raf(browser);
      const before = await measure();
      expect(before.scroll).toEqual([0, 240, 0]);
      expect(before.card.slice(1)).toEqual([232, 128]);
      expect(before.hit).toBe(true);
      await auditCapture(browser, `tap-before-${theme}-${input}`);
      if (input === "touch") {
        await browser.cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 178, y: 324 }] });
        await browser.cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      } else {
        await browser.cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: 178, y: 324, button: "left", buttons: 1, clickCount: 1 });
        await browser.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: 178, y: 324, button: "left", clickCount: 1 });
      }
      await visible(browser, '.runtime-execution[data-selected-node="1"]', auditTitle);
      const immediate = await measure();
      await raf(browser);
      const settled = await measure();
      auditReceipt(`tap-${theme}-${input}`, { before, immediate, settled });
      await auditCapture(browser, `tap-after-${theme}-${input}`);
      expect(immediate).toMatchObject({ scroll: before.scroll, card: before.card, hit: true, focus: "dag-graph-node" });
      expect(settled).toEqual(immediate);
      const action = ".dag-detail-open";
      const actionBox = await browser.evaluate<number[]>(`(() => {
        const button = document.querySelector("${action}");
        if (!button) return [];
        const {x,y,width,height} = button.getBoundingClientRect();
        return [width,height,+button.contains(document.elementFromPoint(x + width / 2, y + height / 2))];
      })()`);
      expect(actionBox[0]).toBeGreaterThanOrEqual(44);
      expect(actionBox.slice(1)).toEqual([44, 1]);
      await clickAt(browser, action, false);
      const detailSelector = '.runtime-execution[data-selected-node="1"] > summary';
      expect(await browser.evaluate(`(() => {
        const summary = document.querySelector('${detailSelector}'), flow = document.querySelector("#details-scroll");
        const box = summary.getBoundingClientRect(), outer = flow.getBoundingClientRect();
        return [document.activeElement === summary, box.top >= outer.top, box.bottom <= outer.bottom,
          document.querySelector('${target}').getAttribute("aria-pressed"), document.querySelector(".dag-graph-map").scrollLeft];
      })()`)).toEqual([true, true, true, "true", 240]);
      await auditCapture(browser, `tap-detail-${theme}-${input}`);
      await browser.press("Enter");
      expect(await browser.evaluate(`[
        document.activeElement.matches("${action}"), document.querySelector('${target}').getAttribute("aria-pressed"),
        document.querySelector("#details-scroll").scrollTop, document.querySelector(".dag-graph-map").scrollLeft,
        document.querySelector(".dag-graph-map").scrollTop
      ]`)).toEqual([true, "true", 0, 240, 0]);
      expect(requests).toEqual([currentDagRead]);
    }, { height: 844, theme, motion, releaseAudit: true });
  }, 15_000);
}

for (const [theme, motion] of [["light", "no-preference"], ["dark", "reduce"]] as const) {
  browserTest(`release audit keyboard reads the running node immediately without a flash (${motion})`, async () => {
    await withWorkbench(1440, [() => auditGraph], async browser => {
      await clickAt(browser, ".dag-canvas-open");
      await browser.evaluate(`document.querySelector(".dag-graph-map").addEventListener("click", event => {
        const detail = document.querySelector(".dag-selected-node");
        window.auditKeyboard = { input: [event.isTrusted, event.detail], text: detail.querySelector("summary")?.innerText,
          focused: detail.contains(document.activeElement),
          animations: detail.getAnimations({subtree: true}).map(animation => animation.animationName),
          animationName: getComputedStyle(detail.querySelector("summary"), "::after").animationName };
      }, {once: true})`);
      for (let i = 0; i < 12 && !await browser.evaluate(
        `document.activeElement.matches('.dag-graph-node[data-node="1"]:focus-visible')`); i++) await browser.press("Tab");
      expect(await browser.evaluate(`document.activeElement.matches('.dag-graph-node[data-node="1"]:focus-visible')`)).toBe(true);
      await browser.press("Enter");
      const keyboard = await browser.evaluate("window.auditKeyboard");
      auditReceipt(`keyboard-${motion}`, keyboard);
      await auditCapture(browser, `keyboard-${theme}`);
      expect(keyboard).toMatchObject({ input: [true, 0], text: expect.stringContaining(auditTitle), focused: true,
        animations: [], animationName: "none" });
    }, { height: 900, theme, motion, releaseAudit: true });
  }, 15_000);
}

for (const [width, height, theme] of [[390, 844, "light"], [390, 844, "dark"],
  [1440, 900, "light"], [1440, 900, "dark"], [390, 420, "light"], [390, 420, "dark"], [320, 640, "dark"]] as const) {
  browserTest(`release audit keeps compact wave and fan-in geometry readable at ${width}×${height} (${theme})`, async () => {
    await withWorkbench(width, [() => auditGraph], async browser => {
      await visible(browser, '.dag-graph-map .dag-graph-node[data-node="5"]');
      if (height === 420) {
        await clickAt(browser, ".dag-canvas-open");
        await browser.evaluate(`(() => {
          document.querySelector(".dag-graph-map").scrollTo(240, 0);
          document.querySelector("#details-scroll").scrollTop = 0;
        })()`);
        await clickAt(browser, '.dag-graph-node[data-node="1"]', false);
        expect(await browser.evaluate(`[
          document.querySelector("#details-scroll").scrollTop, document.querySelector(".dag-graph-map").scrollLeft,
          document.activeElement.getAttribute("data-node")
        ]`)).toEqual([0, 240, "1"]);
        await auditCapture(browser, `short-selection-${theme}`);
        await clickAt(browser, ".dag-detail-open", false);
        expect(await browser.evaluate(`(() => {
          const title = document.querySelector('.runtime-execution[data-selected-node="1"] > summary');
          const outer = document.querySelector("#details-scroll").getBoundingClientRect();
          const box = title.getBoundingClientRect();
          return [title === document.activeElement, box.top >= outer.top, box.bottom <= outer.bottom];
        })()`)).toEqual([true, true, true]);
        await auditCapture(browser, `short-detail-${theme}`);
        await clickAt(browser, "#dag-canvas-back");
      }
      await browser.evaluate(`(() => {
        const map = document.querySelector(".dag-graph-map");
        map.scrollIntoView({block: "center", behavior: "instant"});
        map.scrollTo(0, 0);
      })()`);
      const sample = () => browser.evaluate<{
        x: number; max: number; y: number; endpointXs: number[]; clearance: number[];
        crossings: string[]; waves: string[]; edgeCovers: string[]; blockedNodes: string[];
      }>(`(() => {
        const map = document.querySelector(".dag-graph-map"), canvas = map.querySelector(".dag-graph-canvas");
        const paths = [...map.querySelectorAll("path[data-from]")];
        const incoming = ["0", "1", "2"].map(id => paths.find(path => path.dataset.from === id && path.dataset.to === "5"));
        const samples = path => Array.from({length: 301}, (_, i) => path.getPointAtLength(path.getTotalLength() * i / 300));
        const [a,b] = incoming.map(samples);
        const side = (a,b,c) => (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
        const crossings = [];
        for (let i=1;i<a.length;i++) for (let j=1;j<b.length;j++) {
          if (side(a[i-1],a[i],b[j-1])*side(a[i-1],a[i],b[j]) < 0 &&
              side(b[j-1],b[j],a[i-1])*side(b[j-1],b[j],a[i]) < 0) crossings.push("0→5 × 1→5");
        }
        const mapBox = map.getBoundingClientRect(), layer = canvas.getBoundingClientRect();
        const target = map.querySelector('[data-node="5"]').getBoundingClientRect();
        const ends = incoming.map(path => path.getPointAtLength(path.getTotalLength()));
        const labels = [...map.querySelectorAll(".dag-graph-wave")].map(node => [node.innerText, node.getBoundingClientRect()]);
        const contains = (rect,x,y) => x > rect.left && x < rect.right && y > rect.top && y < rect.bottom;
        const points = paths.flatMap(samples);
        return { x: map.scrollLeft, max: map.scrollWidth - map.clientWidth, y: map.scrollTop,
          endpointXs: ends.map(point => point.x),
          clearance: ends.map(point => Math.round(target.top - layer.top - point.y)), crossings,
          waves: labels.filter(([,box]) => box.left >= mapBox.left && box.right <= mapBox.left + map.clientWidth &&
            box.top >= mapBox.top && box.bottom <= mapBox.top + map.clientHeight).map(([label]) => label),
          edgeCovers: labels.filter(([,box]) => points.some(point => contains(box, point.x+layer.left, point.y+layer.top)))
            .map(([label]) => label),
          blockedNodes: [...map.querySelectorAll(".dag-graph-node")].filter(node => {
            const box = node.getBoundingClientRect(), x = (box.left + box.right) / 2, y = (box.top + box.bottom) / 2;
            const outer = document.querySelector("#details-scroll").getBoundingClientRect();
            return contains(mapBox,x,y) && contains(outer,x,y) && !node.contains(document.elementFromPoint(x,y));
          }).map(node => node.dataset.node) };
      })()`);
      await raf(browser);
      const left = await sample();
      await auditCapture(browser, `compact-left-${width}x${height}-${theme}`);
      await browser.evaluate(`(() => {
        const map = document.querySelector(".dag-graph-map");
        map.scrollLeft = map.scrollWidth / 3;
      })()`);
      await raf(browser);
      const middle = await sample();
      await browser.evaluate(`(() => {
        const map = document.querySelector(".dag-graph-map");
        map.scrollLeft = map.scrollWidth;
      })()`);
      await raf(browser);
      const right = await sample();
      await auditCapture(browser, `compact-right-${width}x${height}-${theme}`);
      await browser.evaluate(`(() => {
        const map = document.querySelector(".dag-graph-map");
        map.scrollTop = map.scrollHeight;
      })()`);
      await raf(browser);
      const bottomRight = await sample();
      auditReceipt(`compact-${width}x${height}-${theme}`, { left, middle, right, bottomRight });
      expect(left.x).toBe(0);
      expect(right.x).toBe(right.max);
      expect(right.x).toBeGreaterThan(0);
      expect(middle.x).toBeLessThan(right.x);
      expect([left.crossings, middle.crossings, right.crossings]).toEqual([[], [], []]);
      for (const frame of [left, middle, right]) {
        expect(frame.endpointXs).toEqual([152, 164, 176]);
        expect(frame.clearance).toEqual([4, 4, 4]);
        expect(frame.waves).toEqual(height === 420 ? ["波次 01", "波次 02"] : ["波次 01", "波次 02", "波次 03"]);
        expect(frame.edgeCovers).toEqual([]);
        expect(frame.blockedNodes).toEqual([]);
      }
      expect(bottomRight.waves).toContain("波次 03");
      expect(bottomRight.edgeCovers).toEqual([]);
      expect(bottomRight.blockedNodes).toEqual([]);
      if (height === 844 || height === 900) {
        await browser.evaluate(`document.querySelector(".dag-graph-map").scrollLeft = 0`);
        await clickAt(browser, '.dag-graph-node[data-node="5"]');
        expect(await browser.evaluate(`Array.from(document.querySelectorAll("path[data-related]"),
          path => path.dataset.from + "→" + path.dataset.to)`)).toEqual(["0→5", "1→5", "2→5"]);
        const selected = await sample();
        expect(selected).toMatchObject({ endpointXs: [152, 164, 176], crossings: [], clearance: [4, 4, 4], edgeCovers: [] });
        auditReceipt(`compact-selected-${width}x${height}-${theme}`, selected);
        await auditCapture(browser, `compact-selected-${width}x${height}-${theme}`);
      }
    }, { height, theme, releaseAudit: true });
  }, 15_000);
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
        getComputedStyle(skip).strokeDasharray !== getComputedStyle(fromPrepare.find(edge => edge !== skip)).strokeDasharray,
      ];
    })()`);
    expect(geometry).toEqual([["0:1", "0:2", "0:5", "1:5", "2:5"], 3, 3, true, true]);
    await clickAt(browser, '.dag-graph-node[data-node="1"]');
    expect(await browser.evaluate(`(() => {
      const edges = [...document.querySelectorAll(".dag-graph-edges path[data-from]")];
      return edges.slice(-2).map(edge => {
        const marker = document.querySelector(edge.getAttribute("marker-end").slice(4, -1) + " path");
        return [edge.dataset.from + ":" + edge.dataset.to, getComputedStyle(marker).fill === getComputedStyle(edge).stroke];
      });
    })()`)).toEqual([["0:1", true], ["1:5", true]]);
    await browser.cdp("Emulation.setEmulatedMedia", { features: [{ name: "forced-colors", value: "active" }] });
    expect(await browser.evaluate(`(() => {
      const [base, selected] = [
        document.querySelector('.dag-graph-edges path[data-from]:not([data-related])'),
        document.querySelector('.dag-graph-edges path[data-from][data-related]'),
      ].map(edge => getComputedStyle(edge));
      return [matchMedia("(forced-colors: active)").matches, base.stroke !== selected.stroke,
        parseFloat(selected.strokeWidth) > parseFloat(base.strokeWidth)];
    })()`)).toEqual([true, true, true]);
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
  [390, 844, "dark"], [390, 420, "light"], [390, 420, "dark"]] as const) {
  browserTest(`expanded DAG and focused agent reading at ${width}×${height} (${theme})`, async () => {
    let hold!: (value: unknown) => void;
    let started!: () => void;
    const firstRead = new Promise<void>(resolve => { started = resolve; });
    let requested = 0;
    const output = (query: string) => {
      if (++requested === 1) return new Promise(resolve => { hold = resolve; started(); });
      if (requested === 2) return { status: "unavailable" };
      const secondPage = query === `?cursor=${cursor}`;
      return { status: "ok", coverage: "recent", taskStatus: "running", filtered: true,
        effectiveModel: { provider: "fixture", modelId: "output-observed", reasoning: "high" },
        next: secondPage ? undefined : cursor, previous: secondPage ? previousCursor : undefined,
        rows: [{ kind: "assistant", text: secondPage ? "Manifest entries match." : "Inspecting the release archive." }] };
    };
    await withWorkbench(width, [() => workbenchGraph, () => workbenchGraph, () => workbenchGraph], async (browser, requests) => {
      const evidence = process.env.EXECUTION_LANE_EVIDENCE;
      const checkCardFacts = async (compact: boolean) => {
        expect(await browser.evaluate(`(() => {
          const card = document.querySelector('.dag-graph-node[data-node="1"]');
          return [".dag-graph-node-route", ".dag-graph-node-model", ".dag-graph-node-reasoning"].map(selector => {
            const row = card.querySelector(selector);
            return row?.getClientRects().length && row.getBoundingClientRect().bottom <= card.getBoundingClientRect().bottom
              && row.scrollHeight <= row.clientHeight && row.scrollWidth <= row.clientWidth
              ? row.textContent : "";
          });
        })()`)).toEqual([expect.stringContaining("Agent"), "Effective: fixture/observed", "Thinking: high"]);
        expect(await browser.evaluate(`document.querySelector('.dag-graph-node[data-node="2"] .dag-graph-node-reasoning') === null`))
          .toBe(true);
        expect(await browser.evaluate(`(() => {
          const card = document.querySelector('.dag-graph-node[data-node="1"]');
          const status = card.querySelector(".dag-graph-node-status").getBoundingClientRect();
          const thinking = card.querySelector(".dag-graph-node-reasoning").getBoundingClientRect();
          const empty = document.querySelector('.dag-graph-node[data-node="0"]');
          const model = card.querySelector(".dag-graph-node-model").getBoundingClientRect();
          const style = getComputedStyle(card);
          const bottomInset = parseFloat(style.paddingBottom) + parseFloat(style.borderBottomWidth);
          return [Math.abs(status.top - thinking.top) < 3 && status.right <= thinking.left,
            empty.offsetHeight < card.offsetHeight,
            Math.abs(card.getBoundingClientRect().bottom - model.bottom - bottomInset) < 1];
        })()`)).toEqual([compact, compact, compact]);
      };
      const capture = async (name: string) => {
        if (!evidence) return;
        await browser.evaluate("document.fonts.ready.then(() => true)");
        await raf(browser);
        await Bun.write(`${evidence}/${name}-${width}x${height}-${theme}.png`, await browser.screenshot());
      };
      await visible(browser, ".dag-graph-node[data-node='1']");
      await checkCardFacts(true);
      await capture("dag-preview");
      await clickAt(browser, ".dag-canvas-open");
      await visible(browser, "#dag-canvas-back");
      await checkCardFacts(false);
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
      expect(await browser.evaluate(`(() => {
        const bar = document.querySelector(".details-toolbar").getBoundingClientRect();
        const tabs = document.querySelector(".runtime-index").getBoundingClientRect();
        const plot = document.querySelector(".dag-graph-map").getBoundingClientRect();
        const summary = document.querySelector(".dag-run[data-dag-wide-run] > summary");
        const readout = document.querySelector(".dag-graph-toolbar");
        const bounds = summary.getBoundingClientRect();
        const strip = readout.getBoundingClientRect();
        const size = ${width} === 390 ? 44 : 24;
        return [bar.bottom <= tabs.top && tabs.bottom < bounds.top,
          bounds.left === plot.left && strip.right === plot.right && strip.bottom === plot.top,
          getComputedStyle(summary).backgroundColor === getComputedStyle(readout).backgroundColor,
          ["#dag-canvas-back", "#details-refresh", ".details-toolbar [data-close]"].every(selector => {
            const control = document.querySelector(selector), box = control.getBoundingClientRect();
            return box.width >= size && box.height >= size &&
              control.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
          })];
      })()`)).toEqual([true, true, true, true]);
      if (height === 420) {
        expect(await browser.evaluate(`(() => {
          const plot = document.querySelector(".dag-graph-map").getBoundingClientRect();
          return [plot.top <= 180, plot.height >= 240, plot.bottom <= innerHeight];
        })()`)).toEqual([true, true, true]);
      }
      if (width === 1440) {
        expect(await browser.evaluate(`(() => {
          const plot = document.querySelector(".dag-graph-map");
          const card = id => plot.querySelector('[data-node="' + id + '"]');
          const face = card(5).querySelector(".dag-graph-node-face").getBoundingClientRect();
          const route = [...plot.querySelectorAll('path[data-to="5"]')];
          const y = plot.querySelector("svg").getBoundingClientRect().top;
          return [face.height < card(5).getBoundingClientRect().height, !card(1).querySelector(".dag-graph-node-face"),
            route.length, route.every(path => {
              const end = path.getPointAtLength(path.getTotalLength()).y + y;
              return end > face.top && end < face.bottom;
            })];
        })()`)).toEqual([true, true, 3, true]);
      }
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
      await browser.evaluate(`document.querySelector(".dag-graph-map").focus({ preventScroll: true })`);
      await browser.press("Tab");
      expect(await browser.evaluate('document.activeElement.matches(`.dag-graph-node[data-node="0"]:focus-visible`)')).toBe(true);
      await capture("dag-keyboard");
      for (let i = 0; i < 5; i++) await browser.press("Tab");
      expect(await browser.evaluate('document.activeElement.matches(`.dag-graph-node[data-node="5"]:focus-visible`)')).toBe(true);
      await browser.press("Enter");
      expect(await browser.evaluate(`[
        document.activeElement.closest("[data-selected-node]")?.dataset.selectedNode,
        [...document.querySelectorAll("path[data-related]")].map(edge => edge.dataset.from + ":" + edge.dataset.to)
      ]`)).toEqual(["5", ["0:5", "1:5", "2:5"]]);
      // Reframe within the same scroll owners to capture the three inlets at the right edge.
      await browser.evaluate(`(() => {
        const map = document.querySelector(".dag-graph-map");
        map.scrollTo({left: map.scrollWidth, top: 0, behavior: "instant"});
        if (innerHeight <= 420) map.scrollIntoView({block: "start", behavior: "instant"});
      })()`);
      await capture("dag-fan-in");
      await clickAt(browser, ".dag-graph-node[data-node='1']");
      await visible(browser, ".dag-selected-node", "fixture/observed");
      expect(await browser.evaluate(`[
        document.activeElement.matches(${JSON.stringify(width === 390 ? ".dag-graph-node[data-node='1']" : ".dag-selected-node summary")}),
        [...document.querySelectorAll("path[data-related]")].map(edge => edge.dataset.from + ":" + edge.dataset.to)
      ]`)).toEqual([true, ["0:1", "1:5"]]);
      if (width === 390) {
        await clickAt(browser, ".dag-detail-open");
        expect(await browser.evaluate(`document.activeElement.matches(".dag-selected-node summary")`)).toBe(true);
      }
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
      await visible(browser, ".task-output [role=status]", "Recent output · Some content omitted");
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
      await clickAt(browser, ".dag-canvas-open");
      await clickAt(browser, ".details-toolbar [data-close]", false);
      expect(await browser.evaluate(`[
        document.querySelector("#details-dialog").open,
        document.querySelector("#details-dialog").hasAttribute("data-dag-wide"),
        document.activeElement.id
      ]`)).toEqual([false, false, "details-button"]);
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
      await browser.evaluate(`document.querySelector(".dag-graph-map").addEventListener("click", () => {
        const detail = document.querySelector(".dag-selected-node");
        window.selectionAnimations = detail.getAnimations({subtree:true}).map(animation => animation.effect.getTiming().iterations);
      }, {once:true})`);
      await clickAt(browser, ".dag-graph-node[data-node='5']");
      expect(await browser.evaluate("window.selectionAnimations")).toEqual(motion === "reduce" ? [] : [1]);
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
      const expandedCheck = await browser.evaluate<{
        focus: string; framed: boolean; dir: string;
        animations: { name: string; iterations: number }[];
        midBox: number[]; midScroll: number[];
      }>(`(() => {
        const map = document.querySelector(".dag-graph-map");
        const card = map.querySelector('[data-node="5"][aria-pressed=true]');
        const cardBox = card.getBoundingClientRect(), mapBox = map.getBoundingClientRect();
        const animations = map.getAnimations({subtree:true}).map(animation => ({
          name: animation.animationName ?? "",
          iterations: animation.effect?.getTiming().iterations ?? 0,
        }));
        return {
          focus: document.activeElement.id,
          framed: cardBox.left >= mapBox.left && cardBox.right <= mapBox.left + map.clientWidth + 1,
          dir: getComputedStyle(map).direction,
          animations,
          midBox: [cardBox.left, cardBox.top, cardBox.width, cardBox.height],
          midScroll: [map.scrollLeft, map.scrollTop],
        };
      })()`);
      expect([expandedCheck.focus, expandedCheck.framed, expandedCheck.dir]).toEqual(["dag-canvas-back", true, "ltr"]);
      if (motion === "reduce") {
        expect(expandedCheck.animations).toEqual([]);
      } else {
        expect(expandedCheck.animations.map(a => a.name)).toContain("dag-plot-sweep");
        expect(expandedCheck.animations.every(a => a.iterations === 1)).toBe(true);
        const settledExpand = await browser.evaluate<{ box: number[]; scroll: number[]; remaining: number }>(`(async () => {
          const map = document.querySelector(".dag-graph-map");
          await Promise.all(map.getAnimations({subtree:true}).map(a => a.finished.catch(() => {})));
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const card = map.querySelector('[data-node="5"][aria-pressed=true]').getBoundingClientRect();
          return {
            box: [card.left, card.top, card.width, card.height],
            scroll: [map.scrollLeft, map.scrollTop],
            remaining: map.getAnimations({subtree:true}).length,
          };
        })()`);
        expect(settledExpand).toEqual({ box: expandedCheck.midBox, scroll: expandedCheck.midScroll, remaining: 0 });
      }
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
          flow.getAnimations({subtree:true}).length];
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

for (const [width, height, theme] of [[1440, 900, "dark"], [1440, 900, "light"], [390, 844, "dark"]] as const) {
  browserTest(`authored DAG sweep and directional route trace respect geometry, palettes, reduced motion and forced colors at ${width}×${height} (${theme})`, async () => {
    const richGraph = {
      ...workbenchGraph,
      nodes: workbenchGraph.nodes.map(node =>
        node.id === 3 ? { ...node, state: "failed" }
        : node.id === 4 ? { ...node, state: "blocked" } : node),
    };
    await withWorkbench(width, [() => richGraph, () => richGraph], async browser => {
      const evidence = process.env.EXECUTION_LANE_EVIDENCE;
      const captureRaw = async (name: string) => {
        if (!evidence) return;
        await Bun.write(`${evidence}/${name}-${width}x${height}-${theme}.png`, await browser.screenshot());
      };
      await visible(browser, '.dag-graph-node[data-node="1"]');

      // 1. Compact pointer selection runs directional in/out trace without moving cards.
      await browser.evaluate(`document.querySelector('.dag-graph-node[data-node="1"]').scrollIntoView({ block: "center", inline: "center", behavior: "instant" })`);
      await raf(browser);
      const compactBefore = await browser.evaluate<number[]>(`(() => {
        const box = document.querySelector('.dag-graph-node[data-node="1"]').getBoundingClientRect();
        return [box.left, box.top, box.width, box.height];
      })()`);
      await clickAt(browser, '.dag-graph-node[data-node="1"]', false);
      const compactMid = await browser.evaluate<{
        directions: string[]; outDelayed: boolean; lockRan: boolean;
        box: number[]; iterations: number[];
      }>(`(() => {
        const map = document.querySelector(".dag-graph-map");
        const traces = [...map.querySelectorAll(".dag-edge-trace")];
        const animations = map.getAnimations({subtree:true});
        const inTrace = traces.find(el => el.dataset.direction === "in")?.getAnimations()[0];
        const outTrace = traces.find(el => el.dataset.direction === "out")?.getAnimations()[0];
        const box = map.querySelector('.dag-graph-node[data-node="1"]').getBoundingClientRect();
        return {
          directions: traces.map(el => el.dataset.direction).sort(),
          outDelayed: (outTrace?.effect?.getTiming().delay ?? 0) > (inTrace?.effect?.getTiming().delay ?? 0),
          lockRan: animations.some(a => a.animationName === "dag-node-lock"),
          box: [box.left, box.top, box.width, box.height],
          iterations: animations.map(a => a.effect?.getTiming().iterations ?? 0),
        };
      })()`);
      expect(compactMid.directions).toEqual(["in", "out"]);
      expect(compactMid.outDelayed).toBe(true);
      expect(compactMid.lockRan).toBe(true);
      expect(compactMid.box).toEqual(compactBefore);
      expect(compactMid.iterations.every(i => i === 1)).toBe(true);

      // 2. Intentional pointer expand triggers the plot sweep + edge sweep with zero geometry shift.
      await clickAt(browser, ".dag-canvas-open");
      const openMid = await browser.evaluate<{
        names: string[]; iterations: number[];
        box: number[]; scroll: number[];
      }>(`(() => {
        const map = document.querySelector(".dag-graph-map");
        const animations = map.getAnimations({subtree:true});
        const card = map.querySelector('.dag-graph-node[data-node="1"]').getBoundingClientRect();
        return {
          names: animations.map(a => a.animationName ?? ""),
          iterations: animations.map(a => a.effect?.getTiming().iterations ?? 0),
          box: [card.left, card.top, card.width, card.height],
          scroll: [map.scrollLeft, map.scrollTop],
        };
      })()`);
      expect(openMid.names).toContain("dag-plot-sweep");
      expect(openMid.names).toContain("dag-edge-sweep");
      expect(openMid.iterations.every(i => i === 1)).toBe(true);
      if (width === 1440 && theme === "dark") await captureRaw("dag-motion-open-mid");
      const openSettled = await browser.evaluate<{ box: number[]; scroll: number[]; remaining: number }>(`(async () => {
        const map = document.querySelector(".dag-graph-map");
        await Promise.all(map.getAnimations({subtree:true}).map(a => a.finished.catch(() => {})));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const card = map.querySelector('.dag-graph-node[data-node="1"]').getBoundingClientRect();
        return {
          box: [card.left, card.top, card.width, card.height],
          scroll: [map.scrollLeft, map.scrollTop],
          remaining: map.getAnimations({subtree:true}).length,
        };
      })()`);
      expect(openSettled).toEqual({ box: openMid.box, scroll: openMid.scroll, remaining: 0 });

      // 3. Pointer selection of fan-in node 5 traces all 3 incoming routes and settles cleanly.
      if (width === 390) {
        await browser.evaluate(`document.querySelector(".dag-graph-map").scrollTo({ left: 9999, top: 0, behavior: "instant" })`);
        await raf(browser);
      }
      await clickAt(browser, '.dag-graph-node[data-node="5"]', false);
      const fanInMid = await browser.evaluate<{
        inCount: number; portCount: number; names: string[];
      }>(`(() => {
        const map = document.querySelector(".dag-graph-map");
        return {
          inCount: map.querySelectorAll('.dag-edge-trace[data-direction="in"]').length,
          portCount: map.querySelectorAll(".dag-edge-port").length,
          names: map.getAnimations({subtree:true}).map(a => a.animationName ?? ""),
        };
      })()`);
      expect(fanInMid.inCount).toBe(3);
      expect(fanInMid.portCount).toBe(3);
      expect(fanInMid.names).toContain("dag-route-trace");
      expect(fanInMid.names).toContain("dag-aura-ignite");
      expect(fanInMid.names).toContain("dag-node-lock");
      if (width === 1440) await captureRaw("dag-motion-fanin-mid");
      const fanInSettled = await browser.evaluate<number>(`(async () => {
        const map = document.querySelector(".dag-graph-map");
        await Promise.all(map.getAnimations({subtree:true}).map(a => a.finished.catch(() => {})));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return map.getAnimations({subtree:true}).length;
      })()`);
      expect(fanInSettled).toBe(0);
      if (width === 1440) await captureRaw("dag-rich-states");

      // 4. Palette awareness: sakura and teal visibly re-tint the plotting field.
      const paletteFields = await browser.evaluate<string[]>(`(() => {
        const map = document.querySelector(".dag-graph-map");
        const read = palette => {
          if (palette) document.documentElement.dataset.palette = palette;
          else delete document.documentElement.dataset.palette;
          return getComputedStyle(map).backgroundColor;
        };
        const out = [read(""), read("sakura"), read("teal")];
        read("");
        return out;
      })()`);
      expect(new Set(paletteFields).size).toBe(3);

      // 5. Refresh remains completely stationary with exact scroll and selection.
      const beforeRefresh = await browser.evaluate<number[]>(`(() => {
        const map = document.querySelector(".dag-graph-map");
        window.savedRichMap = map;
        const loc = [map.scrollLeft, map.scrollTop];
        document.querySelector("#details-refresh").click();
        return loc;
      })()`);
      await browser.evaluate(`new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Rich graph refresh did not settle")), 4000);
        const observer = new MutationObserver(check);
        function check() {
          if (window.savedRichMap.isConnected || !document.querySelector('.dag-graph-node[data-node="5"][aria-pressed="true"]')) return;
          clearTimeout(timer); observer.disconnect(); resolve(true);
        }
        observer.observe(document.querySelector("#runtime-dag"), { subtree: true, childList: true, attributes: true });
        check();
      })`);
      expect(await browser.evaluate(`(() => {
        const flow = document.querySelector("#runtime-dag");
        const map = flow.querySelector(".dag-graph-map");
        return [map.scrollLeft, map.scrollTop, flow.getAnimations({subtree:true}).length];
      })()`)).toEqual([...beforeRefresh, 0]);

      // 6. Forced colors hides decorative sweep/FX layers and runs zero animations.
      await browser.cdp("Emulation.setEmulatedMedia", { features: [{ name: "forced-colors", value: "active" }] });
      if (width === 390) {
        await browser.evaluate(`document.querySelector(".dag-graph-map").scrollTo({ left: 0, top: 0, behavior: "instant" })`);
        await raf(browser);
      }
      await clickAt(browser, '.dag-graph-node[data-node="0"]', false);
      expect(await browser.evaluate(`(() => {
        const map = document.querySelector(".dag-graph-map");
        return [
          map.getAnimations({subtree:true}).length,
          getComputedStyle(map.querySelector(".dag-graph-sweep")).display,
          getComputedStyle(map.querySelector(".dag-edge-traces")).display,
        ];
      })()`)).toEqual([0, "none", "none"]);
    }, { height, theme, motion: "no-preference", output: () => ({ status: "ok", rows: [] }) });
  }, 20_000);
}

for (const size of [320, 400]) {
  browserTest(`draws exactly the branch, merge and cross-wave edges in a ${size}px panel`, async () => {
    await withWorkbench(size, [() => branch], async (browser, requests) => {
      await visible(browser, ".dag-graph-map");
      const graph = await browser.evaluate<{
        edges: number[][]; directions: boolean[]; ys: number[]; states: string[];
        collapsed: boolean; outsideOverflow: boolean; localOverflow: boolean;
        panelWidth: number; mapFits: boolean; firstNodeFits: boolean; crossWaveFits: boolean;
        compactHeight: number; privateText: boolean;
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
            const source = map.querySelector('[data-node="' + path.dataset.from + '"]');
            const start = path.getPointAtLength(0);
            return marker?.getAttribute("orient") === "auto" &&
              Math.abs(start.y - source.offsetTop - source.offsetHeight) < 1 &&
              path.getPointAtLength(length).y > start.y;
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
          crossWaveFits: edges.filter(path => path.hasAttribute("data-cross-wave")).every(path => {
            const bounds = path.getBBox();
            const canvas = path.ownerSVGElement.getBoundingClientRect();
            const headings = [...map.querySelectorAll(".dag-graph-wave")].map(heading => heading.getBoundingClientRect());
            const length = path.getTotalLength();
            return bounds.x >= 0 && canvas.left + bounds.x + bounds.width <= map.getBoundingClientRect().right &&
              Array.from({length: 101}, (_, i) => path.getPointAtLength(length * i / 100)).every(point =>
                headings.every(heading => point.x + canvas.left < heading.left || point.x + canvas.left > heading.right ||
                  point.y + canvas.top < heading.top || point.y + canvas.top > heading.bottom));
          }),
          compactHeight: nodes[0].getBoundingClientRect().height,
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
      expect(graph.crossWaveFits).toBe(true);
      expect(graph.compactHeight).toBeLessThanOrEqual(104);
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

function transitionGraph(states: readonly string[]) {
  return {
    ...workbenchGraph,
    nodes: workbenchGraph.nodes.map((node, index) => ({ ...node, state: states[index] ?? node.state })),
  };
}

for (const [width, height, theme, wide] of [
  [1440, 900, "dark", true],
  [390, 844, "light", false],
  [320, 640, "dark", false],
] as const) {
  browserTest(`animates only observed current visible run transitions without layout shift at ${width}×${height} (${theme})`, async () => {
    const initial = transitionGraph(["completed", "running", "pending", "queued", "pending", "pending"]);
    const waveTwo = transitionGraph(["completed", "completed", "running", "running", "blocked", "pending"]);
    const waveThree = transitionGraph(["completed", "completed", "failed", "completed", "blocked", "pending"]);
    await withWorkbench(width, [() => initial, () => waveTwo, () => waveThree, () => waveThree], async browser => {
      await visible(browser, '.dag-graph-node[data-node="5"]');
      if (wide) {
        await clickAt(browser, ".dag-canvas-open");
        await browser.evaluate(`(async () => {
          const map = document.querySelector(".dag-graph-map");
          await Promise.all(map.getAnimations({ subtree: true }).map(a => a.finished.catch(() => {})));
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        })()`);
      }
      // Initial load never replays transition effects.
      expect(await browser.evaluate(`(() => {
        const map = document.querySelector(".dag-graph-map");
        return [
          map.getAnimations({ subtree: true }).length,
          map.querySelectorAll("[data-dag-transition], .dag-edge-transition, .dag-edge-arrival").length,
        ];
      })()`)).toEqual([0, 0]);

      // Keep a selected node and non-zero scroll (when scrollable) to verify precision contracts across refresh.
      await clickAt(browser, '.dag-graph-node[data-node="0"]', !wide);
      await browser.evaluate(`(async () => {
        const map = document.querySelector(".dag-graph-map");
        await Promise.all(map.getAnimations({ subtree: true }).map(a => a.finished.catch(() => {})));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        if (map.scrollWidth > map.clientWidth) map.scrollLeft = 24;
      })()`);
      const before = await browser.evaluate<{ scroll: number[]; box: number[]; horizontal: boolean }>(`(() => {
        const map = document.querySelector(".dag-graph-map");
        const card = map.querySelector('.dag-graph-node[data-node="0"]');
        return {
          scroll: [map.scrollLeft, map.scrollTop],
          box: [card.offsetLeft, card.offsetTop, card.offsetWidth, card.offsetHeight],
          horizontal: map.hasAttribute("data-horizontal"),
        };
      })()`);

      const refreshAndCapture = () => browser.evaluate<{
        scroll: number[];
        box: number[];
        rect: number[];
        selected: string | null;
        baseEdges: number;
        nodeTransitions: [string, string][];
        completedRoutes: string[];
        completedMatchesMeasured: boolean;
        arrivals: string[];
        arrivalAtPort: boolean;
        animationNames: string[];
        iterations: number[];
      }>(`new Promise((resolve, reject) => {
        const prevMap = document.querySelector(".dag-graph-map");
        const timer = setTimeout(() => reject(new Error("Transition refresh did not settle")), 4000);
        const observer = new MutationObserver(() => {
          const map = document.querySelector("#runtime-dag-current .dag-graph-map");
          if (!map || map === prevMap || !map.querySelector('.dag-graph-node[data-node="0"][aria-pressed="true"]')) return;
          clearTimeout(timer);
          observer.disconnect();
          const card0 = map.querySelector('.dag-graph-node[data-node="0"]');
          const rect0 = card0.getBoundingClientRect();
          const completed = [...map.querySelectorAll('.dag-edge-transition[data-transition="completed"]')];
          const arrivals = [...map.querySelectorAll('.dag-edge-arrival[data-transition="running"]')];
          const basePath = (from, to) => map.querySelector('path[data-from="' + from + '"][data-to="' + to + '"]');
          const completedMatchesMeasured = completed.every(el => {
            const base = basePath(el.dataset.routeFrom, el.dataset.routeTo);
            return Boolean(base && base.getAttribute("d") === el.getAttribute("d"));
          });
          const arrivalAtPort = arrivals.every(el => {
            const base = basePath(el.dataset.routeFrom, el.dataset.routeTo);
            if (!base) return false;
            const end = base.getPointAtLength(base.getTotalLength());
            return Math.abs(Number(el.getAttribute("cx")) - end.x) < 0.01 &&
              Math.abs(Number(el.getAttribute("cy")) - end.y) < 0.01;
          });
          const animations = map.getAnimations({ subtree: true });
          resolve({
            scroll: [map.scrollLeft, map.scrollTop],
            box: [card0.offsetLeft, card0.offsetTop, card0.offsetWidth, card0.offsetHeight],
            rect: [rect0.left, rect0.top, rect0.width, rect0.height],
            selected: map.querySelector('.dag-graph-node[aria-pressed="true"]')?.dataset.node ?? null,
            baseEdges: map.querySelectorAll("path[data-from]").length,
            nodeTransitions: [...map.querySelectorAll(".dag-graph-node[data-dag-transition]")]
              .map(node => [node.dataset.node, node.dataset.dagTransition]),
            completedRoutes: completed.map(el => el.dataset.routeFrom + "->" + el.dataset.routeTo),
            completedMatchesMeasured,
            arrivals: arrivals.map(el => el.dataset.routeFrom + "->" + el.dataset.routeTo),
            arrivalAtPort,
            animationNames: animations.map(a => a.animationName ?? "").sort(),
            iterations: animations.map(a => a.effect?.getTiming().iterations ?? 0),
          });
        });
        observer.observe(document.querySelector("#runtime-dag-current"), { subtree: true, childList: true, attributes: true });
        document.querySelector("#details-refresh").click();
      })`);

      // Refresh 1: 1 running->completed (actual outgoing 1->5), 2 pending->running (input 0->2),
      // 3 queued->running (node input, no incoming edge), 4 pending->blocked (node only).
      const first = await refreshAndCapture();
      expect(first.scroll).toEqual(before.scroll);
      expect(first.box).toEqual(before.box);
      expect(first.selected).toBe("0");
      expect(first.baseEdges).toBe(5);
      expect(first.nodeTransitions).toEqual([["1", "completed"], ["2", "running"], ["3", "running"], ["4", "blocked"]]);
      expect(first.completedRoutes).toEqual(["1->5"]);
      expect(first.completedMatchesMeasured).toBe(true);
      expect(first.arrivals).toEqual(["0->2"]);
      expect(first.arrivalAtPort).toBe(true);
      expect(first.animationNames).toContain("dag-edge-complete");
      expect(first.animationNames).toContain("dag-input-arrival");
      expect(first.animationNames).toContain(before.horizontal ? "dag-node-input-x" : "dag-node-input-y");
      expect(first.animationNames).toContain("dag-node-blocked");
      expect(first.iterations.every(i => i === 1)).toBe(true);
      if (process.env.EXECUTION_LANE_EVIDENCE) {
        await browser.evaluate(`document.querySelector(".dag-graph-map").getAnimations({ subtree:true })
          .filter(animation => Number.isFinite(animation.effect.getComputedTiming().endTime))
          .forEach(animation => { animation.pause(); animation.currentTime = 180; })`);
        await Bun.write(`${process.env.EXECUTION_LANE_EVIDENCE}/dag-status-wave-${width}-${theme}.png`, await browser.screenshot());
        await browser.evaluate(`document.querySelector(".dag-graph-map").getAnimations({ subtree:true })
          .filter(animation => animation.playState === "paused").forEach(animation => animation.play())`);
      }

      // Transient FX settles cleanly with zero layout shift and zero leftover attributes or SVG primitives.
      expect(await browser.evaluate(`(async () => {
        const map = document.querySelector(".dag-graph-map");
        await Promise.all(map.getAnimations({ subtree: true }).map(a => a.finished.catch(() => {})));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const rect0 = map.querySelector('.dag-graph-node[data-node="0"]').getBoundingClientRect();
        return {
          rect: [rect0.left, rect0.top, rect0.width, rect0.height],
          remaining: map.getAnimations({ subtree: true }).length,
          leftovers: map.querySelectorAll("[data-dag-transition], .dag-edge-transition, .dag-edge-arrival").length,
          stateAttr: map.querySelector(".dag-graph-edges").hasAttribute("data-dag-state-transition"),
        };
      })()`)).toEqual({ rect: first.rect, remaining: 0, leftovers: 0, stateAttr: false });

      // Refresh 2: 2 running->failed (has edges 0->2 and 2->5, yet ONLY marked at node),
      // 3 running->completed (leaf node with 0 outgoing edges -> no invented route pulse).
      const second = await refreshAndCapture();
      expect(second.scroll).toEqual(before.scroll);
      expect(second.baseEdges).toBe(5);
      expect(second.nodeTransitions).toEqual([["2", "failed"], ["3", "completed"]]);
      expect(second.completedRoutes).toEqual([]);
      expect(second.arrivals).toEqual([]);
      expect(second.animationNames).toContain("dag-node-failed");
      expect(second.animationNames).not.toContain("dag-edge-complete");
      expect(second.animationNames).not.toContain("dag-input-arrival");
      expect(second.iterations.every(i => i === 1)).toBe(true);
      await browser.evaluate(`(async () => {
        const map = document.querySelector(".dag-graph-map");
        await Promise.all(map.getAnimations({ subtree: true }).map(a => a.finished.catch(() => {})));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      })()`);

      // Refresh 3: ordinary refresh with identical states stays completely still.
      const third = await refreshAndCapture();
      expect(third.nodeTransitions).toEqual([]);
      expect(third.completedRoutes).toEqual([]);
      expect(third.arrivals).toEqual([]);
      expect(third.animationNames).toEqual([]);
    }, { height, theme, motion: "no-preference" });
  }, 20_000);
}

browserTest("never replays transition effects on tab return, collapse/reopen, modal reopen, or historical runs", async () => {
  const s1 = transitionGraph(["completed", "running", "pending", "queued", "pending", "pending"]);
  const s2 = transitionGraph(["completed", "completed", "running", "running", "blocked", "pending"]);
  const s3 = transitionGraph(["completed", "completed", "failed", "completed", "blocked", "pending"]);
  const s4 = transitionGraph(["completed", "completed", "failed", "completed", "failed", "running"]);
  const h1 = transitionGraph(["completed", "running", "pending", "queued", "pending", "pending"]);
  const h2 = transitionGraph(["completed", "completed", "running", "failed", "blocked", "completed"]);
  await withWorkbench(390, [() => s1, () => s2, () => s3, () => s4], async browser => {
    await visible(browser, '#runtime-dag-current .dag-graph-node[data-node="1"][data-state="running"]');

    // 1. Tab switch away and return must not replay transitions that occurred off-panel.
    await clickAt(browser, "#runtime-open-overview");
    await clickAt(browser, "#runtime-open-dag");
    await visible(browser, '#runtime-dag-current .dag-graph-node[data-node="1"][data-state="completed"]');
    expect(await browser.evaluate(`(() => {
      const map = document.querySelector("#runtime-dag-current .dag-graph-map");
      return [
        map.getAnimations({ subtree: true }).length,
        map.querySelectorAll("[data-dag-transition], .dag-edge-transition, .dag-edge-arrival").length,
      ];
    })()`)).toEqual([0, 0]);

    // 2. Collapsing the run, refreshing while closed, and reopening must not replay.
    await clickAt(browser, "#runtime-dag-current .dag-run > summary");
    expect(await browser.evaluate(`document.querySelector("#runtime-dag-current .dag-run").open`)).toBe(false);
    await clickAt(browser, "#details-refresh");
    await raf(browser);
    await clickAt(browser, "#runtime-dag-current .dag-run > summary");
    await visible(browser, '#runtime-dag-current .dag-graph-node[data-node="2"][data-state="failed"]');
    expect(await browser.evaluate(`(() => {
      const map = document.querySelector("#runtime-dag-current .dag-graph-map");
      return [
        map.getAnimations({ subtree: true }).length,
        map.querySelectorAll("[data-dag-transition], .dag-edge-transition, .dag-edge-arrival").length,
      ];
    })()`)).toEqual([0, 0]);

    // 3. Closing and reopening the details modal must not replay.
    await clickAt(browser, "#details-dialog [data-close]");
    expect(await browser.evaluate(`document.querySelector("#details-dialog").open`)).toBe(false);
    await clickAt(browser, "#details-button");
    await clickAt(browser, "#runtime-open-dag");
    await visible(browser, "#runtime-dag-current .dag-run > summary");
    await clickAt(browser, "#runtime-dag-current .dag-run > summary");
    await visible(browser, '#runtime-dag-current .dag-graph-node[data-node="5"][data-state="running"]');
    expect(await browser.evaluate(`(() => {
      const map = document.querySelector("#runtime-dag-current .dag-graph-map");
      return [
        map.getAnimations({ subtree: true }).length,
        map.querySelectorAll("[data-dag-transition], .dag-edge-transition, .dag-edge-arrival").length,
      ];
    })()`)).toEqual([0, 0]);

    // 4. Historical runs never emit transition FX on initial open or refresh.
    await clickAt(browser, "#runtime-dag-history > summary");
    await visible(browser, "#runtime-dag-history .dag-run > summary");
    await clickAt(browser, "#runtime-dag-history .dag-run > summary");
    await visible(browser, '#runtime-dag-history .dag-graph-node[data-node="1"][data-state="running"]');
    expect(await browser.evaluate(`(() => {
      const map = document.querySelector("#runtime-dag-history .dag-graph-map");
      return [
        map.getAnimations({ subtree: true }).length,
        map.querySelectorAll("[data-dag-transition], .dag-edge-transition, .dag-edge-arrival").length,
      ];
    })()`)).toEqual([0, 0]);
    const historyRefresh = await browser.evaluate<number[]>(`new Promise((resolve, reject) => {
      const prev = document.querySelector("#runtime-dag-history .dag-graph-map");
      const timer = setTimeout(() => reject(new Error("History refresh did not settle")), 4000);
      const observer = new MutationObserver(() => {
        const map = document.querySelector("#runtime-dag-history .dag-graph-map");
        if (!map || map === prev || !map.querySelector('.dag-graph-node[data-node="1"][data-state="completed"]')) return;
        clearTimeout(timer);
        observer.disconnect();
        resolve([
          map.getAnimations({ subtree: true }).length,
          map.querySelectorAll("[data-dag-transition], .dag-edge-transition, .dag-edge-arrival").length,
        ]);
      });
      observer.observe(document.querySelector("#runtime-dag-history"), { subtree: true, childList: true, attributes: true });
      document.querySelector("#details-refresh").click();
    })`);
    expect(historyRefresh).toEqual([0, 0]);
  }, { height: 844, theme: "light", motion: "no-preference", historySnapshots: [() => h1, () => h2] });
}, 20_000);

for (const [width, height] of [[390, 844], [1440, 900]] as const) {
  browserTest(`suppresses observed DAG transition effects under reduced motion at ${width}×${height}`, async () => {
    const initial = transitionGraph(["completed", "running", "pending", "queued", "pending", "pending"]);
    const updated = transitionGraph(["completed", "completed", "running", "running", "blocked", "failed"]);
    await withWorkbench(width, [() => initial, () => updated], async browser => {
      await visible(browser, '.dag-graph-node[data-node="1"][data-state="running"]');
      if (width === 1440) await clickAt(browser, ".dag-canvas-open");
      await clickAt(browser, '.dag-graph-node[data-node="0"]', width !== 1440);
      const reduced = await browser.evaluate(`new Promise((resolve, reject) => {
        const prev = document.querySelector(".dag-graph-map");
        const timer = setTimeout(() => reject(new Error("Reduced-motion refresh did not settle")), 4000);
        const observer = new MutationObserver(() => {
          const map = document.querySelector("#runtime-dag-current .dag-graph-map");
          if (!map || map === prev || !map.querySelector('.dag-graph-node[data-node="1"][data-state="completed"]')) return;
          clearTimeout(timer);
          observer.disconnect();
          resolve([
            matchMedia("(prefers-reduced-motion: reduce)").matches,
            map.getAnimations({ subtree: true }).length,
            map.querySelectorAll("[data-dag-transition], .dag-edge-transition, .dag-edge-arrival").length,
            map.querySelector('.dag-graph-node[data-node="2"]').dataset.state,
            map.querySelector('.dag-graph-node[data-node="4"]').dataset.state,
            map.querySelector('.dag-graph-node[data-node="5"]').dataset.state,
            map.querySelector('.dag-graph-node[aria-pressed="true"]')?.dataset.node ?? null,
          ]);
        });
        observer.observe(document.querySelector("#runtime-dag-current"), { subtree: true, childList: true, attributes: true });
        document.querySelector("#details-refresh").click();
      })`);
      expect(reduced).toEqual([true, 0, 0, "running", "blocked", "failed", "0"]);
    }, { height, theme: "dark", motion: "reduce" });
  }, 15_000);
}
