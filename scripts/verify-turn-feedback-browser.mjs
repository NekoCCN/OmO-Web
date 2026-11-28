import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { seedOpenedSessions } from "../test/opened-session-fixture.ts";

const chromium = Bun.which("google-chrome-stable") ?? Bun.which("chromium");
assert(chromium, "Chromium is required");
const evidence = process.env.OMO_FEEDBACK_EVIDENCE;
if (evidence) await mkdir(evidence, { recursive: true });
const baseline = process.argv.includes("--baseline");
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
const question = { method: "question", id: "fixture-question", waitForAnswer: true,
  questions: [{ id: "q", question: "继续检查这个样例吗？", options: [{ label: "继续" }] }] };
let messages = [user, initial], compacting = false, pending = [];
let connected, hold, outcome, submitted, apiReads = 0;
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
    "/api/events": () => new Response(new ReadableStream({ start(controller) {
      connected = controller;
      push({ type: "ready", engine: { online: true } });
    } }), { headers: { "Content-Type": "text/event-stream" } }),
    "/api/sessions": () => Response.json({ sessions: [a, b] }),
    "/api/sessions/:id": request => {
      apiReads++;
      const session = request.params.id === a.id ? a : b;
      return Response.json({ session, state: { isStreaming: session.running, isCompacting: session === a && compacting,
        pendingDialogs: [], pendingQuestions: session === a ? pending : [] }, messages: session === a ? messages : [] });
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
        return outcome === "failed" ? Response.json({ error: "Fixture refused." }, { status: 409 })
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
    return /^(?:styles|workbench|tool-ledger|dag-graph)\.css$|^icons\.svg$/u.test(filename)
      ? new Response(Bun.file(asset(filename))) : Response.json({ error: "Not in fixture." }, { status: 404 });
  },
});

