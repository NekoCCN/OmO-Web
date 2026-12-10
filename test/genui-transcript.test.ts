import { expect, test } from "bun:test";
import { BoundedMessagesFrame } from "../src/bounded-messages.ts";
import { browserEvent, record, transcriptMessage } from "../src/protocol.ts";
import type { WireObject } from "../src/protocol.ts";
import { projectTranscriptRow, TranscriptCache } from "../src/transcript-pages.ts";
import type { Transcript } from "../src/web/transcript.ts";
import { catalog } from "./genui-catalog-fixture.ts";

const id = "genui-fixture";
const toolName = "render_genui";
const literal = '<img src="/unexpected" onerror="alert(1)"> https://example.invalid/';
const surface = {
  version: 1,
  title: "Release checkpoint",
  summary: "Review the staged release before moving on.",
  blocks: [
    { type: "text", text: `The output is plain text. ${literal}` },
    { type: "table", columns: ["Check", "State", "Evidence", "Distribution", "Next step"],
      rows: [["Bundle", "Passed", "Build output reviewed", "Preview channel", "Review release notes"],
        ["Install", "Pending", "Clean install not yet run", "Package registry", "Check the installed version"]] },
    { type: "progress", label: "Checks complete", value: 2, max: 4 },
    { type: "choices", label: "Next action", options: ["Review release notes", "Wait for checks"] },
  ],
};
const receipt = {
  content: [{ type: "text", text: "Readable text fallback" }],
  details: { genui: surface, privateExtensionField: "not for the browser" },
};
const persisted = { role: "toolResult", toolCallId: id, toolName, isError: false, ...receipt };
const final = { type: "tool_execution_end", toolCallId: id, toolName, isError: false, result: receipt };

function snapshotMessages(messages: WireObject[]): WireObject[] {
  const cache = new TranscriptCache();
  try {
    const capture = cache.begin("fixture-session", () => {}, async () => {});
    const frame = new BoundedMessagesFrame(id, "web", row => capture.append(row));
    frame.write(JSON.stringify({ id, type: "response", command: "get_messages", success: true, data: { messages } }));
    const history = frame.finish();
    if (record(history.data).historyOmitted === true) capture.markOmitted();
    const page = capture.page(undefined, { session: { id: "fixture-session" }, state: {} });
    cache.commit(capture);
    return page.messages;
  } finally {
    cache.stop();
  }
}

test("restores a Native GenUI result through the bounded get_messages snapshot", () => {
  const call = { role: "assistant", content: [{ type: "toolCall", name: toolName, id }] };
  const [restoredCall, restoredResult, failedResult] = snapshotMessages([call, persisted,
    { ...persisted, toolCallId: "failed-call", isError: true }]);
  expect(restoredCall).toEqual(call);
  expect(restoredResult?.genui).toEqual(surface);
  expect(restoredResult?.content).toEqual(receipt.content);
  expect(restoredResult).not.toHaveProperty("details");
  expect(failedResult?.isError).toBe(true);
  expect(failedResult).not.toHaveProperty("genui");
  expect(failedResult).not.toHaveProperty("details");
});

test("replays the expanded v2 catalog through both final events and bounded history", () => {
  const details = { genui: catalog };
  const [restored] = snapshotMessages([{ ...persisted, details }]);
  const live = browserEvent({ ...final, result: { ...receipt, details } });
  expect(restored?.genui).toEqual(catalog);
  expect(record(live?.result).genui).toEqual(catalog);
});

test("releases only bounded, attributed GenUI metadata on successful final and persisted receipts", () => {
  for (const row of [transcriptMessage(persisted), projectTranscriptRow(persisted, "cursor")?.row,
    record(browserEvent(final)?.result), record(browserEvent({ type: "message_end", message: persisted })?.message)]) {
    expect(row?.genui).toEqual(surface);
    expect(row?.content).toEqual(receipt.content);
    expect(row).not.toHaveProperty("details");
  }
  const nested = (fields: Record<string, unknown>) => ({ ...final, result: { ...receipt, ...fields } });
  for (const event of [
    { ...final, type: "tool_execution_start" }, { ...final, type: "tool_execution_update" },
    { ...final, result: undefined, partialResult: receipt }, { ...final, isError: true }, { ...final, isError: undefined },
    { ...final, toolName: "another_tool" }, { ...final, toolCallId: "" }, { ...final, partial: true },
    nested({ role: "assistant" }), nested({ toolCallId: "different-id" }), nested({ toolName: "another_tool" }),
    nested({ isError: true }), nested({ truncated: true }), nested({ errorMessage: "failed" }),
  ]) expect(record(browserEvent(event)?.result).genui).toBeUndefined();
  for (const type of ["message_start", "message_update"])
    expect(record(browserEvent({ type, message: persisted })?.message).genui).toBeUndefined();
  for (const fields of [
    { role: "assistant" }, { isError: true }, { isError: undefined }, { toolName: "Render_genui" },
    { toolCallId: "x".repeat(257) }, { errorMessage: "failed" }, { partial: true }, { truncated: true },
    { details: undefined, genui: surface }, { content: [] },
    { details: { genui: { ...surface, extra: true } } },
    { details: { genui: { ...surface, blocks: [{ type: "table", columns: ["A", "B"], rows: [["A"]] }] } } },
    { details: { genui: { ...surface, blocks: Array(3).fill({ type: "text", text: "界".repeat(1900) }) } } },
  ]) expect(transcriptMessage({ ...persisted, ...fields })?.genui).toBeUndefined();
});

