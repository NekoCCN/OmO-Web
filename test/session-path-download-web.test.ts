import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Transcript } from "../src/web/transcript.ts";

const chromium = [process.env.OMO_HANDOFF_CHROMIUM, process.env.BUN_CHROME_PATH,
  Bun.which("chromium"), Bun.which("google-chrome-stable"), Bun.which("google-chrome")]
  .find((path): path is string => Boolean(path));
const browserTest = test.skipIf(!chromium || typeof Bun.WebView !== "function");
const webId = "e3679a1c-dff9-4eac-90c8-c961bbcc73cd";
const receiptId = "45ad80fd-e9b8-4df9-9f56-0d594a69cf5d";

type Fixture = {
  readonly Transcript: typeof Transcript;
  readonly root: HTMLElement;
  readonly scroller: HTMLElement;
  readonly empty: HTMLElement;
  readonly frame: () => Promise<void>;
};
type Evaluate = <T>(run: (fixture: Fixture) => T) => Promise<Awaited<T>>;

async function withTranscript(run: (evaluate: Evaluate, browser: Bun.WebView, downloads: string[]) => Promise<void>,
  width = 1440, height = 900) {
  const bundle = await Bun.build({ entrypoints: ["src/web/transcript.ts"], target: "browser" });
  const script = bundle.outputs[0];
  if (!bundle.success || !script) throw new Error("Could not bundle the transcript fixture");
  const downloads: string[] = [];
  const file = (request: Request) => {
    const { pathname, search, searchParams } = new URL(request.url);
    if (searchParams.get("probe") === "1") {
      if (pathname.includes("/attachments/")) return Response.json({ input: false, size: 11776,
        name: "交付成果-LongUnbrokenArtifactNameForNarrowTranscript-最终复核.doc" });
      return Response.json({ available: searchParams.getAll("path").filter(path => !["missing.txt", "src/folder"].includes(path)) });
    }
    downloads.push(pathname + search);
    return new Response("isolated download fixture\n", {
      headers: { "Content-Disposition": "attachment; filename=fixture.doc", "Content-Type": "application/octet-stream" },
    });
  };
  using server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    routes: {
      "/": () => new Response(Bun.file("public/index.html")),
      "/app.js": () => new Response(script),
      "/api/downloads/*": file,
      "/api/sessions/:session/attachments/:id": file,
    },
    fetch(request) {
      const file = new URL(request.url).pathname;
      if (["/styles.css", "/workbench.css", "/tool-ledger.css", "/agent-journal.css", "/dag-graph.css", "/favicon.svg"].includes(file)) {
        return new Response(Bun.file(`public${file}`));
      }
      return new Response(null, { status: 404 });
    },
  });
  await using browser = new Bun.WebView({ backend: { type: "chrome", path: chromium, url: false }, width, height });
  await browser.navigate(server.url.href);
  const evaluate: Evaluate = runInPage => browser.evaluate(`import("/app.js").then(({ Transcript }) => {
    const root = document.getElementById("messages");
    const scroller = document.getElementById("transcript");
    const empty = document.getElementById("no-messages");
    document.getElementById("active-session").hidden = false;
    document.getElementById("welcome").hidden = true;
    const frame = () => new Promise((resolve,reject) => {
      const deadline = performance.now()+3500;
      function check(){
        if (!root.querySelector('a[data-file-path]:not([data-checked]),a.tool-attachment:not([data-status])')) return resolve();
        if (performance.now()>deadline) return reject(Error('File probes did not settle'));
        requestAnimationFrame(check);
      }
      requestAnimationFrame(check);
    });
    return (${runInPage.toString()})({ Transcript, root, scroller, empty, frame });
  })`);
  await run(evaluate, browser, downloads);
}