for (const width of [1440, 390, 320]) {
  const touch = width < 760, height = touch ? 844 : 900;
  messages = [user, initial];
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
    observer.observe(document.body, { subtree: true, attributes: true, childList: true, characterData: true }); check();
  })`);
  const media = (name, value) => browser.cdp("Emulation.setEmulatedMedia", { features: [{ name, value }] });
  const selector = id => `document.getElementById(${JSON.stringify(id)})`;
  const activity = (text, motion = false) => wait(`${selector("activity")}.textContent === ${JSON.stringify(text)}`).then(async () => {
    if (!text) {
      assert(await js(`${selector("activity-row")}.classList.contains("sr-only") &&
        getComputedStyle(document.querySelector(".activity-glyph")).animationName === "none"`), "Idle activity is visually absent and static");
      return;
    }
    const result = await js(`(() => { const line = ${selector("activity-row")}, label = ${selector("activity")};
      const glyph = line.querySelector(".activity-glyph"), rect = line.getBoundingClientRect();
      return { status: line.getAttribute("role"), glyph: getComputedStyle(glyph).animationName !== "none",
        visible: rect.width > 0 && rect.height > 0 && rect.right <= innerWidth && rect.bottom <= innerHeight,
        fullText: label.scrollWidth <= label.clientWidth, hiddenGlyph: glyph.getAttribute("aria-hidden") };
    })()`);
    assert.deepEqual(result, { status: "status", glyph: motion, visible: true, fullText: true, hiddenGlyph: "true" });
  });
  const capture = async (scene, theme) => {
    if (!evidence || (width === 320 && !scene.startsWith("writing"))) return;
    await js(`(() => { const select = ${selector("theme")}; select.value = ${JSON.stringify(theme)};
      select.dispatchEvent(new Event("change")); })()`);
    await wait(`document.documentElement.dataset.theme === ${JSON.stringify(theme)}`);
    await js(`Promise.allSettled(document.getAnimations().filter(a => Number.isFinite(a.effect.getComputedTiming().endTime)).map(a => a.finished))`);
    await Bun.write(join(evidence, `${baseline ? "before" : "after"}-${width}-${scene}-${theme}.png`), await browser.screenshot());
  };
  const tap = async (id) => {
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
    assert.equal(await focus(), baseline ? "search" : "close-navigation");
    for (const theme of ["light", "dark"]) await capture("drawer", theme);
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
    if (!baseline) {
      assert.equal(await focus(), "close-navigation");
      assert(await js(`(() => { const button = ${selector("close-navigation")}, bounds = button.getBoundingClientRect();
        return bounds.width >= 44 && bounds.height >= 44 && bounds.top >= 0 && bounds.bottom <= innerHeight &&
          getComputedStyle(button).outlineStyle !== "none"; })()`), "Keyboard drawer focus is visible on the 44px close control");
      await capture("drawer-keyboard", "light");
      await browser.press("Tab");
      assert.equal(await focus(), "new-sidebar", "Tab from Close continues into the drawer without entering search");
    }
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
  if (!baseline) await activity("执行中", true);
  assert.equal(await js(`!!document.querySelector("#session-trace")`), baseline);
  push({ type: "message_start", message: { ...reply, content: [] } });
  const liveMessage = `document.querySelector("#messages > .message--assistant:last-of-type")`;
  const writing = `${liveMessage}?.querySelector(".message-writing:not([hidden])")`;
  const writingCount = `document.querySelectorAll("#messages .message-writing:not([hidden])").length`;
  const writingState = () => js(`(() => {
    const row = ${liveMessage}, ornament = ${writing}, role = row.querySelector(".speaker");
    const range = document.createRange();
    range.selectNodeContents(role);
    const animations = ornament?.getAnimations({ subtree: true }) ?? [];
    return { role: role.textContent, fragments: range.getClientRects().length, writing: !!ornament,
      cue: ornament?.textContent, animations: animations.length, focus: document.activeElement.id,
      timestamp: row.querySelector("time")?.dateTime };
  })()`);
  if (!baseline) {
    await wait(`document.querySelectorAll("#messages > .message--assistant").length === 2`);
    const delayed = await writingState();
    assert.deepEqual(delayed, { role: "助手", fragments: 1, writing: true, cue: "正在生成", animations: 1,
      focus: "prompt", timestamp: new Date(reply.timestamp).toISOString() }, "The live header appears before the first token");
    await js(`(() => {
      window.writingOrnament = ${writing};
      window.writingAnimation = window.writingOrnament.getAnimations({ subtree: true })[0];
    })()`);
  }
  push({ type: "message_update", message: { ...reply, content: [{ type: "thinking", thinking: "not an activity phrase" }] } });
  await wait(`${selector("messages")}.textContent.includes("not an activity phrase")`);
  if (!baseline) await activity("执行中", true);
  push({ type: "message_update", message: reply });
  if (!baseline) {
    await activity("正在输出回复", true);
    for (const theme of ["light", "dark"]) await capture("writing", theme);
    const extra = { ...reply, content: [{ type: "text", text: `${reply.content[0].text} 已核对结果。` }] };
    push({ type: "message_update", message: extra });
    await wait(`${liveMessage}.querySelector(".message-body").textContent.includes("已核对结果")`);
    assert(await js(`${writing} === window.writingOrnament &&
      window.writingOrnament.getAnimations({ subtree: true })[0] === window.writingAnimation`), "More tokens do not restart the ornament");
    for (const mode of ["prefers-reduced-motion", "forced-colors"]) {
      await media(mode, mode === "forced-colors" ? "active" : "reduce");
      const state = await writingState();
      assert(state.writing && state.animations === 0 && state.fragments === 1 && state.cue === "正在生成");
      await capture(mode === "forced-colors" ? "writing-forced" : "writing-reduced", "light");
    }
    await browser.cdp("Emulation.setEmulatedMedia", { features: [] });
  }
  push({ type: "agent_end", willRetry: true });
  if (!baseline) await activity("执行中", true);
  push({ type: "message_end", message: reply });
  messages = [user, initial, reply];
  if (!baseline) {
    await activity("执行中", true);
    await wait(`${writingCount} === 0`);
    const done = await writingState();
    assert.equal(done.role, "助手");
    assert.equal(done.fragments, 1);
    assert.equal(done.animations, 0);
    assert.equal(done.timestamp, new Date(reply.timestamp).toISOString());
    assert.equal(done.focus, "prompt");
    for (const [index, stopReason] of ["aborted", "error"].entries()) {
      const ended = { ...reply, timestamp: 20 + index, content: [], stopReason };
      push({ type: "message_start", message: { ...ended, stopReason: undefined } });
      await wait(`${writingCount} === 1`);
      push({ type: "message_end", message: ended });
      await wait(`${writingCount} === 0`);
    }
  }
  const tool = { toolCallId: "call-read", toolName: "read", args: { path: "sample.txt" } };
  push({ type: "tool_execution_start", ...tool });
  await wait(`!!document.querySelector(".tool-details[data-state=running]")`);
  if (!baseline) await activity("工具：read", true);
  for (const theme of ["light", "dark"]) await capture("running", theme);

  if (!baseline) {
    const previousReads = apiReads;
    await js(`new Promise(resolve => document.querySelector(".activity-glyph").addEventListener("animationiteration", resolve, { once: true }))`);
    assert.equal(apiReads, previousReads, "The activity animation must not read another snapshot");
    await media("prefers-reduced-motion", "reduce");
    await activity("工具：read");
    await capture("running-reduced", "light");
    await media("forced-colors", "active");
    await activity("工具：read");
    assert(await js(`getComputedStyle(document.querySelector(".activity-glyph")).borderTopStyle === "solid"`));
    await capture("running-forced", "light");
    await browser.cdp("Emulation.setEmulatedMedia", { features: [] });
    await activity("工具：read", true);
  }
  pending = [question];
  push({ type: "question_updated", ...question });
  await wait(`!${selector("sidebar-question")}.hidden`);
  if (!baseline) {
    await activity("等待输入");
    await capture("waiting", "light");
    assert.equal(await focus(), "prompt", "Live tool and pending feedback must not steal draft focus");
    if (!(await js(`${selector("details-dialog")}.open`))) await browser.click("#details-button");
    await browser.click("#sidebar-question");
    assert(await js(`document.activeElement.matches("#interactions form[data-method=question]")`));
    if (touch) assert.equal(await js(`${selector("details-dialog")}.open`), false);
    await browser.click(".request-form input[type=radio]");
    await browser.click(".request-form button[type=submit]");
    await wait(`!document.querySelector("#interactions form")`);
    await activity("工具：read", true);
  } else {
    pending = [];
    push({ type: "question_resolved", id: question.id });
  }
  push({ type: "tool_execution_end", ...tool, isError: true });
  if (!baseline) await activity("执行中", true);
  compacting = true;
  push({ type: "compaction_start" });
  if (!baseline) await activity("正在压缩上下文", true);
  compacting = false;
  push({ type: "compaction_end", aborted: true });
  if (!baseline) await activity("执行中", true);
  push({ type: "agent_end" });
  if (!baseline) await activity("");
  a.running = false;
  push({ type: "agent_settled" });
  await wait(`${selector("stop")}.hidden`);
  assert.equal(await js(`${selector("prompt")}.value`), "保留草稿");
  for (const theme of ["light", "dark"]) await capture("settled", theme);

  if (!baseline && !touch) {
    hold = Promise.withResolvers();
    submitted = Promise.withResolvers();
    outcome = "failed";
    await browser.click("#send");
    await submitted.promise;
    await activity("正在提交");
    hold.resolve();
    await wait(`${selector("compose-error")}.textContent.includes("Fixture refused.")`);
    await activity("");
    assert.equal(await js(`${selector("prompt")}.value`), "保留草稿");
    hold = Promise.withResolvers();
    submitted = Promise.withResolvers();
    outcome = "started";
    await browser.click("#send");
    await submitted.promise;
    await activity("正在提交");
    a.running = true;
    push({ type: "agent_start" });
    push({ type: "tool_execution_start", ...tool });
    await activity("工具：read", true);
    hold.resolve();
    await wait(`${selector("prompt")}.value === ""`);
    push({ type: "message_start", message: { ...reply, timestamp: 30, content: [] } });
    await wait(`${writingCount} === 1`);
    await browser.click(`.session-link[data-session="${b.id}"]`);
    await wait(`${selector("session-title")}.textContent === ${JSON.stringify(b.name)}`);
    await activity("");
    assert.equal(await js(writingCount), 0, "Live ornament must not appear in another session");
    push({ type: "tool_execution_update", ...tool });
    await activity("");
    a.running = false;
  }
  console.log("TURN_FEEDBACK_BROWSER_OK", width, baseline ? "baseline" : "current");
}
if (!baseline) assert.deepEqual(sends, ["answer", "prompt", "prompt", "answer", "answer"]);
