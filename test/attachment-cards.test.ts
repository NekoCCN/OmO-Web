import { expect, test } from "bun:test";

const chrome = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");

test.skipIf(!chrome || typeof Bun.WebView !== "function")("Web upload and send_file cards recheck on focus; CLI and ordinary text stay literal", async () => {
  const bundle = await Bun.build({ entrypoints: ["src/web/transcript.ts"], target: "browser" });
  if (!bundle.success) throw new AggregateError(bundle.logs);
  const session = crypto.randomUUID(), upload = crypto.randomUUID(), legacy = crypto.randomUUID(), sent = crypto.randomUUID();
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l0sAAAAASUVORK5CYII=", "base64");
  const picture = crypto.randomUUID();
  const files = new Map<string, { name: string; size: number; input: boolean }>([
    [upload, { name: "预算报告.xlsx", size: 2000, input: true }],
    [legacy, { name: "旧版笔记.txt", size: 30, input: true }],
    [sent, { name: "项目评估.pdf", size: 5280, input: false }],
    [picture, { name: "示例.png", size: png.length, input: false }],
  ]);
  const downloads: string[] = [];
  let present = true;
  using server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/") return new Response(Bun.file("public/index.html"));
    if (url.pathname === "/app.js") return new Response(bundle.outputs[0], { headers: { "Content-Type": "text/javascript" } });
    if (/^\/[a-z-]+\.css$/.test(url.pathname)) return new Response(Bun.file(`public${url.pathname}`));
    if (url.pathname === `/api/downloads/web/${session}`) {
      const path = url.searchParams.get("path");
      if (path === "./a.png" && present) return new Response(png);
      if (path === "./fake.png") return new Response("<svg></svg>");
    }
    if (url.pathname.startsWith(`/api/sessions/${session}/attachments/`)) {
      if (url.pathname.endsWith(picture) && !url.search) return new Response(png);
      if (url.search !== "?probe=1") downloads.push(url.pathname);
      const info = files.get(url.pathname.split("/").at(-1) ?? "");
      if (info) return Response.json(info);
    }
    return new Response(null, { status: 404 });
  } });
  await using browser = new Bun.WebView({ backend: { type: "chrome", path: chrome ?? undefined, url: false }, width: 390, height: 720 });
  await browser.navigate(server.url.href);
  const header = "Attached files on this machine (read the indicated path to access each file):\n";
  const content = `请核对这两份资料。\n\n${header}- "预算报告.xlsx": "/ws/.omo_web/attach_file/${upload}/预算报告.xlsx"\n- "旧版笔记.txt": "/data/attachments/${legacy}.input.txt"`;
  const rows = [
    { key: "user", message: { role: "user", content } },
    { key: "call", message: { role: "assistant", content: [{ type: "toolCall", id: "file", name: "send_file" }] } },
    { key: "result", message: { role: "toolResult", toolCallId: "file", toolName: "send_file", isError: false,
      content: [{ type: "text", text: JSON.stringify({ omoWebAttachment: 1, id: sent, name: "项目评估.pdf", size: 5280 }) }] } },
  ];
  const render = (kind: string) => browser.evaluate(`import('/app.js').then(({Transcript})=>{
    document.querySelector('#active-session').hidden=false; document.querySelector('#welcome').hidden=true;
    window.t?.reset();window.t=new Transcript(document.querySelector('#messages'),document.querySelector('#transcript'),document.querySelector('#no-messages'),false,'${kind}');
    t.render(${JSON.stringify(rows)},'',new Map(),true,undefined,undefined,'${session}');
    return new Promise(resolve=>requestAnimationFrame(()=>resolve(true)));
  })`);
  const wait = (selector: string, count: number) => browser.evaluate(`new Promise((resolve,reject)=>{
    const start=performance.now();function check(){if(document.querySelectorAll('${selector}').length===${count})resolve(true);
    else if(performance.now()-start>4000)reject(Error(document.querySelector('#messages').innerText));else requestAnimationFrame(check)}check()})`);
  await render("history");
  expect(await browser.evaluate(`document.querySelector('.message--user').textContent`)).toContain(".omo_web/attach_file/");
  await render("web");
  await wait(".tool-attachment[download]", 3);
  expect(await browser.evaluate(`document.querySelector('.message--user').textContent`)).not.toContain(".omo_web");
  expect(await browser.evaluate(`Array.from(document.querySelectorAll('.tool-attachment'),a=>a.download)`)).toEqual(["预算报告.xlsx", "旧版笔记.txt", "项目评估.pdf"]);
  expect(await browser.evaluate(`Array.from(document.querySelectorAll('.tool-attachment')).every(a=>a.scrollWidth<=a.clientWidth)`)).toBe(true);
  if (process.env.OMO_CARD_CAPTURE) await Bun.write(`${process.env.OMO_CARD_CAPTURE}.png`, await browser.screenshot());
  files.delete(upload);
  files.delete(sent);
  await browser.evaluate(`window.dispatchEvent(new Event('focus'))`);
  await wait('.tool-attachment[data-status=missing]:not([href]):not([download])', 2);
  expect(await browser.evaluate(`document.querySelector('.tool-attachment[download]').download`)).toBe("旧版笔记.txt");
  expect(downloads).toEqual([]);
  if (process.env.OMO_CARD_CAPTURE) await Bun.write(`${process.env.OMO_CARD_CAPTURE}-missing.png`, await browser.screenshot());
  rows.splice(0, 1, { key: "illustration", message: { role: "assistant", content:
    "开头\n\n![示例](./a.png)\n\n中间\n\n![找不到](./missing.jpg)\n\n![伪装](./fake.png)\n\n![外部](https://example.invalid/test.png)\n\n结尾" } });
  rows[2].message.content = [{ type: "text", text: JSON.stringify({ omoWebAttachment: 1, id: picture, name: "示例.png", size: png.length }) }];
  await render("web");
  await wait("#messages img.local-image", 2);
  await wait("#messages .local-image-missing", 2);
  expect(await browser.evaluate(`Array.from(document.querySelectorAll('#messages img'),img=>img.naturalWidth)`)).toEqual([1, 1]);
  expect(await browser.evaluate(`document.querySelector('.message--assistant').textContent`)).toMatch(/未找到|Not found/);
  expect(await browser.evaluate(`document.querySelector('.tool-attachment').download`)).toBe("示例.png");
  present = false;
  await browser.evaluate(`window.dispatchEvent(new Event('focus'))`);
  await wait(".local-image-host .local-image-missing", 3);
  present = true;
  await browser.evaluate(`window.dispatchEvent(new Event('focus'))`);
  await wait(".local-image-host img.local-image", 1);
}, 15000);