async function downloadBytes(browser: Bun.WebView, activate: () => Promise<void>): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "opd-file-"));
  const cancel = new AbortController();
  const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(8_000)]);
  try {
    await browser.cdp("Page.enable");
    await browser.cdp("Page.setDownloadBehavior", { behavior: "allow", downloadPath: directory });
    // Chromium can create the final filename before it has written any bytes.
    const complete = new Promise<void>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      browser.addEventListener("Page.downloadProgress", event => {
        const data = event instanceof MessageEvent ? event.data : undefined;
        if (typeof data !== "object" || data === null || !("state" in data)) return;
        if (data.state === "completed") resolve();
        else if (data.state === "canceled") reject(new Error("Chromium canceled the expected download"));
      }, { signal });
    });
    await Promise.all([complete, activate()]);
    return await Bun.file(join(directory, "fixture.doc")).text();
  } finally {
    cancel.abort();
    await rm(directory, { recursive: true, force: true });
  }
}

browserTest("explicit assistant path links address only the selected Web session and do not fetch until activation", async () => {
  await withTranscript(async (evaluate, browser, downloads) => {
    const links = await evaluate(async ({ Transcript, root, scroller, empty, frame }) => {
      const transcript = new Transcript(root, scroller, empty, true, "web");
      transcript.render([
        { key: "assistant", message: { role: "assistant", content: [
          "[POSIX](./报告%20%23%3F%2520.doc) [absolute](/work/notes.pdf) [bare](report.doc)",
          "[Windows slash](D:/Workspace/a.pdf) [Windows backslash][win] [Windows relative](.\\out\\a.doc)",
          "[Nested](reports/a.pdf) [external](https://example.invalid/report.doc) [mail](mailto:hello@example.invalid)",
          "[API](/api/downloads/web/some-id?path=secret) [encoded API](/%61pi%2Fsessions/x) [relative API](./sub/../api/sessions)",
          "[external authority](//example.invalid/f.pdf) [device](%5C%5C%3F%5CC%3A%5Cx) [unsafe](javascript:payload) [file URI](file:///file.doc)",
          "[same origin](" + location.origin + "/api/info) [fragment](#topic) [Code label: `file`](./code-label.txt)",
          "[autolink-shaped](/%2fexample.invalid/f.doc) <D:/auto.pdf> `/work/code.doc` `[code](./code.doc)`",
          "", "# Topic", "", "A citation[^note].", "", "[^note]: A note.", "",
          "[win]: <C:\\Work\\a%20b.doc>", "", "```md", "[code](./fenced.doc)", "```",
        ].join("\n") } },
        { key: "user", message: { role: "user", content: "[user](./user.doc)" } },
      ], "", new Map(), true, undefined, undefined, "e3679a1c-dff9-4eac-90c8-c961bbcc73cd");
      await frame();
      const anchors = [...root.querySelectorAll<HTMLAnchorElement>("a[href]")];
      const local = anchors.filter(a => a.hasAttribute("download"));
      const fragments = anchors.filter(a => a.getAttribute("href")?.startsWith("#"));
      const outside = anchors.filter(a => !a.hasAttribute("download") && !fragments.includes(a));
      return {
        local: local.map(a => [a.textContent, a.pathname, new URL(a.href).searchParams.get("path"), a.target, a.origin]),
        outside: outside.map(a => [a.textContent, a.getAttribute("href")]),
        validFragments: fragments.length > 1 && fragments.every(a => document.getElementById(decodeURIComponent(a.hash.slice(1)))),
        origin: location.origin,
        fenced: root.querySelector("pre code")?.textContent,
        userLink: Boolean(root.querySelector(".message--user a")),
      };
    });
    expect(links.local).toEqual([
      ["POSIX", "./报告 #?%20.doc"], ["absolute", "/work/notes.pdf"], ["bare", "report.doc"],
      ["Windows slash", "D:/Workspace/a.pdf"], ["Windows backslash", "C:\\Work\\a b.doc"],
      ["Windows relative", ".\\out\\a.doc"], ["Nested", "reports/a.pdf"], ["Code label: file", "./code-label.txt"],
      ["D:/auto.pdf", "D:/auto.pdf"], ["/work/code.doc", "/work/code.doc"],
    ].map(([label, path]) => [label, `/api/downloads/web/${webId}`, path, "", links.origin]));
    expect(links.outside).toEqual([["external", "https://example.invalid/report.doc"], ["mail", "mailto:hello@example.invalid"]]);
    expect(links.validFragments).toBe(true);
    expect(links.fenced).toBe("[code](./fenced.doc)\n");
    expect(links.userLink).toBe(false);
    expect(downloads).toEqual([]);
    const bytes = await downloadBytes(browser, () =>
      browser.click(`a[href="/api/downloads/web/${webId}?path=.%2F%E6%8A%A5%E5%91%8A%20%23%3F%2520.doc"]`));
    expect(bytes).toBe("isolated download fixture\n");
    expect(downloads).toEqual([`/api/downloads/web/${webId}?path=.%2F%E6%8A%A5%E5%91%8A%20%23%3F%2520.doc`]);
  });
});

