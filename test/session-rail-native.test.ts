import { expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startApp } from "../src/server.ts";
import { seedOpenedSessions } from "./opened-session-fixture.ts";

const chrome = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");
const browserTest = test.skipIf(!chrome || typeof Bun.WebView !== "function");

async function waitFor(browser: Bun.WebView, condition: string): Promise<void> {
  await browser.evaluate(`new Promise((resolve, reject) => {
    const observer = new MutationObserver(check);
    const timer = setTimeout(() => { observer.disconnect(); reject(Error(${JSON.stringify(condition)})); }, 5000);
    function check() { if (${condition}) { clearTimeout(timer); observer.disconnect(); resolve(true); } }
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    check();
  })`);
}

browserTest("pause stops running and queued work without deleting the record or draft", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omo-rail-browser-")));
  const cwd = join(root, "workspace");
  const dataDir = join(root, "web");
  await mkdir(cwd);
  const app = await startApp({ dataDir, workspaces: [cwd], port: 0,
    engineCommand: [process.execPath, fileURLToPath(new URL("./session-close-engine-fixture.ts", import.meta.url)), root] });
  try {
    const bootstrap = await (await fetch(new URL("/api/bootstrap", app.url))).json();
    const post = (path: string, body: object) => fetch(new URL(path, app.url), {
      method: "POST", headers: { Origin: app.url.origin, "Content-Type": "application/json", "X-OmO-Token": bootstrap.token },
      body: JSON.stringify(body),
    });
    const create = async (name: string): Promise<string> => {
      const response = await post("/api/sessions", { cwd, name });
      expect(response.status).toBe(201);
      return (await response.json()).session.id;
    };
    const id = await create("target");
    const sibling = await create("sibling");
    const action = (body: object) => post(`/api/sessions/${id}/actions`, body);
    expect((await action({ action: "prompt", message: "Start streaming" })).status).toBe(200);
    expect((await action({ action: "prompt", message: "Queued", mode: "follow_up" })).status).toBe(200);
    const journal = Bun.file(join(dataDir, "sessions", `${id}.jsonl`));
    const original = await journal.text();
    const calls = async () => (await Bun.file(join(root, "rpc")).text()).trim().split("\n");
    const before = await calls();
    const dataStore = { directory: join(root, "browser-profile") };
    await using browser = new Bun.WebView({ backend: { type: "chrome", path: chrome ?? undefined, url: false }, dataStore, width: 1440, height: 900 });
    await seedOpenedSessions(browser, app.url, [id, sibling]);
    await browser.navigate(app.url.href);
    await waitFor(browser, `document.querySelector('[data-session="${id}"]')`);
    await browser.click(`[data-session="${id}"]`);
    await waitFor(browser, `!document.querySelector("#prompt").disabled`);
    await browser.click("#prompt");
    await browser.type("Keep this draft");
    await browser.click(`[data-pause-session="${id}"]`);
    await waitFor(browser, `!document.querySelector("#resume").hidden`);
    expect(await browser.evaluate(`document.querySelector("#prompt").value`)).toBe("Keep this draft");
    expect(await browser.evaluate(`Boolean(document.querySelector('[data-session="${id}"]'))`)).toBe(true);
    const paused = await calls();
    expect(paused.slice(before.length).map(line => line.split(" ")[0]).filter(name =>
      ["clear_queue", "abort", "close_session"].includes(name))).toEqual(["clear_queue", "abort", "close_session"]);
    expect(await journal.text()).toBe(original);
    browser.close();
    await using freshTab = new Bun.WebView({ backend: { type: "chrome", path: chrome ?? undefined, url: false }, dataStore, width: 1440, height: 900 });
    await freshTab.navigate(app.url.href);
    await waitFor(freshTab, `document.querySelector('[data-session="${id}"]')`);
    expect(await freshTab.evaluate(`document.querySelector("#welcome").hidden`)).toBe(false);
    expect((await calls()).filter(line => line.startsWith("open_session "))).toEqual(paused.filter(line => line.startsWith("open_session ")));
    await freshTab.evaluate(`(() => {
      const original = window.fetch;
      window.railWrite = new Promise((resolve, reject) => {
        const timer = setTimeout(() => { window.fetch = original; reject(Error("membership write timed out")); }, 5000);
        window.fetch = async (...args) => {
          const response = await original(...args);
          if (args[0] === "/api/workbench-state" && args[1]?.method === "POST" &&
              JSON.parse(args[1].body).type === "remove" && JSON.parse(args[1].body).id === ${JSON.stringify(id)}) {
            clearTimeout(timer); window.fetch = original;
            if (response.ok) resolve(true); else reject(Error("membership write failed"));
          }
          return response;
        };
      });
    })()`);
    await freshTab.click(`[data-remove-session="${id}"]`);
    await waitFor(freshTab, `!document.querySelector('[data-session="${id}"]')`);
    await freshTab.evaluate("window.railWrite");
    expect(await freshTab.evaluate(`Boolean(document.querySelector('[data-session="${sibling}"]'))`)).toBe(true);
    expect(await journal.text()).toBe(original);
    expect((await calls()).filter(line => line.startsWith("close_session "))).toEqual(paused.filter(line => line.startsWith("close_session ")));
    const relaunchProfile = join(root, "relaunch-profile");
    for (const seed of [true, false]) {
      const code = `
        import { watch } from "node:fs";
        import { lstat } from "node:fs/promises";
        const view = new Bun.WebView({ backend: { type: "chrome", path: ${JSON.stringify(chrome)} },
          dataStore: { directory: ${JSON.stringify(relaunchProfile)} } });
        await view.navigate("about:blank");
        if (${seed}) await view.cdp("Page.addScriptToEvaluateOnNewDocument", { source:
          ${JSON.stringify(`if (location.origin === ${JSON.stringify(app.url.origin)}) sessionStorage.setItem("omo-web-open-sessions", ${JSON.stringify(JSON.stringify([id]))});`)} });
        await view.navigate(${JSON.stringify(app.url.href)});
        await view.evaluate(\`new Promise((resolve, reject) => {
          const observer = new MutationObserver(check);
          const timer = setTimeout(() => { observer.disconnect(); reject(Error("removed rail row reappeared")); }, 5000);
          function check() { if (!document.querySelector('[data-session="${id}"]') &&
              document.querySelector('[data-session="${sibling}"]') &&
              document.querySelector("#connection").dataset.state === "online") {
            clearTimeout(timer); observer.disconnect(); resolve(true);
          } }
          observer.observe(document.body, { childList: true, subtree: true, attributes: true }); check();
        })\`).catch(error => { throw Error("seed=${seed}; " + error); });
        const closed = new Promise((resolve, reject) => {
          const timer = setTimeout(() => { watcher.close(); reject(Error("Chrome did not close")); }, 5000);
          const watcher = watch(${JSON.stringify(relaunchProfile)}, async (_, filename) => {
            if (filename !== "SingletonLock") return;
            try { await lstat(${JSON.stringify(join(relaunchProfile, "SingletonLock"))}); }
            catch (error) {
              if (error.code !== "ENOENT") { clearTimeout(timer); watcher.close(); reject(error); return; }
              clearTimeout(timer); watcher.close(); resolve(true);
            }
          });
        });
        await view.cdp("Browser.close");
        await closed;
        view.close();
      `;
      const child = Bun.spawn([process.execPath, "-e", code], { env: process.env, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
      const error = await new Response(child.stderr).text();
      expect({ exit: await child.exited, error }).toEqual({ exit: 0, error: "" });
    }
    expect((await calls()).filter(line => line.startsWith("open_session "))).toEqual(paused.filter(line => line.startsWith("open_session ")));
    const siblingJournal = Bun.file(join(dataDir, "sessions", `${sibling}.jsonl`));
    const siblingRecord = await siblingJournal.text();
    const beforeRemove = await calls();
    await freshTab.click(`[data-remove-session="${sibling}"]`);
    await waitFor(freshTab, `!document.querySelector('[data-session="${sibling}"]')`);
    expect((await calls()).slice(beforeRemove.length).map(line => line.split(" ")[0]))
      .toEqual(["get_state", "close_session"]);
    expect(await siblingJournal.text()).toBe(siblingRecord);
  } finally {
    await app.stop();
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