test("round-trips the private Native tool output at the exact UTF-8 surface ceiling", async () => {
  const url = new URL("../native/web-genui.mjs", import.meta.url);
  const { default: register } = await import(url.href) as { default: (api: {
    registerTool: (tool: { name: string; execute: (id: string, input: unknown) => Promise<typeof receipt> }) => void;
  }) => void };
  const blocks = Array.from({ length: 4 }, () => ({ type: "text", text: "界".repeat(1300) }));
  const tail = { type: "text", text: "" };
  const payload = { ...surface, blocks: [...blocks, tail] };
  tail.text = "x".repeat(16 * 1024 - new TextEncoder().encode(JSON.stringify(payload)).length);
  const tools: Parameters<Parameters<typeof register>[0]["registerTool"]>[] = [];
  register({ registerTool: (...args) => tools.push(args) });
  const tool = tools[0]?.[0];
  expect(tool?.name).toBe(toolName);
  const output = await tool.execute(id, payload);
  expect(record(browserEvent({ ...final, result: output })?.result).genui).toEqual(payload);
  expect(transcriptMessage({ ...persisted, ...output })?.genui).toEqual(payload);
  tail.text += "x";
  expect(record(browserEvent({ ...final, result: { ...receipt, details: { genui: payload } } })?.result).genui).toBeUndefined();
});

test("projects only attributed Native v2 receipts, keeping a readable capped fallback through history", async () => {
  const url = new URL("../native/web-genui.mjs", import.meta.url);
  const { default: register } = await import(url.href) as { default: (api: {
    registerTool: (tool: { execute: (id: string, input: unknown) => Promise<{
      content: readonly { type: string; text: string }[]; details: { genui: unknown };
    }> }) => void;
  }) => void };
  const categories = Array.from({ length: 32 }, (_, i) => `District ${i} ${"区".repeat(37)}`);
  const payload = { version: 2, title: "Check dashboard", summary: "Regional results", blocks: [
    { type: "metrics", items: [{ label: "Checks passed", value: 8, detail: "Of ten" }] },
    { type: "form", id: "config", title: "Filter", submitLabel: "Add to draft", fields: [
      { type: "toggle", id: "verify", label: "Verify again", default: false },
    ] },
    { type: "section", id: "notes", title: "Notes", blocks: [{ type: "text", text: "Static review notes" }] },
    { type: "chart", chart: "bar", title: "Results by district", categories,
      series: ["Pass", "Review", "Pending", "Skipped"].map(label => ({ label, values: categories.map((_, i) => i) })) },
    { type: "text", text: "界".repeat(2000) },
  ] };
  const tools: Parameters<Parameters<typeof register>[0]["registerTool"]>[0][] = [];
  register({ registerTool: tool => tools.push(tool) });
  const output = await tools[0].execute(id, payload);
  const fallback = output.content[0]?.text ?? "";
  expect(output.content).toEqual([{ type: "text", text: fallback }]);
  expect(fallback).toContain("Checks passed: 8 — Of ten");
  expect(fallback).toContain("Verify again: false");
  expect(fallback).toContain("Static review notes");
  expect(fallback).toContain(`Pass: ${categories[0]} 0`);
  expect(fallback).toContain("[More data in the GenUI card]");
  expect(fallback).not.toContain("\ufffd");
  expect(new TextEncoder().encode(fallback).length).toBeLessThanOrEqual(16 * 1024);
  expect(output.details.genui).toEqual(payload);

  const result = { ...persisted, ...output };
  const [restored] = snapshotMessages([result]);
  expect(restored?.genui).toEqual(payload);
  expect(restored?.content).toEqual(output.content);
  expect(restored).not.toHaveProperty("details");
  expect(record(browserEvent({ ...final, result: output })?.result).genui).toEqual(payload);
  expect(record(browserEvent({ ...final, toolName: "send_file", result: output })?.result).genui).toBeUndefined();
  expect(record(browserEvent({ ...final, result: { ...output, toolCallId: "different" } })?.result).genui).toBeUndefined();
  expect(transcriptMessage({ ...result, isError: true })?.genui).toBeUndefined();
  expect(transcriptMessage({ ...result, content: [] })?.genui).toBeUndefined();
  await expect(tools[0].execute(id, { ...payload, actions: [{ type: "submit" }] })).rejects.toThrow(/GenUI/);
});

