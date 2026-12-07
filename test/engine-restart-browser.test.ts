import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startApp } from "../src/server.ts";

const chromium = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");
const browserTest = test.skipIf(!chromium || typeof Bun.WebView !== "function");
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function waitFor(browser: Bun.WebView, condition: string): Promise<boolean> {
  return browser.evaluate(`new Promise((resolve, reject) => {
    const observer = new MutationObserver(check);
    const timeout = setTimeout(() => { observer.disconnect(); reject(Error(${JSON.stringify(condition)})); }, 8000);
    function check() { if (${condition}) { clearTimeout(timeout); observer.disconnect(); resolve(true); } }
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    check();
  })`);
}

browserTest("Restart OmO asks for a finished turn, then reboots the host and re-reads the session", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "omo-restart-ui-")));
  cleanups.push(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "workspace");
  await mkdir(root);
  const app = await startApp({
    dataDir: join(base, "data"), workspaces: [root], port: 0,
    engineCommand: [process.execPath, fileURLToPath(new URL("./engine-fixture.ts", import.meta.url))],
  });
  cleanups.push(() => app.stop());
  const requests: string[] = [];
  const bootstrap = await (await fetch(new URL("/api/bootstrap", app.url))).json() as { token: string };
  const restart = await fetch(new URL("/api/engine/restart", app.url), {
    method: "POST", body: "{}",
    headers: { Origin: app.url.origin, "Content-Type": "application/json", "X-OmO-Token": bootstrap.token },
  });
  requests.push(`restart:${restart.status}`);
  expect(restart.status).toBe(200);
  expect(await restart.json()).toMatchObject({ engine: { online: true } });
  expect((await fetch(new URL("/api/engine/restart", app.url), {
    method: "POST", body: "{}", headers: { Origin: app.url.origin, "Content-Type": "application/json" },
  })).status).toBe(403);

  await using browser = new Bun.WebView({ backend: { type: "chrome", path: chromium ?? undefined, url: false }, width: 390, height: 844 });
  await browser.navigate(app.url.href);
  await waitFor(browser, `document.querySelector("#connection").dataset.state === "online"
    && !document.querySelector("#engine-restart").hidden`);
  await browser.click("#open-navigation");
  await waitFor(browser, `document.querySelector("#navigation").classList.contains("is-open")`);
  const target = await browser.evaluate<{ hit: boolean; width: number; height: number }>(`(() => {
    const button = document.querySelector("#engine-restart");
    const box = button.getBoundingClientRect();
    return { hit: button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)),
      width: box.width, height: box.height };
  })()`);
  expect(target.hit).toBe(true);
  expect(target.height).toBeGreaterThanOrEqual(44);
  expect(requests).toEqual(["restart:200"]);

  await browser.click("#engine-restart");
  await waitFor(browser, `document.querySelector("#connection").dataset.state === "online"
    && document.querySelector("#engine-restart").textContent.includes("重启")`);
  expect(await browser.evaluate(`document.querySelector("#engine-version").textContent`)).toContain("引擎");
});
