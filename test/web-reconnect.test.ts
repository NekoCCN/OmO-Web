import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startApp } from "../src/server.ts";
import { seedOpenedSessions } from "./opened-session-fixture.ts";

const chromium = process.env.OMO_HANDOFF_CHROMIUM;
const transcriptEvidence = process.env.OMO_WEB_TRANSCRIPT_EVIDENCE;
const cwd = "/tmp/omo-synthetic/workspace";
const id = "11111111-1111-4111-8111-111111111111";
const session = { id, cwd, name: "Reconnect fixture", updatedAt: 2, archived: false, active: true, running: false };
const sessions = [session, { ...session, id: "22222222-2222-4222-8222-222222222222", name: "Other session", updatedAt: 1 }];
const journals = sessions.map((row, index) => ({ id: String(index + 1).repeat(64), webSessionId: row.id,
  cwd: row.cwd, name: row.name, updatedAt: row.updatedAt, adopted: true }));
const draft = "Unsent synthetic draft";
const fromRoot = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));

async function fixture(holdSnapshot?: (sessionId: string, message: string) => Promise<void>) {
  const build = await Bun.build({ entrypoints: [fromRoot("src/web/app.ts")], target: "browser" });
  const [script] = build.outputs;
  if (!build.success || !script) throw new Error("Unable to bundle the workbench", { cause: build.logs });
  const encoder = new TextEncoder();
  const frame = (value: object) => encoder.encode(`event: omo\ndata: ${JSON.stringify(value)}\n\n`);
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const replies: number[] = [];
  const posted: string[] = [];
  const reads: { bootstrap: number[]; sessions: number; snapshots: number[]; ready: boolean[] } =
    { bootstrap: [], sessions: 0, snapshots: [], ready: [] };
  const snapshotTimes: number[] = [];
  let engine = { online: true, error: "" };
  let message = "Initial authoritative snapshot";
  let transcript: "truncated" | "unavailable" | undefined;
  let contextPercent = 10;
  let rejectNextStream: number | undefined;
  let rejectNextSnapshot: number | undefined;
  const bootstrapReplies: number[] = [];
  let bootstrapStatus = 200;
  let unauthorized = 0;
  let heartbeat = "event: heartbeat\ndata: {}\n\n";
  const pulse = setInterval(() => {
    for (const stream of streams) stream.enqueue(encoder.encode(heartbeat));
  }, 1000);
  let holdBootstrap: Promise<void> | undefined;
  let onSessionsRead: (() => void) | undefined;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request, listener) {
    const path = new URL(request.url).pathname;
    if (request.method === "POST") {
      posted.push(path);
      return new Response(null, { status: 405 });
    }
    if (path === "/api/bootstrap") {
      const status = bootstrapReplies.shift() ?? bootstrapStatus;
      reads.bootstrap.push(status);
      await holdBootstrap;
      if (status !== 200) return Response.json({ error: "Synthetic bootstrap refusal" }, { status });
      const rows = holdSnapshot ? [{ ...session, name: message }, sessions[1]] : sessions;
      return Response.json({ sessions: rows, engine, token: "synthetic-token", workspaces: [cwd] });
    }
    if (path === "/api/events") {
      if (rejectNextStream) {
        const status = rejectNextStream;
        rejectNextStream = undefined;
        replies.push(status);
        return new Response("Synthetic stream refusal", { status });
      }
      replies.push(200);
      listener.timeout(request, 0);
      let client: ReadableStreamDefaultController<Uint8Array> | undefined;
      return new Response(new ReadableStream({
        start(stream) {
          client = stream;
          streams.add(stream);
          stream.enqueue(encoder.encode("retry: 400\n\n"));
          reads.ready.push(engine.online);
          stream.enqueue(frame({ type: "ready", engine }));
        },
        cancel() { if (client) streams.delete(client); },
      }), { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store" } });
    }
    if (path === "/api/sessions") {
      reads.sessions++;
      onSessionsRead?.();
      onSessionsRead = undefined;
      if (unauthorized > 0) {
        unauthorized--;
        return Response.json({ code: "authentication_required" }, { status: 401 });
      }
      return Response.json({ sessions });
    }
    const target = sessions.find(row => path === `/api/sessions/${row.id}`);
    if (target) {
      snapshotTimes.push(performance.now());
      if (rejectNextSnapshot) {
        const status = rejectNextSnapshot;
        rejectNextSnapshot = undefined;
        reads.snapshots.push(status);
        return status === 409
          ? Response.json({ error: "Native binding changed", code: "session_changed" }, { status })
          : new Response("Synthetic snapshot gateway unavailable", { status });
      }
      reads.snapshots.push(200);
      const content = target.id === id ? message : target.name;
      const status = target.id === id ? transcript : undefined;
      const selected = holdSnapshot && target.id === id ? { ...target, name: content } : target;
      await holdSnapshot?.(target.id, content);
      return Response.json({
        session: selected, state: { isStreaming: false, contextUsage: { percent: contextPercent } },
        messages: status === "unavailable" ? [] : [
          ...Array.from({ length: status === "truncated" ? 52 : 0 }, (_, i) =>
            ({ role: "user", content: `Synthetic recent row ${i + 1}`, timestamp: 100 + i })),
          { role: "assistant", content, timestamp: 2 },
        ],
        ...(status ? { transcript: { status } } : {}),
      });
    }
    if (sessions.some(row => path === `/api/sessions/${row.id}/options`)) return Response.json({ models: [], levels: [], commands: [] });
    if (path === "/api/cli-history") return Response.json({ available: Boolean(holdSnapshot), sessions: holdSnapshot ? journals : [] });
    const journal = holdSnapshot && journals.find(row => path === `/api/cli-history/${row.id}`);
    if (journal) return Response.json({ session: journal, messages: [{ role: "assistant", content: "Saved local transcript" }] });
    if (path === "/api/cli-live") return Response.json({ available: false, sessions: [] });
    if (path === "/app.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
    const asset = path === "/" ? "index.html" : path.slice(1);
    return /\.(?:html|css|svg)$/u.test(asset) && !asset.includes("/")
      ? new Response(Bun.file(fromRoot(`public/${asset}`))) : new Response(null, { status: 404 });
  } });
  return {
    url: server.url.href, replies, posted, reads, snapshotTimes,
    close() { clearInterval(pulse); server.stop(true); },
    setMessage(value: string) { message = value; },
    setTranscript(status?: typeof transcript) { transcript = status; },
    setContextPercent(percent: number) { contextPercent = percent; },
    emit(event: object) {
      for (const stream of streams) stream.enqueue(frame({ sessionId: id, ...event }));
    },
    nextSessionsRead() {
      const next = Promise.withResolvers<void>();
      onSessionsRead = next.resolve;
      return next.promise;
    },
    failNextSnapshot(status = 502) { rejectNextSnapshot = status; },
    failNextBootstrap(status = 502) { bootstrapReplies.push(status); },
    setBootstrapStatus(status: number) { bootstrapStatus = status; },
    refuseSessionReads(count: number) { unauthorized = count; },
    stall(nextMessage: string) {
      expect(streams.size).toBe(1);
      message = nextMessage;
      heartbeat = ": keepalive\n\n";
    },
    engineReadyDuringGap() {
      expect(streams.size).toBe(0);
      engine = { online: true, error: "" };
    },
    holdBootstrap(gate: Promise<void>) { holdBootstrap = gate; },
    disconnect(nextMessage: string, failure?: number) {
      expect(streams.size).toBe(1);
      message = nextMessage;
      rejectNextStream = failure;
      for (const stream of streams) stream.close();
      streams.clear();
    },
    engineOffline() {
      engine = { online: false, error: "Synthetic native engine offline" };
      for (const stream of streams) stream.enqueue(frame({ type: "engine", engine }));
    },
  };
}

