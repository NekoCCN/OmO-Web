import { expect, test } from "bun:test";
import { seedOpenedSessions } from "./opened-session-fixture.ts";

const chromium = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");
const browserTest = test.skipIf(!chromium || typeof Bun.WebView !== "function");
const initialSession = {
  id: "workbench-alignment", name: "会话 · 上线检查", cwd: "/fixture/common/prefix/workbench-alpha",
  active: true, archived: false, settled: false, running: false,
};

async function workbench(width: number, height: number, run: (browser: Bun.WebView, actions: readonly unknown[]) => Promise<void>,
  running = false, beforeDetails?: (read: number) => Promise<void>, ledger = false,
  identity?: Pick<typeof initialSession, "cwd" | "name">, cookieSignIn = false) {
  let session = { ...initialSession, ...(ledger ? { name: "会话 · 工作台检查", cwd: "/fixture/workbench" } : {}),
    ...identity, running };
  const bundle = await Bun.build({ entrypoints: ["src/web/app.ts"], target: "browser" });
  const script = bundle.outputs[0];
  if (!bundle.success || !script) throw new Error("Could not build the alignment fixture");
  const actions: unknown[] = [];
  let detailsReads = 0;
  using server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    routes: {
      "/": () => new Response(Bun.file("public/index.html")),
      "/styles.css": () => new Response(Bun.file("public/styles.css")),
      "/workbench.css": () => new Response(Bun.file("public/workbench.css")),
      "/context-controls.css": () => new Response(Bun.file("public/context-controls.css")),
      "/tool-ledger.css": () => new Response(Bun.file("public/tool-ledger.css")),
      "/dag-graph.css": () => new Response(Bun.file("public/dag-graph.css")),
      "/agent-journal.css": () => new Response(Bun.file("public/agent-journal.css")),
      "/icons.svg": () => new Response(Bun.file("public/icons.svg")),
      "/app.js": () => new Response(script),
      "/api/bootstrap": Response.json({ sessions: [session], workspaces: [session.cwd], engine: { online: true }, token: "fixture", cookieSignIn }),
      "/api/cli-history": Response.json({ available: true, sessions: [] }),
      "/api/events": () => new Response(new ReadableStream<string>({
        start(controller) { controller.enqueue(": fixture\n\n"); },
      }).pipeThrough(new TextEncoderStream()), { headers: { "Content-Type": "text/event-stream" } }),
      [`/api/sessions/${session.id}`]: () => Response.json({
        session, state: { isStreaming: session.running, pendingMessageCount: session.running ? 2 : 0, currentTurnId: "fixture-turn",
          effectivePermissionPreset: running ? "full-access" : "ask",
          model: { provider: "fixture", id: "review", reasoning: true }, thinkingLevel: "high",
          contextUsage: { percent: ledger ? 27.109 : 27.094 },
          ...(!ledger && { usageTotals: { latestCacheHitRate: 64, input: 36, cacheRead: 64, cacheWrite: 0 } }) },
        messages: ledger ? ledgerMessages : [{ role: "user", content: "做一次检查。" }, { role: "assistant", content: "检查完成。" }],
      }),
      [`/api/sessions/${session.id}/options`]: Response.json({ levels: ["off", "low", "high"], commands: [
        { invocation: "/other", description: "Session information", source: "extension" },
        { invocation: "$local-check", description: "Check current workspace", source: "skill" },
      ], models: [
        { provider: "fixture", id: "review", name: "Local review", reasoning: true },
        { provider: "fixture", id: "long", name: "很长的本地工作区模型名称 · Local reasoning and review for the workbench", reasoning: true },
      ] }),
      [`/api/sessions/${session.id}/model-preview`]: Response.json({
        status: "ok", level: "high", source: "session", availableLevels: ["off", "low", "high"],
      }),
      [`/api/sessions/${session.id}/actions`]: async (request: Request) => {
        const action = await request.json();
        actions.push(action);
        if (action.action === "abort") session = { ...session, running: false };
        return Response.json({ session, result: {} });
      },
      [`/api/sessions/${session.id}/workbench-status`]: Response.json({
        status: "ok", currentTodo: ledger ? "回看浏览器输出" : "检查窄屏", pendingTodo: 2,
      }),
      [`/api/sessions/${session.id}/details`]: async () => {
        const read = ++detailsReads;
        await beforeDetails?.(read);
        return Response.json({
          stats: { contextUsage: { tokens: 34700, contextWindow: 128000, percent: 27.109 }, cost: read === 1 ? 0 : 0.01234 },
        });
      },
      [`/api/sessions/${session.id}/branch-runtime`]: (request: Request) => new URL(request.url).search !== "?scope=todo"
        ? Response.json({ status: "unexpected_scope" }, { status: 400 })
        : Response.json({
          status: "ok", leafId: "fixture-leaf", todo: { status: "ok", phases: [{ name: "检查",
            tasks: [{ status: "in_progress", content: "检查窄屏" }, { status: "pending", content: "复查焦点" }] }] },
        }),
      [`/api/sessions/${session.id}/native-runtime`]: Response.json({
        tasks: { status: "empty" }, memory: { status: "ok", totalSteps: 0, reflectedSteps: 0 },
        dag: { status: "ok", coverage: "native_window", limitReached: false, rows: [{
          status: "running", createdAt: 1795636800000, updatedAt: 1795636800000,
          nodeCount: 2, counts: { running: 1, completed: 1 }, key: "b".repeat(64),
        }] },
      }),
      [`/api/sessions/${session.id}/native-runtime/dag/${"b".repeat(64)}`]: (request: Request) => new URL(request.url).search !== "?scope=current"
        ? Response.json({ status: "unexpected_scope" }, { status: 400 })
        : Response.json({
          status: "ok", runStatus: "running", waves: [{ index: 0, nodes: [0] }, { index: 1, nodes: [1] }],
          nodes: [{ id: 0, state: "completed", attempt: 1, upstream: [] },
            { id: 1, state: "running", attempt: 2, upstream: [0] }],
        }),
    },
  });
  await using browser = new Bun.WebView({ backend: { type: "chrome", path: chromium ?? undefined, url: false }, width, height });
  await seedOpenedSessions(browser, server.url, [session.id]);
  await browser.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
    if (location.origin === ${JSON.stringify(server.url.origin)}) localStorage.setItem("omo-web-language", "zh-CN");
  ` });
  await browser.navigate(server.url.href);
  const viewport = await browser.evaluate<[number, number]>("([innerWidth, innerHeight])");
  if (viewport[0] !== width || viewport[1] !== height) await browser.resize(width, height);
  expect(await browser.evaluate("([innerWidth, innerHeight])")).toEqual([width, height]);
  await browser.evaluate(`new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error("Workstation fixture not online")), 4000);
    const watcher = new MutationObserver(check);
    function check() {
      if (document.querySelector("#connection")?.dataset.state !== "online") return;
      watcher.disconnect(); clearTimeout(timer); done(true);
    }
    watcher.observe(document.body, { subtree: true, attributes: true }); check();
  })`);
  if (width <= 760) await browser.click("#open-navigation");
  await browser.click("#session-list .session-link");
  await browser.evaluate(`new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error("Workstation fixture did not render")), 4000);
    const watcher = new MutationObserver(check);
    function check() {
      if (!document.querySelector("#messages article") || document.querySelector("#context-usage")?.hidden) return;
      watcher.disconnect(); clearTimeout(timer); done(true);
    }
    watcher.observe(document.body, { childList: true, subtree: true, attributes: true }); check();
  })`);
  await run(browser, actions);
}

const visible = (browser: Bun.WebView, selector: string) => browser.evaluate(`new Promise((done, fail) => {
  const timer = setTimeout(() => fail(new Error(${JSON.stringify(`Not visible: ${selector}`)})), 3500);
  const watcher = new MutationObserver(check);
  function check() {
    if (!document.querySelector(${JSON.stringify(selector)})?.getClientRects().length) return;
    watcher.disconnect(); clearTimeout(timer); done(true);
  }
  watcher.observe(document.body, { childList: true, subtree: true, attributes: true }); check();
})`);

async function captureAlignment(browser: Bun.WebView, name: string) {
  const directory = process.env.OMO_WORKBENCH_ALIGNMENT_EVIDENCE;
  if (!directory) return;
  for (const theme of ["light", "dark"]) {
    await browser.evaluate(`(async () => {
      const theme = document.querySelector("#theme");
      theme.value = "${theme}"; theme.dispatchEvent(new Event("change"));
      await Promise.allSettled(document.getAnimations()
        .filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime))
        .map(animation => animation.finished));
    })()`);
    await Bun.write(`${directory}/${name}-${theme}.png`, await browser.screenshot());
  }
}

for (const [width, height] of [[1440, 900], [390, 420]] as const) {
  browserTest(`palettes cover workbench surfaces and persist separately from appearance at ${width}px`, async () => {
    await workbench(width, height, async (browser, actions) => {
      await browser.evaluate(`(() => {
        const draft = document.querySelector("#prompt");
        draft.value = "Keep this draft";
        draft.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await browser.click("#preferences-button");
      await visible(browser, "#palette");
      const set = (id: string, value: string) => browser.evaluate(`(() => {
        const select = document.getElementById(${JSON.stringify(id)});
        select.value = ${JSON.stringify(value)};
        select.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      for (const mode of ["light", "dark"]) {
        await set("theme", mode);
        const fingerprints = new Set<string>();
        for (const palette of ["default", "sakura", "teal", "lavender", "glacier"]) {
          await set("palette", palette);
          const result = await browser.evaluate<{ mode: string; page: string; accent: string; failed: string[]; fits: boolean }>(`(() => {
            const root = document.documentElement;
            const css = getComputedStyle(root);
            const rgb = value => {
              const canvas = document.createElement("canvas");
              canvas.width = canvas.height = 1;
              const ctx = canvas.getContext("2d");
              ctx.fillStyle = value;
              ctx.fillRect(0, 0, 1, 1);
              return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
            };
            const value = token => css.getPropertyValue("--" + token).trim();
            const luminance = token => rgb(value(token)).reduce((sum, v, i) => {
              v /= 255;
              return sum + [0.2126, 0.7152, 0.0722][i] * (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
            }, 0);
            const ratio = (ink, surface) => {
              const a = luminance(ink), b = luminance(surface);
              return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
            };
            const checks = [
              ...["page", "surface", "user-surface", "tool-surface", "session-selected-surface"]
                .flatMap(bg => [["ink", bg, 4.5], ["muted", bg, 4.5]]),
              ["accent", "page", 4.5], ["accent-on", "accent-bg", 4.5], ["inspect-selected-ink", "inspect-selected-surface", 4.5],
              ["inspect-selected-surface", "inspect-surface", 3], ["edge", "field-surface", 3],
              ["warning", "warning-tint", 4.5], ["error", "error-tint", 4.5], ["success", "success-tint", 4.5],
            ];
            if (root.dataset.theme === "light") {
              for (const bg of ["console-base", "console-edge", "running-surface", "selection-surface"]) {
                checks.push(["console-ink", bg, 4.5], ["console-signal", bg, 4.5]);
              }
            }
            const box = document.querySelector("#workspace-preferences").getBoundingClientRect();
            return { mode: root.dataset.theme, page: getComputedStyle(document.body).backgroundColor, accent: value("accent"),
              failed: [...checks.filter(([fg, bg, min]) => ratio(fg, bg) < min)
                .map(([fg, bg]) => fg + "/" + bg + " " + ratio(fg, bg).toFixed(2)),
                ...(root.dataset.theme === "light" ? ["console-base", "console-edge"].filter(token => luminance(token) < .58) : [])],
              fits: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight };
          })()`);
          expect(result.mode).toBe(mode);
          expect(result.failed).toEqual([]);
          expect(result.fits).toBe(true);
          fingerprints.add(`${result.page}:${result.accent}`);
          const evidence = process.env.OMO_PALETTE_EVIDENCE;
          if (evidence && (width > 760 || palette === "sakura" || palette === "teal")) {
            await Bun.write(`${evidence}/${width}-${mode}-${palette}.png`, await browser.screenshot());
          }
        }
        expect(fingerprints.size).toBe(5);
      }
      await set("palette", "teal");
      expect(await browser.evaluate('document.querySelector("#prompt").value')).toBe("Keep this draft");
      await browser.press("Escape");
      if (width <= 760) await browser.click("#details-button");
      await browser.click("#runtime-open-dag");
      await visible(browser, "#runtime-dag .dag-run > summary");
      await browser.click("#runtime-dag .dag-run > summary");
      await visible(browser, "#runtime-dag .dag-graph-map");
      expect(await browser.evaluate('document.documentElement.dataset.palette')).toBe("teal");
      const evidence = process.env.OMO_PALETTE_EVIDENCE;
      if (evidence) await Bun.write(`${evidence}/${width}-dark-teal-dag.png`, await browser.screenshot());
      expect(actions).toEqual([]);
      await browser.reload();
      await visible(browser, "#preferences-button");
      expect(await browser.evaluate('["palette", "theme"].map(id => document.getElementById(id).value)')).toEqual(["teal", "dark"]);
      await set("theme", "system");
      await browser.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
      await browser.evaluate(`new Promise(resolve => {
        const watcher = new MutationObserver(check);
        function check() {
          if (document.documentElement.dataset.theme !== "light") return;
          watcher.disconnect(); resolve(true);
        }
        watcher.observe(document.documentElement, { attributes: true }); check();
      })`);
      expect(await browser.evaluate('document.documentElement.dataset.palette')).toBe("teal");
    }, false, undefined, true);
  }, 30000);
}

for (const [width, height] of [[320, 420], [390, 844], [1440, 900]] as const) {
  browserTest(`signed-in sidebar keeps its space and usable controls at ${width}×${height}`, async () => {
    await workbench(width, height, async browser => {
      if (width <= 760) await browser.click("#open-navigation");
      await captureAlignment(browser, `signed-in-rail-${width}`);
      const result = await browser.evaluate<{ signOut: boolean; head: number; buttons: [string, number][]; fields: [string, number][] }>(`({
        signOut: Boolean(document.querySelector("#auth-sign-out")),
        head: document.querySelector(".sidebar-head").getBoundingClientRect().height,
        buttons: [...document.querySelectorAll(".sidebar-head button:not([hidden])")]
          .filter(el => el.getClientRects().length).map(el => [el.id, el.getBoundingClientRect().height]),
        fields: [...document.querySelectorAll("#search, .session-rail .session-link")]
          .filter(el => el.getClientRects().length).map(el => [el.dataset.session ?? el.id, el.getBoundingClientRect().height])
      })`);
      if (width <= 760) {
        expect(result.head).toBeLessThanOrEqual(270);
        expect(result.buttons.length).toBeGreaterThanOrEqual(7);
        expect(result.buttons.filter(([, height]) => height !== 40)).toEqual([]);
        expect(result.fields.map(([id]) => id)).toEqual(["search", initialSession.id]);
        expect(result.fields.every(([, height]) => height >= 44)).toBe(true);
      }
      expect(result.signOut).toBe(false);
    }, false, undefined, false, undefined, true);
  });
}

for (const [width, height] of [[320, 420], [390, 420], [390, 844]] as const) {
  browserTest(`phone inspector tabs fit one reachable row at ${width}×${height}`, async () => {
    await workbench(width, height, async browser => {
      await browser.cdp("Emulation.setTouchEmulationEnabled", { enabled: true });
      const tap = async (selector: string) => {
        const { x, y, hit } = await browser.evaluate<{ x: number; y: number; hit: boolean }>(`(() => {
          const target = document.querySelector(${JSON.stringify(selector)});
          const { x, y, width, height } = target.getBoundingClientRect();
          const cx = x + width / 2, cy = y + height / 2;
          return { x: cx, y: cy, hit: !!target.contains(document.elementFromPoint(cx, cy)) };
        })()`);
        expect(hit).toBe(true);
        await browser.cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        await browser.cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      };
      await browser.click("#prompt");
      await browser.type("保留未发草稿");
      await captureAlignment(browser, `conversation-${width}x${height}`);
      await tap("#details-button");
      await visible(browser, "#runtime-metrics .metric-highlights");
      await visible(browser, "#runtime-context-controls:not([hidden]) .context-gauge rect[width]");
      await browser.evaluate(`Promise.allSettled(document.querySelector('#runtime-shortcuts').getAnimations().map(animation => animation.finished))`);
      await captureAlignment(browser, `inspector-${width}x${height}`);
      expect(await browser.evaluate(`(() => {
        const context = document.querySelector("#runtime-context-controls");
        const meter = context.querySelector("meter");
        const gauge = context.querySelector(".context-gauge");
        const fill = gauge.querySelector("rect");
        const cache = document.querySelector('[data-tone="cache"] meter');
        return {
          context: [meter.value, meter.min, meter.max, meter.tabIndex, meter.getAttribute("aria-label")],
          artwork: [fill.width.baseVal.value, gauge.viewBox.baseVal.width, gauge.getAttribute("aria-hidden")],
          cache: [cache.value, cache.max, cache.inert],
          fits: context.scrollWidth <= context.clientWidth,
        };
      })()`)).toEqual({
        context: [27.109, 0, 100, -1, "原生上下文使用率"],
        artwork: [Math.fround(27.109), 100, "true"],
        cache: [0.64, 1, true],
        fits: true,
      });
      const measure = () => browser.evaluate<{ header: number; rows: number; touch: boolean; fits: boolean }>(`(() => {
        const pane = document.querySelector("#details-dialog").getBoundingClientRect();
        const scroller = document.querySelector("#details-scroll").getBoundingClientRect();
        const tabs = [...document.querySelectorAll("#runtime-shortcuts [role=tab]")];
        const boxes = tabs.map(tab => tab.getBoundingClientRect());
        return { header: scroller.top - pane.top, rows: new Set(boxes.map(box => box.top)).size,
          touch: boxes.every(box => box.width >= 44 && box.height >= 44),
          fits: document.documentElement.scrollWidth === innerWidth &&
            boxes.every(box => box.left >= pane.left && box.right <= pane.right) };
      })()`);
      const geometry = await measure();
      expect(geometry).toMatchObject({ rows: 1, touch: true, fits: true });
      expect(geometry.header).toBeLessThanOrEqual(104);
      const { nodes } = await browser.cdp<{ nodes: { role?: { value: string }; name?: { value: string } }[] }>("Accessibility.getFullAXTree");
      expect(nodes.filter(node => node.role?.value === "tab").map(node => node.name?.value))
        .toEqual(["概览", "后台", "子代理", "DAG", "待办", "能力"]);
      for (const tab of ["background", "subagents", "todo", "capabilities", "dag", "overview"]) {
        const selector = `#runtime-open-${tab}`;
        await tap(selector);
        expect(await browser.evaluate(`document.querySelector("${selector}").getAttribute("aria-selected")`)).toBe("true");
      }
      if (width === 390 && height === 420) {
        await tap("#runtime-open-dag");
        await visible(browser, "#runtime-dag .dag-run > summary");
        await tap("#runtime-dag .dag-run > summary");
        await visible(browser, "#runtime-dag .dag-canvas-open");
        await tap("#runtime-dag .dag-canvas-open");
        await visible(browser, "#details-dialog[data-dag-wide] #dag-canvas-back");
        expect(await measure()).toEqual(geometry);
        await captureAlignment(browser, "inspector-canvas-390x420");
        await tap("#dag-canvas-back");
        await tap("#runtime-open-overview");
      }
      await browser.press("ArrowLeft");
      expect(await browser.evaluate(`[
        document.activeElement.id, document.activeElement.matches(":focus-visible"),
        getComputedStyle(document.activeElement).outlineStyle
      ]`)).toEqual(["runtime-open-capabilities", true, "solid"]);
      await browser.press("Escape");
      expect(await browser.evaluate(`[
        document.activeElement.id, document.querySelector("#prompt").value,
        document.querySelector("#messages").textContent.includes("检查完成。")
      ]`)).toEqual(["details-button", "保留未发草稿", true]);
      const evidence = process.env.OMO_WORKBENCH_ALIGNMENT_EVIDENCE;
      if (evidence) await Bun.write(`${evidence}/inspector-${width}x${height}.json`, JSON.stringify(geometry, null, 2));
    });
  });
}

