import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { WebError } from "./protocol.ts";
import type { WorkspaceRootEntry } from "./workspace-access.ts";

const id = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/u);
const theme = z.enum(["system", "light", "dark"]);
const palette = z.enum(["default", "sakura", "teal", "lavender", "glacier"]);
const language = z.enum(["zh-CN", "en"]);
const effects = z.enum(["gentle", "strong", "vivid"]);
const preferences = z.strictObject({ theme: theme.optional(), palette: palette.optional(), language: language.optional(), effects: effects.optional() });
const base = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const workbenchMutation = z.union([
  z.strictObject({ type: z.literal("migrate"), sessions: z.array(id).max(256), preferences }),
  z.strictObject({ type: z.literal("open"), id, base }),
  z.strictObject({ type: z.literal("remove"), id, base }),
  z.strictObject({ type: z.literal("preference"), key: z.literal("theme"), value: theme, base }),
  z.strictObject({ type: z.literal("preference"), key: z.literal("palette"), value: palette, base }),
  z.strictObject({ type: z.literal("preference"), key: z.literal("language"), value: language, base }),
  z.strictObject({ type: z.literal("preference"), key: z.literal("effects"), value: effects, base }),
  z.strictObject({ type: z.literal("navigation"), archived: z.boolean(), base }),
]);
type Mutation = z.infer<typeof workbenchMutation>;

export const WORKBENCH_MAX_ACTIVE = 256;
export const WORKBENCH_MAX_TOTAL = 1024;
export const WORKBENCH_TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const WORKBENCH_FENCE_TTL_MS = 90 * 24 * 60 * 60 * 1000;
export const WORKBENCH_TOMBSTONE_CAPACITY = 512;
export const WORKBENCH_FENCE_CAPACITY = 2048;
export const WORKBENCH_GC_INTERVAL_MS = 24 * 60 * 60 * 1000;

export type WorkbenchStateOptions = {
  readonly gcIntervalMs?: number;
  readonly tombstoneTtlMs?: number;
  readonly fenceTtlMs?: number;
  readonly tombstoneCapacity?: number;
  readonly fenceCapacity?: number;
  readonly now?: () => number;
};

type Count = { total: number; active: number };
type RevisionRow = { revision: number };
type Store = {
  readonly tombstoneTtlMs: number;
  readonly fenceTtlMs: number;
  readonly tombstoneCapacity: number;
  readonly fenceCapacity: number;
  readonly now: () => number;
};

function tableNames(db: Database): Set<string> {
  return new Set(db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name));
}

function columnsOf(db: Database, table: string): Set<string> {
  return new Set(db.query<{ name: string }, [string]>(`SELECT name FROM pragma_table_info(?)`).all(table).map(row => row.name));
}