function visible(view: Bun.WebView, selector: string, text = "", timeoutMs = 3500) {
  return view.evaluate(`new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      watcher.disconnect();
      reject(new Error("Missing visible " + ${JSON.stringify(selector)} + " — " + ${JSON.stringify(text)} +
        "; connection=" + document.querySelector("#connection").dataset.state));
    }, ${timeoutMs});
    function inspect() {
      for (const node of document.querySelectorAll(${JSON.stringify(selector)})) {
        if (node.getClientRects().length && node.textContent.includes(${JSON.stringify(text)})) {
          clearTimeout(timeout); watcher.disconnect(); resolve(node.textContent); return;
        }
      }
    }
    const watcher = new MutationObserver(inspect);
    watcher.observe(document, { childList: true, subtree: true, attributes: true, characterData: true });
    inspect();
  })`);
}

test.skipIf(!chromium)("window return confirms sign-in expiry and recovers a login restored elsewhere", async () => {
  const f = await fixture();
  try {
    using view = new Bun.WebView({ backend: { type: "chrome", url: false, path: chromium } });
    await openWithDraft(view, f.url);
    const online = '#connection[data-state="online"]';
    f.setMessage("Recovered after a stale response");
    f.refuseSessionReads(1);
    await view.evaluate('document.dispatchEvent(new Event("visibilitychange"))');
    await visible(view, "#messages article", "Recovered after a stale response");
    await visible(view, online);
    expect(await view.evaluate('document.querySelector("#auth-recovery").open')).toBe(false);
    f.refuseSessionReads(Infinity);
    await view.evaluate('document.dispatchEvent(new Event("visibilitychange"))');
    await visible(view, '#auth-recovery[open]');
    f.refuseSessionReads(0);
    await view.evaluate('window.dispatchEvent(new Event("focus"))');
    await visible(view, online);
    await expectUnsentDraft(view);
    expect(await view.evaluate('document.querySelector("#auth-recovery").open')).toBe(false);
    expect(f.posted).toEqual([]);
  } finally { f.close(); }
}, 10000);