// Reproduce the supplied before capture's conversation, including the original call order.
const timestamp = Date.UTC(2026, 10, 26, 16);
const say = (role: "user" | "assistant", id: string, content: string) => ({ role, id, content, timestamp });
function calls(records: readonly (readonly [name: string, args: object, failed?: boolean])[], text?: string) {
  const ids = records.map(([name]) => `fixture-${name}`);
  return [{
    role: "assistant", id: ids.join("+"), stopReason: "toolUse", timestamp,
    content: [...(text ? [{ type: "text", text }] : []),
      ...records.map(([name, args], index) => ({ type: "toolCall", id: ids[index], name, arguments: args }))],
  }, ...records.map(([toolName, , failed], index) => ({
    role: "toolResult", toolCallId: ids[index], toolName, isError: failed ?? false, content: failed ? "同步插件未配置" : "检查记录",
  }))];
}
const ledgerMessages = [
  say("user", "input", "把上线前的检查跑一遍。先读项目说明，再核对待办和工具输出。"),
  say("assistant", "first", "我先查清工作区里的说明和当前待办。原有文件只读，不改动。"),
  ...calls([["read", { path: "README.md" }], ["grep", { path: "src" }]]),
  ...calls([["ctx_execute", { language: "shell", code: "pwd" }]]),
  ...calls([["eval", { action: "run", code: "print('fixture')" }]]),
  say("assistant", "second", "接下来单独确认终端、待办和记忆的展示，不把这些结果混成一条回复。"),
  ...calls([["bash", { command: "pwd" }]]),
  say("assistant", "third", "终端已返回。开始整理检查项。"),
  ...calls([["todo", { op: "view" }]]),
  ...calls([["memory", { command: "view" }]], "记忆与命令输出是两个独立来源。"),
  ...calls([["workspace_sync_extra", {}, true]]),
  say("assistant", "last", "## 检查小结\n工作区和待办已核对。**同步插件未配置**，这项单独留在执行记录里。"),
];