export class WorkbenchState {
  readonly #db: Database;
  readonly #tombstoneTtlMs: number;
  readonly #fenceTtlMs: number;
  readonly #tombstoneCapacity: number;
  readonly #fenceCapacity: number;
  readonly #now: () => number;
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(dataDir: string, options: WorkbenchStateOptions = {}) {
    this.#tombstoneTtlMs = options.tombstoneTtlMs ?? WORKBENCH_TOMBSTONE_TTL_MS;
    this.#fenceTtlMs = options.fenceTtlMs ?? WORKBENCH_FENCE_TTL_MS;
    this.#tombstoneCapacity = options.tombstoneCapacity ?? WORKBENCH_TOMBSTONE_CAPACITY;
    this.#fenceCapacity = options.fenceCapacity ?? WORKBENCH_FENCE_CAPACITY;
    this.#now = options.now ?? (() => Date.now());
    const path = join(dataDir, "workbench.sqlite");
    mkdirSync(dataDir, { recursive: true });
    const db = new Database(path, { create: true, strict: true });
    try {
      chmodSync(path, 0o600);
      db.exec("PRAGMA busy_timeout = 5000");
      const now = Date.now();
      db.transaction(() => {
        const version = db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version;
        if (version === 0) {
          db.exec(`CREATE TABLE meta (id INTEGER PRIMARY KEY CHECK (id = 1), initialized INTEGER NOT NULL CHECK (initialized IN (0, 1)), revision INTEGER NOT NULL, forgotten_revision INTEGER NOT NULL DEFAULT 0);
            INSERT INTO meta VALUES (1, 0, 0, 0);
            CREATE TABLE membership (id TEXT PRIMARY KEY NOT NULL, present INTEGER NOT NULL CHECK (present IN (0, 1)), revision INTEGER NOT NULL, updated_at INTEGER NOT NULL);
            CREATE TABLE preferences (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL, revision INTEGER NOT NULL);
            CREATE TABLE fences (id TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL, updated_at INTEGER NOT NULL);
            CREATE TABLE navigation (id INTEGER PRIMARY KEY CHECK (id = 1), archived INTEGER NOT NULL, revision INTEGER NOT NULL);
            INSERT INTO navigation VALUES (1, 0, 0);
            PRAGMA user_version = 2;`);
        } else if (version === 1) {
          const tables = tableNames(db);
          if (!tables.has("meta") || !tables.has("membership") || !tables.has("preferences")) {
            throw new WebError(500, "invalid_workbench_schema", "工作台数据库无效。");
          }
          const membershipColumns = columnsOf(db, "membership");
          if (!membershipColumns.has("id") || !membershipColumns.has("present") || !membershipColumns.has("revision")) {
            throw new WebError(500, "invalid_workbench_schema", "工作台数据库无效。");
          }
          if (!membershipColumns.has("updated_at")) {
            db.exec("ALTER TABLE membership ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0");
            db.query("UPDATE membership SET updated_at = ? WHERE updated_at = 0").run(now);
          }
          db.exec(`CREATE TABLE IF NOT EXISTS fences (id TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL, updated_at INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS navigation (id INTEGER PRIMARY KEY CHECK (id = 1), archived INTEGER NOT NULL, revision INTEGER NOT NULL);
            INSERT OR IGNORE INTO navigation VALUES (1, 0, 0);
            PRAGMA user_version = 2;`);
        } else if (version === 2) {
          const tables = tableNames(db);
          if (!tables.has("meta") || !tables.has("membership") || !tables.has("preferences") || !tables.has("fences") || !tables.has("navigation")) {
            throw new WebError(500, "invalid_workbench_schema", "工作台数据库无效。");
          }
          const membershipColumns = columnsOf(db, "membership");
          if (!membershipColumns.has("updated_at")) throw new WebError(500, "invalid_workbench_schema", "工作台数据库无效。");
        } else {
          throw new WebError(500, "unsupported_workbench_schema", "不支持此工作台数据库版本。");
        }
        db.exec(`CREATE TABLE IF NOT EXISTS workspaces (path TEXT PRIMARY KEY NOT NULL, directory_key TEXT NOT NULL, updated_at INTEGER NOT NULL);`);
        if (!columnsOf(db, "workspaces").has("removed")) {
          db.exec("ALTER TABLE workspaces ADD COLUMN removed INTEGER NOT NULL DEFAULT 0 CHECK (removed IN (0, 1))");
        }
        if (!columnsOf(db, "meta").has("forgotten_revision")) {
          db.exec("ALTER TABLE meta ADD COLUMN forgotten_revision INTEGER NOT NULL DEFAULT 0");
        }
      }).immediate();
      this.#db = db;
      this.snapshot();
      this.gc();
    } catch (error) {
      db.close();
      throw error;
    }
    const interval = options.gcIntervalMs ?? WORKBENCH_GC_INTERVAL_MS;
    if (interval > 0) {
      this.#timer = setInterval(() => {
        try { this.gc(); } catch (error) { console.error("OmO Web workbench cleanup failed", error); }
      }, interval);
      this.#timer.unref();
    }
  }

  #store(): Store {
    return { tombstoneTtlMs: this.#tombstoneTtlMs, fenceTtlMs: this.#fenceTtlMs,
      tombstoneCapacity: this.#tombstoneCapacity, fenceCapacity: this.#fenceCapacity, now: this.#now };
  }

  #collect(now: number, store: Store): { collected: number; fencesExpired: number } {
    const drop = this.#db.query("DELETE FROM membership WHERE id = ?");
    let collected = 0;
    const fence = this.#db.query("INSERT INTO fences (id, revision, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, updated_at=excluded.updated_at");
    const timeCutoff = now - store.tombstoneTtlMs;
    const stale = this.#db.query<{ id: string; revision: number }, [number]>(
      "SELECT id, revision FROM membership WHERE present = 0 AND updated_at < ? ORDER BY updated_at, revision").all(timeCutoff);
    for (const row of stale) {
      fence.run(row.id, row.revision, now);
      drop.run(row.id);
      collected++;
    }
    for (;;) {
      const tombstones = this.#db.query<{ n: number }, []>("SELECT count(*) AS n FROM membership WHERE present = 0").get();
      if (!tombstones || tombstones.n <= store.tombstoneCapacity) break;
      const oldest = this.#db.query<{ id: string; revision: number }, []>(
        "SELECT id, revision FROM membership WHERE present = 0 ORDER BY updated_at, revision LIMIT 1").get();
      if (!oldest) break;
      fence.run(oldest.id, oldest.revision, now);
      drop.run(oldest.id);
      collected++;
    }
    const fenceCutoff = now - store.fenceTtlMs;
    const forgotten = this.#db.query("UPDATE meta SET forgotten_revision = max(forgotten_revision, ?) WHERE id = 1");
    const expired = this.#db.query<{ revision: number }, [number]>(
      "DELETE FROM fences WHERE updated_at < ? RETURNING revision").all(fenceCutoff);
    if (expired.length) forgotten.run(expired.reduce((max, row) => Math.max(max, row.revision), 0));
    let fencesExpired = expired.length;
    for (;;) {
      const fences = this.#db.query<{ n: number }, []>("SELECT count(*) AS n FROM fences").get();
      if (!fences || fences.n <= store.fenceCapacity) break;
      const oldest = this.#db.query<{ id: string; revision: number }, []>("SELECT id, revision FROM fences ORDER BY updated_at, revision, id LIMIT 1").get();
      if (!oldest) break;
      this.#db.query("DELETE FROM fences WHERE id = ?").run(oldest.id);
      forgotten.run(oldest.revision);
      fencesExpired++;
    }
    return { collected, fencesExpired };
  }

  gc(at?: number): { collected: number; fencesExpired: number } {
    const now = at ?? this.#now();
    const store = this.#store();
    return this.#db.transaction(() => this.#collect(now, store))();
  }

  snapshot() {
    return this.#db.transaction(() => {
      const meta = this.#db.query<{ initialized: number; revision: number; forgotten_revision: number }, []>(
        "SELECT initialized, revision, forgotten_revision FROM meta WHERE id = 1").get();
      if (!meta) throw new WebError(500, "invalid_workbench_schema", "工作台数据库无效。");
      const sessions = z.array(id).max(WORKBENCH_MAX_ACTIVE).parse(
        this.#db.query<{ id: string }, []>("SELECT id FROM membership WHERE present = 1 ORDER BY id").all().map(row => row.id));
      const values = Object.fromEntries(this.#db.query<{ key: string; value: string }, []>("SELECT key, value FROM preferences").all()
        .map(row => [row.key, row.value]));
      const parsed = preferences.parse(values);
      const nav = this.#db.query<{ archived: number }, []>("SELECT archived FROM navigation WHERE id = 1").get();
      const archived = nav?.archived === 1;
      return { initialized: meta.initialized === 1, revision: base.parse(meta.revision), sessions, preferences: {
        theme: parsed.theme ?? "system", palette: parsed.palette ?? "default", language: parsed.language ?? "zh-CN", effects: parsed.effects ?? "strong",
      }, navigation: { archived } };
    })();
  }

  workspaceRoots(): readonly WorkspaceRootEntry[] {
    return this.#db.query<{ path: string; directory_key: string; removed: number }, []>(
      "SELECT path, directory_key, removed FROM workspaces ORDER BY path").all()
      .map(row => ({ path: row.path, key: row.directory_key, ...(row.removed === 1 ? { removed: true as const } : {}) }));
  }

  setWorkspaceRoots(entries: readonly WorkspaceRootEntry[]): void {
    const now = this.#now();
    this.#db.transaction(() => {
      this.#db.query("DELETE FROM workspaces").run();
      const insert = this.#db.query("INSERT INTO workspaces (path, directory_key, updated_at, removed) VALUES (?, ?, ?, ?)");
      for (const { path, key, removed } of entries) insert.run(path, key, now, removed ? 1 : 0);
    }).immediate();
  }

  static loadWorkspaceRoots(dataDir: string): readonly WorkspaceRootEntry[] {
    const state = new WorkbenchState(dataDir, { gcIntervalMs: 0 });
    try { return state.workspaceRoots(); } finally { state.close(); }
  }

  mutate(input: Mutation): void {
    const update = this.#db.transaction(() => {
      const meta = this.#db.query<{ initialized: number; revision: number; forgotten_revision: number }, []>(
        "SELECT initialized, revision, forgotten_revision FROM meta WHERE id = 1").get();
      if (!meta) throw new WebError(500, "invalid_workbench_schema", "工作台数据库无效。");
      const revision = meta.revision + 1;
      const now = this.#now();
      const insert = this.#db.query("INSERT INTO membership (id, present, revision, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET present=excluded.present, revision=excluded.revision, updated_at=excluded.updated_at");
      const set = this.#db.query("INSERT INTO preferences (key, value, revision) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, revision=excluded.revision");
      if (input.type === "migrate") {
        if (meta.initialized) return;
        for (const item of input.sessions) insert.run(item, 1, revision, now);
        for (const [key, value] of Object.entries(input.preferences)) set.run(key, value, revision);
      } else {
        let previous: RevisionRow | undefined;
        if (input.type === "preference") {
          previous = this.#db.query<{ revision: number }, [string]>("SELECT revision FROM preferences WHERE key = ?").get(input.key) ?? undefined;
        } else if (input.type === "navigation") {
          previous = this.#db.query<{ revision: number }, []>("SELECT revision FROM navigation WHERE id = 1").get() ?? undefined;
        } else {
          const memb = this.#db.query<{ revision: number }, [string]>("SELECT revision FROM membership WHERE id = ?").get(input.id);
          const fence = this.#db.query<{ revision: number }, [string]>("SELECT revision FROM fences WHERE id = ?").get(input.id);
          const rv = Math.max(memb?.revision ?? -1, fence?.revision ?? -1);
          previous = { revision: rv < 0 ? meta.forgotten_revision : rv };
        }
        if (input.base > meta.revision || (previous && previous.revision > input.base)) {
          throw new WebError(409, "workbench_conflict", "工作台状态已更改，请刷新后重试。");
        }
        if (input.type === "preference") set.run(input.key, input.value, revision);
        else if (input.type === "navigation") {
          this.#db.query("UPDATE navigation SET archived = ?, revision = ? WHERE id = 1").run(input.archived ? 1 : 0, revision);
        } else {
          this.#db.query("DELETE FROM fences WHERE id = ?").run(input.id);
          insert.run(input.id, input.type === "open" ? 1 : 0, revision, now);
        }
      }
      this.#collect(now, this.#store());
      const count = this.#db.query<Count, []>("SELECT count(*) AS total, count(*) FILTER (WHERE present = 1) AS active FROM membership").get();
      if (!count || count.active > WORKBENCH_MAX_ACTIVE || count.total > WORKBENCH_MAX_TOTAL) throw new WebError(409, "workbench_full", "打开的会话数量已达上限。");
      this.#db.query("UPDATE meta SET initialized = 1, revision = ? WHERE id = 1").run(revision);
    });
    update.immediate();
  }

  close(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
    this.#db.close();
  }
}