browserTest("plain paths and path-only inline code link without rewriting URLs, prose or commands", async () => {
  await withTranscript(async (evaluate, _browser, downloads) => {
    const actual = await evaluate(async ({ Transcript, root, scroller, empty, frame }) => {
      const transcript = new Transcript(root, scroller, empty, true, "overview");
      const message = [
        "结果：./out/实验方案.doc、/home/work/report.pdf，另见 reports/a.csv 和 diagram.svg。",
        "missing.txt [不存在](missing.txt) src/folder [目录](src/folder)",
        'Windows: C:\\reports\\final.doc and "D:\\My Files\\report.doc". E:\\My Files\\second.doc',
        "`notes.md` `bun run src/main.ts` https://example.org/remote.pdf 3/4 v0.1.22 /api/bootstrap",
        "```sh", "cp /work/report.pdf ./out/report.pdf", "```",
        "```text", "/home/work/artifact.custom", "./outputs/README", "```",
      ].join("\n");
      transcript.render([{ key: "plain", message: { role: "assistant", content: message } }],
        "", new Map(), false, undefined, undefined, "1".repeat(64));
      await frame();
      return [...root.querySelectorAll<HTMLAnchorElement>("a[download]")]
        .map(a => new URL(a.href).searchParams.get("path"));
    });
    expect(actual).toEqual(["./out/实验方案.doc", "/home/work/report.pdf", "reports/a.csv", "diagram.svg",
      "C:\\reports\\final.doc", "D:\\My Files\\report.doc", "E:\\My Files\\second.doc", "notes.md",
      "/home/work/artifact.custom", "./outputs/README"]);
    expect(downloads).toEqual([]);
  });
});

browserTest("CLI scoped transcript links follow the current session ID, including paged assistant text", async () => {
  await withTranscript(async evaluate => {
    const results = await evaluate(async ({ Transcript, root, scroller, empty, frame }) => {
      const entries = [{ key: "assistant", message: { role: "assistant", content: "[preview](./preview.doc)" } }];
      const history = { content: () => ({ key: "page", chunks: ["[paged](out/record.doc)"] }) };
      const output = [];
      for (const kind of ["history", "overview", "live", undefined] as const) {
        const transcript = new Transcript(root, scroller, empty, true, kind);
        for (const id of ["1".repeat(64), "2".repeat(64), undefined]) {
          transcript.render(entries, "", new Map(), false, history, undefined, id);
          await frame();
          const link = root.querySelector<HTMLAnchorElement>(".transcript-content a[href]");
          output.push(link?.getAttribute("href") ?? null);
        }
        transcript.reset();
      }
      return output;
    });
    expect(results).toEqual(["history", "overview", "live"].flatMap(kind => [
      `/api/downloads/${kind}/${"1".repeat(64)}?path=out%2Frecord.doc`,
      `/api/downloads/${kind}/${"2".repeat(64)}?path=out%2Frecord.doc`,
      null,
    ]).concat([null, null, null]));
  });
});