for (const [width, height, baselineTranscript, baselineComposer, baselineComplete] of [
  [320, 640, 391, 151, 4], [390, 844, 595, 151, 7], [1100, 540, 342.109375, 115, 6], [1440, 900, 702.109375, 115, 11],
] as const) {
  browserTest(`center column at ${width}×${height} separates roles and editor controls without losing reading room`, async () => {
    await workbench(width, height, async (browser, actions) => {
      await browser.click("#prompt");
      await browser.type("只保留这条未发草稿。");
      await browser.evaluate(`document.querySelector("#transcript").scrollTop = 0`);
      await captureAlignment(browser, `ledger-${width}-top`);
      const layout = await browser.evaluate<{
        roleGlyphs: boolean; boundedInput: boolean; quietReply: boolean; sharedAxis: boolean;
        divider: number; transcript: number; composer: number; bodyFont: string[];
        complete: number; noOverflow: boolean; onePrimary: boolean;
      }>(`(() => {
        const find = selector => document.querySelector(selector);
        const rect = selector => find(selector).getBoundingClientRect();
        const user = find("#messages .message--user");
        const reply = find("#messages article:has(.prose)");
        const userBody = user.querySelector(".message-body");
        const userText = user.querySelector(".plain");
        const replyText = reply.querySelector(".prose");
        const edge = rect("#transcript");
        const icons = [user, reply].map(row => row.querySelector("header svg"));
        return {
          roleGlyphs: icons.every(icon => icon?.getBoundingClientRect().width > 0 && icon.getAttribute("aria-hidden") === "true") &&
            icons[0].querySelector("path").getAttribute("d") !== icons[1].querySelector("path").getAttribute("d"),
          boundedInput: getComputedStyle(userBody).borderTopStyle === "solid" &&
            getComputedStyle(userBody).backgroundColor !== getComputedStyle(reply).backgroundColor,
          quietReply: getComputedStyle(reply).backgroundColor === "rgba(0, 0, 0, 0)",
          sharedAxis: userText.getBoundingClientRect().left === replyText.firstElementChild.getBoundingClientRect().left &&
            rect("#messages .message--user").left === rect(".compose-box").left,
          divider: parseFloat(getComputedStyle(find(".compose-toolbar")).borderTopWidth),
          transcript: edge.height, composer: rect("#composer-shell").height,
          bodyFont: [userText, replyText, find("#prompt")].map(node => getComputedStyle(node).fontSize),
          complete: [...document.querySelector("#messages").children].filter(element => {
            const box = element.getBoundingClientRect();
            return box.height > 0 && box.top >= edge.top && box.bottom <= edge.bottom;
          }).length,
          noOverflow: [document.documentElement, find("#transcript")].every(node => node.scrollWidth === node.clientWidth),
          onePrimary: [...document.querySelectorAll(".compose-submit .button--primary:not([hidden])")].length === 1,
        };
      })()`);
      const directory = process.env.OMO_WORKBENCH_ALIGNMENT_EVIDENCE;
      if (directory) await Bun.write(`${directory}/ledger-${width}.json`, JSON.stringify(layout, null, 2));
      await browser.evaluate(`document.querySelector("#transcript").scrollTop = document.querySelector("#transcript").scrollHeight`);
      await captureAlignment(browser, `ledger-${width}-tail`);
      expect(await browser.evaluate(`document.querySelector("#prompt").value`)).toBe("只保留这条未发草稿。");
      expect(actions).toEqual([]);
      expect(layout).toMatchObject({
        roleGlyphs: true, boundedInput: true, quietReply: true, sharedAxis: true, divider: 1,
        bodyFont: ["16px", "16px", "16px"], noOverflow: true, onePrimary: true,
      });
      expect(layout.transcript).toBeGreaterThanOrEqual(baselineTranscript);
      expect(layout.composer).toBeLessThanOrEqual(baselineComposer);
      expect(layout.complete).toBeGreaterThanOrEqual(baselineComplete);
    }, false, undefined, true);
  });
}

