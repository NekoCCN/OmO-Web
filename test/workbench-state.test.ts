import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startApp } from "../src/server.ts";
import { WorkbenchState } from "../src/workbench-state.ts";
import { createWindowsPasswordFile } from "../packaging/npm/windows-password.js";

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
    expect((await client.post({ type: "preference", key: "effects", value: "vivid", base: stale.revision })).status).toBe(200);
    expect((await client.post({ type: "preference", key: "effects", value: "unknown", base: stale.revision })).status).toBe(400);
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
    expect(state.preferences).toEqual({ theme: "dark", palette: "teal", language: "en", effects: "vivid" });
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
  if (process.platform === "win32") await createWindowsPasswordFile(password, "synthetic-password");
  else await writeFile(password, "synthetic-password", { mode: 0o600 });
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

test("navigation survives restart and never opens a conversation by itself", async () => {
  const root = await mkdtemp(join(tmpdir(), "ow-nav-"));
  const settings = {
    dataDir: join(root, "private"), workspaces: [root], port: 0,
    engineCommand: [process.execPath, fileURLToPath(new URL("./engine-fixture.ts", import.meta.url))] as const,
  };
  let app = await startApp(settings);
  try {
    const connect = async () => {
      const base = app.url.origin;
      const bootstrap = await (await fetch(`${base}/api/bootstrap`)).json();
      const post = (body: unknown) => fetch(`${base}/api/workbench-state`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-OmO-Token": bootstrap.token },
        body: JSON.stringify(body),
      });
      const get = async () => fetch(`${base}/api/workbench-state`).then(r => r.json());
      return { base, post, get };
    };
    let client = await connect();
    expect((await client.post({ type: "migrate", sessions: ["one", "two"], preferences: {} })).status).toBe(200);
    let state = await client.get();
    expect(state.navigation).toEqual({ archived: false });
    expect((await client.post({ type: "navigation", archived: true, base: state.revision })).status).toBe(200);
    state = await client.get();
    expect(state.navigation.archived).toBe(true);
    expect((await client.post({ type: "navigation", archived: false, base: state.revision - 1 })).status).toBe(409);
    await app.stop();
    app = await startApp(settings);
    client = await connect();
    state = await client.get();
    expect(state.navigation.archived).toBe(true);
    expect(state.sessions.sort()).toEqual(["one", "two"]);
  } finally {
    await app.stop();
    await rm(root, { recursive: true, force: true });
  }
}, 30000);

test("migrates a v1 database backward compatibly", async () => {
  const root = await mkdtemp(join(tmpdir(), "ow-v1-"));
  try {
    const seeded = new Database(join(root, "workbench.sqlite"));
    seeded.exec(`CREATE TABLE meta (id INTEGER PRIMARY KEY CHECK (id = 1), initialized INTEGER NOT NULL CHECK (initialized IN (0, 1)), revision INTEGER NOT NULL);
      INSERT INTO meta VALUES (1, 1, 3);
      CREATE TABLE membership (id TEXT PRIMARY KEY NOT NULL, present INTEGER NOT NULL CHECK (present IN (0, 1)), revision INTEGER NOT NULL);
      INSERT INTO membership VALUES ('kept', 1, 1);
      INSERT INTO membership VALUES ('gone', 0, 2);
      CREATE TABLE preferences (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL, revision INTEGER NOT NULL);
      INSERT INTO preferences VALUES ('theme', 'dark', 1);
      PRAGMA user_version = 1;`);
    seeded.close();
    const store = new WorkbenchState(root, { gcIntervalMs: 0 });
    try {
      const snapshot = store.snapshot();
      expect(snapshot.sessions).toEqual(["kept"]);
      expect(snapshot.preferences.theme).toBe("dark");
      expect(snapshot.navigation).toEqual({ archived: false });
      const now = snapshot.revision;
      store.mutate({ type: "open", id: "gone", base: now });
      expect(store.snapshot().sessions).toEqual(["gone", "kept"]);
      store.mutate({ type: "navigation", archived: true, base: store.snapshot().revision });
      expect(store.snapshot().navigation.archived).toBe(true);
      expect(now).toBe(3);
    } finally { store.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("GC fences a collected tombstone and healthy writes keep working", async () => {
  const root = await mkdtemp(join(tmpdir(), "ow-gc-"));
  let now = Date.now();
  const store = new WorkbenchState(root, { gcIntervalMs: 0, tombstoneTtlMs: 1000, fenceTtlMs: 10_000,
    tombstoneCapacity: 10, fenceCapacity: 10, now: () => now });
  try {
    store.mutate({ type: "migrate", sessions: ["a"], preferences: {} });
    const beforeRemove = store.snapshot().revision;
    store.mutate({ type: "open", id: "b", base: beforeRemove });
    store.mutate({ type: "remove", id: "a", base: store.snapshot().revision });
    store.mutate({ type: "remove", id: "b", base: store.snapshot().revision });
    now += 5000;
    expect(store.gc().collected).toBeGreaterThan(0);
    const raw = new Database(join(root, "workbench.sqlite"), { readonly: true });
    try {
      expect(raw.query<{ n: number }, []>("SELECT count(*) AS n FROM membership WHERE present = 0").get()?.n).toBe(0);
      expect(raw.query<{ n: number }, []>("SELECT count(*) AS n FROM fences").get()?.n).toBe(2);
    } finally { raw.close(); }
    expect(() => store.mutate({ type: "open", id: "a", base: beforeRemove })).toThrow();
    expect(store.snapshot().sessions).toEqual([]);
    now += 11_000;
    expect(store.gc().fencesExpired).toBe(2);
    expect(() => store.mutate({ type: "open", id: "b", base: beforeRemove })).toThrow("工作台状态已更改");
    store.mutate({ type: "open", id: "a", base: store.snapshot().revision });
    expect(store.snapshot().sessions).toEqual(["a"]);
  } finally { store.close(); await rm(root, { recursive: true, force: true }); }
});

test("capacity GC keeps writes working after many removals", async () => {
  const root = await mkdtemp(join(tmpdir(), "ow-cap-"));
  const store = new WorkbenchState(root, { gcIntervalMs: 0, tombstoneTtlMs: 10_000_000, fenceTtlMs: 10_000_000,
    tombstoneCapacity: 8, fenceCapacity: 64 });
  try {
    store.mutate({ type: "migrate", sessions: [], preferences: {} });
    for (let i = 0; i < 40; i++) {
      const session = `s${i}`;
      store.mutate({ type: "open", id: session, base: store.snapshot().revision });
      store.mutate({ type: "remove", id: session, base: store.snapshot().revision });
    }
    const raw = new Database(join(root, "workbench.sqlite"), { readonly: true });
    try {
      const total = raw.query<{ n: number }, []>("SELECT count(*) AS n FROM membership").get()?.n ?? 0;
      expect(total).toBeLessThanOrEqual(8);
    } finally { raw.close(); }
    store.mutate({ type: "open", id: "fresh", base: store.snapshot().revision });
    expect(store.snapshot().sessions).toEqual(["fresh"]);
  } finally { store.close(); await rm(root, { recursive: true, force: true }); }
});
