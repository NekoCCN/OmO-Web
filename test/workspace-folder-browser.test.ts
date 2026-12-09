import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp } from "../src/server.ts";

const chromium = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable") ?? Bun.which("google-chrome");
const browserTest = test.skipIf(!chromium || typeof Bun.WebView !== "function");
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function waitFor(browser: Bun.WebView, condition: string): Promise<boolean> {
  return browser.evaluate(`new Promise((resolve, reject) => {
    const observer = new MutationObserver(check);
    const timeout = setTimeout(() => { observer.disconnect(); reject(Error(${JSON.stringify(condition)})); }, 5000);
    function check() { if (${condition}) { clearTimeout(timeout); observer.disconnect(); resolve(true); } }
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    check();
  })`);
}

browserTest("the directory dialog creates a folder and removes a session-free root", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "omo-folder-ui-")));
  cleanups.push(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "workspace");
  await mkdir(root);
  const app = await startApp({
    dataDir: join(base, "data"), workspaces: [root], engineCommand: [join(base, "missing-engine")], port: 0,
  });
  cleanups.push(() => app.stop());
  await using browser = new Bun.WebView({ backend: { type: "chrome", path: chromium ?? undefined, url: false }, width: 390, height: 844 });
  await browser.navigate("about:blank");
  await browser.cdp("Page.addScriptToEvaluateOnNewDocument", { source: 'localStorage.setItem("omo-web-language", "en")' });
  await browser.navigate(app.url.href);
  await waitFor(browser, `document.querySelector("#connection").dataset.state !== "loading"`);

  await browser.click("#open-navigation");
  await waitFor(browser, `document.querySelector("#navigation").classList.contains("is-open")`);
  await browser.click("#workspace-browser-button");
  await waitFor(browser, `document.querySelector("#workspace-browser-dialog").open
    && document.querySelector("#workspace-browser-current").textContent === ${JSON.stringify(root)}
    && !document.querySelector("#workspace-browser-new-folder").hidden`);

  await browser.click("#workspace-browser-new-folder");
  await waitFor(browser, `!document.querySelector("#workspace-browser-folder-form").hidden
    && document.activeElement === document.querySelector("#workspace-browser-folder-name")`);
  await browser.type("fresh");
  await browser.click("#workspace-browser-folder-create");
  await waitFor(browser, `document.querySelector("#workspace-browser-entries").textContent.includes("fresh")
    && document.querySelector("#workspace-browser-folder-form").hidden`);
  expect((await readdir(root)).sort()).toEqual(["fresh"]);
  expect(await browser.evaluate(`document.activeElement === document.querySelector("#workspace-browser-new-folder")`)).toBe(true);

  await browser.click("#workspace-browser-new-folder");
  await browser.type("fresh");
  await browser.click("#workspace-browser-folder-create");
  await waitFor(browser, `document.querySelector("#workspace-browser-feedback").textContent.includes("already exists")`);
  expect(await browser.evaluate(`document.querySelector("#workspace-browser-folder-form").hidden`)).toBe(false);
  await browser.click("#workspace-browser-folder-cancel");

  if (process.platform === "linux") {
    await browser.click("#workspace-browser-entries button.workspace-entry");
    await waitFor(browser, `document.querySelector('#workspace-browser-current').textContent === ${JSON.stringify(join(root, "fresh"))}
      && !document.querySelector('#workspace-browser-upload').disabled`);
    expect(await browser.evaluate(`document.querySelector('#workspace-browser-files').accept`)).toBe("");
    await browser.evaluate(`(() => {
      const input = document.querySelector('#workspace-browser-files');
      const transfer = new DataTransfer();
      transfer.items.add(new File(['plain text'], 'review.txt', { type: 'text/plain' }));
      input.files = transfer.files; input.dispatchEvent(new Event('change'));
    })()`);
    await waitFor(browser, `document.querySelector('#workspace-browser-entries').textContent.includes('review.txt')
      && document.querySelector('#workspace-browser-feedback').textContent.includes('Uploaded 1 file')`);
    expect(await readFile(join(root, "fresh", "review.txt"), "utf8")).toBe("plain text");
    const evidence = process.env.OMO_TOOL_DISPLAY_EVIDENCE;
    if (evidence) await Bun.write(join(evidence, "uploaded-file-390.png"), await browser.screenshot());
    await browser.click("#workspace-browser-up");
    await waitFor(browser, `document.querySelector('#workspace-browser-current').textContent === ${JSON.stringify(root)}`);
  }
  await browser.click("#workspace-browser-remove");
  await waitFor(browser, `document.querySelector("#workspace-browser-feedback").textContent.includes("Removed from workspaces")`);
  expect(await browser.evaluate(`[...document.querySelectorAll("#workspace-browser-root option")].map(option => option.value)`)).toEqual([""]);
  expect((await readdir(root)).sort()).toEqual(["fresh"]);
  expect(await browser.evaluate(`document.activeElement === document.querySelector("#workspace-browser-path")`)).toBe(true);
}, 30_000);

