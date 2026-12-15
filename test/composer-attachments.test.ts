import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startApp } from "../src/server.ts";

const chrome = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l0sAAAAASUVORK5CYII=";

test("composer uploads are bound to the sending session and readable by Native", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ow-composer-api-")));
  const cwd = join(root, "workspace"), data = join(root, "web");
  await mkdir(cwd);
  const app = await startApp({ dataDir: data, workspaces: [cwd], sendFile: true, port: 0,
    engineCommand: [process.execPath, fileURLToPath(new URL("./engine-fixture.ts", import.meta.url))] });
  try {
    const { token } = await (await fetch(new URL("/api/bootstrap", app.url))).json();
    const post = (path: string, body: object) => fetch(new URL(path, app.url), { method: "POST",
      headers: { "X-OmO-Token": token, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const create = async (name: string) => (await (await post("/api/sessions", { cwd, name })).json()).session.id as string;
    const owner = await create("Attachment owner"), other = await create("Other session");
    const upload = (name: string, body: Uint8Array<ArrayBuffer>) => fetch(new URL(`/api/sessions/${owner}/attachments?${new URLSearchParams({ name })}`, app.url), {
      method: "POST", headers: { "X-OmO-Token": token, "Content-Type": "application/octet-stream" }, body,
    });
    const bytes = Uint8Array.of(0, 0xff, 0x40, 0x0a);
    expect((await upload("../outside.bin", bytes)).status).toBe(400);
    expect((await upload("empty.bin", new Uint8Array())).status).toBe(400);
    expect((await upload("oversize.bin", new Uint8Array(8 * 1024 * 1024 + 1))).status).toBe(413);
    const dir = join(cwd, ".omo_web");
    await rm(dir, { recursive: true, force: true });
    await symlink(data, dir, process.platform === "win32" ? "junction" : "dir");
    expect((await upload("outside.bin", bytes)).status).toBe(403);
    expect(await readdir(data)).not.toContain("attach_file");
    await rm(dir);
    const added = await upload("项目资料.bin", bytes);
    expect(added.status).toBe(201);
    const receipt = await added.json();
    expect(receipt).toMatchObject({ name: "项目资料.bin", size: bytes.length });
    expect(Object.keys(receipt).sort()).toEqual(["id", "name", "size"]);
    const body = { action: "prompt", message: "", files: [receipt.id] };
    expect((await post(`/api/sessions/${other}/actions`, body)).status).toBe(404);
    expect((await post(`/api/sessions/${owner}/actions`, body)).status).toBe(200);
    const snapshot = await (await fetch(new URL(`/api/sessions/${owner}`, app.url))).json();
    const text = snapshot.messages.find((message: { role: string }) => message.role === "user").content[0].text as string;
    const path = JSON.parse(text.match(/"[^"\n]+\.bin"/g)!.at(-1)!);
    expect(new Uint8Array(await readFile(path))).toEqual(bytes);
    expect(path).toBe(join(cwd, ".omo_web", "attach_file", receipt.id, "项目资料.bin"));
    expect(await readdir(cwd)).toEqual([".omo_web"]);
    const endpoint = new URL(`/api/sessions/${owner}/attachments/${receipt.id}`, app.url);
    expect(await (await fetch(`${endpoint}?probe=1`)).json()).toEqual({ input: true, name: receipt.name, size: bytes.length });
    await writeFile(path, Uint8Array.of(7, 7, 7, 7));
    expect((await fetch(endpoint)).status).toBe(404);
    await rm(path);
    expect((await fetch(`${endpoint}?probe=1`)).status).toBe(404);
    expect((await post(`/api/sessions/${owner}/actions`, body)).status).toBe(404);
    const image = { type: "image", mimeType: "image/png", data: png };
    const unsupported = await post(`/api/sessions/${other}/actions`, { action: "prompt", message: "", images: [image] });
    expect(unsupported.status).toBe(400);
    expect(await unsupported.json()).toMatchObject({ code: "image_input_unsupported" });
  } finally {
    await app.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test.skipIf(!chrome || typeof Bun.WebView !== "function")("the composer sends retained file bytes and pasted images without changing the typed draft", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ow-composer-")));
  const cwd = join(root, "workspace"), data = join(root, "web");
  await mkdir(cwd);
  const app = await startApp({ dataDir: data, workspaces: [cwd], sendFile: true, port: 0,
    engineCommand: [process.execPath, fileURLToPath(new URL("./engine-fixture.ts", import.meta.url))] });
  try {
    const boot = await (await fetch(new URL("/api/bootstrap", app.url))).json();
    const post = (route: string, body: object) => fetch(new URL(route, app.url), { method: "POST",
      headers: { "X-OmO-Token": boot.token, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const create = async (name: string) => {
      const response = await post("/api/sessions", { cwd, name });
      expect(response.status).toBe(201);
      return (await response.json()).session.id as string;
    };
    const owner = await create("Attachment owner"), other = await create("Other session");
    expect((await post("/api/workbench-state", { type: "migrate", sessions: [owner, other], preferences: { language: "en" } })).status).toBe(200);
    const actions = `/api/sessions/${owner}/actions`;
    const url = new URL(`/api/sessions/${owner}`, app.url);
    await using browser = new Bun.WebView({ backend: { type: "chrome", path: chrome ?? undefined, url: false }, width: 390, height: 650 });
    const wait = (expr: string) => browser.evaluate(`new Promise((done, fail) => {
      const deadline = performance.now() + 4500;
      function check() {
        if (${expr}) done(true);
        else if (performance.now() > deadline) fail(Error(${JSON.stringify(expr)}));
        else requestAnimationFrame(check);
      }
      check();
    })`);
    await browser.navigate("about:blank");
    await browser.cdp("Page.addScriptToEvaluateOnNewDocument", { source: 'localStorage.setItem("omo-web-language", "en")' });
    await browser.navigate(app.url.href);
    await wait(`document.querySelector('#connection')?.dataset.state === 'online' && document.querySelector('.session-link[data-session="${owner}"]')`);
    await browser.evaluate(`document.querySelector('#open-navigation').click()`);
    await browser.evaluate(`document.querySelector('.session-link[data-session="${owner}"]').click()`);
    await wait('!document.querySelector("#composer-shell").hidden && !document.querySelector("#attach").disabled');
    await browser.evaluate(`(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['not sent'], 'only.txt', {type:'text/plain'}));
      const input = document.querySelector('#files');
      input.files = transfer.files; input.dispatchEvent(new Event('change'));
    })()`);
    await wait(`!document.querySelector('#send').disabled`);
    expect(await browser.evaluate('document.querySelector("#prompt").value')).toBe("");
    expect(await browser.evaluate('document.querySelector("#attachments").textContent')).toContain("only.txt");
    await browser.click('#attachments button[aria-label$="only.txt"]');
    await wait(`document.querySelector('#send').disabled && document.querySelector('#attachments').hidden`);
    expect(await browser.evaluate('document.querySelector("#prompt").value')).toBe("");
    await browser.click("#prompt");
    await browser.type("Read the attached file.");
    await browser.evaluate(`(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['原始内容\\n'], '项目 report.txt', {type:'text/plain'}));
      transfer.items.add(new File(['not sent'], 'remove.txt', {type:'text/plain'}));
      transfer.items.add(new File([Uint8Array.from(atob(${JSON.stringify(png)}), c => c.charCodeAt(0))], 'remove.png', {type:'image/png'}));
      const input = document.querySelector('#files');
      input.files = transfer.files; input.dispatchEvent(new Event('change'));
    })()`);
    await wait(`document.querySelector('#attachments img[alt="remove.png"]') && !document.querySelector('#attach').disabled`);
    expect(await browser.evaluate('document.querySelector("#prompt").value')).toBe("Read the attached file.");
    expect(await readdir(cwd)).toEqual([]);
    expect(await readdir(join(data, "attachments"))).toEqual([]);
    await browser.click('#attachments button[aria-label$="remove.txt"]');
    await browser.click('#attachments button[aria-label$="remove.png"]');
    await browser.evaluate(`(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([Uint8Array.from(atob(${JSON.stringify(png)}), c => c.charCodeAt(0))], 'pasted.png', {type:'image/png'}));
      document.querySelector('#prompt').dispatchEvent(new ClipboardEvent('paste', {clipboardData: transfer, cancelable: true}));
    })()`);
    await wait(`document.querySelector('#attachments img[alt="pasted.png"]')?.naturalWidth === 1 && !document.querySelector('#send').disabled`);
    expect(await browser.evaluate(`(() => {
      const menu = document.querySelector('#attachments');
      return [...menu.querySelectorAll('button')].every(button => button.offsetWidth >= 44 && button.offsetHeight >= 44)
        && menu.scrollWidth === menu.clientWidth;
    })()`)).toBe(true);
    if (process.env.OMO_COMPOSER_EVIDENCE) {
      await browser.evaluate(`Promise.allSettled(document.querySelector('#attachments').getAnimations({ subtree: true }).map(a => a.finished)).then(() => true)`);
      await Bun.write(process.env.OMO_COMPOSER_EVIDENCE, await browser.screenshot());
    }
    await browser.click("#send");
    await wait('document.querySelector("#attachments").hidden && document.querySelector("#prompt").value === ""');
    const snapshot = await (await fetch(url)).json();
    const user = snapshot.messages.find((msg: { role: string }) => msg.role === "user");
    expect(user.content[0].text).toStartWith("Read the attached file.\n\n");
    expect(user.content[0].text).toContain("项目 report.txt");
    expect(user.content[0].text).not.toContain("remove.");
    expect(user.content[1]).toMatchObject({ mimeType: "image/png", type: "image" });
    const saved = await readdir(join(data, "attachments"));
    expect(saved).toHaveLength(1);
    const attachmentId = saved.find(name => name.endsWith(".json"))?.slice(0, -5);
    expect(attachmentId).toBeString();
    if (!attachmentId) throw new Error("Missing attachment metadata");
    const bytes = await fetch(new URL(`/api/sessions/${owner}/attachments/${attachmentId}`, app.url));
    expect(await bytes.text()).toBe("原始内容\n");
    const [path] = user.content[0].text.match(/"[^"\n]+\.txt"/g)?.slice(-1) ?? [];
    expect(await readFile(JSON.parse(path), "utf8")).toBe("原始内容\n");
    const foreign = await post(`/api/sessions/${other}/actions`, { action: "prompt", message: "", files: [attachmentId] });
    expect(foreign.status).toBe(404);
    expect(await readdir(cwd)).toEqual([".omo_web"]);
    expect(JSON.parse(path)).toBe(join(cwd, ".omo_web", "attach_file", attachmentId, "项目 report.txt"));
    await wait(`document.querySelector('.uploaded-files .tool-attachment[download]')?.download === '项目 report.txt'`);
    expect((await post(actions, { action: "prompt", message: "", files: [attachmentId] })).status).toBe(200);
    await rm(JSON.parse(path));
    await browser.evaluate(`window.dispatchEvent(new Event('focus'))`);
    await wait(`document.querySelector('.uploaded-files .tool-attachment[data-status=missing]:not([href])')`);
  } finally {
    await app.stop();
    await rm(root, { recursive: true, force: true });
  }
}, 25_000);
