import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { startApp } from "../src/server.ts";
import { Sessions } from "../src/sessions.ts";
import type { Engine } from "../src/engine.ts";
import { seedOpenedSessions } from "./opened-session-fixture.ts";

const fixture = fileURLToPath(new URL("./command-engine-fixture.ts", import.meta.url));
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()));
});

async function launch(restrictedCatalog = false, machineCatalog = false, history = false) {
  const directory = await mkdtemp(join(tmpdir(), "omo-web-commands-test-"));
  const settings = {
    dataDir: join(directory, "data"),
    workspaces: [directory],
    engineCommand: [process.execPath, fixture, ...(restrictedCatalog ? ["--restricted-catalog"] : []),
      ...(machineCatalog ? ["--machine-catalog"] : []), ...(history ? ["--mode-history"] : [])] as const,
    port: 0,
  };
  const app = await startApp(settings);
  cleanups.push(async () => { await app.stop(); await rm(directory, { recursive: true, force: true }); });
  const origin = app.url.origin;
  const bootstrap = await (await fetch(`${origin}/api/bootstrap`)).json();
  const headers = { Origin: origin, "Content-Type": "application/json", "X-OmO-Token": bootstrap.token };
  const post = (path: string, body: unknown) =>
    fetch(`${origin}${path}`, { method: "POST", headers: { ...headers, "X-OmO-Token": bootstrap.token }, body: JSON.stringify(body) });
  return { origin, settings, app, headers, post, directory };
}

async function create(client: Awaited<ReturnType<typeof launch>>) {
  const response = await client.post("/api/sessions", { cwd: client.directory });
  expect(response.status).toBe(201);
  return String((await response.json()).session.id);
}

const assistantTexts = async (client: Awaited<ReturnType<typeof launch>>, id: string): Promise<string[]> => {
  const snapshot = await (await fetch(`${client.origin}/api/sessions/${id}`)).json();
  return snapshot.messages
    .filter((m: { role: string }) => m.role === "assistant")
    .flatMap((m: { content: { type: string; text?: string }[] }) =>
      m.content.filter(part => part.type === "text").map(part => part.text ?? ""));
};