browserTest("a persisted folder can be removed from its own rail heading without removing its files", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "omo-folder-rail-")));
  cleanups.push(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "default");
  const folder = join(base, "project-kept-on-disk");
  await Promise.all([mkdir(root), mkdir(folder)]);
  await writeFile(join(folder, "keep.txt"), "retained contents");
  const start = async () => {
    const app = await startApp({
      dataDir: join(base, "data"), workspaces: [root], engineCommand: [join(base, "missing-engine")], port: 0,
    });
    cleanups.push(() => app.stop());
    return app;
  };
  const initial = await start();
  const { token } = await (await fetch(new URL("/api/bootstrap", initial.url))).json();
  const post = (route: string, body: object) => fetch(new URL(`/api/workspaces/${route}`, initial.url), {
    method: "POST", headers: { Origin: initial.url.origin, "Content-Type": "application/json", "X-OmO-Token": token },
    body: JSON.stringify(body),
  });
  const { confirmation } = await (await post("prepare", { path: folder })).json();
  expect((await post("confirm", { confirmation, allow: true })).status).toBe(200);
  const pinned = { id: crypto.randomUUID(), name: "Kept in the sidebar", cwd: root, updatedAt: 1, archived: false, settled: false };
  await writeFile(join(base, "data", "sessions", `${pinned.id}.json`), JSON.stringify(pinned));
  expect((await fetch(new URL("/api/workbench-state", initial.url), {
    method: "POST", headers: { Origin: initial.url.origin, "Content-Type": "application/json", "X-OmO-Token": token },
    body: JSON.stringify({ type: "migrate", sessions: [pinned.id], preferences: { language: "en" } }),
  })).status).toBe(200);
  await initial.stop();

  const restored = await start();
  await using browser = new Bun.WebView({ backend: { type: "chrome", path: chromium ?? undefined, url: false }, width: 390, height: 844 });
  await browser.navigate("about:blank");
  await browser.cdp("Page.addScriptToEvaluateOnNewDocument", {
    source: 'localStorage.setItem("omo-web-language", "en")',
  });
  await browser.navigate(restored.url.href);
  await browser.click("#open-navigation");
  const group = `Array.from(document.querySelectorAll("#session-list .session-group")).find(node => node.dataset.cwd === ${JSON.stringify(folder)})`;
  await waitFor(browser, `Boolean(${group})`);
  if (process.env.OMO_TOOL_DISPLAY_EVIDENCE) {
    await browser.evaluate(`Promise.allSettled(document.getAnimations().filter(animation =>
      Number.isFinite(animation.effect.getComputedTiming().endTime)).map(animation => animation.finished))`);
    await Bun.write(join(process.env.OMO_TOOL_DISPLAY_EVIDENCE, "folder-rail-390.png"), await browser.screenshot());
  }
  expect(await browser.evaluate(`(${group}).querySelectorAll(".session-link").length`)).toBe(0);
  const prepareRemoval = `(${group}).querySelector(".session-group-remove")`;
  expect(await browser.evaluate(`Boolean(${prepareRemoval})`)).toBe(true);
  await waitFor(browser, `!(${prepareRemoval}).hidden && (${prepareRemoval}).getClientRects().length > 0`);
  expect(await browser.evaluate(`Math.min((${prepareRemoval}).offsetWidth, (${prepareRemoval}).offsetHeight)`)).toBeGreaterThanOrEqual(44);

  const pinnedGroup = `document.querySelector('[data-session-row="${pinned.id}"]')?.closest(".session-group")`;
  await waitFor(browser, `(${pinnedGroup})?.dataset.cwd === ${JSON.stringify(root)}`);
  await browser.evaluate(`(${pinnedGroup}).querySelector(".session-group-remove").focus()`);
  await browser.press("Enter");
  await waitFor(browser, `(${pinnedGroup}).querySelector(".session-group-error")?.textContent.includes("sessions from the sidebar")`);
  expect(await browser.evaluate(`document.activeElement === (${pinnedGroup}).querySelector(".session-group-remove")`)).toBe(true);

  await browser.evaluate(`(${prepareRemoval}).focus()`);
  expect(await browser.evaluate(`document.activeElement === ${prepareRemoval}`)).toBe(true);
  await browser.press("Enter");
  await waitFor(browser, `!(${group})`);
  expect(await browser.evaluate(`document.activeElement?.id`)).toBe("search");
  expect(await readFile(join(folder, "keep.txt"), "utf8")).toBe("retained contents");
  await restored.stop();
  const restarted = await start();
  await browser.navigate(restarted.url.href);
  await waitFor(browser, `Boolean(document.querySelector("#session-list .session-group"))`);
  expect(await browser.evaluate(`Boolean(${group})`)).toBe(false);
}, 30_000);

