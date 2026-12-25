import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startApp } from "../src/server.ts";

const chromium = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");
const browserTest = test.skipIf(!chromium || typeof Bun.WebView !== "function");

async function waitFor(browser: Bun.WebView, condition: string): Promise<void> {
  await browser.evaluate(`new Promise((resolve, reject) => {
    const observer = new MutationObserver(check);
    const timer = setTimeout(() => { observer.disconnect(); reject(Error(${JSON.stringify(condition)})); }, 10000);
    function check() { if (${condition}) { clearTimeout(timer); observer.disconnect(); resolve(true); } }
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    check();
  })`);
}

browserTest("separate origins share membership and appearance without disturbing a draft or resuming on restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "ow-browser-"));
  const settings = {
    dataDir: join(root, "private"), workspaces: [root], port: 0, sendFile: true,
    engineCommand: [process.execPath, fileURLToPath(new URL("./engine-fixture.ts", import.meta.url))] as const,
  };
  let app = await startApp(settings);
  let failNextWrite = false;
  const secondDocument = Promise.withResolvers<void>();
  let retryObserved: ((status: number) => void) | undefined;
  const proxy = () => Bun.serve({
    hostname: "127.0.0.1", port: 0, idleTimeout: 0,
    async fetch(request) {
      const target = new URL(new URL(request.url).pathname + new URL(request.url).search, app.url);
      if (target.pathname === "/fixture/english-document-ready") {
        secondDocument.resolve();
        return new Response(null, { status: 204 });
      }
      const headers = new Headers(request.headers);
      headers.set("Host", app.url.host);
      if (target.pathname === "/api/workbench-state" && request.method === "POST" && failNextWrite) {
        failNextWrite = false;
        return Response.json({ code: "synthetic_failure", error: "Synthetic interruption" }, { status: 503 });
      }
      const response = await app.fetch(new Request(target, { method: request.method, headers,
        ...(request.method === "GET" ? {} : { body: request.body }) }));
      if (target.pathname === "/api/workbench-state" && request.method === "POST" && retryObserved) {
        retryObserved(response.status);
        retryObserved = undefined;
      }
      return response;
    },
  });
  using originA = proxy();
  using originB = proxy();
  try {
    let bootstrap = await (await fetch(new URL("/api/bootstrap", app.url))).json();
    const create = async (name: string) => {
      const response = await fetch(new URL("/api/sessions", app.url), {
        method: "POST", headers: { "Content-Type": "application/json", "X-OmO-Token": bootstrap.token },
        body: JSON.stringify({ cwd: root, name }),
      });
      expect(response.status).toBe(201);
      return String((await response.json()).session.id);
    };
    const second = await create("Second synthetic session");
    await app.stop();
    app = await startApp(settings);
    bootstrap = await (await fetch(new URL("/api/bootstrap", app.url))).json();
    const first = await create("First synthetic session");
    await using a = new Bun.WebView({ backend: { type: "chrome", path: chromium ?? undefined, url: false }, width: 1440, height: 900 });
    await using b = new Bun.WebView({ backend: { type: "chrome", path: chromium ?? undefined, url: false }, width: 1440, height: 900 });
    await a.navigate("about:blank");
    await a.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
      if (location.origin === ${JSON.stringify(originA.url.origin)} && !sessionStorage.getItem("seeded")) {
        sessionStorage.setItem("seeded", "1");
        sessionStorage.setItem("omo-web-open-sessions", ${JSON.stringify(JSON.stringify([first, second]))});
        localStorage.setItem("omo-web-theme", "dark");
        localStorage.setItem("omo-web-language", "en");
      }
    ` });
    await a.navigate(originA.url.href);
    const row = (id: string) => `[data-session="${id}"]`;
    await waitFor(a, `document.querySelector(${JSON.stringify(row(first))}) && document.querySelector(${JSON.stringify(row(second))}) && document.querySelector("#connection").dataset.state === "online"`);
    await a.click(row(first));
    await waitFor(a, `!document.querySelector("#prompt").disabled`);
    await a.click("#prompt");
    await a.type("Keep this synthetic draft");
    expect(await a.evaluate(`document.querySelector('#files').accept`)).toBe("");
    await a.evaluate(`(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['From the composer'], 'review notes.txt', { type: 'text/plain' }));
      const input = document.querySelector('#files');
      input.files = transfer.files; input.dispatchEvent(new Event('change'));
    })()`);
    await waitFor(a, `!document.querySelector('#attach').disabled && !document.querySelector('#attachments').hidden
      && document.querySelector('#attachments').textContent.includes('review notes.txt')`);
    expect(await a.evaluate(`document.querySelector('#prompt').value`)).toBe("Keep this synthetic draft");
    expect(await Bun.file(join(root, "review notes.txt")).exists()).toBe(false);
    expect(await readdir(join(settings.dataDir, "attachments"))).toEqual([]);
    await b.navigate("about:blank");
    await b.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
      if (location.origin === ${JSON.stringify(originB.url.origin)} && !sessionStorage.getItem("seeded")) {
        sessionStorage.setItem("seeded", "1");
        sessionStorage.setItem("omo-web-open-sessions", JSON.stringify([{ id: "obsolete", cwd: "/retired/private-path", name: "/retired/private-path", updatedAt: 1, archived: false }]));
        localStorage.setItem("omo-web-theme", "light");
      } else if (location.origin === ${JSON.stringify(originB.url.origin)} && localStorage.getItem("omo-web-language") === "en") {
        addEventListener("DOMContentLoaded", () => fetch("/fixture/english-document-ready"), { once: true });
      }
    ` });
    await b.navigate(originB.url.href);
    // The first document paints the shared theme and session rail just before
    // applying A's English preference via reload. Observe the new document.
    await secondDocument.promise;
    expect(await b.evaluate(`document.documentElement.lang`)).toBe("en");
    await waitFor(b, `document.querySelector(${JSON.stringify(row(first))}) && document.querySelector(${JSON.stringify(row(second))}) && !document.querySelector('[data-session="obsolete"]') && document.documentElement.dataset.theme === "dark"`);
    expect(await b.evaluate(`document.body.textContent.includes("/retired/private-path")`)).toBe(false);
    expect(await b.evaluate(`document.querySelector('#attachments').textContent`)).not.toContain("review notes.txt");
    await b.click(`[data-remove-session="${second}"]`);
    await waitFor(a, `!document.querySelector(${JSON.stringify(row(second))})`);
    await b.evaluate(`(() => {
      sessionStorage.setItem("omo-web-selected-session", ${JSON.stringify(second)});
      localStorage.setItem("omo-web-open-sessions", ${JSON.stringify(JSON.stringify([first, second]))});
    })()`);
    await b.reload();
    await waitFor(b, `document.querySelector("#connection").dataset.state === "online" &&
      !document.querySelector(${JSON.stringify(row(second))}) &&
      !JSON.parse(localStorage.getItem("omo-web-open-sessions") || "[]").includes(${JSON.stringify(second)})`);
    expect(await b.evaluate(`document.querySelector("#welcome").hidden`)).toBe(false);
    const mutateFrom = (browser: Bun.WebView, type: "open" | "remove", id: string, base: number) =>
      browser.evaluate(`fetch("/api/workbench-state", { method: "POST",
        headers: { "Content-Type": "application/json", "X-OmO-Token": ${JSON.stringify(bootstrap.token)} },
        body: JSON.stringify(${JSON.stringify({ type, id, base })}) }).then(response => response.status)`);
    let revision = (await (await fetch(new URL("/api/workbench-state", app.url))).json()).revision;
    expect(await Promise.all([mutateFrom(a, "open", "concurrent-a", revision), mutateFrom(b, "open", "concurrent-b", revision)]))
      .toEqual([200, 200]);
    await waitFor(a, `document.querySelector(${JSON.stringify(row("concurrent-a"))}) && document.querySelector(${JSON.stringify(row("concurrent-b"))})`);
    revision = (await (await fetch(new URL("/api/workbench-state", app.url))).json()).revision;
    expect(await Promise.all([mutateFrom(a, "remove", "concurrent-a", revision), mutateFrom(b, "remove", "concurrent-b", revision)]))
      .toEqual([200, 200]);
    await waitFor(a, `!document.querySelector(${JSON.stringify(row("concurrent-a"))}) && !document.querySelector(${JSON.stringify(row("concurrent-b"))})`);
    await b.evaluate(`(() => { const select = document.querySelector("#theme"); select.value = "light"; select.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await waitFor(a, `document.documentElement.dataset.theme === "light"`);
    expect(await a.evaluate(`document.documentElement.dataset.effects`)).toBe("strong");
    const effect = (level: string) => b.evaluate(`(() => {
      const select = document.querySelector("#effects"); select.value = ${JSON.stringify(level)}; select.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    const wash = (browser: Bun.WebView) => browser.evaluate(`getComputedStyle(document.documentElement).getPropertyValue("--fx-wash").trim()`);
    expect(await wash(a)).toBe("32%");
    await effect("gentle");
    await waitFor(a, `document.documentElement.dataset.effects === "gentle"`);
    expect(await wash(a)).toBe("13%");
    await effect("vivid");
    await waitFor(a, `document.documentElement.dataset.effects === "vivid"`);
    expect(await wash(a)).toBe("52%");
    const retried = Promise.withResolvers<number>();
    retryObserved = retried.resolve;
    failNextWrite = true;
    await b.evaluate(`(() => { const select = document.querySelector("#palette"); select.value = "teal"; select.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    expect(await retried.promise).toBe(200);
    await waitFor(a, `document.documentElement.dataset.palette === "teal"`);
    expect(await a.evaluate(`document.querySelector("#prompt").value`)).toBe("Keep this synthetic draft");
    await b.evaluate(`(() => { const select = document.querySelector("#language-select"); select.value = "zh-CN"; select.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await waitFor(a, `!document.querySelector("#language-feedback").hidden`);
    expect(await a.evaluate(`document.querySelector("#prompt").value`)).toBe("Keep this synthetic draft");
    expect(await a.evaluate(`document.querySelector('#attachments').textContent`)).toContain("review notes.txt");
    expect(await readdir(join(settings.dataDir, "attachments"))).toEqual([]);
    expect((await readFile(join(settings.dataDir, "workbench.sqlite"))).includes(Buffer.from("Keep this synthetic draft"))).toBe(false);
    await a.evaluate(`localStorage.setItem("omo-web-language", "zh-CN")`);
    await app.stop();
    app = await startApp(settings);
    await a.reload();
    await waitFor(a, `document.querySelector(${JSON.stringify(row(first))}) && document.querySelector("#connection").dataset.state === "online"`);
    const after = await (await fetch(new URL("/api/bootstrap", app.url))).json();
    expect(after.sessions.find((session: { id: string }) => session.id === first).active).toBe(false);
    expect(await a.evaluate(`Boolean(document.querySelector(${JSON.stringify(row(second))}))`)).toBe(false);
    expect(await a.evaluate(`document.documentElement.dataset.theme`)).toBe("light");
    expect(await a.evaluate(`document.documentElement.dataset.palette`)).toBe("teal");
    expect(await a.evaluate(`document.documentElement.dataset.effects`)).toBe("vivid");
    expect(await a.evaluate(`document.documentElement.lang`)).toBe("zh-CN");
  } finally {
    await app.stop();
    await rm(root, { recursive: true, force: true });
  }
}, 60000);

browserTest("durable archived view restores without opening a conversation or taking over the other tab", async () => {
  const root = await mkdtemp(join(tmpdir(), "ow-nav-browser-"));
  const settings = {
    dataDir: join(root, "private"), workspaces: [root], port: 0,
    engineCommand: [process.execPath, fileURLToPath(new URL("./engine-fixture.ts", import.meta.url))] as const,
  };
  const app = await startApp(settings);
  const proxy = () => Bun.serve({
    hostname: "127.0.0.1", port: 0, idleTimeout: 0,
    async fetch(request) {
      const target = new URL(new URL(request.url).pathname + new URL(request.url).search, app.url);
      const headers = new Headers(request.headers);
      headers.set("Host", app.url.host);
      return app.fetch(new Request(target, { method: request.method, headers,
        ...(request.method === "GET" ? {} : { body: request.body }) }));
    },
  });
  using originA = proxy();
  using originB = proxy();
  try {
    const bootstrap = await (await fetch(new URL("/api/bootstrap", app.url))).json();
    const create = async (name: string) => {
      const response = await fetch(new URL("/api/sessions", app.url), {
        method: "POST", headers: { "Content-Type": "application/json", "X-OmO-Token": bootstrap.token },
        body: JSON.stringify({ cwd: root, name }),
      });
      expect(response.status).toBe(201);
      return String((await response.json()).session.id);
    };
    const alpha = await create("Alpha synthetic");
    const state = async () => (await (await fetch(new URL("/api/workbench-state", app.url))).json());
    const waitArchived = async (expected: boolean) => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && (await state()).navigation.archived !== expected) await Bun.sleep(25);
      expect((await state()).navigation.archived).toBe(expected);
    };
    await using a = new Bun.WebView({ backend: { type: "chrome", path: chromium ?? undefined, url: false }, width: 1440, height: 900 });
    await a.navigate(originA.url.href);
    await waitFor(a, `document.querySelector("#connection").dataset.state === "online"`);
    expect(await a.evaluate(`({
      welcome: !document.querySelector("#welcome").hidden,
      open: !!document.querySelector('[data-session="${alpha}"]'),
    })`)).toEqual({ welcome: true, open: false });
    expect((await state()).sessions).toEqual([]);
    {
      const revision = (await state()).revision;
      const response = await fetch(new URL("/api/workbench-state", app.url), {
        method: "POST", headers: { "Content-Type": "application/json", "X-OmO-Token": bootstrap.token },
        body: JSON.stringify({ type: "open", id: alpha, base: revision }),
      });
      expect(response.status).toBe(200);
    }
    await using b = new Bun.WebView({ backend: { type: "chrome", path: chromium ?? undefined, url: false }, width: 1440, height: 900 });
    await waitFor(a, `document.querySelector("#connection").dataset.state === "online" && document.querySelector('#archived')`);
    await waitFor(a, `document.querySelector('[data-session="${alpha}"]')`);
    await a.click("#archived");
    await waitFor(a, `document.querySelector("#archived").getAttribute("aria-pressed") === "true"`);
    {
      const deadline = Date.now() + 10000;
      let seen = false;
      while (Date.now() < deadline) {
        seen = (await state()).navigation.archived;
        if (seen === true) break;
        await Bun.sleep(50);
      }
      expect(seen).toBe(true);
    }
    await b.navigate(originB.url.href);
    await waitFor(b, `document.querySelector("#connection").dataset.state === "online" && document.querySelector("#archived").getAttribute("aria-pressed") === "true"`);
    expect(await b.evaluate(`!document.querySelector("#welcome").hidden`)).toBe(true);
    expect(await b.evaluate(`document.querySelector('[data-session="${alpha}"]') === null`)).toBe(true);
    await b.click("#recent");
    await waitFor(b, `document.querySelector("#recent").getAttribute("aria-pressed") === "true"`);
    {
      const deadline = Date.now() + 10000;
      let seen = true;
      while (Date.now() < deadline) {
        seen = (await state()).navigation.archived;
        if (seen === false) break;
        await Bun.sleep(50);
      }
      expect(seen).toBe(false);
    }
    expect(await a.evaluate(`document.querySelector("#archived").getAttribute("aria-pressed") === "true"`)).toBe(true);
    // Every wait below observes a real server transition, not the pre-click value.
    await b.click("#archived");
    await waitArchived(true);
    await a.click("#recent");
    await waitArchived(false);
    await b.click("#archived");
    await waitArchived(true);
    // Explicitly reselecting an already highlighted filter must still win over the other tab.
    await a.click("#recent");
    await waitArchived(false);
    await a.reload();
    await waitFor(a, `document.querySelector("#connection").dataset.state === "online" && document.querySelector("#recent").getAttribute("aria-pressed") === "true" && document.querySelector('[data-session="${alpha}"]')`);
    expect(await a.evaluate(`!document.querySelector("#welcome").hidden`)).toBe(true);
  } finally {
    await app.stop();
    await rm(root, { recursive: true, force: true });
  }
}, 60000);
