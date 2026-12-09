import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { seedOpenedSessions } from "../test/opened-session-fixture.ts";

const chromium = Bun.which("google-chrome-stable") ?? Bun.which("chromium");
assert(chromium, "Chromium is required");
const evidence = process.env.OMO_FEEDBACK_EVIDENCE;
if (evidence) await mkdir(evidence, { recursive: true });
const baseline = process.argv.includes("--baseline");
const prefix = baseline ? "before" : "after";
const asset = name => new URL(`../public/${name}`, import.meta.url);
const { success, outputs: [bundle] } = await Bun.build({
  entrypoints: [new URL("../src/web/app.ts", import.meta.url).pathname], target: "browser",
});
assert(success && bundle);

const a = { id: "d4c4b2a1-4914-4876-8fe1-123456789abc", cwd: "/fixture/activity", name: "执行反馈检查", active: true, running: false };
const b = { ...a, id: "d4c4b2a1-4914-4876-8fe1-123456789def", name: "第二段会话" };
const user = { role: "user", content: "检查一个本地样例。", timestamp: 10 };
const initial = { role: "assistant", content: "保留现有对话内容。", timestamp: 11 };
const reply = { role: "assistant", content: [{ type: "text", text: "样例检查完成。" }], timestamp: 12 };
const question = {
  method: "question",
  id: "fixture-question",
  waitForAnswer: true,
  questions: [{ id: "q", question: "继续检查这个样例吗？", options: [{ label: "继续" }] }],
};
let messages = [user, initial], compacting = false, pending = [];
let connected, hold, outcome, submitted, snapshotRead, apiReads = 0;
const sends = [];
const push = (event, sessionId = a.id) => connected.enqueue(
  new TextEncoder().encode(`event: omo\ndata: ${JSON.stringify({ ...event, sessionId })}\n\n`),
);
using app = Bun.serve({
  hostname: "127.0.0.1", port: 0, idleTimeout: 0,
  routes: {
    "/": () => new Response(Bun.file(asset("index.html"))),
    "/app.js": () => new Response(bundle, { headers: { "Content-Type": "application/javascript" } }),
    "/api/bootstrap": () => Response.json({ engine: { online: true }, workspaces: [a.cwd], sessions: [a, b], token: "fixture" }),
    "/api/events": () => new Response(new ReadableStream({
      start(controller) {
        connected = controller;
        push({ type: "ready", engine: { online: true } });
      },
    }), { headers: { "Content-Type": "text/event-stream" } }),
    "/api/sessions": () => Response.json({ sessions: [a, b] }),
    "/api/sessions/:id": request => {
      apiReads++;
      snapshotRead?.resolve();
      const session = request.params.id === a.id ? a : b;
      return Response.json({
        session,
        state: {
          isStreaming: session.running,
          isCompacting: session === a && compacting,
          pendingDialogs: [],
          pendingQuestions: session === a ? pending : [],
        },
        messages: session === a ? messages : [],
      });
    },
    "/api/sessions/:id/options": () => Response.json({ models: [], levels: [] }),
    "/api/sessions/:id/details": () => Response.json({ state: {}, stats: {} }),
    "/api/sessions/:id/workbench-status": () => Response.json({ status: "ok" }),
    "/api/sessions/:id/actions": async request => {
      const action = await request.json();
      sends.push(action.action);
      if (action.action === "prompt") {
        submitted.resolve();
        await hold.promise;
        return outcome === "failed"
          ? Response.json({ error: "Fixture refused." }, { status: 409 })
          : Response.json({ session: a, result: { disposition: "started", turnId: "fixture-turn" } });
      }
      if (action.action === "answer" && action.requestId === question.id) {
        pending = [];
        push({ type: "question_resolved", id: question.id });
        return Response.json({ session: a, result: {} });
      }
      return Response.json({ error: "Unexpected fixture action." }, { status: 400 });
    },
  },
  fetch(request) {
    const filename = new URL(request.url).pathname.slice(1);
    return /^(?:styles|workbench|tool-ledger|dag-graph|agent-journal)\.css$|^icons\.svg$/u.test(filename)
      ? new Response(Bun.file(asset(filename)))
      : Response.json({ error: "Not in fixture." }, { status: 404 });
  },
});