browserTest("delayed, superseded, and failing directory browses retain the last canonical listing", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "omo-folder-pending-")));
  cleanups.push(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "alpha");
  const otherRoot = join(base, "beta");
  const slowChild = join(root, "slow-child");
  const fastChild = join(root, "fast-child");
  const goneChild = join(root, "gone-child");
  await Promise.all([mkdir(root), mkdir(otherRoot)]);
  await Promise.all([
    mkdir(slowChild),
    mkdir(fastChild),
    mkdir(goneChild),
  ]);
  await Promise.all([
    writeFile(join(root, "root-note.txt"), "root"),
    writeFile(join(slowChild, "slow.txt"), "slow"),
    writeFile(join(fastChild, "fast.txt"), "fast"),
    writeFile(join(otherRoot, "beta.txt"), "beta"),
  ]);
  const app = await startApp({
    dataDir: join(base, "data"), workspaces: [root, otherRoot], engineCommand: [join(base, "missing-engine")], port: 0,
  });
  cleanups.push(() => app.stop());

  await using browser = new Bun.WebView({ backend: { type: "chrome", path: chromium ?? undefined, url: false }, width: 390, height: 844 });
  await browser.navigate("about:blank");
  await browser.cdp("Page.addScriptToEvaluateOnNewDocument", {
    source: `
      localStorage.setItem("omo-web-language", "en");
      const nativeFetch = window.fetch.bind(window);
      const gates = new Map();
      const browseCalls = [];
      window.__browseGate = {
        hold(path) {
          let release;
          const wait = new Promise(resolve => { release = resolve; });
          gates.set(path, { wait, release, aborted: false, started: false });
        },
        release(path) {
          const gate = gates.get(path);
          if (gate) { gates.delete(path); gate.release(); }
        },
        state(path) {
          const gate = gates.get(path);
          return gate ? { started: gate.started, aborted: gate.aborted } : null;
        },
        calls() { return browseCalls.slice(); },
      };
      window.fetch = async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.endsWith("/api/workspaces/browse") && typeof init?.body === "string") {
          const parsed = JSON.parse(init.body);
          browseCalls.push(parsed.path);
          const gate = gates.get(parsed.path);
          if (gate) {
            gate.started = true;
            init.signal?.addEventListener("abort", () => { gate.aborted = true; }, { once: true });
            const response = await nativeFetch(input, { ...init, signal: undefined });
            await gate.wait;
            return response;
          }
        }
        return nativeFetch(input, init);
      };
    `,
  });
  await browser.navigate(app.url.href);
  await waitFor(browser, `document.querySelector("#connection").dataset.state !== "loading"`);

  // Initial open should not miswrite #workspace-browser-current before the browse succeeds.
  await browser.evaluate(`window.__browseGate.hold(${JSON.stringify(root)})`);
  await browser.click("#open-navigation");
  await waitFor(browser, `document.querySelector("#navigation").classList.contains("is-open")`);
  await browser.click("#workspace-browser-button");
  await waitFor(browser, `document.querySelector("#workspace-browser-dialog").open
    && window.__browseGate.state(${JSON.stringify(root)})?.started === true`);
  expect(await browser.evaluate(`[
    document.querySelector("#workspace-browser-current").hidden,
    document.querySelector("#workspace-browser-current").textContent,
    document.querySelector("#workspace-browser-status").textContent,
  ]`)).toEqual([true, "", "Reading directory…"]);

  await browser.evaluate(`window.__browseGate.release(${JSON.stringify(root)})`);
  await waitFor(browser, `document.querySelector("#workspace-browser-current").textContent === ${JSON.stringify(root)}
    && document.querySelector("#workspace-browser-entries").textContent.includes("slow-child")`);
  expect(await browser.evaluate(`document.querySelector("#workspace-browser-entries").dataset.reveal`)).toBeUndefined();

  // Delayed child browse retains old path & list, disables old rows, keeps focus inside dialog, and ignores stale completion when superseded.
  await browser.evaluate(`window.__browseGate.hold(${JSON.stringify(slowChild)})`);
  await browser.evaluate(`(() => {
    const row = [...document.querySelectorAll("#workspace-browser-entries button.workspace-entry")]
      .find(node => node.textContent.includes("slow-child"));
    row.focus();
  })()`);
  await browser.press("Enter");
  await waitFor(browser, `window.__browseGate.state(${JSON.stringify(slowChild)})?.started === true`);

  expect(await browser.evaluate(`({
    current: document.querySelector("#workspace-browser-current").textContent,
    currentPending: document.querySelector("#workspace-browser-current").hasAttribute("data-pending"),
    entriesPending: document.querySelector("#workspace-browser-entries").hasAttribute("data-pending"),
    ariaBusy: document.querySelector("#workspace-browser-entries").getAttribute("aria-busy"),
    status: document.querySelector("#workspace-browser-status").textContent,
    hasOldRow: document.querySelector("#workspace-browser-entries").textContent.includes("fast-child"),
    allDisabled: [...document.querySelectorAll("#workspace-browser-entries button.workspace-entry")].every(b => b.disabled),
    activeId: document.activeElement?.id,
  })`)).toEqual({
    current: root,
    currentPending: true,
    entriesPending: true,
    ariaBusy: "true",
    status: "Reading directory…",
    hasOldRow: true,
    allDisabled: true,
    activeId: "workspace-browser-current",
  });
  if (process.env.OMO_TOOL_DISPLAY_EVIDENCE) {
    await browser.evaluate(`Promise.allSettled(document.querySelector("#workspace-browser-dialog").getAnimations().map(a => a.finished))`);
    await Bun.write(join(process.env.OMO_TOOL_DISPLAY_EVIDENCE, "directory-reading-retains-list.png"), await browser.screenshot());
  }

  // Clicking a disabled old row must not start a browse.
  const callsBeforeDisabledClick = await browser.evaluate<string[]>(`window.__browseGate.calls()`);
  await browser.evaluate(`[...document.querySelectorAll("#workspace-browser-entries button.workspace-entry")]
    .find(node => node.textContent.includes("fast-child")).click()`);
  expect(await browser.evaluate<string[]>(`window.__browseGate.calls()`)).toEqual(callsBeforeDisabledClick);

  // Supersede the delayed child browse by switching to another root.
  await browser.evaluate(`(() => {
    const select = document.querySelector("#workspace-browser-root");
    select.value = ${JSON.stringify(otherRoot)};
    select.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await waitFor(browser, `document.querySelector("#workspace-browser-current").textContent === ${JSON.stringify(otherRoot)}
    && document.querySelector("#workspace-browser-entries").textContent.includes("beta.txt")`);
  // Switching to an unrelated sibling root has no child/parent reveal direction.
  expect(await browser.evaluate(`[
    document.querySelector("#workspace-browser-current").dataset.reveal ?? null,
    document.querySelector("#workspace-browser-entries").dataset.reveal ?? null,
  ]`)).toEqual([null, null]);

  // Late response from the superseded slow child must be ignored completely.
  expect(await browser.evaluate(`window.__browseGate.state(${JSON.stringify(slowChild)})?.aborted`)).toBe(true);
  await browser.evaluate(`window.__browseGate.release(${JSON.stringify(slowChild)})`);
  await Bun.sleep(40);
  expect(await browser.evaluate(`[
    document.querySelector("#workspace-browser-current").textContent,
    document.querySelector("#workspace-browser-path").value,
    document.querySelector("#workspace-browser-entries").textContent.includes("beta.txt"),
  ]`)).toEqual([otherRoot, otherRoot, true]);

  // Return to root, then delete goneChild on disk so browsing it fails: old path/list/root stay intact and rows re-enable.
  await browser.evaluate(`(() => {
    const select = document.querySelector("#workspace-browser-root");
    select.value = ${JSON.stringify(root)};
    select.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await waitFor(browser, `document.querySelector("#workspace-browser-current").textContent === ${JSON.stringify(root)}
    && document.querySelector("#workspace-browser-entries").textContent.includes("gone-child")`);
  await rm(goneChild, { recursive: true, force: true });
  await browser.evaluate(`[...document.querySelectorAll("#workspace-browser-entries button.workspace-entry")]
    .find(node => node.textContent.includes("gone-child")).click()`);
  await waitFor(browser, `document.querySelector("#workspace-browser-feedback").textContent.includes("Couldn't read")`);
  expect(await browser.evaluate(`({
    current: document.querySelector("#workspace-browser-current").textContent,
    rootValue: document.querySelector("#workspace-browser-root").value,
    hasFastChild: document.querySelector("#workspace-browser-entries").textContent.includes("fast-child"),
    allEnabled: [...document.querySelectorAll("#workspace-browser-entries button.workspace-entry")].every(b => !b.disabled),
    pending: document.querySelector("#workspace-browser-entries").hasAttribute("data-pending"),
    status: document.querySelector("#workspace-browser-status").textContent,
    activeId: document.activeElement?.id,
  })`)).toEqual({
    current: root,
    rootValue: root,
    hasFastChild: true,
    allEnabled: true,
    pending: false,
    status: "",
    activeId: "workspace-browser-current",
  });

  // Submitting a bad path via Open directory retains the old listing and preserves the typed path for correction.
  const missingPath = join(base, "does-not-exist");
  await browser.evaluate(`(() => {
    const input = document.querySelector("#workspace-browser-path");
    input.value = ${JSON.stringify(missingPath)};
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  })()`);
  await browser.click("#workspace-browser-open");
  await waitFor(browser, `document.querySelector("#workspace-browser-feedback").textContent.includes("Couldn't open")`);
  expect(await browser.evaluate(`[
    document.querySelector("#workspace-browser-current").textContent,
    document.querySelector("#workspace-browser-path").value,
    document.querySelector("#workspace-browser-entries").textContent.includes("fast-child"),
  ]`)).toEqual([root, missingPath, true]);

  // Editing the path input while a browse is pending aborts it, re-enables old rows, and lets Open switch target.
  await browser.evaluate(`window.__browseGate.hold(${JSON.stringify(slowChild)})`);
  await browser.evaluate(`[...document.querySelectorAll("#workspace-browser-entries button.workspace-entry")]
    .find(node => node.textContent.includes("slow-child")).click()`);
  await waitFor(browser, `window.__browseGate.state(${JSON.stringify(slowChild)})?.started === true`);
  await browser.evaluate(`(() => {
    const input = document.querySelector("#workspace-browser-path");
    input.value = ${JSON.stringify(fastChild)};
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  })()`);
  expect(await browser.evaluate(`({
    aborted: window.__browseGate.state(${JSON.stringify(slowChild)})?.aborted,
    pending: document.querySelector("#workspace-browser-entries").hasAttribute("data-pending"),
    allEnabled: [...document.querySelectorAll("#workspace-browser-entries button.workspace-entry")].every(b => !b.disabled),
    status: document.querySelector("#workspace-browser-status").textContent,
  })`)).toEqual({ aborted: true, pending: false, allEnabled: true, status: "" });
  await browser.click("#workspace-browser-open");
  await waitFor(browser, `document.querySelector("#workspace-browser-current").textContent === ${JSON.stringify(fastChild)}
    && document.querySelector("#workspace-browser-entries").textContent.includes("fast.txt")`);
  await browser.evaluate(`window.__browseGate.release(${JSON.stringify(slowChild)})`);
  await Bun.sleep(40);
  expect(await browser.evaluate(`document.querySelector("#workspace-browser-current").textContent`)).toBe(fastChild);

  // Return to root and verify Escape closes cleanly during a pending browse and restores focus.
  await browser.click("#workspace-browser-up");
  await waitFor(browser, `document.querySelector("#workspace-browser-current").textContent === ${JSON.stringify(root)}`);
  await browser.evaluate(`window.__browseGate.hold(${JSON.stringify(slowChild)})`);
  await browser.evaluate(`[...document.querySelectorAll("#workspace-browser-entries button.workspace-entry")]
    .find(node => node.textContent.includes("slow-child")).click()`);
  await waitFor(browser, `window.__browseGate.state(${JSON.stringify(slowChild)})?.started === true`);
  await browser.press("Escape");
  await waitFor(browser, `!document.querySelector("#workspace-browser-dialog").open`);
  expect(await browser.evaluate(`window.__browseGate.state(${JSON.stringify(slowChild)})?.aborted`)).toBe(true);
  await browser.evaluate(`window.__browseGate.release(${JSON.stringify(slowChild)})`);
  await Bun.sleep(40);
  expect(await browser.evaluate(`document.querySelector("#workspace-browser-dialog").open`)).toBe(false);
  expect(await browser.evaluate(`document.activeElement?.id`)).toBe("workspace-browser-button");
}, 30_000);

browserTest("child and parent reveals follow real canonical hierarchy while preserving touch targets and Open/Use", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "omo-folder-dir-")));
  cleanups.push(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "workspace");
  const child = join(root, "level-1");
  const grandchild = join(child, "level-2");
  await mkdir(grandchild, { recursive: true });
  await Promise.all([
    writeFile(join(child, "c.txt"), "child"),
    writeFile(join(grandchild, "g.txt"), "grandchild"),
  ]);
  const app = await startApp({
    dataDir: join(base, "data"), workspaces: [root], engineCommand: [join(base, "missing-engine")], port: 0,
  });
  cleanups.push(() => app.stop());

  // Verify on 320px narrow mobile viewport to guard touch targets and horizontal overflow.
  await using browser = new Bun.WebView({ backend: { type: "chrome", path: chromium ?? undefined, url: false }, width: 320, height: 640 });
  await browser.navigate("about:blank");
  await browser.cdp("Page.addScriptToEvaluateOnNewDocument", { source: 'localStorage.setItem("omo-web-language", "en")' });
  await browser.navigate(app.url.href);
  await waitFor(browser, `document.querySelector("#connection").dataset.state !== "loading"`);

  await browser.click("#open-navigation");
  await waitFor(browser, `document.querySelector("#navigation").classList.contains("is-open")`);
  await browser.click("#workspace-browser-button");
  await waitFor(browser, `document.querySelector("#workspace-browser-current").textContent === ${JSON.stringify(root)}`);
  await browser.evaluate(`Promise.allSettled(document.querySelector("#workspace-browser-dialog").getAnimations().map(a => a.finished))`);

  // Touch targets remain >= 44px at 320px width after dialog entry settles.
  const targets = await browser.evaluate<number[]>(`[
    ...document.querySelectorAll("#workspace-browser-dialog button:not([hidden])"),
  ].filter(node => node.getClientRects().length).map(node => Math.min(node.getBoundingClientRect().width, node.getBoundingClientRect().height))`);
  expect(targets.length).toBeGreaterThan(0);
  expect(targets.every(size => size >= 44)).toBe(true);

  // Real child navigation via non-canonical path in Open directory normalizes to canonical path and reveals as "child".
  await browser.evaluate(`(() => {
    const input = document.querySelector("#workspace-browser-path");
    input.value = ${JSON.stringify(`${child}/./`)};
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  })()`);
  await browser.click("#workspace-browser-open");
  await waitFor(browser, `document.querySelector("#workspace-browser-current").textContent === ${JSON.stringify(child)}
    && document.querySelector("#workspace-browser-entries").textContent.includes("level-2")`);
  expect(await browser.evaluate(`({
    canonicalInput: document.querySelector("#workspace-browser-path").value,
    currentReveal: document.querySelector("#workspace-browser-current").dataset.reveal,
    entriesReveal: document.querySelector("#workspace-browser-entries").dataset.reveal,
    activeId: document.activeElement?.id,
    noHorizontalOverflow: document.querySelector("#workspace-browser-dialog").scrollWidth <= document.querySelector("#workspace-browser-dialog").clientWidth,
  })`)).toEqual({
    canonicalInput: child,
    currentReveal: "child",
    entriesReveal: "child",
    activeId: "workspace-browser-current",
    noHorizontalOverflow: true,
  });

  // Consecutive child hop into grandchild keeps "child" direction and triggers child reveal animation.
  await browser.evaluate(`[...document.querySelectorAll("#workspace-browser-entries button.workspace-entry")]
    .find(node => node.textContent.includes("level-2")).click()`);
  await waitFor(browser, `document.querySelector("#workspace-browser-current").textContent === ${JSON.stringify(grandchild)}`);
  expect(await browser.evaluate(`({
    currentReveal: document.querySelector("#workspace-browser-current").dataset.reveal,
    entriesReveal: document.querySelector("#workspace-browser-entries").dataset.reveal,
    currentAnim: getComputedStyle(document.querySelector("#workspace-browser-current")).animationName,
    rowAnim: getComputedStyle(document.querySelector("#workspace-browser-entries")).animationName,
  })`)).toEqual({
    currentReveal: "child",
    entriesReveal: "child",
    currentAnim: "workspace-reveal-child",
    rowAnim: "workspace-reveal-child",
  });

  // Real parent navigation via keyboard Enter on Parent directory reveals as "parent" and keeps focus on current path.
  await browser.evaluate(`document.querySelector("#workspace-browser-up").focus()`);
  await browser.press("Enter");
  await waitFor(browser, `document.querySelector("#workspace-browser-current").textContent === ${JSON.stringify(child)}`);
  expect(await browser.evaluate(`({
    currentReveal: document.querySelector("#workspace-browser-current").dataset.reveal,
    entriesReveal: document.querySelector("#workspace-browser-entries").dataset.reveal,
    currentAnim: getComputedStyle(document.querySelector("#workspace-browser-current")).animationName,
    rowAnim: getComputedStyle(document.querySelector("#workspace-browser-entries")).animationName,
    activeId: document.activeElement?.id,
  })`)).toEqual({
    currentReveal: "parent",
    entriesReveal: "parent",
    currentAnim: "workspace-reveal-parent",
    rowAnim: "workspace-reveal-parent",
    activeId: "workspace-browser-current",
  });

  // Parent navigation above initial authorized root still honors prepare -> confirm -> browse and reveals as "parent".
  await browser.click("#workspace-browser-up");
  await waitFor(browser, `document.querySelector("#workspace-browser-current").textContent === ${JSON.stringify(root)}`);
  await browser.click("#workspace-browser-up");
  await waitFor(browser, `document.querySelector("#workspace-browser-current").textContent === ${JSON.stringify(base)}`);
  expect(await browser.evaluate(`document.querySelector("#workspace-browser-entries").dataset.reveal`)).toBe("parent");

  // Reduced motion disables reveal animations without breaking navigation.
  await browser.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await browser.evaluate(`[...document.querySelectorAll("#workspace-browser-entries button.workspace-entry")]
    .find(node => node.textContent.includes("workspace")).click()`);
  await waitFor(browser, `document.querySelector("#workspace-browser-current").textContent === ${JSON.stringify(root)}`);
  expect(await browser.evaluate(`[
    getComputedStyle(document.querySelector("#workspace-browser-current")).animationName,
    getComputedStyle(document.querySelector("#workspace-browser-entries")).animationName,
  ]`)).toEqual(["none", "none"]);

  // Use for sessions authorizes and selects child directory cleanly.
  await browser.evaluate(`[...document.querySelectorAll("#workspace-browser-entries button.workspace-entry")]
    .find(node => node.textContent.includes("level-1")).click()`);
  await waitFor(browser, `document.querySelector("#workspace-browser-current").textContent === ${JSON.stringify(child)}`);
  await browser.click("#workspace-browser-use");
  await waitFor(browser, `!document.querySelector("#workspace-browser-dialog").open`);
  expect(await browser.evaluate(`[...document.querySelectorAll("#workspace-select option")].map(o => o.value)`)).toContain(child);
}, 30_000);