browserTest("at 320×420 a multiline draft scrolls in the field without covering the keyboard controls", async () => {
  await workbench(320, 640, async (browser, actions) => {
    // Enter via the ordinary phone layout, then exercise the editor after the viewport shrinks.
    await browser.resize(320, 420);
    expect(await browser.evaluate("([innerWidth, innerHeight])")).toEqual([320, 420]);
    const lines = ["第一行草稿", "第二行仍可编辑", "第三行滚动保留", "第四行不盖住工具栏"];
    await browser.click("#prompt");
    for (const [index, line] of lines.entries()) {
      if (index) await browser.press("Enter");
      await browser.type(line);
    }
    await browser.press("Tab");
    expect(await browser.evaluate("document.activeElement.id")).toBe("compose-options-button");
    await browser.press("Enter");
    await visible(browser, "#model:enabled");
    await browser.press("Tab");
    expect(await browser.evaluate("document.activeElement.id")).toBe("model");
    await browser.press("Escape");
    expect(await browser.evaluate("document.activeElement.id")).toBe("compose-options-button");
    await captureAlignment(browser, "ledger-320x420-long-draft");
    expect(await browser.evaluate(`(() => {
      const prompt = document.querySelector("#prompt");
      const send = document.querySelector("#send");
      const { x, y, width, height, bottom } = send.getBoundingClientRect();
      return {
        draft: prompt.value,
        fieldScroll: prompt.scrollHeight > prompt.clientHeight,
        sendHit: document.elementFromPoint(x + width / 2, y + height / 2)?.closest("button") === send,
        inside: bottom <= innerHeight && height >= 44,
        pageOverflow: document.documentElement.scrollHeight - innerHeight,
      };
    })()`)).toEqual({ draft: lines.join("\n"), fieldScroll: true, sendHit: true, inside: true, pageOverflow: 0 });
    expect(actions).toEqual([]);
  }, false, undefined, true);
});

for (const [width, height, docked, compact] of [
  [320, 640, false, true], [390, 844, false, true], [740, 720, false, false], [761, 720, false, true],
  [1001, 720, true, true],
  [1100, 540, true, true], [1440, 720, true, false], [1920, 900, true, false],
] as const) {
  browserTest(`panel-driven alignment at ${width}×${height}${docked ? " with inspector" : ""}`, async () => {
    await workbench(width, height, async browser => {
      if (docked) {
        await visible(browser, "#runtime-metrics .metric-highlights");
      }
      await captureAlignment(browser, `alignment-${width}x${height}`);
      const layout = await browser.evaluate<{
        approvalAbsent: boolean; titleFits: boolean; toolbarRows: number; metaRows: number; options: boolean; model: boolean;
        titleX: number; ledgerX: number; editorX: number; hasTrace: boolean; transcript: number;
        accessibleActions: boolean; touch: boolean; pageOverflow: [number, number]; overflowingShells: string[];
      }>(`(() => {
        const find = selector => document.querySelector(selector);
        const rect = selector => find(selector).getBoundingClientRect();
        const shown = selector => Boolean(find(selector).getClientRects().length);
        const title = find("#session-title");
        const controls = ["#compose-options-button", "#model", "#thinking", "#prompt-mode", "#attach", "#send"];
        const header = ["#open-navigation", "#rail-toggle", "#details-button", "#web-branch-button", "#manage-button"];
        const rows = selectors => new Set(selectors.filter(shown).map(selector => Math.round(rect(selector).top + rect(selector).height / 2))).size;
        return {
          approvalAbsent: !find("#approval"),
          titleFits: title.clientHeight <= parseFloat(getComputedStyle(title).lineHeight) + 1 && title.scrollWidth <= title.clientWidth,
          toolbarRows: rows(controls),
          metaRows: rows(["#context-usage", "#cache-usage"]),
          options: shown("#compose-options-button"), model: shown("#model"),
          titleX: rect(".session-heading").left, hasTrace: !!find("#session-trace"),
          ledgerX: rect("#messages .message header").left, editorX: rect(".compose-box").left,
          transcript: rect("#transcript").height,
          pageOverflow: [document.documentElement.scrollWidth - document.documentElement.clientWidth, document.documentElement.scrollHeight - innerHeight],
          overflowingShells: [".workspace", ".sidebar", ".main", "#details-dialog", "#details-scroll", "body"].map(selector =>
            [selector, rect(selector).bottom, find(selector).scrollHeight, find(selector).clientHeight, getComputedStyle(find(selector)).overflowY].join(":")),
          accessibleActions: header.filter(shown).every(selector => {
            const button = find(selector);
            return Boolean(button.getAttribute("aria-label") || button.textContent.trim());
          }),
          touch: [...header, ...controls].filter(shown).every(selector => rect(selector).width >= 44 && rect(selector).height >= 44)
        };
      })()`);
      const directory = process.env.OMO_WORKBENCH_ALIGNMENT_EVIDENCE;
      if (directory) await Bun.write(`${directory}/alignment-${width}x${height}.json`, JSON.stringify(layout, null, 2));
      expect(layout.approvalAbsent).toBe(true);
      expect(layout.titleFits).toBe(true);
      expect(layout.toolbarRows).toBe(1);
      expect(layout.metaRows).toBe(1);
      expect(layout.options).toBe(compact);
      expect(layout.model).toBe(!compact);
      expect(layout.accessibleActions).toBe(true);
      if (layout.pageOverflow.some(Boolean)) throw new Error(`Page overflow ${layout.pageOverflow}: ${layout.overflowingShells.join(", ")}`);
      expect(layout.hasTrace).toBe(false);
      expect(layout.ledgerX).toBe(layout.editorX);
      if (width > 760) expect(layout.titleX).toBe(layout.ledgerX);
      else expect(layout.touch).toBe(true);
      if (width === 320) expect(layout.transcript).toBeGreaterThan(360);
      if (width === 1100) expect(layout.transcript).toBeGreaterThan(330);
    });
  });
}