describe("native command contracts", () => {
  test("options projects safe rows with canonical invocations and no paths", async () => {
    const client = await launch();
    const id = await create(client);
    const response = await fetch(`${client.origin}/api/sessions/${id}/options`);
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.commands).toEqual([
      { name: "echo", description: "Echo command", source: "extension", invocation: "/echo" },
      { name: "fix-tests", description: "Fix failing tests", source: "prompt", invocation: "/fix-tests" },
      { name: "skill:pdf-tools", description: "PDF tools", source: "skill", invocation: "$pdf-tools" },
      { name: "hang-start", description: "Hanging command for busy tests", source: "extension", invocation: "/hang-start" },
    ]);
    const raw = JSON.stringify(payload);
    expect(raw).not.toContain("sourceInfo");
    expect(raw).not.toContain("/etc/secret");
    expect(raw).not.toContain("/tmp/echo.ts");
  });

  test("explicit command with arguments reaches native exactly once", async () => {
    const client = await launch();
    const id = await create(client);
    const messageId = randomUUID();
    const response = await client.post(`/api/sessions/${id}/actions`,
      { action: "command", invocation: "/echo", arguments: "hello world", clientMessageId: messageId });
    expect(response.status).toBe(200);
    expect((await response.json()).result).toMatchObject({ disposition: "handled", clientMessageId: messageId });
    expect(await assistantTexts(client, id)).toEqual(["Ran #1: /echo hello world"]);
  });

  test("legacy skill invocation resolves to the canonical dollar form", async () => {
    const client = await launch();
    const id = await create(client);
    const response = await client.post(`/api/sessions/${id}/actions`,
      { action: "command", invocation: "/skill:pdf-tools", arguments: "extract report.pdf" });
    expect(response.status).toBe(200);
    expect(await assistantTexts(client, id)).toEqual(["Ran #1: $pdf-tools extract report.pdf"]);
  });

  test("forged, TUI-only, path-like, and multiline inputs are rejected without model input", async () => {
    const client = await launch();
    const id = await create(client);
    for (const body of [
      { action: "command", invocation: "/nope" },
      { action: "command", invocation: "/settings" },
      { action: "command", invocation: "$ghost" },
      { action: "command", invocation: "/tmp/foo" },
      { action: "command", invocation: "/echo; rm -rf /" },
      { action: "command", invocation: "/echo", arguments: "one\n/two" },
    ]) {
      const response = await client.post(`/api/sessions/${id}/actions`, body);
      expect(response.status).toBeGreaterThanOrEqual(400);
    }
    expect(await assistantTexts(client, id)).toEqual([]);
  });

  test("registered names owned by Web or reserved to the terminal cannot enter the generic relay", async () => {
    const client = await launch(true);
    const id = await create(client);
    const options = await (await fetch(`${client.origin}/api/sessions/${id}/options`)).json();
    for (const [invocation, args] of [
      ["/reasoning", "off"], ["/efforts", "high"], ["/todo", "rm"], ["/tasks", "--all"], ["/dag", "any"], ["/task-kill", ""],
      ["/compact", "keep this"], ["/settings", ""], ["/reload", ""], ["/rules", ""],
      ["/history", ""], ["/files", ""], ["/remote", ""], ["/tui", ""], ["/recompile", ""], ["/account", ""],
    ]) {
      expect(options.commands.map((row: { invocation: string }) => row.invocation)).not.toContain(invocation);
      const command = await client.post(`/api/sessions/${id}/actions`, { action: "command", invocation, arguments: args });
      const direct = await client.post(`/api/sessions/${id}/actions`, { action: "prompt", message: `${invocation} ${args}` });
      expect([command.status, direct.status]).toEqual([400, 400]);
    }
    expect(await assistantTexts(client, id)).toEqual([]);
    const escaped = await client.post(`/api/sessions/${id}/actions`, { action: "prompt", message: " /reasoning off" });
    expect(escaped.status).toBe(200);
    expect(await assistantTexts(client, id)).toEqual([expect.stringContaining("Echo:  /reasoning off")]);
  });

  test("dedicated command is refused while busy instead of being queued", async () => {
    const client = await launch();
    const id = await create(client);
    expect((await client.post(`/api/sessions/${id}/actions`, { action: "command", invocation: "/hang-start" })).status).toBe(200);
    const busy = await client.post(`/api/sessions/${id}/actions`, { action: "command", invocation: "/echo", arguments: "late" });
    expect(busy.status).toBe(409);
    expect((await busy.json()).code).toBe("session_busy");
    expect((await client.post(`/api/sessions/${id}/actions`, { action: "abort" })).status).toBe(200);
    expect((await client.post(`/api/sessions/${id}/actions`, { action: "command", invocation: "/echo", arguments: "after" })).status).toBe(200);
    expect(await assistantTexts(client, id)).toEqual(["Ran #1: /echo after"]);
  });

  test("manual compaction projects explicit failure without SSE or leaking the summary", async () => {
    const client = await launch(false, false, true);
    const id = await create(client);
    for (const instructions of ["fail", "abort", "success"]) {
      const response = await client.post(`/api/sessions/${id}/actions`, { action: "compact", instructions });
      expect(response.status).toBe(200);
      expect((await response.json()).result).toEqual({ success: instructions === "success", aborted: instructions === "abort" });
    }
  });

  test("manual compaction refuses a running session without stopping its turn", async () => {
    const client = await launch();
    const id = await create(client);
    expect((await client.post(`/api/sessions/${id}/actions`, { action: "command", invocation: "/hang-start" })).status).toBe(200);
    const compact = await client.post(`/api/sessions/${id}/actions`, { action: "compact" });
    expect(compact.status).toBe(409);
    expect(await compact.json()).toHaveProperty("code", "session_busy");
    const snapshot = await (await fetch(`${client.origin}/api/sessions/${id}`)).json();
    expect(snapshot.state.isStreaming).toBe(true);
  });

  test("plain prompts still flow as text without the legacy fallback flag", async () => {
    const client = await launch();
    const id = await create(client);
    for (const message of ["hello", " /echo hi", "/tmp/foo"]) {
      const response = await client.post(`/api/sessions/${id}/actions`, { action: "prompt", message });
      expect(response.status).toBe(200);
    }
    const texts = await assistantTexts(client, id);
    expect(texts).toHaveLength(3);
    for (const text of texts) {
      expect(text).toContain("[keys:");
      expect(text).not.toContain("unknownCommandAsText");
      expect(text).not.toContain("Ran #");
    }
    const before = (await (await fetch(`${client.origin}/api/sessions/${id}`)).json()).messages.length;
    const rejected = await client.post(`/api/sessions/${id}/actions`, { action: "prompt", message: "/nope" });
    expect(rejected.status).toBe(409);
    const after = (await (await fetch(`${client.origin}/api/sessions/${id}`)).json()).messages.length;
    expect(after).toBe(before);
  });

  test("durable native id stays server-side and never reaches the browser", async () => {
    const client = await launch();
    const id = await create(client);
    await client.post(`/api/sessions/${id}/actions`, { action: "command", invocation: "/echo", arguments: "witness" });
    for (const path of [`/api/sessions/${id}`, `/api/sessions/${id}/options`, `/api/sessions/${id}/details`]) {
      const raw = await (await fetch(`${client.origin}${path}`)).text();
      expect(raw).not.toContain("durable-");
    }
  });
});

