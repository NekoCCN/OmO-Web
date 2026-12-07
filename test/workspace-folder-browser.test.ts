import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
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

  await browser.click("#workspace-browser-remove");
  await waitFor(browser, `document.querySelector("#workspace-browser-feedback").textContent.includes("Removed from workspaces")`);
  expect(await browser.evaluate(`[...document.querySelectorAll("#workspace-browser-root option")].map(option => option.value)`)).toEqual([""]);
  expect((await readdir(root)).sort()).toEqual(["fresh"]);
  expect(await browser.evaluate(`document.activeElement === document.querySelector("#workspace-browser-path")`)).toBe(true);
}, 30_000);
