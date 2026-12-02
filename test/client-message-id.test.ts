import { expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startApp } from "../src/server.ts";
import { newClientMessageId } from "../src/web/api.ts";
import { seedOpenedSessions } from "./opened-session-fixture.ts";

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test("mints an RFC v4 id through crypto.randomUUID when available", () => {
  expect(newClientMessageId()).toMatch(V4);
});

test("falls back to getRandomValues v4 when randomUUID is missing", () => {
  const cryptoObj = globalThis.crypto as unknown as Record<string, unknown>;
  const hadOwn = Object.prototype.hasOwnProperty.call(cryptoObj, "randomUUID");
  const saved = cryptoObj.randomUUID;
  try {
    cryptoObj.randomUUID = undefined;
    const ids = [newClientMessageId(), newClientMessageId(), newClientMessageId()];
    expect(new Set(ids).size).toBe(3);
    for (const id of ids) expect(id).toMatch(V4);
  } finally {
    if (hadOwn) cryptoObj.randomUUID = saved;
    else delete cryptoObj.randomUUID;
  }
});

const chrome = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");
test.skipIf(process.platform !== "linux" || !chrome || typeof Bun.WebView !== "function")(
  "plain wildcard HTTP sends a chat message without CORS", async () => {
    const cwd = await realpath(await mkdtemp(join(tmpdir(), "omo-plain-http-")));
    const app = await startApp({
      dataDir: join(cwd, "data"), workspaces: [cwd], port: 0,
      webEnv: { OMO_WEB_HOST: "0.0.0.0", OMO_WEB_ALLOW_UNAUTHENTICATED: "1" },
      engineCommand: [process.execPath, fileURLToPath(new URL("./engine-fixture.ts", import.meta.url))],
    });
    try {
      const url = new URL(`http://0.0.0.0:${app.url.port}`);
      const boot = await fetch(new URL("/api/bootstrap", url));
      expect(boot.headers.get("access-control-allow-origin")).toBeNull();
      const { token } = await boot.json();
      const create = (headers: HeadersInit) => fetch(new URL("/api/sessions", url), {
        method: "POST", headers, body: JSON.stringify({ cwd, name: "Plain HTTP" }),
      });
      const headers = { Origin: url.origin, "Content-Type": "application/json" };
      expect((await create(headers)).status).toBe(403);
      const created = await create({ ...headers, "X-OmO-Token": token });
      expect(created.status).toBe(201);
      const { session } = await created.json();
      await using browser = new Bun.WebView({
        backend: { type: "chrome", path: chrome ?? undefined, url: false }, width: 1200, height: 800,
      });
      await seedOpenedSessions(browser, url, [session.id]);
      await browser.navigate(url.href);
      expect(await browser.evaluate('[isSecureContext, typeof crypto.randomUUID, typeof crypto.getRandomValues]'))
        .toEqual([false, "undefined", "function"]);
      const wait = (condition: string) => browser.evaluate(`new Promise((resolve, reject) => {
        const until = performance.now() + 5000;
        function check() {
          if (${condition}) return resolve(true);
          if (performance.now() >= until) return reject(Error(${JSON.stringify(condition)}));
          requestAnimationFrame(check);
        }
        check();
      })`);
      const row = `[data-session="${session.id}"]`;
      await wait(`document.querySelector(${JSON.stringify(row)})`);
      await browser.click(row);
      await wait('document.querySelector("#prompt")?.disabled === false');
      await browser.click("#prompt");
      await browser.type("Wildcard HTTP witness");
      await browser.click("#send");
      await wait('document.body.textContent.includes("Echo: Wildcard HTTP witness")');
    } finally {
      await app.stop();
      await rm(cwd, { recursive: true, force: true });
    }
  }, 20000);