test.skipIf(!chromium)("retains a compact copy after command and snapshot notices fade without restarting on refresh", async () => {
  const f = await fixture();
  try {
    using view = new Bun.WebView({ backend: { type: "chrome", url: false, path: chromium }, width: 390, height: 640 });
    await seedOpenedSessions(view, f.url, sessions.map(row => row.id));
    f.setTranscript("truncated");
    await view.navigate(f.url);
    await visible(view, "#open-navigation");
    await view.click("#open-navigation");
    await view.click(`#session-list .session-link[data-session="${id}"]`);
    await view.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: 180, y: 25 });
    await visible(view, "#transcript-status[data-status=truncated]");
    const result = "Native command status: fixture selected";
    f.emit({ type: "extension_ui_request", method: "notify", notifyType: "info", message: result });
    await visible(view, "#extension-notice", result);
    const evidence = process.env.OMO_NOTICE_EVIDENCE;
    if (evidence) await Bun.write(join(evidence, "notice-initial-mobile.png"), await view.screenshot());
    f.setMessage("New snapshot with the same truncation state");
    f.emit({ type: "agent_settled" });
    await visible(view, "#messages article", "New snapshot with the same truncation state");

    await visible(view, "#extension-notice[data-exiting]", result, 8000);
    await visible(view, "#command-feedback-summary", "", 3000);
    await visible(view, "#snapshot-feedback-summary", "", 3000);
    expect(await view.evaluate(`document.querySelector("#extension-notice").hidden && document.querySelector("#transcript-status").hidden`)).toBe(true);
    expect(await view.evaluate(`document.querySelector("#transcript").getAttribute("aria-describedby")`)).toBe("transcript-status");
    expect(await view.evaluate(`(() => {
      const footer = document.querySelector(".composer-meta");
      if (!footer.querySelector("#snapshot-feedback-summary") || !footer.querySelector("#command-feedback-summary")) return false;
      if (footer.querySelector(":is(#command-mode, #command-picker)")) return false;
      const [snapshot, command] = ["#snapshot-feedback", "#command-feedback"].map(s => footer.querySelector(s).getBoundingClientRect());
      const bounds = footer.getBoundingClientRect();
      return snapshot.width > 0 && command.width > 0 &&
        Math.min(snapshot.bottom, command.bottom) > Math.max(snapshot.top, command.top) &&
        Math.min(snapshot.left, command.left) >= bounds.left && Math.max(snapshot.right, command.right) <= bounds.right;
    })()`)).toBe(true);
    if (evidence) await Bun.write(join(evidence, "notice-retained-mobile.png"), await view.screenshot());
    await view.evaluate(`document.querySelector("#command-feedback-summary").focus()`);
    await view.press("Enter");
    await visible(view, "#command-feedback[open] p", result);
    expect(await view.evaluate(`(() => {
      const receipt = document.querySelector("#command-feedback p").getBoundingClientRect();
      const composer = document.querySelector("#composer-shell").getBoundingClientRect();
      return receipt.bottom <= composer.top && receipt.left >= 0 && receipt.right <= innerWidth;
    })()`)).toBe(true);
    if (evidence) await Bun.write(join(evidence, "notice-open-mobile.png"), await view.screenshot());

    await view.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    f.emit({ type: "extension_ui_request", method: "notify", notifyType: "warning", message: "Command could not finish" });
    await visible(view, "#extension-notice.warning", "Command could not finish");
    expect(await view.evaluate(`document.querySelector("#command-feedback").hidden`)).toBe(true);
    f.setTranscript("unavailable");
    f.emit({ type: "agent_idle" });
    await visible(view, "#transcript-status[data-status=unavailable]");
    expect(await view.evaluate(`document.querySelector("#snapshot-feedback").hidden`)).toBe(true);
    await view.click("#open-navigation");
    await view.click(`#session-list .session-link[data-session="${sessions[1].id}"]`);
    await visible(view, "#messages article", "Other session");
    expect(await view.evaluate(`['#extension-notice', '#command-feedback', '#snapshot-feedback'].every(s => document.querySelector(s).hidden)`)).toBe(true);
    expect(f.posted).toEqual([]);
  } finally { f.close(); }
}, 20000);

test.skipIf(!chromium)("a failed settlement read catches up on the same stream without reloading or posting", async () => {
  const f = await fixture();
  try {
    using view = new Bun.WebView({ backend: { type: "chrome", url: false, path: chromium }, width: 1440, height: 900 });
    await seedOpenedSessions(view, f.url, [id]);
    await view.navigate(f.url);
    await visible(view, '#connection[data-state="online"]');
    await view.click(`#session-list .session-link[data-session="${id}"]`);
    await visible(view, "#messages article", "Initial authoritative snapshot");
    const before = f.reads.snapshots.length;
    f.setMessage("Final content missed on stream");
    f.failNextSnapshot();
    f.emit({ type: "agent_settled" });
    await visible(view, "#messages article", "Final content missed on stream", 5000);
    expect(f.reads.snapshots.slice(before)).toEqual([502, 200]);
    expect(f.replies).toEqual([200]);
    expect(f.posted).toEqual([]);
  } finally { f.close(); }
});