const chrome = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");

test.skipIf(!chrome || typeof Bun.WebView !== "function")("replays GenUI in Chromium without executing markup or sending a choice", async () => {
  const bundle = await Bun.build({ entrypoints: ["src/web/transcript.ts"], target: "browser" });
  const script = bundle.outputs[0];
  if (!bundle.success || !script) throw new Error("Transcript browser fixture did not bundle");
  const requests: string[] = [];
  using server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/transcript.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
    if (["/styles.css", "/workbench.css", "/tool-ledger.css"].includes(path))
      return new Response(Bun.file(`public${path}`));
    if (path !== "/") {
      if (path !== "/favicon.ico") requests.push(`${request.method} ${path}`);
      return new Response(null, { status: 404 });
    }
    return new Response(`<!doctype html><html lang="en" data-theme="light"><meta name="viewport" content="width=device-width,initial-scale=1">
      <link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/workbench.css"><link rel="stylesheet" href="/tool-ledger.css">
      <main id="transcript" class="transcript" tabindex="-1"><div id="messages"></div><p hidden></p></main>
      <form><textarea aria-label="Draft">Existing draft</textarea><button>Send</button></form>
      <script type="module">import { Transcript } from "/transcript.js"; window.Transcript = Transcript;</script>`,
    { headers: { "Content-Type": "text/html; charset=utf-8" } });
  } });
  await using browser = new Bun.WebView({ backend: { type: "chrome", path: chrome ?? undefined, url: false }, width: 1000, height: 740 });
  await browser.navigate(server.url.href);
  await browser.evaluate(`window.Transcript ? true : new Promise(resolve => addEventListener("load", () => resolve(true), { once: true }))`);
  const ready = "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))";
  type DownloadKind = ConstructorParameters<typeof Transcript>[4];
  const mount = (kind?: DownloadKind) => browser.evaluate(`(() => {
    window.view?.reset();
    window.attempts = [];
    window.sends = 0;
    window.acceptDraft = true;
    const form = document.querySelector("form");
    form.onsubmit = event => { window.sends++; event.preventDefault(); };
    form.querySelector("textarea").value = "Existing draft";
    window.view = new window.Transcript(document.querySelector("#messages"), document.querySelector("main"),
      document.querySelector("main p"), false, ${JSON.stringify(kind)}, undefined, (sessionId, visibleSelection) => {
        window.attempts.push([sessionId, visibleSelection]);
        if (!window.acceptDraft || sessionId !== "fixture-session") return false;
        form.querySelector("textarea").value += "\\n" + visibleSelection;
        return true;
      });
  })()`);
  const call = { key: "call", message: { role: "assistant", content: [{ type: "toolCall", name: toolName, id }] } };
  const paint = async (result?: ReturnType<typeof record>, trace?: ReturnType<typeof record>, session = "fixture-session", origin = call) => {
    const entries = result ? [origin, { key: `result:${id}`, message: result }] : [origin];
    await browser.evaluate(`window.view.render(${JSON.stringify(entries)}, "", new Map(${JSON.stringify(trace ? [[id, trace]] : [])}),
      false, undefined, undefined, ${JSON.stringify(session)})`);
    await browser.evaluate(ready);
  };
  const cardCount = () => browser.evaluate('document.querySelectorAll(".genui-card").length');
  const projected = record(browserEvent(final)?.result);
  const liveTrace = { id, name: toolName, stage: "done", genui: projected.genui, output: projected.content };
  await mount("web");
  await paint(undefined, { ...liveTrace, stage: "running", genui: surface });
  expect(await cardCount()).toBe(0);
  await paint(undefined, liveTrace);
  expect(await cardCount()).toBe(1);
  expect(await browser.evaluate(`(() => {
    const card = document.querySelector(".genui-card");
    return { markup: !!card.querySelector("a, img, iframe, script, [href], [src], [onclick]"),
      literal: card.textContent.includes(${JSON.stringify(literal)}),
      heading: card.querySelector("h3").textContent, headers: card.querySelectorAll('th[scope="col"]').length,
      progress: [card.querySelector("progress").value, card.querySelector("progress").max],
      options: card.querySelectorAll('fieldset button[type="button"]').length };
  })()`)).toEqual({ markup: false, literal: true, heading: surface.title, headers: 5, progress: [2, 4], options: 2 });
  await browser.evaluate(`(() => {
    window.selected = document.querySelector(".genui-card button");
    window.originalCardId = window.selected.closest(".genui-card").id;
    window.originalWidth = window.selected.getBoundingClientRect().width;
    window.selected.focus();
  })()`);
  await browser.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
  await browser.cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await paint(record(transcriptMessage(persisted)), liveTrace);
  expect(await browser.evaluate(`({ same: document.querySelector(".genui-card button") === window.selected,
    idAndWidth: !!window.originalCardId && window.selected.closest(".genui-card").id === window.originalCardId &&
      window.selected.getBoundingClientRect().width === window.originalWidth,
    focused: document.activeElement === window.selected, pressed: window.selected.getAttribute("aria-pressed"),
    draft: document.querySelector("textarea").value, attempts: window.attempts, sends: window.sends })`)).toEqual({
    same: true, idAndWidth: true, focused: true, pressed: "true", draft: "Existing draft\nReview release notes",
    attempts: [["fixture-session", "Review release notes"]], sends: 0,
  });
  const style = async (theme: string, width: number) => {
    await browser.resize(width, 740);
    await browser.evaluate(`(() => { document.documentElement.dataset.theme = ${JSON.stringify(theme)}; return document.fonts.ready.then(() => true); })()`);
    await browser.evaluate(ready);
    const result = await browser.evaluate<{ overflow: boolean; tableOverflow: boolean; target: number; color: string }>(`(() => {
      const card = document.querySelector(".genui-card"), table = card.querySelector(".markdown-table");
      return { overflow: document.documentElement.scrollWidth > innerWidth, tableOverflow: table.scrollWidth > table.clientWidth,
        target: card.querySelector("button").getBoundingClientRect().height, color: getComputedStyle(card).backgroundColor };
    })()`);
    const evidence = process.env.OMO_GENUI_EVIDENCE;
    if (evidence) await Bun.write(`${evidence}/${theme}-${width}.png`, await browser.screenshot());
    return result;
  };
  const light = await style("light", 1000);
  const dark = await style("dark", 320);
  expect(light.overflow).toBe(false);
  expect(dark).toMatchObject({ overflow: false, tableOverflow: true });
  expect(dark.target).toBeGreaterThanOrEqual(44);
  expect(dark.color).not.toEqual(light.color);
  await browser.evaluate(`(() => { window.acceptDraft = false; document.querySelectorAll(".genui-card button")[1].click(); })()`);
  expect(await browser.evaluate(`({ pressed: [...document.querySelectorAll(".genui-card button")].map(button => button.getAttribute("aria-pressed")),
    draft: document.querySelector("textarea").value, attempts: window.attempts, sends: window.sends })`)).toEqual({
    pressed: ["true", "false"], draft: "Existing draft\nReview release notes",
    attempts: [["fixture-session", "Review release notes"], ["fixture-session", "Wait for checks"]], sends: 0,
  });
  await browser.evaluate('document.querySelector(".tool-details").open = true');
  expect(await browser.evaluate('document.querySelector(".tool-output").innerText')).toBe("Readable text fallback");
  await mount("web");
  const message = record(snapshotMessages([call.message, persisted])[1]);
  await paint(message);
  expect(await cardCount()).toBe(1);
  for (const result of [{ ...message, isError: true }, { ...message, partial: true }, { ...message, toolName: "bash" },
    { ...message, toolCallId: "another-id", toolName: "bash" }, { ...message, genui: { ...surface, blocks: [{ type: "iframe" }] } }]) {
    await paint(result);
    expect(await cardCount()).toBe(0);
  }
  await paint(message, undefined, "fixture-session", { key: call.key, message: {
    role: "assistant", content: [{ type: "toolCall", id, name: "bash" }],
  } });
  expect(await cardCount()).toBe(0);
  for (const kind of ["live", "history", "overview", undefined] as const) {
    await mount(kind);
    await paint(message, liveTrace);
    expect(await cardCount()).toBe(0);
  }
  expect(requests).toEqual([]);
}, 20_000);
