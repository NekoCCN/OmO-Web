import assert from "node:assert/strict";

export async function runExecutionReplay({
  baseline, page, tab, visible, toggle, click, text, focus, capture, open, theme, resize,
  current, history, probeCount, readCount, arm, held, release, select, ids,
}) {
  const task = "#runtime-subagent .task-run";
  const graph = `${current} .dag-run`;
  const past = `${history} .dag-run`;
  const choice = (run, id) => `${run} [data-node-select="${id}"]`;
  const fold = (run, id) => `${run} .runtime-execution[data-selected-node="${id}"]`;
  const jump = `${task} .task-dag-jump`;
  const keyPress = (selector, key = "Enter") => page.locator(selector).press(key);
  const historyReads = () => readCount("/native-runtime/dag-history");
  const detailReads = scope => readCount(`?scope=${scope}`);
  const otherCalls = () => page.evaluate(id => window.runtimeProbe.reads
    .filter(({ route }) => route.startsWith(`/api/sessions/${id}/native-runtime/dag`)), ids["Other fixture"]);
  const openIfClosed = async selector => {
    if (await page.evaluate(selector => !document.querySelector(selector)?.open, selector)) await toggle(selector);
  };
  const scrollTo = selector => page.evaluate(selector =>
    document.querySelector(selector).scrollIntoView({ block: "start" }), selector);
  const closeInspector = () => click("#details-dialog [data-close]");
  const nodeJump = (run, id) => `${fold(run, id)} .node-task-jump`;
  const taskOutput = `${task}[open] .task-output`;
  const outputCalls = () => page.evaluate(() => window.runtimeProbe.reads.filter(({ route }) => /\/task\/[a-f0-9]{64}\/output(?:\?|$)/u.test(route)).length);
  const openNode = async (run, id) => {
    await openIfClosed(`${run} .dag-graph-text`);
    await keyPress(choice(run, id));
    await visible(`${fold(run, id)}[open] > summary`);
    assert.equal(await page.evaluate(() => document.querySelectorAll("#runtime-dag .runtime-execution").length), 1);
  };
  const taskHeading = `${task}[open] > summary`;
  const checkReadyJump = async (run, id) => {
    await visible(`${fold(run, id)}[open] > summary`);
    assert(await focus(`${fold(run, id)} > summary:focus-visible`), "Focus lands on the exact verified node disclosure");
  };
  const inspectFocused = async (selector, mobile) => {
    const frame = await page.evaluate(selector => {
      const control = document.querySelector(selector);
      const { x, y, width, height } = control.getBoundingClientRect();
      const style = getComputedStyle(control);
      const painted = element => {
        for (let parent = element; parent; parent = parent.parentElement) {
          const color = getComputedStyle(parent).backgroundColor;
          if (color !== "rgba(0, 0, 0, 0)") return color;
        }
      };
      const luminance = color => color.match(/\d+/g).slice(0, 3).map(Number).map(value => value / 255)
        .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
        .reduce((total, value, index) => total + value * [.2126, .7152, .0722][index], 0);
      const contrast = (fg, bg) => {
        const [dark, light] = [luminance(fg), luminance(bg)].sort((a, b) => a - b);
        return (light + .05) / (dark + .05);
      };
      return { width, height, hit: control.contains(document.elementFromPoint(x + width / 2, y + height / 2)),
        textContrast: contrast(style.color, painted(control)), ringContrast: contrast(style.outlineColor, painted(control.parentElement)),
        outline: style.outlineStyle, rootOverflow: document.documentElement.scrollWidth - innerWidth,
        panelOverflow: document.querySelector("#details-scroll").scrollWidth - document.querySelector("#details-scroll").clientWidth };
    }, selector);
    assert(frame.hit && frame.outline === "solid", JSON.stringify(frame));
    assert(frame.width >= (mobile ? 44 : 24) && frame.height >= (mobile ? 44 : 24), JSON.stringify(frame));
    assert.deepEqual([frame.rootOverflow, frame.panelOverflow], [0, 0]);
    assert(frame.textContrast >= 4.5 && frame.ringContrast >= 3, JSON.stringify(frame));
    return frame;
  };

  for (const [width, profile] of [[1440, "desktop-1440"],
    [1100, { width: 1100, height: 540, deviceScaleFactor: 1, mobile: false, hasTouch: false }],
    [390, "iphone-14"], [320, { width: 320, height: 700, deviceScaleFactor: 1, mobile: true, hasTouch: true }]]) {
    if (width !== 1440) { await closeInspector(); await resize(profile); await open(); }
    for (const mode of ["light", "dark"]) {
      await theme(mode);
      await tab("subagents");
      await visible("#runtime-subagent", "Review shared outline");
      const historyBefore = await probeCount();
      const currentBefore = await detailReads("current");
      const outputBefore = await outputCalls();
      await capture(`execution-task-roster-${width}-${mode}`);
      assert.equal(await outputCalls(), outputBefore, "Showing a task roster must not fetch child content");
      if (!baseline) {
        assert.equal(await page.evaluate(jump => document.querySelectorAll(jump).length, jump), 0,
          "No previously opened graph means no reverse shortcut");
        await keyPress("#runtime-subagent li:last-child > .task-run > summary");
        await visible(`${task}[open]`, "This detail is available without opening the DAG.");
        await visible(taskOutput, "Fixture child 4 visible answer");
        assert.equal(await outputCalls(), outputBefore + 1);
        await capture(`execution-task-unlinked-${width}-${mode}`);
        assert.equal(await detailReads("current"), currentBefore);
        assert.equal(await probeCount(), historyBefore, "Standalone task detail must not probe either DAG scope");
      }
      await tab("dag");
      await visible(`${graph} > summary`, "Release readiness review");
      await capture(`execution-dag-roster-${width}-${mode}`);
      await keyPress(`${graph} > summary`);
      await visible(`${graph} .dag-graph-map`);
      if (baseline) {
        await openIfClosed(`${graph} .dag-graph-text`);
        await scrollTo(`${graph} .dag-graph-text`);
        await capture(`execution-node-${width}-${mode}`);
      } else {
        const graphNode = `${graph} .dag-graph-node[data-node="2"]`;
        await visible(graphNode, "Verify document equations");
        assert.equal(await page.evaluate(graph => document.querySelector(`${graph} .dag-graph-text`).open, graph), false);
        assert.equal(await page.evaluate(() => document.querySelector("#runtime-dag .runtime-execution")), null,
          "Initial graph renders no Node detail DOM");
        assert.equal(await outputCalls(), outputBefore + 1, "Opening a graph must not read any child body");
        await scrollTo(`${graph} .dag-graph-map`);
        await capture(`execution-topology-${width}-${mode}`);
        await click(graphNode);
        await visible(`${fold(graph, 2)}[open]`, "Verify equations and note missing citations.");
        await keyPress(`${fold(graph, 2)} > summary`);
        assert(await focus(graphNode), "Closing selected details restores focus to its graph control");
        await keyPress(graphNode);
        const nodeMeasure = await inspectFocused(`${fold(graph, 2)} > summary`, width <= 390);
        assert.match(await text(fold(graph, 2)), /configured\/node-override.*requested\/model-1.*Effective model.*Not reported/su);
        assert.doesNotMatch(await text(fold(graph, 2)), /Reasoning|configuration.*max/u);
        await capture(`execution-node-${width}-${mode}`);
        await keyPress(nodeJump(graph, 2));
        await visible(`${task}[open]`, "Verify equations and note missing citations.");
        await visible(taskOutput, "Equation progress read");
        assert.match(await text(taskOutput), /Recent host records.*Host truncated output.*Verified multiline continuation/su);
        assert(await focus(`${taskHeading}:focus-visible`), "Forward shortcut selects the second identically named task by key");
        const taskMeasure = await inspectFocused(taskHeading, width <= 390);
        console.log(`EXECUTION_FOCUS ${width} ${mode} ${JSON.stringify({ node: nodeMeasure, task: taskMeasure })}`);
        const childFacts = await text(`${task}[open]`);
        assert.match(childFacts, /process.*requested\/model-1.*Effective model.*observed\/equations-v1.*Reasoning.*low/su);
        assert.equal(childFacts.match(/Effective model/gu).length, 1, "One effective model, even when only the output receipt reports it");
        assert.doesNotMatch(await text(`${task}[open]`), /Compare headings|confirmed-v2/u);
        await capture(`execution-task-linked-${width}-${mode}`);
        if (width === 390 && mode === "dark") {
          await scrollTo(taskOutput);
          await capture("execution-child-output-390-dark");
          await keyPress(`${taskOutput} .task-output-actions button:last-child`);
          await visible(taskOutput, "Follow-up record 1");
          assert(await focus(`${taskOutput} .task-output-actions button:last-child`));
          await keyPress(`${taskOutput} .task-output-actions button:nth-child(2)`);
          await visible(taskOutput, "Verified multiline continuation");
          const earlier = await text(taskOutput);
          await keyPress(`${taskOutput} .task-output-actions button:first-child`);
          await visible(taskOutput, "Verified multiline continuation");
          assert.notEqual(await text(taskOutput), earlier, "Explicit refresh reads a new progress revision");
          assert.doesNotMatch(await text(taskOutput), /PRIVATE_DAG_DENSITY_CANARY|native diagnostic/u);
          await capture("execution-child-refreshed-390-dark");
        }
        await keyPress(`${task}[open] .task-dag-jump`);
        await checkReadyJump(graph, 2);
        assert.equal(await probeCount(), historyBefore, "The current shortcut must not prefetch history");
        assert.equal(await detailReads("current"), currentBefore + 2, "Only graph open and exact reverse jump read current");
        await openNode(graph, 0);
        const recorded = await text(fold(graph, 0));
        assert.match(recorded, /Compare headings.*observed\/confirmed-v2.*Reasoning.*high.*Elapsed.*1m 2s/su);
        await openNode(graph, 2);
        assert.doesNotMatch(await text(fold(graph, 2)), /Elapsed/u, "A last activity clock is not a completion time");
        await openNode(graph, 3);
        assert.doesNotMatch(await text(fold(graph, 3)), /Elapsed/u, "A reversed clock pair cannot produce a duration");
        await openNode(graph, 6);
        assert.match(await text(fold(graph, 6)), /Not reported.*No verified subagent task/su);
        assert.equal(await page.evaluate(selector => document.querySelector(selector), nodeJump(graph, 6)), null);
        await openNode(graph, 7);
        await scrollTo(fold(graph, 7));
        await capture(`execution-node-end-${width}-${mode}`);
        assert.doesNotMatch(await text("#runtime-dag"), /PRIVATE_DAG_DENSITY_CANARY|dag_[a-f\d-]+|st_[a-f\d]{8}/u);
      }
      await keyPress(`${graph} > summary`);
      if (!baseline) {
        // Re-enter a fresh inspector for the next theme: associations are not persisted.
        await closeInspector();
        await open();
      }
    }
  }
  if (baseline) return;

  await tab("capabilities");
  await visible("#capabilities-content", "Loaded extensions");
  assert.doesNotMatch(await text("#capabilities-content"), /not everything installed|does not launch a terminal/u);
  assert.match(await text("#capabilities-content"), /Native terminal unavailable in browser.*Manage session → Move to CLI/su);
  await capture("execution-capabilities-320-dark");
  await tab("dag");
  await visible(`${graph} > summary`, "Release readiness review");
  // Leave a current snapshot open before testing a history jump, to catch accidental reopens.
  await toggle(graph);
  await visible(`${graph} .dag-graph-map`);
  await toggle(history);
  await visible(`${past} > summary`, "Archive review");
  await toggle(past);
  await visible(`${past} .dag-graph-map`);
  await openNode(past, 0);
  assert.match(await text(fold(past, 0)), /another\/routed\/v3.*Reasoning.*medium/su);
  assert.doesNotMatch(await text(fold(past, 0)), /configured-placeholder|max/u);
  await keyPress(nodeJump(past, 0));
  await visible(`${task}[open]`, "Check archive");
  const currentBefore = await detailReads("current");
  const historyBefore = await detailReads("history");
  const historyListsBefore = await historyReads();
  await keyPress(`${task}[open] .task-dag-jump`);
  await checkReadyJump(past, 0);
  assert.equal(await detailReads("current"), currentBefore, "History jump cannot reopen a prior Current graph");
  assert.equal(await detailReads("history"), historyBefore + 1);
  assert.equal(await historyReads(), historyListsBefore + 1);
  await capture("execution-history-exact-320-dark");

  await keyPress(nodeJump(past, 0));
  await arm("?scope=history", "stale-child");
  await keyPress(`${task}[open] .task-dag-jump`);
  await visible("#details-error", "no longer verified");
  await capture("execution-history-stale-320-dark");
  assert.equal(await page.evaluate(selector => document.querySelector(selector), `${fold(past, 0)}[open]`), null,
    "An obsolete link never selects a node from only its local index");
  await tab("subagents");
  await visible("#runtime-subagent", "Check archive");
  assert.doesNotMatch(await text("li:nth-child(3) > .task-run"), /Open DAG node/u);

  await tab("dag");
  await toggle(history);
  await visible(`${past} > summary`, "Archive review");
  await toggle(past);
  await visible(`${past} .dag-graph-map`);
  await openNode(past, 0);
  await keyPress(nodeJump(past, 0));
  await visible(`${task}[open]`, "Check archive");
  await arm("?scope=history", "hold");
  await keyPress(`${task}[open] .task-dag-jump`);
  await held("?scope=history");
  await visible(`${past}[open]`, "Loading waves and dependencies");
  assert(await page.evaluate(selector => {
    const loading = document.querySelector(selector);
    const { x, y, width, height } = loading.getBoundingClientRect();
    return loading.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  }, `${past} .dag-content > [role="status"]`), "The requested history run's pending indicator is in view");
  await capture("execution-history-held-320-dark");
  await closeInspector();
  await select("Other fixture");
  await open();
  await tab("subagents");
  await visible("#runtime-subagent", "Other session task");
  await release("?scope=history");
  await openIfClosed("li:nth-child(2) > .task-run");
  await visible(`${task}[open]`, "The report is readable, but its identity was not supplied.");
  assert.match(await text(`${task}[open]`), /No verified DAG node/u);
  assert.equal(await page.evaluate(jump => document.querySelectorAll(jump).length, jump), 0);
  assert.deepEqual(await otherCalls(), [], "Changing sessions from a held graph must not prefetch graph routes in the next session");
  await scrollTo(`${task}[open] .fold-body > p:last-of-type`);
  await capture("execution-identity-unreported-320-dark");

  await closeInspector();
  await select("Current fixture");
  await open();
  await tab("dag");
  await visible(`${graph} > summary`, "Release readiness review");
  await toggle(graph);
  await visible(`${graph} .dag-graph-map`);
  await openNode(graph, 0);
  await keyPress(nodeJump(graph, 0));
  await visible(`${task}[open] .task-dag-jump`);
  const beforeGap = await probeCount();
  await page.evaluate(() => window.runtimeProbe.events.dispatchEvent(new Event("error")));
  await visible("#runtime-subagent", "Could not verify which host owns");
  assert.equal(await page.evaluate(jump => document.querySelectorAll(jump).length, jump), 0,
    "A transport discontinuity revokes the former binding's links before any new read");
  assert.equal(await probeCount(), beforeGap);
  await capture("execution-binding-unverified-320-dark");

  await closeInspector();
  await open();
  await tab("subagents");
  await visible("#runtime-subagent", "Review shared outline");
  const first = `#runtime-subagent li:first-child > .task-run`;
  const second = `#runtime-subagent li:nth-child(2) > .task-run`;
  await arm("/output", "hold");
  await keyPress(`${first} > summary`);
  await held("/output");
  await visible(taskOutput, "Loading task output");
  await capture("execution-child-held-320-dark");
  await keyPress(`${second} > summary`);
  await visible(taskOutput, "Equation progress read");
  assert(await page.evaluate(() => window.runtimeProbe.cancelled["/output"]), "Increasing selection cancels the first fetch");
  await release("/output");
  assert.doesNotMatch(await text(taskOutput), /Fixture child 1 visible answer/u, "A late response cannot replace another task's output");
  assert.equal(await page.evaluate(() => document.querySelectorAll("#runtime-subagent .task-output").length), 1);
  await tab("dag");
  assert.equal(await page.evaluate(() => document.querySelector("#runtime-subagent .task-output")), null);
  const beforeReturn = await outputCalls();
  await tab("subagents");
  await visible("#runtime-subagent", "Review shared outline");
  assert.equal(await outputCalls(), beforeReturn, "Returning to a tab does not fetch an old selection");
  await arm("/output", "hold");
  await keyPress(`${first} > summary`);
  await held("/output");
  await closeInspector();
  await select("Other fixture");
  await open();
  await tab("subagents");
  await visible("#runtime-subagent", "Other session task");
  await release("/output");
  assert(await page.evaluate(() => window.runtimeProbe.cancelled["/output"]), "Closing/switching cancels the selected child's read");
  assert.equal(await page.evaluate(() => document.querySelector("#runtime-subagent .task-output")), null);
  assert.equal(await outputCalls(), beforeReturn + 1, "The newly selected session never asks for prior child content");
  assert.deepEqual(await page.evaluate(() => window.runtimeProbe.reads.filter(({ method }) => method !== "GET")), [],
    "Inspector navigation does not dispatch commands or mutations");
}
