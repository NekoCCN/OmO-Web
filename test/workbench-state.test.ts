import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startApp } from "../src/server.ts";
import { WorkbenchState } from "../src/workbench-state.ts";

test("workbench changes survive restart without resurrecting migrated membership", async () => {
  const root = await mkdtemp(join(tmpdir(), "ow-state-"));
  const settings = {
    dataDir: join(root, "private"), workspaces: [root], port: 0,
    engineCommand: [process.execPath, fileURLToPath(new URL("./engine-fixture.ts", import.meta.url))] as const,
  };
  let app = await startApp(settings);
  try {
    const connect = async () => {
      const base = app.url.origin;
      const bootstrap = await (await fetch(`${base}/api/bootstrap`)).json();
      const post = (body: unknown, token = bootstrap.token) => fetch(`${base}/api/workbench-state`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-OmO-Token": token },
        body: JSON.stringify(body),
      });
      return { base, post };
    };
    let client = await connect();
    expect((await client.post({ type: "migrate", sessions: ["old"], preferences: { theme: "dark", language: "en" } })).status).toBe(200);
    const stale = await (await fetch(`${client.base}/api/workbench-state`)).json();
    expect((await client.post({ type: "remove", id: "old", base: stale.revision })).status).toBe(200);
    expect((await client.post({ type: "open", id: "old", base: stale.revision })).status).toBe(409);
    await Promise.all([
      client.post({ type: "open", id: "one", base: stale.revision }),
      client.post({ type: "open", id: "two", base: stale.revision }),
      client.post({ type: "preference", key: "palette", value: "teal", base: stale.revision }),
    ]);
    expect((await client.post({ type: "migrate", sessions: ["old"], preferences: { theme: "light" } })).status).toBe(200);
    expect((await client.post({ type: "open", id: "blocked", base: stale.revision }, "")).status).toBe(403);
    expect((await client.post({ type: "preference", key: "language", value: "invalid", base: stale.revision })).status).toBe(400);
    expect((await client.post({ type: "open", id: "blocked", base: stale.revision, draft: "do not store" })).status).toBe(400);
    expect((await client.post({ type: "open", id: "/private/path", base: stale.revision })).status).toBe(400);
    await app.stop();
    app = await startApp(settings);
    client = await connect();
    const state = await (await fetch(`${client.base}/api/workbench-state`)).json();
    expect(state.sessions.sort()).toEqual(["one", "two"]);
    expect(state.preferences).toEqual({ theme: "dark", palette: "teal", language: "en" });
    if (process.platform !== "win32") expect((await stat(join(settings.dataDir, "workbench.sqlite"))).mode & 0o777).toBe(0o600);
  } finally {
    await app.stop();
    await rm(root, { recursive: true, force: true });
  }
}, 30000);

test("refuses a database created by a newer schema", async () => {
  const root = await mkdtemp(join(tmpdir(), "ow-schema-"));
  try {
    const db = new Database(join(root, "workbench.sqlite"));
    db.exec("PRAGMA user_version = 99");
    db.close();
    expect(() => new WorkbenchState(root)).toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("refuses a malformed database claiming the current schema", async () => {
  const root = await mkdtemp(join(tmpdir(), "ow-schema-"));
  try {
    const db = new Database(join(root, "workbench.sqlite"));
    db.exec("PRAGMA user_version = 1");
    db.close();
    expect(() => new WorkbenchState(root)).toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("requires authentication for reads and the write token for mutations", async () => {
  const root = await mkdtemp(join(tmpdir(), "ow-auth-"));
  const password = join(root, "password");
  await writeFile(password, "synthetic-password", { mode: 0o600 });
  await mkdir(join(root, "data"));
  const app = await startApp({
    dataDir: join(root, "data"), workspaces: [root], port: 0,
    webEnv: { OMO_WEB_PASSWORD_FILE: password },
    engineCommand: [process.execPath, fileURLToPath(new URL("./engine-fixture.ts", import.meta.url))],
  });
  try {
    const url = new URL("/api/workbench-state", app.url);
    const basic = `Basic ${Buffer.from("omo:synthetic-password").toString("base64")}`;
    expect((await fetch(url)).status).toBe(401);
    expect((await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-OmO-Token": "wrong" },
      body: JSON.stringify({ type: "migrate", sessions: [], preferences: {} }) })).status).toBe(401);
    expect((await fetch(url, { method: "POST", headers: { Authorization: basic, "Content-Type": "application/json" },
      body: JSON.stringify({ type: "migrate", sessions: [], preferences: {} }) })).status).toBe(403);
    expect((await fetch(url, { headers: { Authorization: basic } })).status).toBe(200);
    expect((await readFile(join(root, "data", "workbench.sqlite"))).includes(Buffer.from("synthetic-password"))).toBe(false);
  } finally {
    await app.stop();
    await rm(root, { recursive: true, force: true });
  }
});
