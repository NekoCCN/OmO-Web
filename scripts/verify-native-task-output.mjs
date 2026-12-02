import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { startApp } from "../src/server.ts";
import { seedOpenedSessions } from "../test/opened-session-fixture.ts";

const nativeBin = process.env.OMO_WEB_REAL_RUNTIME_BIN;
assert(nativeBin, "Set OMO_WEB_REAL_RUNTIME_BIN to the installed OmO launcher");
const root = await realpath(await mkdtemp(join(tmpdir(), "omo-task-output-native-")));
const workspace = join(root, "workspace");
const profile = join(root, "agent");
const dataDir = join(root, "web");
const home = join(root, "home");
const evidence = process.env.OMO_RUNTIME_EVIDENCE && resolve(process.env.OMO_RUNTIME_EVIDENCE);
const finalAnswer = [
  "### Verified native final answer", "", "The archive matches the manifest.", "",
  "- The archive is readable.", "- The checksum matches.", "", "```ts", `const checksum = "${"a".repeat(180)}";`,
  "```", "", "Literal text: <span data-private-fixture>not live HTML</span>.",
].join("\n");
const longRecord = `Native progress record 8\n\n${"测".repeat(525)}`;
const privatePath = "/home/fixture/private-journal.jsonl";
const modelId = "nekoccapi/muse-spark-1.3-contributor";
const observedModel = `magpie/${modelId}`;
const progress = "Verified native progress in `[已隐藏]`.\nSecond assistant line";
const canary = "PRIVATE_FIXTURE_NATIVE_CANARY";
let app;
try {
  await Promise.all([workspace, profile, home].map(dir => mkdir(dir)));
  await writeFile(join(profile, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "fixture", quietStartup: true }));
  await writeFile(join(profile, "models.json"), JSON.stringify({ providers: { fixture: {
    api: "openai-completions", baseUrl: "http://127.0.0.1:1/v1", apiKey: "fixture-only",
    models: [{ id: "fixture", name: "Offline fixture", contextWindow: 128000, maxTokens: 4096 }],
  } } }));
  app = await startApp({ dataDir, cliAgentDir: profile, workspaces: [workspace], port: 0, engineCommand: [
    "/usr/bin/bwrap", "--unshare-net", "--die-with-parent", "--ro-bind", "/", "/",
    "--dev", "/dev", "--proc", "/proc", "--bind", root, root, "--clearenv",
    "--setenv", "PATH", "/usr/bin:/bin", "--setenv", "HOME", home, "--setenv", "TMPDIR", root,
    ...["CONFIG", "CACHE", "STATE", "DATA"].flatMap(name => ["--setenv", `XDG_${name}_HOME`, join(root, name.toLowerCase())]),
    ...["OMO", "SENPI", "PI"].flatMap(name => ["--setenv", `${name}_CODING_AGENT_DIR`, profile]),
    "--chdir", workspace, process.execPath, "--no-env-file", resolve(nativeBin), "--mode", "rpc", "--multi-session", "--offline",
    "--no-approve", "--session-runtime", "in-process", "--omo-senpi-builtin-mcps-disabled",
  ] });
  const get = path => fetch(new URL(path, app.url));
  const bootstrap = await (await get("/api/bootstrap")).json();
  assert.equal(bootstrap.engine.online, true);
  const post = (path, body) => fetch(new URL(path, app.url), { method: "POST", headers: {
    Origin: app.url.origin, "X-OmO-Token": bootstrap.token, "Content-Type": "application/json",
  }, body: JSON.stringify(body) });
  const create = async name => {
    const response = await post("/api/sessions", { cwd: workspace, name });
    assert.equal(response.status, 201, "Native Web session creation");
    return (await response.json()).session.id;
  };
  const owner = await create("Native inspection owner");
  const other = await create("Native inspection other");
  const index = await Bun.file(join(dataDir, "sessions", `${owner}.json`)).json();
  const parent = index.nativeId ?? JSON.parse((await readFile(join(dataDir, "sessions", `${owner}.jsonl`), "utf8")).split("\n")[0]).id;
  assert.equal(typeof parent, "string");
  const path = id => `/api/sessions/${id}/native-runtime`;
  assert.equal((await (await get(path(owner))).json()).tasks.status, "empty", "Native extension answers before the synthetic record is seeded");

  const hash = createHash("sha256").update(workspace).digest("hex").slice(0, 12);
  const store = join(profile, "projects", `${basename(workspace)}-${hash}`, "senpi-task");
  await Promise.all(["tasks", "logs"].map(dir => mkdir(join(store, dir), { recursive: true })));
  const stamp = new Date().toISOString();
  const id = "st_1234abcd";
  await writeFile(join(store, "tasks", `${id}.json`), JSON.stringify({
    task_id: id, parent_session_id: parent, root_session_id: parent, status: "completed", residency_state: "persisted_only",
    depth: 1, execution_mode: "in-process", model: "fixture/requested", created_at: stamp, updated_at: stamp, terminal_at: stamp,
    notify_on_terminal: false, notification: { run_epoch: 1, notified_epoch: 1 }, run_start_epoch: 1,
    task_summary: "Native task output fixture", final_response: finalAnswer,
    error_message: canary, effective_model: { provider: "magpie", model_id: modelId, reasoning_effort: "medium",
      source: "set", display: observedModel },
  }));
  await writeFile(join(store, "logs", `${id}.jsonl`), [
    { type: "assistant_message", payload: { text: progress.replace("[已隐藏]", privatePath), thinking: canary } },
    { type: "tool_execution", payload: { tool: "read", toolArgs: canary, toolResult: canary } },
    { type: "tool_execution", payload: { tool: "grep", is_error: true, toolArgs: canary, toolResult: canary } },
    ...Array.from({ length: 8 }, (_, i) => ({ type: "assistant_message", payload: {
      text: i === 7 ? longRecord : `Native progress record ${i + 1}`,
    } })),
    { type: "child_error", payload: { message: `${canary}\nassistant: ${canary}` } },
  ].map(row => JSON.stringify(row)).join("\n"));
  const { tasks } = await (await get(path(owner))).json();
  assert.equal(tasks.status, "ok", "Installed Native must project the seeded owner record");
  assert.equal(tasks.rows.length, 1);
  assert.equal(tasks.rows[0].effectiveModel.reasoning, "medium");
  const relative = `/task/${tasks.rows[0].key}/output`;
  const child = `${path(owner)}${relative}`;
  const first = await get(child);
  assert.equal(first.status, 200);
  const wire = await first.text();
  const page = JSON.parse(wire);
  assert.deepEqual(page.rows.slice(0, 4), [{ kind: "final", text: finalAnswer },
    { kind: "assistant", text: progress }, { kind: "tool", text: "read" },
    { kind: "tool", text: "grep", failed: true }]);
  assert.equal(page.effectiveModel.modelId, modelId);
  assert.equal(page.effectiveModel.reasoning, "medium");
  assert.equal(page.coverage, "full");
  assert(page.next);
  assert(![parent, id, canary, privatePath].some(value => wire.includes(value)));
  const nextResponse = await get(`${child}?${new URLSearchParams({ cursor: page.next })}`);
  const nextWire = await nextResponse.text();
  const next = JSON.parse(nextWire);
  assert.equal(next.rows.at(-1).text, longRecord);
  assert(![parent, id, canary, privatePath].some(value => nextWire.includes(value)));
  assert.deepEqual(await (await get(`${path(other)}${relative}`)).json(), { status: "not_found" });
  const denied = await post(child, {});
  assert.equal(denied.status, 405);
  const chromium = process.env.OMO_HANDOFF_CHROMIUM;
  if (chromium) {
    const stage = process.env.OMO_TASK_READER_CAPTURE_BASELINE === "1" ? "before" : "after";
    if (evidence) await mkdir(evidence, { recursive: true });
    for (const [width, height] of [[1440, 900], [390, 420], [390, 844]]) {
      for (const theme of ["light", "dark"]) {
        await replayReader({ chromium, url: app.url, child, owner, other, width, height, theme, stage,
          cursors: [page.next, next.previous] });
      }
    }
  }
  const result = { installedNative: true, seededTerminalChild: true, networkIsolated: true,
    observedModel, observedReasoning: page.effectiveModel.reasoning, coverage: page.coverage,
    pageBytes: [Buffer.byteLength(wire), Buffer.byteLength(nextWire)], rowCounts: [page.rows.length, next.rows.length],
    multilineAssistant: true, toolLabelAndFailureOnly: true, privateCanaryAbsent: true, crossOwnerRefused: true, postStatus: denied.status };
  if (evidence) {
    await mkdir(evidence, { recursive: true });
    await writeFile(join(evidence, "native-task-output.json"), `${JSON.stringify(result, null, 2)}\n`);
  }
  console.log(`NATIVE_TASK_OUTPUT_OK ${JSON.stringify(result)}`);
} finally {
  try { await app?.stop(); } finally { await rm(root, { recursive: true, force: true }); }
}