browserTest("only a successful matching Web attachment receipt becomes a card instead of raw result output", async () => {
  const capture = process.env.OMO_SESSION_PATH_CAPTURE;
  const width = Number(process.env.OMO_SESSION_PATH_WIDTH ?? 1440);
  await withTranscript(async (evaluate, browser, downloads) => {
    if (process.env.OMO_SESSION_PATH_THEME === "dark") await browser.evaluate(`document.documentElement.dataset.theme = "dark"`);
    const result = await evaluate(async ({ Transcript, root, scroller, empty, frame }) => {
      const fixture = (id: string, name: string, traceId: string, isError = false) => [
        { key: `call:${id}`, message: { role: "assistant", content: [{ type: "toolCall", id, name: "send_file" }] } },
        { key: `result:${traceId}`, message: { role: "toolResult", toolCallId: traceId, toolName: name, isError,
          content: [{ type: "text", text: JSON.stringify({ omoWebAttachment: 1, id: "45ad80fd-e9b8-4df9-9f56-0d594a69cf5d",
            name: "交付成果-LongUnbrokenArtifactNameForNarrowTranscript-最终复核.doc", size: 11776 }) }] } },
      ];
      const valid = fixture("valid", "send_file", "valid");
      const calls = [...valid, ...fixture("failed", "send_file", "failed", true), ...fixture("wrong", "other_tool", "wrong")];
      const id = "e3679a1c-dff9-4eac-90c8-c961bbcc73cd";
      const observe = () => ({
        cards: [...root.querySelectorAll<HTMLAnchorElement>("a[download]")].map(a => [a.pathname, a.download]),
        rawReceipts: [...root.querySelectorAll(".tool-output code")].filter(code => code.textContent?.includes("omoWebAttachment")).length,
      });
      const results = [];
      for (const kind of [undefined, "history", "overview", "live", "web"] as const) {
        const transcript = new Transcript(root, scroller, empty, true, kind);
        transcript.render(calls, "", new Map(), true, undefined, undefined, id);
        await frame();
        results.push(observe());
        transcript.reset();
      }
      const preview = new Transcript(root, scroller, empty, true, "web");
      preview.render([
        { key: "model", message: { role: "assistant", content: "结果：[交付文档](./交付文档.doc)。" } },
        ...valid,
      ], "", new Map(), true, undefined, undefined, id);
      await frame();
      await document.fonts.ready;
      await frame();
      return results;
    });
    if (capture) await Bun.write(capture, await browser.screenshot());
    expect(result.slice(0, 4)).toEqual(Array.from({ length: 4 }, () => ({ cards: [], rawReceipts: 3 })));
    expect(result.at(-1)).toEqual({
      cards: [[`/api/sessions/${webId}/attachments/${receiptId}`, "交付成果-LongUnbrokenArtifactNameForNarrowTranscript-最终复核.doc"]],
      rawReceipts: 2,
    });
    await evaluate(({ root }) => root.querySelector<HTMLElement>(".tool-summary")?.focus());
    await browser.press("Tab");
    const card = await evaluate(({ root }) => {
      const anchor = root.querySelector<HTMLAnchorElement>("a.tool-attachment");
      if (!anchor) throw new Error("Missing attachment card");
      const { x, y, width, height } = anchor.getBoundingClientRect();
      const { outlineStyle } = getComputedStyle(anchor);
      return { focused: document.activeElement === anchor && anchor.matches(":focus-visible"), visibleOutline: outlineStyle !== "none",
        noOverflow: anchor.scrollWidth === anchor.clientWidth && x >= 0 && x + width <= innerWidth, touchHeight: height >= 44,
        center: { x: Math.round(x + width / 2), y: Math.round(y + height / 2) } };
    });
    const { center, ...checks } = card;
    expect(checks).toEqual({ focused: true, visibleOutline: true, noOverflow: true, touchHeight: true });
    if (capture) await Bun.write(capture.replace(/\.png$/u, "-focus.png"), await browser.screenshot());
    expect(downloads).toEqual([]);
    const bytes = await downloadBytes(browser, async () => {
      if (width >= 760) return browser.press("Enter");
      await browser.cdp("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
      await browser.cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [center] });
      await browser.cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    });
    expect(bytes).toBe("isolated download fixture\n");
    expect(downloads).toEqual([`/api/sessions/${webId}/attachments/${receiptId}`]);
  }, width, width === 1440 ? 900 : 844);
});
