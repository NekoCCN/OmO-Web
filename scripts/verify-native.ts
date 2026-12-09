import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp } from "../src/server.ts";
import type { AppSettings } from "../src/server.ts";

const directory = await mkdtemp(join(tmpdir(), "omo-web-native-"));
const profile = join(directory, "profile");
const workspace = join(directory, "workspace");
const answer = "Native RPC stream verified.";
const modelId = "web-smoke";
const cliMarker = "CLI history smoke test.";
const commandMarker = "Native template expansion for workbench smoke.";
const compactMarker = "Keep the isolated compaction verification marker.";
const automaticTitle = "Workbench Title Smoke";
const attachmentPrompt = "Read the browser attachment and inspect the image.";
const attachmentText = "浏览器选择的真实文件。\n";
const attachmentImage = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l0sAAAAASUVORK5CYII=";
const attachmentSeen = Promise.withResolvers<void>();
let titleRequests = 0;
let received = 0;
let expandedCommand = false;
let compactInstructionsSeen = false;
const provider = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    assert.equal(new URL(request.url).pathname, "/v1/chat/completions");
    const params = await request.json();
    assert.equal(params.model, modelId);
    const naming = params.messages.some((entry: { role?: string; content?: unknown }) =>
      entry.role === "system" && JSON.stringify(entry.content).includes("<title>"));
    if (naming) titleRequests++;
    received++;
    if (JSON.stringify(params.messages.at(-1)).includes(commandMarker)) expandedCommand = true;
    if (JSON.stringify(params.messages.at(-1)).includes(compactMarker)) compactInstructionsSeen = true;
    const last = params.messages.at(-1);
    if (last?.role === "user" && JSON.stringify(last.content).includes(attachmentPrompt)) {
      try {
        const text = last.content.find((part: { type: string }) => part.type === "text").text as string;
        const ref = text.match(/"浏览器附件\.txt": ("[^"\n]+\.txt")/u)?.[1];
        assert(ref, text);
        assert.equal(await readFile(JSON.parse(ref), "utf8"), attachmentText);
        assert(last.content.some((part: { type: string; image_url?: { url: string } }) =>
          part.type === "image_url" && part.image_url?.url === `data:image/png;base64,${attachmentImage}`), "Native did not send the original image bytes");
        attachmentSeen.resolve();
      } catch (error) { attachmentSeen.reject(error); }
    }
    const data = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({
      id: "chatcmpl-web-smoke", object: "chat.completion.chunk", created: 1795460000, model: modelId,
      choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`;
    return new Response((naming ? data({ role: "assistant", content: `<title>${automaticTitle}</title>` }, null)
      : data({ role: "assistant", content: "Native RPC " }, null) + data({ content: "stream verified." }, null))
      + data({}, "stop") + "data: [DONE]\n\n",
    { headers: { "Content-Type": "text/event-stream" } });
  },
});
let app: Awaited<ReturnType<typeof startApp>> | undefined;
try {
  await Promise.all([mkdir(join(profile, "prompts"), { recursive: true }), mkdir(workspace)]);
  await writeFile(join(profile, "prompts", "web-workbench-smoke.md"), commandMarker + "\n");
  await writeFile(join(profile, "models.json"), JSON.stringify({ providers: { "web-test": {
    baseUrl: `${provider.url.origin}/v1`, api: "openai-completions", apiKey: "local-dummy",
    models: [{ id: modelId, name: "Web Smoke Model", input: ["text", "image"], contextWindow: 128000, maxTokens: 4000 }],
  } } }));
  await writeFile(join(profile, "settings.json"), JSON.stringify({ defaultProvider: "web-test", defaultModel: modelId,
    compaction: { enabled: false, keepRecentTokens: 1 } }));
  process.env.OMO_CODING_AGENT_DIR = profile;
  const settings: AppSettings = {
    dataDir: join(directory, "web"), workspaces: [workspace], port: 0, sendFile: true,
    cliAgentDir: profile,
    engineCommand: [process.env.OMO_WEB_BIN || "omo", "--mode", "rpc", "--multi-session", "--offline", "--no-approve", "--session-runtime", "in-process"],
  };
  async function connect() {
    const connection = await startApp(settings);
    const origin = connection.url.origin;
    const get = async (path: string) => {
      const response = await fetch(origin + path, { signal: AbortSignal.timeout(15_000) });
      const body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      return body;
    };
    const boot = await get("/api/bootstrap");
    assert.equal(boot.engine.online, true, JSON.stringify(boot.engine));
    const post = async (path: string, body: object, status = 200) => {
      const response = await fetch(origin + path, {
        method: "POST", headers: { Origin: origin, "Content-Type": "application/json", "X-OmO-Token": boot.token },
        body: JSON.stringify(body), signal: AbortSignal.timeout(20_000),
      });
      const result = await response.json();
      assert.equal(response.status, status, JSON.stringify(result));
      return result;
    };
    return { connection, origin, boot, get, post };
  }

  const first = await connect();
  app = first.connection;
  const created = await first.post("/api/sessions", { name: "Native smoke", cwd: workspace }, 201);
  const path = `/api/sessions/${created.session.id}`;
  const options = await first.get(`${path}/options`);
  assert(options.models.some((m: { id: string }) => m.id === modelId));
  assert(options.commands.some((row: { invocation?: string }) => row.invocation === "/web-workbench-smoke"),
    "Expected the loaded native prompt template with an executable Web invocation");
  await first.post(`${path}/actions`, { action: "model", provider: "web-test", modelId });
  const details = await first.get(`${path}/details`);
  assert.equal(details.stats.userMessages, 0);
  const stream = await fetch(`${first.origin}/api/events`, { signal: AbortSignal.timeout(20_000) });
  const reader = stream.body?.pipeThrough(new TextDecoderStream()).getReader();
  assert(reader, "Expected an SSE body");
  let wire = "";
  try {
    await first.post(`${path}/actions`, { action: "prompt", message: "Reply with the smoke-test marker." });
    while (!wire.includes('"type":"agent_settled"')) {
      const chunk = await reader.read();
      if (chunk.done) break;
      wire += chunk.value;
    }
  } finally {
    await reader.cancel();
  }
  assert(wire.includes('"type":"message_update"'), "Expected a real message_update event");
  assert(wire.includes(answer), "Expected the final text in the stream");
  assert.equal(received, 1);
  assert.equal(titleRequests, 0, "Explicitly named conversations must not request an automatic title");
  const initial = await first.get(path);
  assert(!Object.hasOwn(initial.state, "permissionPreset"), "Web must not project a permission preset");
  assert(!Object.hasOwn(initial.state, "effectivePermissionPreset"), "Web must not project an effective preset");
  assert(initial.messages.some((m: { role: string; content: { text?: string }[] }) =>
    m.role === "assistant" && m.content.some(block => block.text === answer)));
  const presetAction = await first.post(`${path}/actions`, { action: "preset", preset: "auto" }, 400);
  assert(presetAction, "Preset action must be rejected");
  const messages = initial.messages;

  let approvalWire = "";
  async function readUntil(reader: ReadableStreamDefaultReader<string>, marker: string) {
    while (!approvalWire.includes(marker)) {
      const chunk = await reader.read();
      assert(!chunk.done, `Expected ${marker} before the stream closed`);
      approvalWire += chunk.value;
    }
  }
  await first.post(`${path}/actions`, { action: "rename", name: "Native persisted" });
  await first.post(`${path}/actions`, { action: "archive", enabled: true });
  await first.connection.stop();

  const later = await connect();
  app = later.connection;
  assert.deepEqual(later.boot.sessions.map((s: { name: string; active: boolean; archived: boolean }) =>
    [s.name, s.active, s.archived]), [["Native persisted", false, true]]);
  await later.post(`${path}/actions`, { action: "resume" });
  const reopened = await later.get(path);
  assert.deepEqual(reopened.messages, messages);

  const commandSession = await later.post("/api/sessions", { cwd: workspace, name: "Native command smoke" }, 201);
  const commandPath = `/api/sessions/${commandSession.session.id}`;
  const commandEvents = await fetch(`${later.origin}/api/events`, { signal: AbortSignal.timeout(20_000) });
  const commandReader = commandEvents.body?.pipeThrough(new TextDecoderStream()).getReader();
  assert(commandReader);
  try {
    approvalWire = "";
    await later.post(`${commandPath}/actions`, { action: "command", invocation: "/web-workbench-smoke" });
    await readUntil(commandReader, '"type":"agent_settled"');
    assert(expandedCommand, "The native provider should receive the expanded template, not its invocation");
    approvalWire = "";
    await later.post(`${commandPath}/actions`, { action: "prompt", message: "Add a second turn for manual compaction." });
    await readUntil(commandReader, '"type":"agent_settled"');
    approvalWire = "";
    await later.post(`${commandPath}/actions`, { action: "compact", instructions: compactMarker });
    await readUntil(commandReader, '"type":"compaction_end"');
    assert(compactInstructionsSeen, "The native model should receive the custom compaction instructions");
  } finally {
    await commandReader.cancel();
  }

  const untitled = await later.post("/api/sessions", { cwd: workspace }, 201);
  const titlePath = `/api/sessions/${untitled.session.id}`;
  const deadline = AbortSignal.timeout(15_000);
  const titleStream = await fetch(`${later.origin}/api/events`, { signal: deadline });
  const titleReader = titleStream.body!.pipeThrough(new TextDecoderStream()).getReader();
  try {
    approvalWire = "";
    await later.post(`${titlePath}/actions`, { action: "prompt", message: "Investigate automatic naming of new workbench conversations." });
    await readUntil(titleReader, '"type":"agent_settled"');
    assert.equal(titleRequests, 1, "An unnamed Web conversation should call the Native title generator once");
    for (;;) {
      const titles = await later.get("/api/sessions");
      if (titles.sessions.find((row: { id: string }) => row.id === untitled.session.id)?.name === automaticTitle) break;
      if (deadline.aborted) throw new Error("Web session catalog did not receive the Native title");
      await Bun.sleep(20);
    }
  } finally {
    await titleReader.cancel().catch(() => {});
  }

  if (process.env.OMO_WEB_TITLE_BROWSER === "1") {
    const chrome = process.env.BUN_CHROME_PATH ?? Bun.which("chromium") ?? Bun.which("google-chrome-stable");
    assert(chrome, "Browser title smoke needs Chromium");
    await using browser = new Bun.WebView({ backend: { type: "chrome", path: chrome, url: false }, width: 1440, height: 900 });
    const wait = (condition: string) => browser.evaluate(`new Promise((resolve, reject) => {
      const end = performance.now() + 12000;
      function check() {
        if (${condition}) resolve(true);
        else if (performance.now() > end) reject(Error(${JSON.stringify(condition)}));
        else requestAnimationFrame(check);
      }
      check();
    })`);
    await browser.navigate(later.origin);
    await wait('document.querySelector("#connection").dataset.state === "online"');
    await browser.click("#new-sidebar");
    await browser.click("#create");
    await wait('!document.querySelector("#prompt").disabled && document.querySelector("#session-title").textContent === "新会话"');
    await browser.click("#prompt");
    await browser.type("Diagnose automatic conversation naming through the browser.");
    await wait('!document.querySelector("#send").disabled');
    await browser.click("#send");
    await wait(`document.querySelector("#session-title").textContent === ${JSON.stringify(automaticTitle)} &&
      document.querySelector("#session-list").textContent.includes(${JSON.stringify(automaticTitle)})`);
    assert.equal(titleRequests, 2);
    console.log("NATIVE_TITLE_BROWSER_OK");
    await browser.evaluate(`(() => {
      const input = document.querySelector('#files'), selection = new DataTransfer();
      selection.items.add(new File([${JSON.stringify(attachmentText)}], '浏览器附件.txt', { type: 'text/plain' }));
      selection.items.add(new File([Uint8Array.from(atob(${JSON.stringify(attachmentImage)}), c => c.charCodeAt(0))], 'attachment.png', { type: 'image/png' }));
      input.files = selection.files; input.dispatchEvent(new Event('change'));
    })()`);
    await wait('document.querySelectorAll("#attachments .attachment").length === 2 && !document.querySelector("#send").disabled');
    await browser.click("#prompt");
    await browser.type(attachmentPrompt);
    await browser.click("#send");
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([attachmentSeen.promise, new Promise((_, reject) => {
        deadline = setTimeout(() => reject(Error("Native model did not receive the browser attachment prompt")), 12_000);
      })]);
    } finally { clearTimeout(deadline); }
    await wait('document.querySelector("#attachments").hidden');
    console.log("NATIVE_COMPOSER_ATTACHMENT_BYTES_OK");
  }

  const cli = Bun.spawn([settings.engineCommand[0], "-p", "--offline", "--no-approve", "--name", "CLI smoke history", cliMarker], {
    cwd: workspace, env: process.env, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 20_000,
  });
  const [cliCode, , cliError] = await Promise.all([cli.exited, new Response(cli.stdout).text(), new Response(cli.stderr).text()]);
  assert.equal(cliCode, 0, cliError);
  const history = await later.get("/api/cli-history");
  const cliSession = history.sessions.find((row: { name: string }) => row.name === "CLI smoke history");
  assert(cliSession, "The native CLI session must appear independently of the Web registry");
  const cliSnapshot = await later.get(`/api/cli-history/${encodeURIComponent(cliSession.id)}`);
  assert(cliSnapshot.messages.some((m: { role: string; content: { text?: string }[] }) =>
    m.role === "assistant" && m.content.some(block => block.text === answer)));
  assert(!(await later.get("/api/sessions")).sessions.some((row: { name: string }) => row.name === "CLI smoke history"));
  await later.connection.stop();
  const afterTitles = await connect();
  app = afterTitles.connection;
  assert.equal(afterTitles.boot.sessions.find((row: { id: string }) => row.id === untitled.session.id)?.name, automaticTitle);
  console.log(`NATIVE PASS · ${later.boot.engine.version} · stream, no approval override, restart and resume, template execution, manual compaction, CLI-created read-only history, automatic titles`);
} finally {
  await app?.stop();
  await provider.stop(true);
  await rm(directory, { recursive: true, force: true });
}