describe("HTTP machine command transport", () => {
  const path = (id: string) => `/api/sessions/${id}/actions`;
  const send = (client: Awaited<ReturnType<typeof launch>>, id: string, input: object, clientMessageId = randomUUID()) =>
    client.post(path(id), { action: "command", invocation: "/prompts", input, clientMessageId });

  async function events(client: Awaited<ReturnType<typeof launch>>) {
    const abort = new AbortController();
    cleanups.push(async () => abort.abort());
    const response = await fetch(`${client.origin}/api/events`, { signal: abort.signal });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    return async (marker: string) => {
      while (!text.includes(marker)) {
        const part = await reader.read();
        if (part.done) throw new Error(`Missing event: ${marker}`);
        text += decoder.decode(part.value, { stream: true });
      }
      return text;
    };
  }

  test("catalog opts in registered package rows only, without exposing provenance paths", async () => {
    const client = await launch(false, true);
    const id = await create(client);
    const raw = await (await fetch(`${client.origin}/api/sessions/${id}/options`)).text();
    const { commands } = JSON.parse(raw);
    expect(commands.filter((row: { machine?: string }) => row.machine === "omo-ext-v1")
      .map((row: { invocation: string }) => row.invocation)).toEqual([
      "/acp-model", "/actions", "/agent-detail", "/auto-compact", "/background", "/mode", "/prompts", "/subagent-model",
    ]);
    expect(raw).not.toMatch(/sourceInfo|fixture\/extension|NekoCCN/);
  });

  test("returns only the initiating HTTP caller's safe payload; raw JSON notices are not toasts", async () => {
    const client = await launch(false, true);
    const id = await create(client);
    const observed = await events(client);
    const promptText = "Open /workspace/main.ts\nShow the literal token=example; do not modify it.";
    const messageId = randomUUID();
    const response = await send(client, id, { text: promptText }, messageId);
    expect(response.status).toBe(200);
    const raw = await response.text();
    expect(JSON.parse(raw).result).toEqual({ disposition: "handled", clientMessageId: messageId,
      extension: { version: 1, command: "prompts", ok: true, result: {
        prompt: { name: "fixture", text: promptText }, bytes: Buffer.byteLength(JSON.stringify({ text: promptText })),
        nested: { profile: "default", reason: expect.stringContaining("[redacted]") },
      } } });
    expect(raw).not.toMatch(/\/home\/local|argv-witness|token-witness|secret-witness/);
    const rawPrompt = await client.post(path(id), { action: "prompt", message: "/prompts --json {}" });
    expect(rawPrompt.status).toBe(200);
    expect((await rawPrompt.json()).result.extension).toBeUndefined();
    expect((await client.post(path(id), { action: "command", invocation: "/prompts" })).status).toBe(200);
    const stream = await observed("fixture:ordinary-notice");
    expect(stream).not.toMatch(/OMO_EXT_V1|raw-receipt-must-not-broadcast|fixture\/extension/);
    expect(await assistantTexts(client, id)).toEqual([]);
  });

  test("distinguishes extension decline from RPC failure and malformed, ambiguous or unconfirmed receipts", async () => {
    const client = await launch(false, true);
    const id = await create(client);
    await create(client);
    const observed = await events(client);
    const decline = await send(client, id, { scenario: "failed" });
    expect(decline.status).toBe(200);
    const body = await decline.text();
    expect(JSON.parse(body).result.extension).toEqual({ version: 1, command: "prompts", ok: false,
      error: { code: "confirmation_required", message: expect.stringContaining("Set confirm to true.") } });
    expect(body).not.toMatch(/\/home\/local|secret-witness/);
    for (const [scenario, status, code] of [
      ["rpc-error", 409, "extension_dispatch_failed"], ["missing", 502, "extension_receipt_missing"],
      ["other-session", 502, "extension_receipt_missing"], ["wrong-command", 502, "extension_receipt_invalid"],
      ["bad-json", 502, "extension_receipt_invalid"], ["duplicate", 502, "extension_receipt_ambiguous"],
      ["late", 502, "extension_receipt_missing"], ["not-handled", 502, "extension_not_handled"],
      ["duplicate-prompt", 502, "extension_not_handled"], ["wrong-message-id", 502, "extension_not_handled"],
      ["large", 502, "extension_receipt_too_large"], ["handler-error", 502, "extension_handler_failed"],
      ["replaced", 409, "session_changed"],
    ] as const) {
      const response = await send(client, id, { scenario });
      expect(response.status).toBe(status);
      const raw = await response.text();
      expect(JSON.parse(raw)).toMatchObject({ code });
      expect(raw).not.toMatch(/\/home\/local|secret-witness|"extension"/);
    }
    expect(await assistantTexts(client, id)).toEqual([]);
    const exact = await send(client, id, { scenario: "boundary" });
    expect(exact.status).toBe(200);
    expect(Buffer.byteLength(JSON.stringify((await exact.json()).result.extension))).toBe(65_536);
    expect((await client.post(path(id), { action: "command", invocation: "/prompts" })).status).toBe(200);
    const stream = await observed("fixture:ordinary-notice");
    expect(stream).not.toMatch(/\/home\/local|extension_error/);
    expect(stream).toContain('"message":"Hot-reloading"');
    expect(stream).toContain('"message":"Hot-reloaded"');
  });

  test("rejects invalid and oversized input, missing registration, and offline sessions without fallback", async () => {
    const client = await launch(false, true);
    const id = await create(client);
    const request = { action: "command", invocation: "/prompts", clientMessageId: randomUUID() };
    for (const fields of [{ input: null }, { input: [] }, { input: "{}" }, { input: {}, arguments: "" }]) {
      expect((await client.post(path(id), { ...request, ...fields })).status).toBe(400);
    }
    const text = "中".repeat(21_842); // 65,526 UTF-8 bytes plus 11 JSON bytes.
    const oversized = await send(client, id, { text });
    expect(oversized.status).toBe(413);
    expect(await oversized.json()).toHaveProperty("code", "extension_input_too_large");
    const exact = await send(client, id, { text: `${text.slice(1)}ab` });
    expect(exact.status).toBe(200);
    expect((await exact.json()).result.extension.result.bytes).toBe(65_536);
    const absent = await launch();
    const absentId = await create(absent);
    const noInstall = await send(absent, absentId, {});
    expect(noInstall.status).toBe(400);
    expect(await noInstall.json()).toHaveProperty("code", "unknown_command");
    const ordinary = await absent.post(path(absentId), { ...request, invocation: "/echo", input: {} });
    expect(ordinary.status).toBe(400);
    expect(await ordinary.json()).toHaveProperty("code", "extension_unavailable");
    expect(await assistantTexts(absent, absentId)).toEqual([]);
    const observed = await events(client);
    await client.post(path(id), { action: "prompt", message: "/fixture-stop" });
    await observed('"type":"engine","engine":{"online":false');
    const offline = await send(client, id, {});
    expect(offline.status).toBe(409);
    expect(await offline.json()).toHaveProperty("code", "session_not_open");
  });

  test("reserves the same binding against raw and concurrent dispatch in both directions", async () => {
    const client = await launch(false, true);
    const id = await create(client);
    const second = await create(client);
    const observed = await events(client);
    const active = send(client, id, { scenario: "hold" });
    await observed("fixture:machine-running");
    for (const action of [{ action: "prompt", message: "/prompts --json {}" },
      { action: "command", invocation: "/prompts" }, { action: "close" }, { action: "resume" }]) {
      expect((await client.post(path(id), action)).status).toBe(409);
    }
    expect((await send(client, id, {})).status).toBe(409);
    expect((await send(client, second, {})).status).toBe(200);
    await fetch(`${client.origin}/api/sessions/${id}/details`);
    expect((await active).status).toBe(200);
    const raw = client.post(path(id), { action: "prompt", message: "/prompts hold" });
    await observed("fixture:raw-running");
    expect((await send(client, id, {})).status).toBe(409);
    await fetch(`${client.origin}/api/sessions/${id}/details`);
    expect((await raw).status).toBe(200);
    expect((await send(client, id, {})).status).toBe(200);
  });
});