async function replayReader({ chromium, url, child, owner, other, width, height, theme, stage, cursors }) {
  const mobile = width < 1000;
  await using browser = new Bun.WebView({ backend: { type: "chrome", path: chromium, url: false }, width, height });
  await seedOpenedSessions(browser, url, [owner, other]);
  await browser.cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
  if (mobile) await browser.cdp("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  await browser.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await browser.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
    if (location.origin === ${JSON.stringify(url.origin)}) {
      localStorage.setItem("omo-web-language", "en");
      localStorage.setItem("omo-web-theme", ${JSON.stringify(theme)});
      const realFetch = window.fetch.bind(window);
      window.reads = [];
      window.readerOpenedWindows = 0;
      window.open = () => { window.readerOpenedWindows++; return null; };
      window.fetch = async (input, init) => {
        const url = new URL(String(input), location.href);
        if (!url.pathname.endsWith("/output")) return realFetch(input, init);
        window.reads.push([init?.method ?? "GET", url.pathname, url.search]);
        if (!window.holdNext) return realFetch(input, init);
        window.holdNext = false;
        window.heldSignal = init.signal;
        const response = await realFetch(input, { ...init, signal: undefined });
        await new Promise(resolve => { window.releaseOutput = resolve; });
        return response;
      };
    }` });
  const wait = (condition) => browser.evaluate(`new Promise((done, fail) => {
    const timeout = setTimeout(() => fail(new Error(${JSON.stringify(condition)})), 6000);
    function check() {
      if (!(${condition})) return requestAnimationFrame(check);
      clearTimeout(timeout); done(true);
    }
    check();
  })`);
  const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const waitFor = (selector, text = "") => wait(`${query(selector)}?.getClientRects().length &&
    ${query(selector)}.textContent.includes(${JSON.stringify(text)})`);
  const click = async selector => {
    await waitFor(selector);
    await browser.evaluate(`${query(selector)}.scrollIntoView({ block: "center", behavior: "instant" })`);
    await browser.click(selector);
  };
  const capture = async name => {
    if (!evidence) return;
    await browser.evaluate(`document.fonts.ready.then(() => new Promise(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))`);
    await Bun.write(join(evidence, `task-${name}-${width}x${height}-${theme}-${stage}.png`), await browser.screenshot());
  };
  await browser.navigate(url.href);
  await wait(`[innerWidth, innerHeight].join("x") === ${JSON.stringify(`${width}x${height}`)}`);
  if (mobile) await click("#open-navigation");
  await click(`#session-list .session-link[data-session="${owner}"]`);
  await waitFor("#session-title", "Native inspection owner");
  if (mobile) await click("#details-button");
  await click("#runtime-open-subagents");
  await click(".task-run > summary");
  const inline = ".task-run[open] .task-output";
  const reader = "#task-reader-dialog";
  const trigger = ".task-run[open] .task-reader-open";
  assert.deepEqual(await browser.evaluate("window.reads"), [], "Opening the task does not read output");
  await click(".task-output-open");
  await waitFor(inline, "Verified native final answer");
  if (stage === "after") {
    assert(await browser.evaluate(`(() => {
      const output = ${query(inline)};
      const report = output.closest(".task-run").querySelector(".capability-list");
      return report.innerText.includes(${JSON.stringify(observedModel)}) && report.innerText.includes("medium") &&
        !!(report.compareDocumentPosition(output) & Node.DOCUMENT_POSITION_FOLLOWING);
    })()`), "The inline reader exposes the observed model and reasoning before the output");
    if (!mobile) {
      await browser.evaluate(`(() => {
        const output = ${query(inline)};
        window.inlineBefore = output.closest(".task-run");
        window.inlineFocus = output.querySelector(".markdown-copy");
        window.inlineFocus.focus({ preventScroll: true });
        const text = output.querySelector(".prose p").firstChild;
        getSelection().setBaseAndExtent(text, 4, text, 11);
        window.holdNext = true;
        document.querySelector("#details-refresh").click();
      })()`);
      await wait("!window.inlineBefore.isConnected && window.inlineFocus.isConnected && typeof window.releaseOutput === 'function'");
      await browser.evaluate("(() => { window.releaseOutput(); delete window.releaseOutput; })()");
      await waitFor(`${inline} [role=status]`, "Recorded output");
      assert.deepEqual(await browser.evaluate(`[
        document.activeElement === window.inlineFocus, getSelection().toString(), window.reads.length
      ]`), [true, "archive", 2], "Explicit inspector refresh issues one read and preserves the selection and focus");
      await browser.evaluate("getSelection().removeAllRanges()");
    }
  }
  await browser.evaluate(`${query(`${inline} .task-output-row`)}.scrollIntoView({ block: "center", behavior: "instant" })`);
  await capture("inline");
  await click(trigger);
  await waitFor(`${reader} .task-output-row[data-tool-failed]`, "Failed");
  await capture("floating");
  if (stage === "before") return;

  const rich = scope => browser.evaluate(`(() => {
    const root = ${query(`${scope} [data-kind="final"]`)};
    return [root.querySelector("h3")?.textContent, root.querySelector("p")?.textContent,
      Array.from(root.querySelectorAll("ul li"), node => node.textContent),
      root.querySelector("pre > code")?.textContent, root.textContent.includes("<span data-private-fixture>"),
      !!root.querySelector("[data-private-fixture]")];
  })()`);
  const expected = ["Verified native final answer", "The archive matches the manifest.",
    ["The archive is readable.", "The checksum matches."], `const checksum = "${"a".repeat(180)}";\n`, true, false];
  assert.deepEqual(await rich(reader), expected);
  assert.deepEqual(await rich(inline), expected, "Both readers render the exact same task");
  const facts = await browser.evaluate(`(() => {
    const reader = ${query(reader)};
    const pane = reader.querySelector(".task-reader-scroll");
    const box = reader.getBoundingClientRect();
    const code = pane.querySelector("pre");
    return [reader.matches(":modal"), window.readerOpenedWindows, location.pathname,
      pane.scrollWidth === pane.clientWidth, code.scrollWidth > code.clientWidth,
      reader.querySelectorAll("form, textarea, .execution-actions").length,
      Array.from(reader.querySelectorAll("[data-kind=tool] code"), node => node.textContent),
      ${JSON.stringify([canary, privatePath])}.some(value => reader.textContent.includes(value)),
      document.activeElement.id, [box.width, box.height, box.top, box.bottom], pane.clientHeight];
  })()`);
  assert.deepEqual(facts.slice(0, 9), [mobile, 0, "/", true, true, 0, ["read", "grep"], false, "task-reader-close"]);
  const [[wide, tall, top, bottom], scrollHeight] = facts.slice(9);
  assert(wide >= (mobile ? width - 16 : 1000) && tall >= height * 0.8 && top >= 0 && bottom <= height && scrollHeight >= 240,
    `Reader geometry: ${JSON.stringify(facts.slice(9))}`);
  await waitFor("#task-reader-model", observedModel);
  assert.match(await browser.evaluate(`${query("#task-reader-model")}.innerText`), /medium/i);
  assert.match(await browser.evaluate(`${query(reader)}.innerText`), /Completed/);
  const firstPageReads = mobile ? 2 : 3;
  assert.deepEqual(await browser.evaluate("window.reads"), Array.from({ length: firstPageReads }, () => ["GET", child, ""]));
  const next = `${reader} [aria-label="Next page"]`;
  const previous = `${reader} [aria-label="Previous page"]`;
  await click(next);
  await waitFor(`${reader} .task-output-rows`, longRecord.split("\n")[0]);
  assert(await browser.evaluate(`${query(`${reader} .task-output-rows`)}.textContent.includes(${JSON.stringify("测".repeat(525))})`));
  assert(await browser.evaluate(`document.activeElement.matches(${JSON.stringify(next)})`));
  await click(previous);
  await waitFor(`${reader} h3`, "Verified native final answer");
  assert.deepEqual(await browser.evaluate(`window.reads.slice(${firstPageReads})`),
    cursors.map(cursor => ["GET", child, `?cursor=${cursor}`]));
  await browser.press("Escape");
  assert(await browser.evaluate(`document.activeElement.matches(${JSON.stringify(trigger)}) && !${query(reader)}.open`));
  await browser.evaluate("window.holdNext = true");
  await click(trigger);
  await wait("typeof window.releaseOutput === 'function'");
  assert(await browser.evaluate(`${query(reader)}.innerText.includes("Loading") && !${query(reader)}.innerText.includes("archive matches")`));
  if (mobile) {
    await click("#task-reader-close");
    assert(await browser.evaluate(`document.activeElement.matches(${JSON.stringify(trigger)})`));
    await click("#details-dialog [data-close]");
    await click("#open-navigation");
  }
  await click(`#session-list .session-link[data-session="${other}"]`);
  await waitFor("#session-title", "Native inspection other");
  await browser.evaluate("window.releaseOutput()");
  assert(await browser.evaluate(`window.heldSignal.aborted && !${query(reader)}.open &&
    !${query(reader)}.querySelector(".task-output") && !${query(inline)}`));
  console.log(`NATIVE_TASK_BROWSER_OK ${width}x${height} ${theme} ${JSON.stringify(facts.slice(9))}`);
}