test.skipIf(!chromium)("a regular unsent draft survives reload without posting", async () => {
  const f = await fixture();
  try {
    using view = new Bun.WebView({ backend: { type: "chrome", url: false, path: chromium }, width: 1440, height: 900 });
    await seedOpenedSessions(view, f.url, [id]);
    await view.navigate(f.url);
    await visible(view, '#connection[data-state="online"]');
    await view.click(`#session-list .session-link[data-session="${id}"]`);
    await visible(view, "#messages article", "Initial authoritative snapshot");
    await view.evaluate(`(() => {
      const field = document.querySelector("#prompt");
      field.value = ${JSON.stringify(draft)};
      field.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await view.reload();
    await visible(view, "#messages article", "Initial authoritative snapshot");
    expect(await view.evaluate(`document.querySelector("#prompt").value`)).toBe(draft);
    await view.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
      const realNow = Date.now;
      Date.now = () => realNow() + 8 * 24 * 60 * 60 * 1000;
    ` });
    await view.reload();
    await visible(view, "#messages article", "Initial authoritative snapshot");
    expect(await view.evaluate(`document.querySelector("#prompt").value`)).toBe("");
    expect(f.posted).toEqual([]);
  } finally { f.close(); }
});

test.skipIf(!chromium)("an open conversation recovers after one gateway rejection without replaying writes", async () => {
  if (!chromium) throw new Error("Set OMO_HANDOFF_CHROMIUM to an isolated Chromium executable.");
  const f = await fixture();
  try {
    using view = new Bun.WebView({ backend: { type: "chrome", url: false, path: chromium }, width: 1440, height: 900 });
    const online = '#connection[data-state="online"]';
    const offline = '#connection[data-state="offline"]';
    await seedOpenedSessions(view, f.url, [id]);
    await view.navigate(f.url);
    await visible(view, online);
    await view.click(`#session-list .session-link[data-session="${id}"]`);
    await visible(view, "#messages article", "Initial authoritative snapshot");
    await view.click("#prompt");
    await view.evaluate(`(() => {
      const prompt = document.querySelector("#prompt");
      prompt.value = ${JSON.stringify(draft)};
      prompt.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await visible(view, "#send:not(:disabled)");

    // A native reconnect can open the transport before application state is reconciled.
    for (const attempt of [1, 2]) {
      const gate = Promise.withResolvers<void>();
      f.holdBootstrap(gate.promise);
      const text = `Authoritative snapshot after EOF ${attempt}`;
      f.disconnect(text);
      try {
        await visible(view, offline);
        await visible(view, '#connection[data-state="connecting"]');
        await visible(view, "#send:disabled");
        expect(f.replies).toEqual(Array.from({ length: attempt + 1 }, () => 200));
      } finally { gate.resolve(); }
      await visible(view, "#messages article", text);
      await visible(view, online);
    }
    console.info(`EOF control: SSE HTTP ${f.replies.join(", ")}; send disabled during reconciliation`);

    const recovered = "Authoritative snapshot after gateway rejection";
    f.disconnect(recovered, 503);
    await visible(view, offline);
    try {
      await visible(view, "#messages article", recovered, 6500);
    } finally {
      console.info(`Gateway phase: SSE HTTP ${f.replies.join(", ")}; POST ${f.posted.length}`);
    }
    await visible(view, online);
    expect(f.replies).toEqual([200, 200, 200, 503, 200]);

    f.engineOffline();
    await visible(view, "#banner-text", "Synthetic native engine offline");
    await visible(view, offline);
    await visible(view, "#send:disabled");
    expect(await view.evaluate(`({
      selection: [...document.querySelectorAll("#session-list .session-link[aria-current=true]")].map(row => row.dataset.session),
      draft: document.querySelector("#prompt").value,
    })`)).toEqual({ selection: [id], draft });
    expect(f.posted).toEqual([]);
    console.info(`Engine phase: offline on an open SSE stream; POST ${f.posted.length}`);
  } finally { f.close(); }
}, 25000);

async function openWithDraft(view: Bun.WebView, url: string) {
  await seedOpenedSessions(view, url, [id]);
  await view.navigate(url);
  await visible(view, '#connection[data-state="online"]');
  await view.click(`#session-list .session-link[data-session="${id}"]`);
  await visible(view, "#messages article", "Initial authoritative snapshot");
  await view.click("#prompt");
  await view.evaluate(`(() => {
    const prompt = document.querySelector("#prompt");
    prompt.value = ${JSON.stringify(draft)};
    prompt.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await visible(view, "#send:not(:disabled)");
}

async function expectUnsentDraft(view: Bun.WebView) {
  expect(await view.evaluate(`({
    selection: document.querySelector("#session-list .session-link[aria-current=true]")?.dataset.session,
    draft: document.querySelector("#prompt").value,
  })`)).toEqual({ selection: id, draft });
}

async function expectReadArrival(arrived: Promise<void>, message: string) {
  const deadline = Promise.withResolvers<void>();
  const timer = setTimeout(() => deadline.reject(new Error(message)), 4500);
  try { await Promise.race([arrived, deadline.promise]); }
  finally { clearTimeout(timer); }
}

test.skipIf(!chromium)("scopes incomplete transcript to the current binding without losing live content or draft", async () => {
  if (!chromium) throw new Error("Set OMO_HANDOFF_CHROMIUM to an isolated Chromium executable.");
  const f = await fixture();
  try {
    using view = new Bun.WebView({ backend: { type: "chrome", url: false, path: chromium }, width: 1440, height: 900 });
    f.setTranscript("unavailable");
    await seedOpenedSessions(view, f.url, [id]);
    await view.navigate(f.url);
    await visible(view, '#connection[data-state="online"]');
    await view.click(`#session-list .session-link[data-session="${id}"]`);
    await visible(view, '#transcript-status[data-status="unavailable"]');
    await visible(view, "#prompt:not(:disabled)");
    await view.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    expect(await view.evaluate('document.querySelector("#no-messages").getClientRects().length')).toBe(0);
    if (transcriptEvidence) {
      if (await view.evaluate('document.querySelector("#details-dialog").open')) await view.click("#details-button");
      await Bun.write(`${transcriptEvidence}/web-unavailable.png`, await view.screenshot());
    }
    await view.evaluate(`(() => {
      const prompt = document.querySelector("#prompt");
      prompt.value = ${JSON.stringify(draft)};
      prompt.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    const liveText = "First live message after unreadable history";
    f.emit({ type: "message_end", message: { role: "assistant", timestamp: 3, content: liveText } });
    await visible(view, "#messages article", liveText);
    // A settled refresh still has no history; an event observed on this binding survives it.
    f.setContextPercent(32);
    f.emit({ type: "agent_settled" });
    await visible(view, "#context-usage", "32%");
    await visible(view, "#messages article", liveText);
    f.emit({ type: "session_replaced" });
    await view.evaluate(`new Promise(resolve => {
      const read = () => {
        if (document.querySelector("#messages").textContent.includes(${JSON.stringify(liveText)})) return;
        observer.disconnect(); resolve(true);
      };
      const observer = new MutationObserver(read);
      observer.observe(document.querySelector("#messages"), { childList: true, subtree: true, characterData: true }); read();
    })`);
    await visible(view, '#transcript-status[data-status="unavailable"]');
    await expectUnsentDraft(view);
    f.setTranscript("truncated");
    f.emit({ type: "agent_idle" });
    await visible(view, '#transcript-status[data-status="truncated"]');
    await visible(view, "#messages article", "Initial authoritative snapshot");
    expect(await view.evaluate(`(() => {
      const scroller = document.querySelector("#transcript");
      scroller.scrollTop = scroller.scrollHeight;
      const rect = document.querySelector("#transcript-status").getBoundingClientRect();
      return scroller.scrollTop > 0 && rect.top >= 0 && rect.bottom <= innerHeight;
    })()`)).toBe(true);
    if (transcriptEvidence) await Bun.write(`${transcriptEvidence}/web-truncated.png`, await view.screenshot());
    f.setTranscript(undefined);
    f.emit({ type: "agent_idle" });
    await view.evaluate(`new Promise(resolve => {
      const notice = document.querySelector("#transcript-status");
      const read = () => { if (notice.hidden) { observer.disconnect(); resolve(true); } };
      const observer = new MutationObserver(read);
      observer.observe(notice, { attributes: true }); read();
    })`);
    await expectUnsentDraft(view);
    expect(f.posted).toEqual([]);
  } finally { f.close(); }
}, 15000);

for (const status of [502, 409]) test.skipIf(!chromium)(`parent audit: retries catchup HTTP ${status} on the same open stream`, async () => {
  if (!chromium) throw new Error("Set OMO_HANDOFF_CHROMIUM to an isolated Chromium executable.");
  const fresh = "Fresh snapshot on the unchanged stream";
  const arrived = Promise.withResolvers<void>();
  const respond = Promise.withResolvers<void>();
  const f = await fixture((_id, text) => {
    if (text !== fresh) return Promise.resolve();
    arrived.resolve();
    return respond.promise;
  });
  try {
    using view = new Bun.WebView({ backend: { type: "chrome", url: false, path: chromium }, width: 1440, height: 900 });
    await openWithDraft(view, f.url);
    f.failNextSnapshot(status);
    f.disconnect(fresh);
    await visible(view, '#connection[data-state="offline"]');
    await visible(view, "#send:disabled");
    await expectReadArrival(arrived.promise, `No second catchup GET on the open stream after HTTP ${status}`);
    await visible(view, "#send:disabled");
    await visible(view, "#messages article", "Initial authoritative snapshot");
    await expectUnsentDraft(view);
    expect(f.reads.snapshots).toEqual([200, status, 200]);
    const [, failedAt, retriedAt] = f.snapshotTimes;
    if (failedAt === undefined || retriedAt === undefined) throw new Error("Missing catchup GET timestamps");
    expect(retriedAt - failedAt).toBeGreaterThanOrEqual(250);
    expect(retriedAt - failedAt).toBeLessThan(1500);

    respond.resolve();
    await visible(view, "#messages article", fresh);
    await visible(view, "#send:not(:disabled)");
    await expectUnsentDraft(view);
    const settledReads = structuredClone(f.reads);
    // An idle stream must not leave the recovery timer polling.
    await Bun.sleep(2200);
    expect(f.reads).toEqual(settledReads);
    expect(f.replies).toEqual([200, 200]);
    expect(f.posted).toEqual([]);
  } finally {
    console.info(`Parent audit snapshot: SSE HTTP ${f.replies.join(", ")}; ready/GET trace ${JSON.stringify(f.reads)}; POST ${f.posted.length}`);
    respond.resolve();
    f.close();
  }
}, 25000);

test.skipIf(!chromium)("transport recovery retries bootstrap on the same reopened stream", async () => {
  if (!chromium) throw new Error("Set OMO_HANDOFF_CHROMIUM.");
  const f = await fixture();
  try {
    using view = new Bun.WebView({ backend: { type: "chrome", url: false, path: chromium }, width: 1440, height: 900 });
    await openWithDraft(view, f.url);
    f.failNextBootstrap();
    const fresh = "Authoritative conversation after bootstrap retry";
    f.disconnect(fresh);
    await visible(view, "#banner-text", "Synthetic bootstrap refusal");
    await visible(view, "#send:disabled");
    await visible(view, "#messages article", "Initial authoritative snapshot");
    await expectUnsentDraft(view);
    await visible(view, "#messages article", fresh, 6500);
    await visible(view, "#send:not(:disabled)");
    await expectUnsentDraft(view);
    await Bun.sleep(2300);
    expect(f.reads.bootstrap).toEqual([200, 502, 200]);
    expect(f.reads.snapshots).toEqual([200, 200]);
    expect(f.replies).toEqual([200, 200]);
    expect(f.posted).toEqual([]);
  } finally {
    console.info(`Reopened bootstrap: SSE ${f.replies}; bootstrap ${f.reads.bootstrap}; snapshot ${f.reads.snapshots}; POST ${f.posted.length}`);
    f.close();
  }
}, 20000);

test.skipIf(!chromium)("transport recovery retries the first bootstrap without user intervention", async () => {
  if (!chromium) throw new Error("Set OMO_HANDOFF_CHROMIUM.");
  const f = await fixture();
  try {
    f.failNextBootstrap();
    using view = new Bun.WebView({ backend: { type: "chrome", url: false, path: chromium }, width: 1440, height: 900 });
    await view.navigate(f.url);
    await visible(view, "#banner-text", "Synthetic bootstrap refusal");
    await visible(view, '#connection[data-state="online"]', "", 6500);
    expect(f.reads.bootstrap).toEqual([502, 200]);
    expect(f.replies).toEqual([200]);
    expect(f.posted).toEqual([]);
  } finally {
    console.info(`First bootstrap: SSE ${f.replies}; bootstrap ${f.reads.bootstrap}; POST ${f.posted.length}`);
    f.close();
  }
}, 15000);

test.skipIf(!chromium)("a browser refresh restores the selected session without a write", async () => {
  if (!chromium) throw new Error("Set OMO_HANDOFF_CHROMIUM.");
  const f = await fixture();
  try {
    using view = new Bun.WebView({ backend: { type: "chrome", url: false, path: chromium }, width: 1440, height: 900 });
    await openWithDraft(view, f.url);
    await view.navigate(f.url);
    await visible(view, "#messages article", "Initial authoritative snapshot");
    await visible(view, '#connection[data-state="online"]');
    expect(f.reads.snapshots).toEqual([200, 200]);
    expect(f.posted).toEqual([]);
  } finally { f.close(); }
}, 12500);

test.skipIf(!chromium)("transport recovery replaces a silently stalled stream even if SSE comments still arrive", async () => {
  if (!chromium) throw new Error("Set OMO_HANDOFF_CHROMIUM.");
  const f = await fixture();
  try {
    using view = new Bun.WebView({ backend: { type: "chrome", url: false, path: chromium }, width: 1440, height: 900 });
    await openWithDraft(view, f.url);
    const fresh = "Authoritative conversation after silent stall";
    f.stall(fresh);
    await visible(view, "#messages article", fresh, 22000);
    await visible(view, "#send:not(:disabled)");
    await expectUnsentDraft(view);
    expect(f.replies).toEqual([200, 200]);
    expect(f.reads.snapshots).toEqual([200, 200]);
    expect(f.posted).toEqual([]);
  } finally {
    console.info(`Silent stall: SSE ${f.replies}; bootstrap ${f.reads.bootstrap}; snapshot ${f.reads.snapshots}; POST ${f.posted.length}`);
    f.close();
  }
}, 65000);

test.skipIf(!chromium)("transport recovery stops on HTTP 401 and only resumes on explicit retry", async () => {
  if (!chromium) throw new Error("Set OMO_HANDOFF_CHROMIUM.");
  const f = await fixture();
  try {
    using view = new Bun.WebView({ backend: { type: "chrome", url: false, path: chromium }, width: 1440, height: 900 });
    await openWithDraft(view, f.url);
    f.setBootstrapStatus(401);
    const fresh = "Authoritative conversation after explicit retry";
    f.disconnect(fresh, 401);
    await visible(view, "#banner-text", "需要认证", 6500);
    await visible(view, '#connection[data-state="offline"]');
    await visible(view, "#send:disabled");
    await Bun.sleep(2300);
    expect(f.reads.bootstrap).toEqual([200, 401]);
    expect(f.replies).toEqual([200, 401]);
    await expectUnsentDraft(view);
    f.setBootstrapStatus(200);
    await view.click("#retry");
    await visible(view, "#messages article", fresh);
    await visible(view, "#send:not(:disabled)");
    await expectUnsentDraft(view);
    expect(f.posted).toEqual([]);
  } finally {
    console.info(`Authentication: SSE ${f.replies}; bootstrap ${f.reads.bootstrap}; snapshot ${f.reads.snapshots}; POST ${f.posted.length}`);
    f.close();
  }
}, 18000);

test("production SSE sends a browser-observable heartbeat over HTTP", async () => {
  const root = await mkdtemp(join(tmpdir(), "omo-web-sse-"));
  try {
    const app = await startApp({ dataDir: join(root, "store"), cliAgentDir: join(root, "agent"),
      workspaces: [root], port: 0, engineCommand: [process.execPath, fromRoot("test/engine-fixture.ts")] });
    try {
      const response = await fetch(new URL("/api/events", app.url), { signal: AbortSignal.timeout(19_000) });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toStartWith("text/event-stream");
      expect(response.headers.get("x-accel-buffering")).toBe("no");
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
      try {
        let buffer = "";
        let ready = false;
        let retry = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) throw new Error("SSE closed before its first heartbeat");
          buffer += value;
          for (let split = buffer.indexOf("\n\n"); split >= 0; split = buffer.indexOf("\n\n")) {
            const frame = buffer.slice(0, split);
            buffer = buffer.slice(split + 2);
            if (frame.startsWith("retry:")) { retry = frame; continue; }
            if (frame.startsWith("event: omo\ndata: ")) {
              ready ||= JSON.parse(frame.slice("event: omo\ndata: ".length)).type === "ready";
              continue;
            }
            console.info(`Production SSE: HTTP ${response.status}, ready=${ready}, liveness=${frame.split("\n")[0]}`);
            expect(ready).toBe(true);
            expect(retry).toBe("retry: 500");
            expect(frame).toBe("event: heartbeat\ndata: {}");
            return;
          }
        }
      } finally { await reader.cancel().catch(() => {}); }
    } finally { await app.stop(); }
  } finally { await rm(root, { recursive: true, force: true }); }
}, 25000);

test.skipIf(!chromium)("parent audit: reconciles engine readiness missed during a transport gap", async () => {
  if (!chromium) throw new Error("Set OMO_HANDOFF_CHROMIUM to an isolated Chromium executable.");
  const fresh = "Fresh snapshot after engine became ready in the gap";
  const arrived = Promise.withResolvers<void>();
  const respond = Promise.withResolvers<void>();
  const f = await fixture((_id, text) => {
    if (text !== fresh) return Promise.resolve();
    arrived.resolve();
    return respond.promise;
  });
  try {
    using view = new Bun.WebView({ backend: { type: "chrome", url: false, path: chromium }, width: 1440, height: 900 });
    await openWithDraft(view, f.url);
    const offline = '#connection[data-state="offline"]';
    const engineOfflineRead = f.nextSessionsRead();
    f.engineOffline();
    await visible(view, "#banner-text", "Synthetic native engine offline");
    await expectReadArrival(engineOfflineRead, "No session-list GET after the offline engine event");
    const offlineReopenRead = f.nextSessionsRead();
    f.disconnect("Engine remains offline across the first gap");
    await expectReadArrival(offlineReopenRead, "No session-list GET after reopening with the engine still offline");
    await visible(view, offline);
    await visible(view, "#send:disabled");
    await visible(view, "#banner-text", "Synthetic native engine offline");
    expect(f.reads.ready).toEqual([true, false]);
    expect(f.reads.snapshots).toEqual([200]);

    f.disconnect(fresh);
    f.engineReadyDuringGap();
    await expectReadArrival(arrived.promise, "ready announced online after the gap, but no authoritative snapshot GET arrived");
    await visible(view, '#connection[data-state="connecting"]');
    await visible(view, "#send:disabled");
    await visible(view, "#messages article", "Initial authoritative snapshot");
    await expectUnsentDraft(view);
    respond.resolve();
    await visible(view, "#messages article", fresh);
    await visible(view, "#send:not(:disabled)");
    await expectUnsentDraft(view);
    expect(f.replies).toEqual([200, 200, 200]);
    expect(f.reads.ready).toEqual([true, false, true]);
    expect(f.reads.snapshots).toEqual([200, 200]);
    expect(f.posted).toEqual([]);
  } finally {
    console.info(`Parent audit engine: SSE HTTP ${f.replies.join(", ")}; ready/GET trace ${JSON.stringify(f.reads)}; POST ${f.posted.length}`);
    respond.resolve();
    f.close();
  }
}, 25000);

test.skipIf(!chromium)("retryable EOFs let the opening snapshot render before reconciling the latest gap", async () => {
  if (!chromium) throw new Error("Set OMO_HANDOFF_CHROMIUM to an isolated Chromium executable.");
  const requests: string[] = [];
  const gates = Array.from({ length: 6 }, () => ({
    arrived: Promise.withResolvers<void>(),
    respond: Promise.withResolvers<void>(),
  }));
  const [opening, catchup, latest, oldSelection, otherOpening, otherCatchup] = gates;
  if (!opening || !catchup || !latest || !oldSelection || !otherOpening || !otherCatchup) throw new Error("Missing snapshot gates");
  const original = "Initial authoritative snapshot";
  const first = "Snapshot epoch 1";
  const second = "Snapshot epoch 2";
  const third = "Snapshot epoch 3";
  const fourth = "Snapshot epoch 4";
  const f = await fixture((_sessionId, text) => {
    const gate = gates[requests.length];
    requests.push(text);
    if (!gate) throw new Error(`Unexpected snapshot: ${text}`);
    gate.arrived.resolve();
    return gate.respond.promise;
  });
  try {
    using view = new Bun.WebView({ backend: { type: "chrome", url: false, path: chromium }, width: 1440, height: 900 });
    const row = `#session-list .session-link[data-session="${id}"]`;
    const openFileSession = async (historyId: string) => {
      await view.click("#cli-history-button");
      await view.click(`#cli-history-tree button[data-directory=${JSON.stringify(cwd)}]`);
      const file = `#cli-history-list button[data-history="${historyId}"]`;
      await visible(view, file);
      await view.click(file);
      await visible(view, "#cli-history-messages article", "Saved local transcript");
      await visible(view, "#cli-history-resume:not(:disabled)");
      await view.click("#cli-history-resume");
    };
    const online = '#connection[data-state="online"]';
    const connecting = '#connection[data-state="connecting"]';
    const article = "#messages article";
    const reopen = async (text: string) => {
      f.disconnect(text);
      await visible(view, '#connection[data-state="offline"]');
      await visible(view, connecting);
      // The bootstrap payload names its authority epoch; the row proves the app processed it.
      await visible(view, row, text);
    };
    const editDraft = () => view.evaluate(`(() => {
      const prompt = document.querySelector("#prompt");
      prompt.value = ${JSON.stringify(draft)};
      prompt.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    const checkDraft = async (text: string) => {
      expect(await view.evaluate('document.querySelector("#prompt").value')).toBe(text);
      expect(f.posted).toEqual([]);
    };

    await view.navigate(f.url);
    await visible(view, online);
    await openFileSession(journals[0].id);
    await opening.arrived.promise;
    await reopen(first);
    await reopen(second);
    expect(f.replies).toEqual([200, 200, 200]);

    opening.respond.resolve();
    try {
      await visible(view, article, original);
    } finally {
      console.info(`Slow open after two EOFs: SSE HTTP ${f.replies.join(", ")}; snapshot GETs ${JSON.stringify(requests)}; POST ${f.posted.length}`);
    }
    await catchup.arrived.promise;
    expect(requests).toEqual([original, second]);
    await editDraft();
    await visible(view, "#send:disabled");
    await checkDraft(draft);

    // A gap during the catchup GET requires another read after that GET has settled.
    await reopen(third);
    catchup.respond.resolve();
    await visible(view, article, second);
    await latest.arrived.promise;
    expect(requests).toEqual([original, second, third]);
    await visible(view, connecting);
    await visible(view, "#send:disabled");
    await checkDraft(draft);
    latest.respond.resolve();
    await visible(view, "#send:not(:disabled)");
    await visible(view, article, third);
    await checkDraft(draft);

    // A held read from the abandoned view must neither overwrite the new view nor unblock it.
    await reopen(fourth);
    await oldSelection.arrived.promise;
    const otherId = sessions[1].id;
    const other = `#session-list .session-link[data-session="${otherId}"]`;
    expect(await view.evaluate(`document.querySelector(${JSON.stringify(other)}) === null`)).toBe(true);
    await openFileSession(journals[1].id);
    await otherOpening.arrived.promise;
    otherOpening.respond.resolve();
    await visible(view, article, "Other session");
    await otherCatchup.arrived.promise;
    oldSelection.respond.resolve();
    await editDraft();
    await visible(view, connecting);
    await visible(view, "#send:disabled");
    await visible(view, `${other}[aria-current=true]`);
    await checkDraft(draft);
    otherCatchup.respond.resolve();
    await visible(view, "#send:not(:disabled)");
    await visible(view, article, "Other session");
    await checkDraft(draft);
    expect(requests).toEqual([original, second, third, fourth, "Other session", "Other session"]);
    console.info(`Latest gap and selection: ${JSON.stringify(requests)}; POST ${f.posted.length}`);
  } finally {
    for (const { respond } of gates) respond.resolve();
    f.close();
  }
}, 25000);