describe("Sessions.nativeSessionId", () => {
  test("returns the durable id from get_state, or undefined when absent", async () => {
    const directory = await mkdtemp(join(tmpdir(), "omo-web-native-id-test-"));
    cleanups.push(async () => { await rm(directory, { recursive: true, force: true }); });
    let durable: unknown = "durable-route-1";
    const engine = {
      status: { online: true },
      request: async (type: string) => {
        if (type === "open_session") {
          return { sessionId: "route-1", state: {}, permissionPreset: "ask", permissionPresetStatus: "applied" };
        }
        return {};
      },
      requestExisting: async (type: string) => {
        if (type === "get_state") return { sessionId: durable, isStreaming: false };
        return {};
      },
    } as unknown as Engine;
    const sessions = new Sessions(join(directory, "data"), [directory], engine, () => {});
    await sessions.load();
    const created = await sessions.create(directory, "native id");
    expect(await sessions.nativeSessionId(created.id)).toBe("durable-route-1");
    durable = undefined;
    expect(await sessions.nativeSessionId(created.id)).toBeUndefined();
  });
});

const chromium = process.env.OMO_HANDOFF_CHROMIUM;
const planningGuide = process.env.OMO_WEB_TEST_PLANNING_GUIDE;

test.skipIf(!chromium || !planningGuide)("planning-guide reports mode changes and warnings in Chromium without a Native turn", async () => {
  if (!chromium || !planningGuide) throw new Error("Set the Chromium executable and planning-guide extension path.");
  const root = await mkdtemp(join(tmpdir(), "omo-web-mode-test-"));
  const profile = join(root, "agent");
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const app = await startApp({
    dataDir: join(root, "web"), cliAgentDir: profile, workspaces: [root], port: 0,
    engineCommand: ["env", "-i", `PATH=${process.env.PATH ?? "/usr/bin:/bin"}`, `HOME=${root}`,
      `OMO_CODING_AGENT_DIR=${profile}`, "omo", "--mode", "rpc", "--multi-session", "--session-runtime", "in-process",
      "--offline", "--no-approve", "--no-extensions", "--extension", planningGuide],
  });
  try {
    const boot = await (await fetch(new URL("/api/bootstrap", app.url))).json();
    const created = await fetch(new URL("/api/sessions", app.url), {
      method: "POST", headers: { Origin: app.url.origin, "X-OmO-Token": boot.token, "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: root }),
    });
    expect(created.status).toBe(201);
    const { session: { id } } = await created.json();
    const url = app.url.href;
    using view = new Bun.WebView({ backend: { type: "chrome", url: false, path: chromium }, width: 1440, height: 900 });
    await seedOpenedSessions(view, url, [id]);
    await view.navigate(url);
    await view.evaluate(`new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { clearInterval(timer); reject(new Error("Session row not visible")); }, 5000);
      const timer = setInterval(() => {
        const link = document.querySelector('#session-list .session-link[data-session="${id}"]');
        if (link?.getClientRects().length) { clearTimeout(timeout); clearInterval(timer); link.click(); resolve(); }
      }, 30);
    })`);
    await view.evaluate(`new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { clearInterval(timer); reject(new Error("Composer not ready")); }, 5000);
      const timer = setInterval(() => {
        const node = document.querySelector("#prompt");
        if (!node.disabled && node.getClientRects().length) { clearTimeout(timeout); clearInterval(timer); resolve(); }
      }, 30);
    })`);
    for (const [input, text, warning] of [
      ["/mode", "Session mode: omo", false],
      ["/mode standard", "Session mode: standard", false],
      ["/mode wrong", "Usage: /mode [omo | standard | bot | senpi | chat]", true],
      ["/mode", "Session mode: standard", false],
    ] as const) {
      await view.evaluate(`(() => {
        const prompt = document.querySelector("#prompt");
        prompt.value = ${JSON.stringify(input)};
        prompt.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await view.click("#send-command:not(:disabled)");
      expect(await view.evaluate(`new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          clearInterval(timer); reject(new Error("Missing Native notice for " + ${JSON.stringify(input)} + ": " + document.querySelector("#extension-notice").textContent + document.querySelector("#compose-error").textContent));
        }, 4000);
        const timer = setInterval(() => {
          const node = document.querySelector("#extension-notice");
          if (!node.hidden && node.getClientRects().length && node.textContent === ${JSON.stringify(text)}) {
            clearTimeout(timeout); clearInterval(timer); resolve(node.classList.contains("warning"));
          }
        }, 30);
      })`)).toBe(warning);
    }
    const snapshot = await (await fetch(new URL(`/api/sessions/${id}`, app.url))).json();
    expect(snapshot.messages).toEqual([]);
    expect(snapshot.state.isStreaming).toBe(false);
  } finally { await app.stop(); }
}, 20_000);