const summary = { mode: baseline ? "baseline" : "candidate", viewports: {} };

for (const width of [1440, 390, 320]) {
  const touch = width < 760, height = touch ? 844 : 900;
  const record = { width, height, phases: {}, captures: [] };
  summary.viewports[String(width)] = record;
  messages = [user, initial];
  compacting = false;
  pending = [];
  a.running = false;
  await using browser = new Bun.WebView({ backend: { type: "chrome", path: chromium, url: false }, width, height });
  await seedOpenedSessions(browser, app.url, [a.id, b.id]);
  await browser.cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: touch });
  await browser.cdp("Emulation.setTouchEmulationEnabled", { enabled: touch });
  await browser.navigate(app.url.href);
  const js = expression => browser.evaluate(expression);
  const wait = expression => js(`new Promise((resolve, reject) => {
    const finish = setTimeout(() => { observer.disconnect(); reject(Error(${JSON.stringify(expression)})); }, 5000);
    const observer = new MutationObserver(check);
    function check() { if (${expression}) { clearTimeout(finish); observer.disconnect(); resolve(true); } }
    observer.observe(document.documentElement, { subtree: true, attributes: true, childList: true, characterData: true }); check();
  })`);
  const media = features => browser.cdp("Emulation.setEmulatedMedia", { features });
  const selector = id => `document.getElementById(${JSON.stringify(id)})`;
  const inspectActivity = () => js(`(() => {
    const line = ${selector("activity-row")}, label = ${selector("activity")};
    const glyph = line.querySelector(".activity-glyph"), signal = line.querySelector(".activity-signal");
    const rect = line.getBoundingClientRect();
    const anims = line.getAnimations({ subtree: true });
    const infinite = anims.filter(anim => !Number.isFinite(anim.effect?.getComputedTiming().endTime));
    const names = [...new Set(anims.map(anim => anim.animationName).filter(Boolean))];
    const infiniteNames = [...new Set(infinite.map(anim => anim.animationName).filter(Boolean))];
    return {
      phase: line.dataset.phase ?? "",
      kind: line.dataset.kind ?? "",
      text: label.textContent ?? "",
      srOnly: line.classList.contains("sr-only"),
      role: line.getAttribute("role"),
      bounds: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
      visible: rect.width > 0 && rect.height > 0 && rect.right <= innerWidth && rect.bottom <= innerHeight,
      fullText: label.scrollWidth <= label.clientWidth,
      hiddenGlyph: glyph?.getAttribute("aria-hidden"),
      hiddenSignal: signal?.getAttribute("aria-hidden"),
      totalAnimations: anims.length,
      infiniteAnimations: infinite.length,
      animationNames: names,
      infiniteNames,
      focus: document.activeElement?.id ?? "",
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  })()`);
  const waitFiniteActivity = () => js(`Promise.allSettled(
    ${selector("activity-row")}.getAnimations({ subtree: true })
      .filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime))
      .map(a => a.finished)
  )`);
  const activity = async (text, kind, sustainedMotion = false) => {
    await wait(`${selector("activity")}.textContent === ${JSON.stringify(text)}`);
    if (!text) {
      const idle = await inspectActivity();
      assert(idle.srOnly && idle.phase === "" && idle.kind === "" && idle.totalAnimations === 0,
        `Idle activity must be visually absent and static: ${JSON.stringify(idle)}`);
      return idle;
    }
    const immediate = await inspectActivity();
    assert.equal(immediate.role, "status");
    assert.equal(immediate.kind, kind);
    assert.equal(immediate.visible, true, `Activity row visible for ${kind}`);
    assert.equal(immediate.fullText, true, `Activity label must not truncate for ${kind}: ${text}`);
    assert.equal(immediate.hiddenGlyph, "true");
    assert.equal(immediate.hiddenSignal, "true");
    assert.equal(immediate.overflowX, 0, `No horizontal overflow for ${kind}`);
    await waitFiniteActivity();
    if (sustainedMotion) await js("new Promise(r => setTimeout(r, 500))");
    const sustained = await inspectActivity();
    if (!baseline) {
      if (sustainedMotion) {
        assert(sustained.infiniteAnimations > 0,
          `Expected sustained motion for ${kind} after finite animations finish: ${JSON.stringify(sustained)}`);
      } else {
        assert.equal(sustained.infiniteAnimations, 0,
          `Expected static settled state for ${kind} (must not impersonate execution): ${JSON.stringify(sustained)}`);
        assert.equal(sustained.totalAnimations, 0,
          `Expected zero running animations for ${kind}: ${JSON.stringify(sustained)}`);
      }
    }
    return { immediate, sustained };
  };
  const capture = async (scene, theme) => {
    if (!evidence || width === 320) return;
    await js(`(() => { const select = ${selector("theme")};
      if (select.value !== ${JSON.stringify(theme)}) {
        select.value = ${JSON.stringify(theme)};
        select.dispatchEvent(new Event("change"));
      } })()`);
    await wait(`document.documentElement.dataset.theme === ${JSON.stringify(theme)} && !document.documentElement.hasAttribute("data-appearance-fade")`);
    await js(`Promise.allSettled(document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished))`);
    await js(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    const filename = `${prefix}-${width}-${scene}-${theme}.png`;
    await Bun.write(join(evidence, filename), await browser.screenshot());
    record.captures.push(filename);
  };
  const tap = async id => {
    const { x, y } = await js(`(() => { const { x, y, width, height } = ${selector(id)}.getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2 }; })()`);
    await browser.cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await browser.cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  const focus = () => js("document.activeElement.id");
  const open = () => wait(`${selector("open-navigation")}.getAttribute("aria-expanded") === "true"`);
  const closed = () => wait(`${selector("open-navigation")}.getAttribute("aria-expanded") === "false"`);

  await wait(`${selector("connection")}.dataset.state === "online"`);
  if (touch) {
    await tap("open-navigation");
    await open();
    assert.equal(await focus(), "close-navigation");
    await tap("search");
    assert.equal(await focus(), "search");
    await browser.type("第二段");
    await wait(`document.querySelectorAll(".session-link").length === 1`);
    await browser.press("Backspace");
    await browser.press("Backspace");
    await browser.press("Backspace");
    await browser.press("Escape");
    await closed();
    assert.equal(await focus(), "open-navigation");
    await browser.press("Enter");
    await open();
    assert.equal(await focus(), "close-navigation");
    await browser.press("Tab");
    assert.equal(await focus(), "new-sidebar", "Tab from Close continues into the drawer without entering search");
    await tap("close-navigation");
    await closed();
    assert.equal(await focus(), "open-navigation");
    await tap("open-navigation");
    await open();
  }
  await browser.click(`.session-link[data-session="${a.id}"]`);
  await wait(`${selector("messages")}.textContent.includes(${JSON.stringify(initial.content)})`);
  assert.equal(await js(`${selector("session-title")}.textContent`), a.name);
  assert.equal(await focus(), "conversation", "Session navigation goes to the conversation, not the composer");
  await browser.click("#prompt");
  await browser.type("保留草稿");

  a.running = true;
  push({ type: "agent_start" });
  push({ type: "turn_start", turnId: "fixture-turn" });
  record.phases.running = await activity("执行中", "running", true);

  push({ type: "message_start", message: { ...reply, content: [] } });
  const liveMessage = `document.querySelector("#messages > .message--assistant:last-of-type")`;
  const writing = `${liveMessage}?.querySelector(".message-writing:not([hidden])")`;
  const writingCount = `document.querySelectorAll("#messages .message-writing:not([hidden])").length`;
  const writingState = () => js(`(() => {
    const row = ${liveMessage}, ornament = ${writing}, role = row.querySelector(".speaker");
    const range = document.createRange();
    range.selectNodeContents(role);
    const animations = ornament?.getAnimations({ subtree: true }) ?? [];
    return {
      role: role.textContent,
      fragments: range.getClientRects().length,
      writing: !!ornament,
      cue: ornament?.textContent,
      animations: animations.length,
      focus: document.activeElement.id,
      timestamp: row.querySelector("time")?.dateTime,
    };
  })()`);
  await wait(`document.querySelectorAll("#messages > .message--assistant").length === 2`);
  const beforeToken = await writingState();
  assert.equal(beforeToken.role, "助手");
  assert.equal(beforeToken.focus, "prompt");

  // Phase 1: Thinking
  push({ type: "message_update", message: { ...reply, content: [{ type: "thinking", thinking: "先检查本地状态与约束。" }] } });
  await wait(`${selector("messages")}.textContent.includes("先检查本地状态与约束")`);
  record.phases.thinking = await activity("正在思考", "thinking", true);
  assert.equal(await js(`Boolean(document.querySelector("#messages details[data-thinking-live]"))`), true);
  assert.equal(await js(`${writingCount}`), 0, "Thinking must not borrow the writing marker");
  assert.equal(await js(`document.querySelectorAll("#messages .reply-signal").length`), 0, "Thinking must not mount reply-signal");
  for (const theme of ["light", "dark"]) await capture("thinking", theme);
  if (!baseline && evidence && width !== 320) {
    const effects = level => js(`(() => {
      const input = ${selector("effects")};
      input.value = ${JSON.stringify(level)}; input.dispatchEvent(new Event('change'));
      const activity = ${selector("activity-row")};
      for (const animation of activity.getAnimations({ subtree: true })) {
        if (!Number.isFinite(animation.effect?.getComputedTiming().endTime)) animation.currentTime = 780;
      }
      return { level: document.documentElement.dataset.effects, radius: getComputedStyle(activity, '::before').backgroundImage };
    })()`);
    const observed = new Set();
    for (const level of ["gentle", "strong", "vivid"]) {
      const style = await effects(level);
      assert.equal(style.level, level);
      observed.add(style.radius);
      await capture(`effects-${level}`, "dark");
    }
    assert.equal(observed.size, 3, "Each intensity should visibly change the running surface");
    await effects("strong");
  }
  if (!baseline) {
    await js(`window.thinkAnims = ${selector("activity-row")}.getAnimations({ subtree: true }).filter(a => !Number.isFinite(a.effect?.getComputedTiming().endTime))`);
    const readsBefore = apiReads;
    push({ type: "message_update", message: { ...reply, content: [{ type: "thinking", thinking: "先检查本地状态与约束。继续推演细节。" }] } });
    await wait(`${selector("messages")}.textContent.includes("继续推演细节")`);
    const sameThink = await js(`(() => {
      const current = ${selector("activity-row")}.getAnimations({ subtree: true }).filter(a => !Number.isFinite(a.effect?.getComputedTiming().endTime));
      return current.length === window.thinkAnims.length && current.every((a, i) => a === window.thinkAnims[i]);
    })()`);
    assert.equal(sameThink, true, "More thinking SSE tokens must not restart composer activity animations");
    assert.equal(apiReads, readsBefore, "Thinking motion must not trigger extra API reads");
  }

  // Phase 2: Writing
  push({ type: "message_update", message: reply });
  await wait(`${selector("messages")}.textContent.includes(${JSON.stringify(reply.content[0].text)})`);
  record.phases.writing = await activity("正在输出", "writing", true);
  assert.equal(await js(`document.querySelectorAll("#messages .reply-signal").length`), 1, "Local reply-signal preserved");
  const liveWriting = await writingState();
  assert.deepEqual(liveWriting, {
    role: "助手", fragments: 1, writing: true, cue: "正在生成", animations: 1,
    focus: "prompt", timestamp: new Date(reply.timestamp).toISOString(),
  }, "The live header appears while writing");
  await js(`(() => {
    window.writingOrnament = ${writing};
    window.writingAnimation = window.writingOrnament.getAnimations({ subtree: true })[0];
    window.replySignalNode = document.querySelector("#messages .reply-signal");
    window.writeAnims = ${selector("activity-row")}.getAnimations({ subtree: true }).filter(a => !Number.isFinite(a.effect?.getComputedTiming().endTime));
  })()`);
  for (const theme of ["light", "dark"]) await capture("writing", theme);
  const extra = { ...reply, content: [{ type: "text", text: `${reply.content[0].text} 已核对结果。` }] };
  push({ type: "message_update", message: extra });
  await wait(`${liveMessage}.querySelector(".message-body").textContent.includes("已核对结果")`);
  assert(await js(`${writing} === window.writingOrnament &&
    window.writingOrnament.getAnimations({ subtree: true })[0] === window.writingAnimation &&
    document.querySelector("#messages .reply-signal") === window.replySignalNode`), "More tokens do not restart local transcript ornaments");
  if (!baseline) {
    const sameWrite = await js(`(() => {
      const current = ${selector("activity-row")}.getAnimations({ subtree: true }).filter(a => !Number.isFinite(a.effect?.getComputedTiming().endTime));
      return current.length === window.writeAnims.length && current.every((a, i) => a === window.writeAnims[i]);
    })()`);
    assert.equal(sameWrite, true, "More text SSE tokens must not restart writing activity animations");
  }
  await media([{ name: "prefers-reduced-motion", value: "reduce" }]);
  const reducedWriting = await inspectActivity();
  assert.equal(reducedWriting.totalAnimations, 0, "Reduced motion must keep writing activity band static");
  assert.equal(reducedWriting.kind, "writing");
  assert.equal(reducedWriting.fullText, true);
  const reducedState = await writingState();
  assert(reducedState.writing && reducedState.animations === 0 && reducedState.fragments === 1 && reducedState.cue === "正在生成");
  await capture("writing-reduced", "light");
  await media([{ name: "forced-colors", value: "active" }]);
  const forcedWriting = await inspectActivity();
  assert.equal(forcedWriting.totalAnimations, 0, "Forced colors must keep writing activity band static");
  assert.equal(forcedWriting.kind, "writing");
  await media([]);

  push({ type: "agent_end", willRetry: true });
  await activity("执行中", "running", true);
  push({ type: "message_end", message: reply });
  messages = [user, initial, reply];
  await activity("执行中", "running", true);
  await wait(`${writingCount} === 0`);
  const done = await writingState();
  assert.equal(done.role, "助手");
  assert.equal(done.fragments, 1);
  assert.equal(done.animations, 0);
  assert.equal(done.timestamp, new Date(reply.timestamp).toISOString());
  assert.equal(done.focus, "prompt");

  // Phase 3: Tool execution
  const tool = { toolCallId: "call-read", toolName: "read", args: { path: "sample.txt" } };
  push({ type: "tool_execution_start", ...tool });
  await wait(`!!document.querySelector(".tool-details[data-state=running]")`);
  record.phases.tool = await activity("工具：read", "tool", true);
  for (const theme of ["light", "dark"]) await capture("tool", theme);
  if (!baseline) {
    const readsBefore = apiReads;
    await js(`window.toolAnims = ${selector("activity-row")}.getAnimations({ subtree: true }).filter(a => !Number.isFinite(a.effect?.getComputedTiming().endTime))`);
    push({ type: "tool_execution_update", ...tool, partialResult: { content: [{ type: "text", text: "line 1" }] } });
    await js(`new Promise(resolve => setTimeout(resolve, 260))`);
    const sameTool = await js(`(() => {
      const current = ${selector("activity-row")}.getAnimations({ subtree: true }).filter(a => !Number.isFinite(a.effect?.getComputedTiming().endTime));
      return current.length === window.toolAnims.length && current.every((a, i) => a === window.toolAnims[i]);
    })()`);
    assert.equal(sameTool, true, "tool_execution_update must not restart tool activity animations");
    assert.equal(apiReads, readsBefore, "The activity animation must not read another snapshot");
    await media([{ name: "prefers-reduced-motion", value: "reduce" }]);
    const reducedTool = await inspectActivity();
    assert.equal(reducedTool.totalAnimations, 0, "Reduced motion must keep tool activity static");
    assert.equal(reducedTool.kind, "tool");
    await capture("tool-reduced", "light");
    await media([{ name: "forced-colors", value: "active" }]);
    const forcedTool = await inspectActivity();
    assert.equal(forcedTool.totalAnimations, 0, "Forced colors must keep tool activity static");
    assert.equal(forcedTool.kind, "tool");
    await media([]);
    await activity("工具：read", "tool", true);
  }

  // Waiting for input (must remain static amber, must not impersonate execution)
  pending = [question];
  push({ type: "question_updated", ...question });
  await wait(`!${selector("sidebar-question")}.hidden`);
  record.phases.waiting = await activity("等待输入", "waiting", false);
  await capture("waiting", "light");
  assert.equal(await focus(), "prompt", "Live tool and pending feedback must not steal draft focus");
  if (!(await js(`${selector("details-dialog")}.open`))) await browser.click("#details-button");
  await browser.click("#sidebar-question");
  assert(await js(`document.activeElement.matches("#interactions form[data-method=question]")`));
  if (touch) assert.equal(await js(`${selector("details-dialog")}.open`), false);
  await browser.click(".request-form input[type=radio]");
  await browser.click(".request-form button[type=submit]");
  await wait(`!document.querySelector("#interactions form")`);
  await activity("工具：read", "tool", true);
  await browser.click("#prompt");

  push({ type: "tool_execution_end", ...tool, isError: true });
  await activity("执行中", "running", true);

  // Phase 4: Compaction
  compacting = true;
  push({ type: "compaction_start" });
  record.phases.compacting = await activity("正在压缩上下文", "compacting", true);
  for (const theme of ["light", "dark"]) await capture("compacting", theme);
  await media([{ name: "prefers-reduced-motion", value: "reduce" }]);
  const reducedCompacting = await inspectActivity();
  assert.equal(reducedCompacting.totalAnimations, 0, "Reduced motion must keep compacting activity static");
  assert.equal(reducedCompacting.kind, "compacting");
  await capture("compacting-reduced", "light");
  await media([]);

  compacting = false;
  push({ type: "compaction_end", aborted: true });
  await activity("执行中", "running", true);
  push({ type: "agent_end" });
  await activity("", "", false);
  snapshotRead = Promise.withResolvers();
  a.running = false;
  push({ type: "agent_settled" });
  await wait(`${selector("stop")}.hidden`);
  assert.equal(await js(`${selector("prompt")}.value`), "保留草稿");
  for (const theme of ["light", "dark"]) await capture("settled", theme);
  const readDeadline = setTimeout(() => snapshotRead.reject(new Error("No snapshot after turn settlement")), 5000);
  try { await snapshotRead.promise; }
  finally { clearTimeout(readDeadline); snapshotRead = undefined; }

  // Queued while idle (must remain static pending, must not impersonate execution)
  push({ type: "queue_update", steering: [], followUp: ["后续检查"] });
  record.phases.queued = await activity("排队 1", "pending", false);
  if (width === 1440) await capture("queued", "light");
  push({ type: "queue_update", steering: [], followUp: [] });
  await activity("", "", false);

  // Assert zero layout shift on the activity band across all phases
  // (During compacting, #composer-hint shows "等压缩完成后再发送。" below the composer, so y shifts up by one line while x/width/height remain invariant.)
  const sameRowGeom = ["running", "thinking", "tool", "writing", "waiting"]
    .map(name => [name, record.phases[name]?.sustained?.bounds]);
  const firstBounds = sameRowGeom[0][1];
  for (const [name, bnd] of sameRowGeom) {
    assert.deepEqual(bnd, firstBounds, `Activity band geometry shifted in ${name} at ${width}px: ${JSON.stringify(Object.fromEntries(sameRowGeom))}`);
  }
  for (const name of ["compacting", "queued"]) {
    const bnd = record.phases[name]?.sustained?.bounds;
    assert.equal(bnd.x, firstBounds.x, `${name} x matches at ${width}px`);
    assert.equal(bnd.width, firstBounds.width, `${name} width matches at ${width}px`);
    assert.equal(bnd.height, firstBounds.height, `${name} height matches at ${width}px`);
  }

  // Assert all 4 target phases have distinct sustained motion sets in candidate mode
  if (!baseline) {
    const sig = name => record.phases[name].sustained.infiniteNames.slice().sort().join(",");
    const distinct = new Set(["thinking", "tool", "writing", "compacting"].map(sig));
    assert.equal(distinct.size, 4, `Expected 4 distinct sustained motion signatures, got: ${JSON.stringify(
      Object.fromEntries(["thinking", "tool", "writing", "compacting"].map(n => [n, sig(n)])),
    )}`);
  }

  if (!touch) {
    hold = Promise.withResolvers();
    submitted = Promise.withResolvers();
    outcome = "failed";
    await browser.click("#send");
    await submitted.promise;
    record.phases.submitting = await activity("正在提交", "pending", false);
    hold.resolve();
    await wait(`${selector("compose-error")}.textContent.includes("Fixture refused.")`);
    await activity("", "", false);
    assert.equal(await js(`${selector("prompt")}.value`), "保留草稿");
    hold = Promise.withResolvers();
    submitted = Promise.withResolvers();
    outcome = "started";
    await browser.click("#send");
    await submitted.promise;
    await activity("正在提交", "pending", false);
    const secondTool = { ...tool, toolCallId: "call-read-2" };
    a.running = true;
    push({ type: "agent_start" });
    push({ type: "tool_execution_start", ...secondTool });
    await activity("工具：read", "tool", true);
    hold.resolve();
    await wait(`${selector("prompt")}.value === ""`);
    push({ type: "tool_execution_end", ...secondTool });
    const nextReply = { ...reply, timestamp: 30, content: [{ type: "text", text: "另一轮输出。" }] };
    push({ type: "message_start", message: { ...nextReply, content: [] } });
    push({ type: "message_update", message: nextReply });
    await wait(`${writingCount} === 1`);
    await browser.click(`.session-link[data-session="${b.id}"]`);
    await wait(`${selector("session-title")}.textContent === ${JSON.stringify(b.name)}`);
    await activity("", "", false);
    assert.equal(await js(writingCount), 0, "Live ornament must not appear in another session");
    push({ type: "tool_execution_update", ...secondTool });
    await activity("", "", false);
    a.running = false;
  }
  await js("(() => { localStorage.clear(); sessionStorage.clear(); })()");
  console.log("TURN_FEEDBACK_BROWSER_OK", width, baseline ? "baseline" : "candidate");
}
assert.deepEqual(sends, ["answer", "prompt", "prompt", "answer", "answer"]);
if (evidence) {
  await Bun.write(join(evidence, `${baseline ? "baseline" : "candidate"}-metrics.json`), `${JSON.stringify(summary, null, 2)}\n`);
}
