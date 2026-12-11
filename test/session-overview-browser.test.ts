import { expect, test } from "bun:test";
import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sessionDirName } from "../src/cli-history.ts";
import { startApp } from "../src/server.ts";

const chrome = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");

test.skipIf(!["linux", "win32"].includes(process.platform) || !chrome || typeof Bun.WebView !== "function")(
  "previews an unselected directory through server pages and distinguishes skipped deletion", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "overview-preview-")));
    let app: Awaited<ReturnType<typeof startApp>> | undefined;
    try {
      const profile = join(root, "profile"), cwd = join(root, "retired");
      const bucket = join(profile, "sessions", sessionDirName(cwd));
      const engine = fileURLToPath(new URL("./session-handoff-engine-fixture.ts", import.meta.url));
      const durable = crypto.randomUUID();
      const heldId = crypto.randomUUID();
      const heldDir = join(bucket, "session-holders", heldId);
      await mkdir(heldDir, { recursive: true, mode: 0o700 });
      await writeFile(join(heldDir, "occupied"), "test");
      const journal = [JSON.stringify({ type: "session", version: 3, id: durable, cwd }),
        JSON.stringify({ type: "session_info", id: "title", name: "Read this conversation" }),
        ...Array.from({ length: 47 }, (_, index) => JSON.stringify({
          type: "message", id: `m${index}`, parentId: index ? `m${index - 1}` : "title",
          message: { role: index % 2 ? "assistant" : "user", content: index === 45
            ? `Long first paragraph ${"synthetic line ".repeat(800)}Marked in loaded content. ${"synthetic line ".repeat(15_000)}`
            : `Preview message ${index}` },
        })), JSON.stringify({ type: "message", id: "tool", parentId: "m46",
          message: { role: "toolResult", toolName: "bash", toolCallId: "large-tool",
            content: [{ type: "text", text: `Tool output ${"x".repeat(6000)} Tool body marker ${"x".repeat(210_000)}` }] },
        }), ""].join("\n");
      const source = join(bucket, "read.jsonl"), held = join(bucket, "keep.jsonl");
      await writeFile(source, journal, { mode: 0o600 });
      await writeFile(held, [JSON.stringify({ type: "session", version: 3, id: heldId, cwd }),
        JSON.stringify({ type: "session_info", id: "title", name: "Held conversation" }), ""].join("\n"), { mode: 0o600 });
      app = await startApp({ dataDir: join(root, "web"), workspaces: [root], cliAgentDir: profile,
        engineCommand: [process.execPath, engine], port: 0, terminalObserver: false });
      await using browser = new Bun.WebView({ backend: { type: "chrome", path: chrome ?? undefined, url: false }, width: 390, height: 540 });
      await browser.navigate("about:blank");
      const resize = (width: number, height: number) =>
        browser.cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
      await resize(390, 540);
      await browser.cdp("Page.addScriptToEvaluateOnNewDocument", { source: 'localStorage.setItem("omo-web-language", "en")' });
      await browser.navigate(app.url.href);
      const wait = (condition: string) => browser.evaluate(`new Promise((resolve, reject) => {
        const end = performance.now() + 6000;
        function tick() {
          if (${condition}) return resolve(true);
          if (performance.now() > end) return reject(Error(${JSON.stringify(condition)}));
          requestAnimationFrame(tick);
        }
        tick();
      })`);
      await wait('document.querySelector("#connection").dataset.state === "online"');
      await browser.click("#open-navigation");
      await browser.click("#session-overview-button");
      await wait('document.querySelector(".session-overview-folder")');
      await browser.click(".session-overview-folder");
      await wait('document.querySelectorAll("#session-overview-tree input").length === 2');
      expect(await browser.evaluate(`performance.getEntriesByType("resource").some(r => new URL(r.name).pathname.startsWith("/api/session-overview/sessions/"))`)).toBe(false);
      const row = 'input[aria-label="Read this conversation"]';
      const opener = '.session-overview-preview-button[aria-label="Preview: Read this conversation"]';
      async function click(selector: string) {
        const point = await browser.evaluate<{ x: number; y: number; hit: boolean }>(`(() => {
          const node = document.querySelector(${JSON.stringify(selector)});
          if (!node) throw Error(${JSON.stringify(`Missing ${selector}`)});
          node.scrollIntoView({ block: "center" });
          const rect = node.getBoundingClientRect();
          const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
          return { x, y, hit: node.contains(document.elementFromPoint(x, y)) };
        })()`);
        expect(point.hit).toBe(true);
        await browser.cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", buttons: 1, clickCount: 1 });
        await browser.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", buttons: 0, clickCount: 1 });
      }
      await click(opener);
      const displayed = (value: string) => `document.querySelector("#session-overview-preview-messages").textContent.includes(${JSON.stringify(value)})`;
      await wait(`${displayed("Preview message 46")} || !document.querySelector("#session-overview-preview-retry").hidden`);
      expect(await browser.evaluate('document.querySelector("#session-overview-preview-status").textContent')).toBe("");
      const evidence = process.env.OMO_OVERVIEW_PREVIEW_EVIDENCE;
      if (evidence) {
        await browser.evaluate(`(async () => {
          await document.fonts.ready;
          await Promise.allSettled(document.getAnimations().map(animation => animation.finished));
        })()`);
        await Bun.write(join(evidence, "preview-mobile.png"), await browser.screenshot());
        await resize(1440, 900);
        await browser.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
        await Bun.write(join(evidence, "preview-desktop.png"), await browser.screenshot());
        await resize(390, 540);
      }
      expect(await browser.evaluate(displayed("Preview message 0"))).toBe(false);
      await browser.click("#session-overview-preview-messages .transcript-load");
      await wait(displayed("Preview message 0"));
      expect(await browser.evaluate(displayed("Preview message 46"))).toBe(true);
      expect(await browser.evaluate(displayed("Marked in loaded content."))).toBe(false);
      const chunk = "#session-overview-preview-messages .transcript-content button";
      await click(chunk);
      await wait(`document.querySelector(${JSON.stringify(chunk)}).textContent === "Load next content chunk"`);
      await click(chunk);
      await wait(displayed("Marked in loaded content."));
      await click("#session-overview-preview-messages .tool-summary");
      const toolChunk = "#session-overview-preview-messages .tool-details .transcript-content button";
      await click(toolChunk);
      await wait(displayed("Tool body marker"));
      expect(await browser.evaluate(`document.querySelector("#session-overview-preview").scrollWidth <=
        document.querySelector("#session-overview-preview").clientWidth`)).toBe(true);
      await browser.press("Escape");
      await wait('document.activeElement.classList.contains("session-overview-preview-button")');
      const invalidRegistry = join(profile, "rpc-host-daemon", "0000000000000000");
      await mkdir(invalidRegistry, { recursive: true, mode: 0o700 });
      await writeFile(join(invalidRegistry, "endpoint.json"), "{}", { mode: 0o600 });
      await click(row);
      await click("#session-overview-delete");
      await click("#session-overview-apply");
      await wait(`document.querySelector(${JSON.stringify(row)})?.closest("[data-delete-failed]")
        ?.querySelector(".session-overview-failure")?.textContent.includes("CLI registration failed validation")`);
      const visualReceipt = `(() => {
        const status = document.querySelector("#session-overview-status");
        return [status.dataset.removal, getComputedStyle(status, "::after").animationName,
          getComputedStyle(status).color === getComputedStyle(document.querySelector("[data-delete-failed] .session-overview-failure")).color];
      })()`;
      expect(await browser.evaluate(visualReceipt)).toEqual(["failed", "removal-receipt", true]);
      expect(await readFile(source, "utf8")).toBe(journal);
      await rm(join(invalidRegistry, "endpoint.json"));
      await rm(invalidRegistry, { recursive: true });
      await click(row);
      await click('#session-overview-tree input[aria-label="Held conversation"]');
      await click("#session-overview-delete");
      await click("#session-overview-apply");
      const heldRow = '#session-overview-tree .cli-history-row:has(input[aria-label="Held conversation"])';
      await wait(`document.querySelector(${JSON.stringify(heldRow)})?.querySelector(".session-overview-failure")?.textContent.includes("In use")`);
      expect(await browser.evaluate(`(() => {
        const row = document.querySelector(${JSON.stringify(heldRow)});
        const reason = row.querySelector(".session-overview-failure");
        return row.hasAttribute("data-delete-failed") && reason.checkVisibility() &&
          row.querySelector("input").getAttribute("aria-describedby") === reason.id &&
          getComputedStyle(row.querySelector(".session-overview-name")).color === getComputedStyle(reason).color &&
          getComputedStyle(row).borderInlineStartColor === getComputedStyle(reason).color;
      })()`)).toBe(true);
      if (evidence) await Bun.write(join(evidence, "deletion-mobile.png"), await browser.screenshot());
      await browser.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      expect(await browser.evaluate(visualReceipt)).toEqual(["failed", "none", true]);
      expect(await browser.evaluate('document.querySelector("#session-overview-status").textContent')).toContain("Deleted 1");
      expect(await browser.evaluate('document.querySelector(".session-overview-folder").textContent.endsWith(" · 1")')).toBe(true);
      expect(await browser.evaluate(`Boolean(document.querySelector(${JSON.stringify(row)}))`)).toBe(false);
      expect(await Bun.file(source).exists()).toBe(false);
      expect(await readFile(held, "utf8")).toContain("Held conversation");
      expect(await Bun.file(join(invalidRegistry, "endpoint.json")).exists()).toBe(false);
      await appendFile(held, `${JSON.stringify({ type: "message", id: "added", parentId: "title",
        message: { role: "user", content: "Updated after listing" } })}\n`);
      const heldPreview = '.session-overview-preview-button[aria-label="Preview: Held conversation"]';
      await click(heldPreview);
      await wait('!document.querySelector("#session-overview-preview-retry").hidden');
      expect(await browser.evaluate(displayed("Updated after listing"))).toBe(false);
      await browser.press("Escape");
      await wait('!document.querySelector("#session-overview-preview").open');
      await browser.click("#session-overview-refresh");
      await wait('document.querySelector(".session-overview-folder")');
      await browser.click(".session-overview-folder");
      await wait(`document.querySelector(${JSON.stringify(heldPreview)})`);
      expect(await browser.evaluate(`document.querySelector(${JSON.stringify(row)})`)).toBeNull();
      await click(heldPreview);
      await wait(displayed("Updated after listing"));
    } finally {
      try { await app?.stop(); }
      finally { await rm(root, { recursive: true, force: true }); }
    }
  }, 30000);
