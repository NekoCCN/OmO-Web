import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startApp } from "../src/server.ts";

const fixture = fileURLToPath(new URL("./approval-engine-fixture.ts", import.meta.url));
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function launch() {
  const root = await mkdtemp(join(tmpdir(), "omo-approval-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, "workspace");
  await Bun.$`mkdir -p ${cwd}`.quiet();
  const app = await startApp({
    dataDir: join(root, "web"), workspaces: [cwd], port: 0,
    engineCommand: [process.execPath, fixture],
  });
  cleanups.push(() => app.stop());
  const origin = app.url.origin;
  const bootstrap = await (await fetch(`${origin}/api/bootstrap`)).json() as { token: string };
  const headers = { Origin: origin, "Content-Type": "application/json", "X-OmO-Token": bootstrap.token };
  const post = async (path: string, body: unknown) => {
    const response = await fetch(`${origin}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  const get = async (path: string) => {
    const response = await fetch(`${origin}${path}`, { headers: { Origin: origin } });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  return { post, get, cwd };
}

describe("native questions have no web approval override", () => {
  test("opens succeed when native omits approval receipts and preset action is rejected", async () => {
    const client = await launch();
    const created = await client.post("/api/sessions", { cwd: client.cwd, name: "native-questions" });
    expect(created.status).toBe(201);
    const id = String((created.body.session as { id: string }).id);
    const initial = await client.get(`/api/sessions/${id}`);
    expect(initial.status).toBe(200);
    const state = initial.body.state as Record<string, unknown>;
    expect(Object.hasOwn(state, "permissionPreset")).toBe(false);
    expect(Object.hasOwn(state, "effectivePermissionPreset")).toBe(false);
    const pending = [...(state.pendingQuestions as unknown[]), ...(state.pendingDialogs as unknown[])] as Record<string, unknown>[];
    expect(pending.map(entry => entry.id).sort()).toEqual(["q-structured"]);

    const preset = await client.post(`/api/sessions/${id}/actions`, { action: "preset", preset: "auto" });
    expect(preset.status).toBe(400);

    const second = await client.post("/api/sessions", { cwd: client.cwd, name: "second" });
    expect(second.status).toBe(201);
    const other = String((second.body.session as { id: string }).id);
    expect((await client.get(`/api/sessions/${other}`)).status).toBe(200);
  });

  test("structured questions stay answerable and secrets never surface", async () => {
    const client = await launch();
    const created = await client.post("/api/sessions", { cwd: client.cwd, name: "questions" });
    expect(created.status).toBe(201);
    const id = String((created.body.session as { id: string }).id);
    const snapshot = await client.get(`/api/sessions/${id}`);
    const state = snapshot.body.state as Record<string, unknown>;
    const ids = [...(state.pendingQuestions as unknown[]), ...(state.pendingDialogs as unknown[])] as Record<string, unknown>[];
    expect(ids.map(entry => entry.id)).toEqual(["q-structured"]);

    const empty = await client.post(`/api/sessions/${id}/actions`, { action: "answer", requestId: "q-structured", value: "A" });
    expect(empty.status).toBe(400);
    const secret = await client.post(`/api/sessions/${id}/actions`,
      { action: "answer", requestId: "q-secret", answers: { qq9: { selected: ["S"] } } });
    expect(secret.status).toBe(409);
    expect(secret.body.code).toBe("unknown_dialog");
    const answer = await client.post(`/api/sessions/${id}/actions`,
      { action: "answer", requestId: "q-structured", answers: { qq1: { selected: ["A"] } } });
    expect(answer.status).toBe(200);
  });
});
