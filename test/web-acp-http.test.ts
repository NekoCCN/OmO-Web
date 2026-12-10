import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startApp } from "../src/server.ts";

async function withSession(mode: string, run: (post: (body: object, surface?: "acp" | "extra") => Promise<Response>, log: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "web-acp-"));
  let app: Awaited<ReturnType<typeof startApp>> | undefined;
  try {
    const cwd = join(root, "workspace"), log = join(root, "engine.jsonl");
    await mkdir(cwd);
    app = await startApp({ dataDir: join(root, "web"), workspaces: [cwd], port: 0,
      engineCommand: [process.execPath, fileURLToPath(new URL("./native-runtime-engine-fixture.ts", import.meta.url)), mode, log] });
    const { url } = app;
    const { token } = await (await fetch(new URL("/api/bootstrap", url))).json();
    const headers = { Origin: url.origin, "X-OmO-Token": token, "Content-Type": "application/json" };
    const open = await fetch(new URL("/api/sessions", url), { method: "POST", headers, body: JSON.stringify({ cwd }) });
    expect(open.status).toBe(201);
    const { session: { id } } = await open.json();
    await run((body, surface = "acp") => fetch(new URL(`/api/sessions/${id}/${surface}`, url),
      { method: "POST", headers, body: JSON.stringify(body) }), log);
  } finally {
    try { await app?.stop(); } finally { await rm(root, { recursive: true, force: true }); }
  }
}

test("ACP directory reaches scoped Native RPC without any slash catalogue or prompt", async () => {
  await withSession("acp-ready", async (post, log) => {
    const request = { surface: "backends", input: { action: "list" } };
    const reply = await post(request);
    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual({ ok: true, result: { manifestConfigured: true, agents: [{ role: "external-fixture", enabled: true }] } });
    const rows = (await readFile(log, "utf8")).trim().split("\n").map(row => JSON.parse(row));
    expect(rows.filter(row => row.type === "prompt" || row.type === "get_commands")).toEqual([]);
    expect(rows.filter(row => row.type === "extension_request")).toMatchObject([
      { name: "omo.web.acp", sessionId: "rpc-private-route", data: request },
    ]);
  });
});

test("ACP actions cannot substitute an arbitrary tool or dispatch into a busy parent", async () => {
  await withSession("acp-busy", async (post, log) => {
    const input = { role: "external-fixture", prompt: "Review the fixture", requestId: crypto.randomUUID() };
    expect((await post({ surface: "agent", input: { ...input, tool: "bash" } })).status).toBe(400);
    expect((await post({ surface: "agent", input })).status).toBe(409);
    expect(await readFile(log, "utf8")).not.toMatch(/"type":"(?:prompt|extension_request)"/u);
  });
});

test("ACP native route writes and both dispatch kinds reach HTTP write admission", async () => {
  await withSession("acp-busy", async (post, log) => {
    const route = { action: "create", name: "fixture", section: "categories", description: "Offline fixture" };
    expect((await post({ surface: "routes", input: route })).status).toBe(400);
    expect((await post({ surface: "routes", input: { ...route, confirm: true } })).status).toBe(409);
    expect((await post({ surface: "routes", input: { action: "set", name: "fixture", section: "agents", field: "reasoning",
      value: "high", confirm: true } })).status).toBe(409);
    const input = { kind: "category", role: "fixture", model: "catalogue/v2", prompt: "Review the fixture", requestId: crypto.randomUUID() };
    expect((await post({ surface: "agent", input: { ...input, model: "acp:external-fixture/catalogue/v2" } })).status).toBe(400);
    expect((await post({ surface: "agent", input })).status).toBe(409);
    expect(await readFile(log, "utf8")).not.toMatch(/"type":"(?:prompt|extension_request)"/u);
  });
});

test("ACP reports unsupported hosts without command fallback", async () => {
  await withSession("acp-unsupported", async (post, log) => {
    const reply = await post({ surface: "routes", input: { action: "list" } });
    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual({ ok: false, code: "unsupported" });
    expect(await readFile(log, "utf8")).not.toMatch(/"type":"(?:prompt|get_commands)"/u);
  });
});

test("mixed DAG node sources survive HTTP and invalid native pins never reach RPC", async () => {
  await withSession("acp-ready", async (post, log) => {
    const nodes = [
      { id: "a", source: "native", role: "worker", model: "native/id/with-slash", prompt: "Read fixture", dependsOn: [] },
      { id: "b", source: "acp", kind: "category", role: "fixture", model: "bare", prompt: "Verify fixture", dependsOn: ["a"] },
    ];
    const request = { surface: "dag", input: { requestId: crypto.randomUUID(), name: "Mixed", nodes } };
    for (const model of ["bare", "acp:external-fixture/catalogue", "native/id:high", "native//id"]) {
      expect((await post({ ...request, input: { ...request.input, nodes: [{ ...nodes[0], model }, nodes[1]] } })).status).toBe(400);
    }
    expect((await post(request)).status).toBe(200);
    const rows = (await readFile(log, "utf8")).trim().split("\n").map(row => JSON.parse(row));
    expect(rows.filter(row => row.type === "extension_request")).toMatchObject([{ name: "omo.web.acp", data: request }]);
    expect(rows.filter(row => row.type === "prompt" || row.type === "get_commands")).toEqual([]);
  });
});

test("Extra mode reads use the owning Native RPC without routing through the command catalogue", async () => {
  await withSession("acp-ready", async (post, log) => {
    const request = { surface: "mode", input: {} };
    const response = await post(request, "extra");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, result: { mode: "omo", changed: false } });
    const rows = (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line));
    expect(rows.filter(row => row.type === "prompt" || row.type === "get_commands")).toEqual([]);
    expect(rows.filter(row => row.type === "extension_request")).toMatchObject([
      { name: "omo.web.extra", sessionId: "rpc-private-route", data: request },
    ]);
  });
});

test("Extra prompt removal requires confirmation and a busy parent cannot change modes", async () => {
  await withSession("acp-busy", async (post, log) => {
    const remove = { surface: "prompts", input: { action: "remove", name: "Fixture" } };
    expect((await post(remove, "extra")).status).toBe(400);
    expect((await post({ surface: "mode", input: { value: "bot" } }, "extra")).status).toBe(409);
    expect(await readFile(log, "utf8")).not.toMatch(/"type":"(?:prompt|extension_request)"/u);
  });
});