browserTest("compact options keep the draft and keyboard focus through a panel width change", async () => {
  await workbench(1440, 720, async (browser, actions) => {
    const options = "#compose-options-button";
    const focus = () => browser.evaluate<string>("document.activeElement.id");
    const waitForFocus = (id: string) => browser.evaluate(`new Promise((done, fail) => {
      const events = new AbortController();
      const timer = setTimeout(() => { events.abort(); fail(new Error("Focus did not move to ${id}")); }, 3000);
      function check() {
        if (document.activeElement.id !== "${id}") return;
        events.abort(); clearTimeout(timer); done(true);
      }
      document.addEventListener("focusin", check, { signal: events.signal }); check();
    })`);
    await visible(browser, "#model:enabled");
    await browser.click("#prompt");
    await browser.type("keep this draft");
    await browser.evaluate(`document.querySelector("#model").focus()`);
    await browser.resize(761, 720);
    await visible(browser, options);
    await waitForFocus("compose-options-button");
    expect(await browser.evaluate(`document.querySelector("${options}").getAttribute("aria-expanded")`)).toBe("false");
    await browser.press("Enter");
    expect(await browser.evaluate(`document.querySelector("#model").getClientRects().length`)).toBe(1);
    await browser.press("Tab");
    await waitForFocus("model");
    await browser.evaluate(`(() => {
      const select = document.querySelector("#model");
      select.value = JSON.stringify(["fixture", "long"]); select.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await visible(browser, "#apply-model");
    await captureAlignment(browser, "options-761x720");
    await browser.press("Escape");
    expect(await focus()).toBe("compose-options-button");
    await browser.resize(1440, 720);
    await visible(browser, "#apply-model");
    await waitForFocus("model");
    expect(await browser.evaluate(`document.querySelector("#prompt").value`)).toBe("keep this draft");
    await browser.resize(761, 720);
    await browser.click("#prompt");
    await browser.evaluate(`(() => {
      document.querySelector("#prompt").select();
      // The platform picker is outside the headless viewport. Verify focus and disclosure without it.
      document.querySelector("#model").showPicker = undefined;
    })()`);
    await browser.type("/model");
    await browser.click("#send-command");
    expect(await focus()).toBe("model");
    expect(await browser.evaluate(`document.querySelector("${options}").getAttribute("aria-expanded")`)).toBe("true");
    expect(actions).toEqual([]);
  });
});

browserTest("overview distinguishes measured zero from missing data and discloses exact telemetry by keyboard", async () => {
  await workbench(390, 844, async browser => {
    await browser.click("#details-button");
    await visible(browser, "#runtime-metrics .metric-tile");
    await visible(browser, "#runtime-context-controls:not([hidden]) .context-gauge rect[width]");
    const read = () => browser.evaluate(`(() => {
      const panel = document.querySelector("#runtime-metrics");
      const tiles = Object.fromEntries([...panel.querySelectorAll(".metric-tile")].map(tile =>
        [tile.dataset.tone, tile.querySelector("dd [aria-hidden=true]")?.textContent ?? tile.querySelector("dd").innerText.trim()]));
      const context = panel.querySelector(".context-usage");
      const disclosure = panel.querySelector(".metric-breakdown");
      return {
        tiles,
        context: [context.querySelector(".context-percent").innerText, ...Array.from(context.querySelectorAll("dd"), value => value.innerText)],
        contextCopies: panel.innerText.split("34,700").length - 1,
        missing: panel.querySelector('[data-tone="tools"] dd').textContent,
        telemetry: disclosure.innerText.includes("缓存累计命中率") ?
          disclosure.querySelector('[data-metric="cache:缓存累计命中率"]').innerText : null,
      };
    })()`);
    const overview = {
      tiles: { cache: "64%", tools: "—", cost: "US$0.00" },
      context: ["27.11%", "34,700", "128,000"], contextCopies: 1, missing: expect.stringContaining("尚无数据"),
    };
    expect(await read()).toEqual({ ...overview, telemetry: null });
    await browser.evaluate(`document.querySelector(".metric-breakdown summary").focus()`);
    await browser.press("Enter");
    expect(await read()).toEqual({ ...overview, telemetry: "64%" });
    expect(await browser.evaluate(`document.activeElement.matches(".metric-breakdown[open] summary:focus-visible")`)).toBe(true);
    await browser.press("Enter");
    expect(await read()).toEqual({ ...overview, telemetry: null });
  });
});

browserTest("overview refresh preserves focus on the metrics disclosure while native details are loading", async () => {
  const requested = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<void>();
  const summary = '#runtime-metrics [data-overview-disclosure="metrics"] summary';
  await workbench(1440, 900, async browser => {
    await visible(browser, "#runtime-metrics .metric-highlights");
    await browser.click("#details-refresh");
    try {
      await requested.promise;
      await browser.evaluate(`(() => {
        document.querySelector(${JSON.stringify(summary)}).focus();
      })()`);
      await browser.press("Enter");
      expect(await browser.evaluate(`document.activeElement.matches(${JSON.stringify(summary)})`)).toBe(true);
    } finally {
      reply.resolve();
    }
    const focused = await browser.evaluate(`new Promise((resolve, reject) => {
      const panel = document.querySelector("#runtime-metrics");
      const watchdog = setTimeout(() => { changes.disconnect(); reject(Error("Refreshed native details did not render")); }, 3500);
      const changes = new MutationObserver(check);
      function check() {
        if (!panel.querySelector('[data-tone="cost"]').innerText.includes("0.01234")) return;
        changes.disconnect(); clearTimeout(watchdog);
        resolve(document.activeElement.matches(${JSON.stringify(summary)}) && document.activeElement.parentElement.open);
      }
      changes.observe(panel, { subtree:true, childList:true }); check();
    })`);
    expect(focused).toBe(true);
  }, false, read => {
    if (read === 1) return Promise.resolve();
    requested.resolve();
    return reply.promise;
  });
});

browserTest("Audit: a narrow header retains the long directory tail, separate chevron and full copyable path", async () => {
  const tail = "release-review-long-common-prefix-staging";
  const cwd = `/preview/releases/2026-11-30/${tail}`;
  const name = "发布验收 · 界面预览";
  const evidence = process.env.OMO_SHELL_AUDIT_EVIDENCE;
  await workbench(320, 640, async (browser, actions) => {
    const identity = await browser.evaluate(`(async () => {
      await document.fonts.ready;
      const compact = document.querySelector("#session-path-short");
      const display = compact.closest(".session-path-label") ?? compact;
      const arrow = document.querySelector(".session-path-chevron");
      const button = document.querySelector("#session-path-trigger");
      const range = new Range();
      range.setStart(compact.firstChild, compact.textContent.length - 7);
      range.setEnd(compact.firstChild, compact.textContent.length);
      const labelBox = display.getBoundingClientRect(), tailBox = range.getBoundingClientRect(), arrowBox = arrow?.getBoundingClientRect();
      const { x, y, width, height } = button?.getBoundingClientRect() ?? new DOMRect();
      return { compact: compact?.innerText, hit: document.elementFromPoint(x + width / 2, y + height / 2) === button,
        touch: width >= 44 && height >= 44, overflow: display.scrollWidth > display.clientWidth,
        suffixVisible: tailBox.left >= labelBox.left && tailBox.right <= labelBox.right + 1,
        chevronVisible: !!arrowBox?.width && arrowBox.left >= labelBox.right && arrowBox.right <= x + width + 1 &&
          arrowBox.top >= y && arrowBox.bottom <= y + height };
    })()`);
    expect(identity).toEqual({ compact: tail, hit: true, touch: true, overflow: true, suffixVisible: true, chevronVisible: true });
    if (evidence) await Bun.write(`${evidence}/320-long-path-shell.png`, await browser.screenshot());
    await browser.click("#prompt");
    await browser.type("保留这条草稿");
    await browser.click("#session-path-trigger");
    if (evidence) {
      await browser.evaluate(`Promise.allSettled(document.querySelector("#session-path-dialog").getAnimations().map(a => a.finished))`);
      await Bun.write(`${evidence}/320-long-path-dialog.png`, await browser.screenshot());
    }
    const disclosed = await browser.evaluate(`({
      modal: document.querySelector("#session-path-dialog").matches(":modal"),
      path: document.querySelector("#session-path-full").textContent,
      name: document.querySelector("#session-path-session:not([hidden])")?.innerText
    })`);
    expect(disclosed).toEqual({ modal: true, path: cwd, name });
    await browser.press("Escape");
    const after = await browser.evaluate(`({
      focus: document.activeElement.id, draft: document.querySelector("#prompt").value
    })`);
    expect(after).toEqual({ focus: "session-path-trigger", draft: "保留这条草稿" });
    if (evidence) await Bun.write(`${evidence}/path-geometry.json`, JSON.stringify({ identity, disclosed, after }, null, 2));
    expect(actions).toEqual([]);
  }, false, undefined, false, { cwd, name });
});

browserTest("Audit: localized desktop actions show distinct complete Chinese labels with the dock open", async () => {
  await workbench(1440, 900, async browser => {
    await visible(browser, "#details-dialog[open]");
    const actions = await browser.evaluate(`(async () => {
      await document.fonts.ready;
      return ["details-button", "web-branch-button", "manage-button"].map(id => {
        const button = document.getElementById(id), label = button.querySelector(".action-label");
        const range = new Range(); range.selectNodeContents(label);
        return [label.innerText, label.scrollWidth <= label.clientWidth,
          range.getBoundingClientRect().right <= button.getBoundingClientRect().right];
      });
    })()`);
    expect(actions).toEqual([["详情", true, true], ["分支 / 复制", true, true], ["管理", true, true]]);
    const evidence = process.env.OMO_SHELL_AUDIT_EVIDENCE;
    if (evidence) {
      await Bun.write(`${evidence}/1440-chinese-actions.png`, await browser.screenshot());
      await Bun.write(`${evidence}/chinese-actions.json`, JSON.stringify(actions, null, 2));
    }
  });
});

browserTest("320px keeps stop, steer, attachment and options reachable on one row", async () => {
  await workbench(320, 640, async (browser, actions) => {
    await browser.click("#prompt");
    await browser.type("先保留草稿");
    await browser.click("#compose-options-button");
    await browser.evaluate(`(() => {
      const mode = document.querySelector("#prompt-mode");
      mode.value = "steer"; mode.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await browser.press("Escape");
    expect(await browser.evaluate(`document.activeElement.id`)).toBe("compose-options-button");
    await captureAlignment(browser, "busy-steer-320x640");
    const toolbar = await browser.evaluate<{ sameRow: boolean; reachable: boolean; labels: string[] }>(`(() => {
      const controls = ["#compose-options-button", "#attach", "#stop", "#send"]
        .map(id => document.querySelector(id));
      const boxes = controls.map(control => control.getBoundingClientRect());
      return {
        sameRow: new Set(boxes.map(box => box.top)).size === 1,
        reachable: boxes.every(({ x, y, width, height }, i) =>
          width >= 44 && height >= 44 && controls[i].contains(document.elementFromPoint(x + width / 2, y + height / 2))),
        labels: controls.slice(-2).map(control => control.textContent.trim())
      };
    })()`);
    expect(toolbar).toEqual({ sameRow: true, reachable: true, labels: ["停止", "发送引导"] });
    expect(actions).toEqual([]);
  }, true);
});

browserTest("long localized desktop actions cannot displace the one-line session title", async () => {
  await workbench(900, 720, async browser => {
    const geometry = await browser.evaluate<{ lineHeight: number; titleHeight: number; allActionsFit: boolean }>(`(() => {
      const title = document.querySelector("#session-title");
      title.textContent = "Very long session name with enough words to wrap if the heading gives up its line";
      const actions = [...document.querySelectorAll(".workspace-actions .action-label")];
      actions.forEach(label => { label.textContent = "Öffnen und Einstellungen für diese Sitzung verwalten"; });
      const header = document.querySelector(".workspace-head-inner").getBoundingClientRect();
      return {
        lineHeight: parseFloat(getComputedStyle(title).lineHeight), titleHeight: title.clientHeight,
        allActionsFit: actions.every(label => {
          const box = label.parentElement.getBoundingClientRect();
          return box.right <= header.right && box.width >= 24;
        })
      };
    })()`);
    expect(geometry.titleHeight).toBeLessThanOrEqual(geometry.lineHeight);
    expect(geometry.allActionsFit).toBe(true);
  });
});

for (const [width, height, minimum] of [[320, 640, 360], [1100, 540, 330]] as const) {
  browserTest(`the settled ${width}×${height} workbench gives the conversation enough vertical room`, async () => {
    await workbench(width, height, async browser => {
      const layout = await browser.evaluate<{ transcript: number; send: number; overflow: number; pageHeight: number; viewport: number; footerBottom: number }>(`({
        transcript: document.querySelector("#transcript").getBoundingClientRect().height,
        send: document.querySelector("#send").getBoundingClientRect().height,
        overflow: document.documentElement.scrollWidth - innerWidth,
        pageHeight: document.documentElement.scrollHeight,
        viewport: innerHeight,
        footerBottom: Math.max(...Array.from(document.querySelectorAll(".sidebar-footer > :not([hidden])"), el => el.getBoundingClientRect().bottom))
      })`);
      expect(layout.transcript).toBeGreaterThanOrEqual(minimum);
      expect(layout.send).toBeGreaterThanOrEqual(width <= 760 ? 44 : 24);
      expect(layout.overflow, JSON.stringify(layout)).toBe(0);
      if (width > 760) {
        const opening = await browser.evaluate<{ page: number; footer: number; viewport: number }>(`(() => {
          const footer = document.querySelector(".sidebar-footer");
          const effects = footer.getAnimations({subtree:true});
          for (const effect of effects) {
            effect.pause();
            effect.currentTime = effect.effect.getTiming().delay;
          }
          return { page: document.documentElement.scrollHeight, viewport: innerHeight,
            footer: Math.max(...Array.from(footer.querySelectorAll(":scope > :not([hidden])"), el => el.getBoundingClientRect().bottom)) };
        })()`);
        expect(opening.page, JSON.stringify(opening)).toBe(opening.viewport);
        expect(opening.footer).toBeLessThanOrEqual(opening.viewport);
      }
    });
  });
}

browserTest("inline slash and skill discovery fills the active draft without submitting", async () => {
  await workbench(1100, 600, async (browser, actions) => {
    const fill = (value: string) => browser.evaluate(`(() => {
      const prompt = document.querySelector("#prompt");
      prompt.focus(); prompt.value = ${JSON.stringify(value)}; prompt.setSelectionRange(prompt.value.length, prompt.value.length);
      prompt.dispatchEvent(new InputEvent("input", { bubbles:true }));
    })()`);
    const shown = () => browser.evaluate<string[]>(`[...document.querySelectorAll("#inline-commands:not([hidden]) [role=option]")]
      .map(row => row.querySelector("code").textContent)`);
    await fill("/ses");
    expect((await shown()).slice(0, 2)).toEqual(["/session", "/sessions"]);
    await browser.press("ArrowDown");
    await browser.press("Enter");
    expect(await browser.evaluate(`document.querySelector("#prompt").value`)).toBe("/session ");
    expect(await shown()).toEqual([]);
    await fill("$local");
    expect(await shown()).toEqual(["$local-check"]);
    await browser.press("Escape");
    expect(await shown()).toEqual([]);
    await fill("/tmp/");
    expect(await shown()).toEqual([]);
    await browser.evaluate(`(() => {
      const prompt = document.querySelector("#prompt");
      prompt.dispatchEvent(new CompositionEvent("compositionstart", { bubbles:true }));
    })()`);
    await fill("/ses");
    expect(await shown()).toEqual([]);
    await browser.evaluate(`document.querySelector("#prompt").dispatchEvent(new KeyboardEvent("keydown",
      { key: "Enter", ctrlKey: true, bubbles: true }))`);
    expect(await browser.evaluate(`document.querySelector("#prompt").value`)).toBe("/ses");
    expect(actions).toEqual([]);
  });
});

browserTest("Shift+Enter sends once while Enter, composition, and existing shortcuts keep their behavior", async () => {
  await workbench(1100, 640, async (browser, actions) => {
    const value = () => browser.evaluate<string>('document.querySelector("#prompt").value');
    const chord = async (modifiers: number) => {
      for (const type of ["keyDown", "keyUp"]) {
        await browser.cdp("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers });
      }
    };
    const acknowledged = () => browser.evaluate(`new Promise((resolve, reject) => {
      const deadline = performance.now() + 3500;
      function check() {
        if (document.querySelector("#prompt").value === "") return resolve(true);
        if (performance.now() > deadline) return reject(Error("Sent draft was not acknowledged"));
        requestAnimationFrame(check);
      }
      check();
    })`);
    await browser.click("#prompt");
    await browser.type("First line");
    await browser.press("Enter");
    expect(await value()).toBe("First line\n");
    await browser.type("Second line");
    for (const synthetic of [
      "{ shiftKey: true, isComposing: true }", "{ shiftKey: true, keyCode: 229 }",
      "{ shiftKey: true, repeat: true }", "{ shiftKey: true, altKey: true }",
    ]) {
      await browser.evaluate(`document.querySelector("#prompt").dispatchEvent(new KeyboardEvent("keydown",
        { key: "Enter", bubbles: true, cancelable: true, ...${synthetic} }))`);
    }
    expect(actions).toEqual([]);
    await chord(8); // Shift
    await acknowledged();
    expect(actions).toEqual([expect.objectContaining({ action: "prompt", message: "First line\nSecond line" })]);
    expect(await value()).toBe("");
    await browser.type("Existing shortcut");
    await chord(2); // Control
    await acknowledged();
    expect(actions).toEqual([
      expect.objectContaining({ action: "prompt", message: "First line\nSecond line" }),
      expect.objectContaining({ action: "prompt", message: "Existing shortcut" }),
    ]);
  });
});

browserTest("command picker browses real results by keyboard and inserts without sending", async () => {
  await workbench(320, 480, async (browser, actions) => {
    expect(await browser.evaluate(`document.querySelectorAll('#composer :is(#command-mode, #command-picker)').length`)).toBe(0);
    const clickInManager = async (selector: string) => {
      await visible(browser, selector);
      await browser.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:"center"})`);
      await browser.click(selector);
    };
    await browser.click("#manage-button");
    await clickInManager("#command-compatibility summary");
    await clickInManager("#command-mode");
    expect(await browser.evaluate(`document.querySelector('#manage-dialog').open`)).toBe(false);
    await browser.click("#manage-button");
    await clickInManager("#command-picker");
    await visible(browser, "#command-list button[data-invocation]");
    const row = () => browser.evaluate<string>("document.activeElement.dataset.invocation");
    const invocations = await browser.evaluate<string[]>(`Array.from(
      document.querySelectorAll("#command-list button"), button => button.dataset.invocation)`);
    await browser.press("PageDown");
    expect(await row()).toBe(invocations[0]);
    await browser.press("ArrowDown");
    expect(await row()).toBe(invocations[1]);
    await browser.press("Enter");
    expect(await browser.evaluate(`[
      document.querySelector("#command-dialog").open, document.querySelector("#manage-dialog").open,
      document.activeElement.id, document.querySelector("#prompt").value
    ]`)).toEqual([false, false, "prompt", `${invocations[1]} `]);
    expect(actions).toEqual([]);
  });
});

for (const selection of ["steer", "follow_up"] as const) {
  browserTest(`${selection} sends to a live turn but starts normally after Stop`, async () => {
    await workbench(390, 640, async (browser, actions) => {
      await browser.click("#compose-options-button");
      await browser.evaluate(`(() => { const select = document.querySelector('#prompt-mode');
        select.value = '${selection}'; select.dispatchEvent(new Event('change'));
      })()`);
      await browser.click("#prompt");
      await browser.type("For the running turn");
      await browser.click("#send");
      await browser.evaluate(`new Promise(resolve => { const node = document.querySelector('#prompt');
        const check = () => !node.value ? resolve(true) : requestAnimationFrame(check); check();
      })`);
      await browser.click("#stop");
      await browser.click("#prompt");
      await browser.type("Start the next turn now");
      await visible(browser, '#send:not([hidden]):not(:disabled)');
      expect(await browser.evaluate(`document.querySelector('#prompt-mode').value`)).toBe(selection);
      await browser.click("#send");
      expect(actions).toEqual([
        expect.objectContaining({ action: "prompt", mode: selection, expectedTurnId: "fixture-turn", message: "For the running turn" }),
        { action: "abort" },
        expect.objectContaining({ action: "prompt", mode: "prompt", message: "Start the next turn now" }),
      ]);
      expect(actions.at(-1)).not.toHaveProperty("expectedTurnId");
    }, true);
  });
}

browserTest("Todo lives in run details rather than the composer footer and keeps the draft", async () => {
  await workbench(320, 640, async (browser, actions) => {
    await browser.evaluate(`(() => {
      const prompt = document.querySelector("#prompt");
      prompt.value = "未发草稿"; prompt.dispatchEvent(new InputEvent("input", { bubbles: true }));
    })()`);
    expect(await browser.evaluate('document.querySelector(".composer-meta #current-todo")')).toBeNull();
    await browser.click("#details-button");
    await browser.click("#runtime-open-todo");
    await visible(browser, "#runtime-todo li li");
    expect(await browser.evaluate(`document.querySelector("#runtime-todo").innerText`)).toContain("复查焦点");
    expect(await browser.evaluate(`(() => {
      const panel = document.querySelector("#runtime-todo [data-runtime-branch]");
      return { summary: panel.querySelector(".todo-counts")?.innerText,
        states: [...panel.querySelectorAll("[data-todo-status]")].map(item => item.dataset.todoStatus),
        rawLeaf: panel.innerText.includes("fixture-leaf") };
    })()`)).toEqual({ summary: expect.stringMatching(/进行中\s*1.*待办\s*1/su), states: ["in_progress", "pending"], rawLeaf: false });
    await browser.press("Escape");
    expect(await browser.evaluate(`({
      focus: document.activeElement.id, draft: document.querySelector("#prompt").value
    })`)).toEqual({ focus: "details-button", draft: "未发草稿" });
    expect(actions).toEqual([]);
  });
});

browserTest("slash DAG opens a read-only wave view and never sends a model prompt or command", async () => {
  await workbench(1100, 600, async (browser, actions) => {
    await browser.evaluate(`(() => {
      const prompt = document.querySelector("#prompt");
      prompt.value = "/dag"; prompt.focus(); prompt.dispatchEvent(new InputEvent("input", { bubbles: true }));
    })()`);
    await browser.click("#send-command");
    await visible(browser, "#runtime-dag .dag-run > summary");
    await browser.click("#runtime-dag .dag-run > summary");
    await visible(browser, "#runtime-dag .dag-graph-map");
    expect(await browser.evaluate(`getComputedStyle(document.querySelector(".dag-graph-map")).overflowX`)).toBe("auto");
    await browser.click("#runtime-dag .dag-graph-text > summary");
    await visible(browser, "#runtime-dag .dag-wave li");
    expect(await browser.evaluate<string[]>(`[...document.querySelectorAll(".dag-wave li")].map(node => node.textContent)`))
      .toEqual([expect.stringContaining("节点 1"), expect.stringContaining("节点 2")]);
    expect(await browser.evaluate(`document.querySelectorAll("#runtime-dag [data-selected-node]").length`)).toBe(0);
    expect(await browser.evaluate(`[...document.querySelectorAll(
       "#runtime-dag button:not(.dag-graph-node, .dag-node-choice, .dag-canvas-open, .dag-detail-open:disabled), #runtime-dag input")]
       .filter(node => node.getClientRects().length > 0).length`)).toBe(0);
    expect(await browser.evaluate(`document.querySelectorAll("#runtime-dag .dag-detail-open:disabled").length`)).toBe(1);
    await browser.click("#runtime-dag .dag-canvas-open");
    await visible(browser, "#details-dialog[data-dag-wide] #dag-canvas-back");
    await browser.click("#dag-canvas-back");
    await browser.click('#runtime-dag .dag-node-choice[data-node-select="1"]');
    await visible(browser, '.runtime-execution[open][data-selected-node="1"] > summary');
    expect(await browser.evaluate(`document.querySelector('[data-selected-node="1"]').textContent`)).toContain("依赖：节点 1");
    await browser.evaluate(`document.querySelector('.dag-graph-node[data-node="1"]').focus()`);
    await browser.press("Enter");
    await visible(browser, '.runtime-execution[open][data-selected-node="1"] > summary');
    expect(await browser.evaluate(`document.activeElement.matches('.runtime-execution[data-selected-node="1"] > summary:focus-visible')`)).toBe(true);
    expect(actions).toEqual([]);
  });
});

browserTest("slash settings opens native-session controls locally and slash compact uses its dedicated action", async () => {
  for (const [width, height] of [[1440, 900], [390, 720]]) await workbench(width, height, async (browser, actions) => {
    const enter = async (value: string) => {
      await browser.evaluate(`(() => {
        const prompt = document.querySelector("#prompt");
        prompt.value = ${JSON.stringify(value)}; prompt.focus(); prompt.dispatchEvent(new InputEvent("input", { bubbles: true }));
      })()`);
      await browser.click("#send-command");
    };
    await enter("/settings");
    await visible(browser, "#manage-dialog[open] [data-key=compact]");
    expect(await browser.evaluate(`document.activeElement.matches('[data-key="run-settings"]')`)).toBe(true);
    await captureAlignment(browser, `slash-session-settings-${width}`);
    expect(actions).toEqual([]);
    await browser.press("Escape");
    await enter("/compact preserve decisions");
    await browser.evaluate(`new Promise((resolve, reject) => {
      const watch = new MutationObserver(check);
      const timeout = setTimeout(() => { watch.disconnect(); reject(new Error("No compaction completion")); }, 3500);
      function check() {
        const result = document.querySelector("#extension-notice");
        if (document.querySelector("#prompt").value || result.hidden || !result.textContent.includes("已压缩")) return;
        clearTimeout(timeout); watch.disconnect(); resolve(true);
      }
      watch.observe(document.body, { subtree: true, attributes: true, childList: true }); check();
    })`);
    expect(actions).toEqual([{ action: "compact", instructions: "preserve decisions" }]);
  });
});

type PhoneMetrics = { inset: number; toolCard: number; dialogPadding: number; targets: number[]; overflow: boolean };

browserTest("phone layouts tighten chrome without shrinking any named control", async () => {
  const probe = (browser: Bun.WebView) => browser.evaluate<PhoneMetrics>(`(() => {
    const read = document.querySelector("#transcript");
    const card = document.querySelector("#messages .tool-card-content, #messages .tool-details > .fold-body");
    const dialog = document.querySelector("#workspace-browser-dialog");
    const targets = [...document.querySelectorAll(".sidebar-head button:not([hidden]), .compose-submit .button:not([hidden]), #details-button")]
      .filter(node => node.getClientRects().length).map(node => node.getBoundingClientRect().height);
    return {
      inset: parseFloat(getComputedStyle(read).paddingInlineStart),
      toolCard: card ? parseFloat(getComputedStyle(card).paddingInlineStart) : -1,
      dialogPadding: dialog ? parseFloat(getComputedStyle(dialog).paddingInlineStart) : -1,
      targets,
      overflow: document.documentElement.scrollWidth !== innerWidth,
    };
  })()`);

  const wide = { inset: 0, toolCard: 0 } as PhoneMetrics;
  let phone: PhoneMetrics | undefined;
  await workbench(900, 800, async browser => { Object.assign(wide, await probe(browser)); }, false, undefined, true);
  await workbench(390, 844, async browser => { phone = await probe(browser); }, false, undefined, true);
  if (!phone) throw new Error("Phone layout probe did not measure the phone width");

  expect(phone.overflow).toBe(false);
  expect(phone.inset).toBeLessThan(wide.inset);
  expect(phone.toolCard).toBeLessThan(wide.toolCard);
  expect(phone.targets.length).toBeGreaterThan(0);
  expect(phone.targets.every(height => height >= 44)).toBe(true);
});

browserTest("busy sessions allow local reasoning inspection but keep native commands blocked", async () => {
  await workbench(320, 640, async (browser, actions) => {
    const fill = (value: string) => browser.evaluate(`(() => {
      const prompt = document.querySelector("#prompt");
      prompt.value = ${JSON.stringify(value)}; prompt.dispatchEvent(new InputEvent("input", { bubbles: true }));
    })()`);
    expect(await browser.evaluate(`document.querySelector("#activity").textContent`)).toContain("排队 2");
    await fill("/reasoning");
    expect(await browser.evaluate(`(() => {
      const stop = document.querySelector("#stop");
      const execute = document.querySelector("#send-command");
      return !stop.hidden && !execute.hidden && !execute.disabled &&
        getComputedStyle(stop).backgroundColor !== getComputedStyle(execute).backgroundColor;
    })()`)).toBe(true);
    await captureAlignment(browser, "busy-command-320x640");
    await browser.click("#send-command");
    expect(await browser.evaluate(`document.querySelector("#extension-notice").textContent`)).toContain("开启（high）");
    await fill("/efforts high");
    expect(await browser.evaluate(`document.querySelector("#send-command").disabled`)).toBe(true);
    expect(actions).toEqual([]);
  }, true);
});
