import { Database } from "bun:sqlite";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { WebError } from "./protocol.ts";

const id = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/u);
const theme = z.enum(["system", "light", "dark"]);
const palette = z.enum(["default", "sakura", "teal", "lavender", "glacier"]);
const language = z.enum(["zh-CN", "en"]);
const preferences = z.strictObject({ theme: theme.optional(), palette: palette.optional(), language: language.optional() });
const base = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const workbenchMutation = z.union([
  z.strictObject({ type: z.literal("migrate"), sessions: z.array(id).max(256), preferences }),
  z.strictObject({ type: z.literal("open"), id, base }),
  z.strictObject({ type: z.literal("remove"), id, base }),
  z.strictObject({ type: z.literal("preference"), key: z.literal("theme"), value: theme, base }),
  z.strictObject({ type: z.literal("preference"), key: z.literal("palette"), value: palette, base }),
  z.strictObject({ type: z.literal("preference"), key: z.literal("language"), value: language, base }),
]);
type Mutation = z.infer<typeof workbenchMutation>;

export class WorkbenchState {
  readonly #db: Database;

  constructor(dataDir: string) {
    const path = join(dataDir, "workbench.sqlite");
    const db = new Database(path, { create: true, strict: true });
    try {
      chmodSync(path, 0o600);
      db.exec("PRAGMA busy_timeout = 5000");
      db.transaction(() => {
        const version = db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version;
        if (version === 0) {
          db.exec(`CREATE TABLE meta (id INTEGER PRIMARY KEY CHECK (id = 1), initialized INTEGER NOT NULL CHECK (initialized IN (0, 1)), revision INTEGER NOT NULL);
            INSERT INTO meta VALUES (1, 0, 0);
            CREATE TABLE membership (id TEXT PRIMARY KEY NOT NULL, present INTEGER NOT NULL CHECK (present IN (0, 1)), revision INTEGER NOT NULL);
            CREATE TABLE preferences (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL, revision INTEGER NOT NULL);
            PRAGMA user_version = 1;`);
        } else if (version !== 1) {
          throw new WebError(500, "unsupported_workbench_schema", "不支持此工作台数据库版本。");
        }
      }).immediate();
      this.#db = db;
      this.snapshot();
    } catch (error) {
      db.close();
      throw error;
    }
  }

  snapshot() {
    return this.#db.transaction(() => {
      const meta = this.#db.query<{ initialized: number; revision: number }, []>("SELECT initialized, revision FROM meta WHERE id = 1").get();
      if (!meta) throw new WebError(500, "invalid_workbench_schema", "工作台数据库无效。");
      const sessions = z.array(id).max(256).parse(
        this.#db.query<{ id: string }, []>("SELECT id FROM membership WHERE present = 1 ORDER BY id").all().map(row => row.id));
      const values = Object.fromEntries(this.#db.query<{ key: string; value: string }, []>("SELECT key, value FROM preferences").all()
        .map(row => [row.key, row.value]));
      const parsed = preferences.parse(values);
      return { initialized: meta.initialized === 1, revision: base.parse(meta.revision), sessions, preferences: {
        theme: parsed.theme ?? "system", palette: parsed.palette ?? "default", language: parsed.language ?? "zh-CN",
      } };
    })();
  }

  mutate(input: Mutation): void {
    const update = this.#db.transaction(() => {
      const meta = this.#db.query<{ initialized: number; revision: number }, []>("SELECT initialized, revision FROM meta WHERE id = 1").get();
      if (!meta) throw new WebError(500, "invalid_workbench_schema", "工作台数据库无效。");
      const revision = meta.revision + 1;
      const insert = this.#db.query("INSERT INTO membership (id, present, revision) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET present=excluded.present, revision=excluded.revision");
      const set = this.#db.query("INSERT INTO preferences (key, value, revision) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, revision=excluded.revision");
      if (input.type === "migrate") {
        if (meta.initialized) return;
        for (const item of input.sessions) insert.run(item, 1, revision);
        for (const [key, value] of Object.entries(input.preferences)) set.run(key, value, revision);
      } else {
        const previous = input.type === "preference"
          ? this.#db.query<{ revision: number }, [string]>("SELECT revision FROM preferences WHERE key = ?").get(input.key)
          : this.#db.query<{ revision: number }, [string]>("SELECT revision FROM membership WHERE id = ?").get(input.id);
        if (input.base > meta.revision || (previous && previous.revision > input.base)) {
          throw new WebError(409, "workbench_conflict", "工作台状态已更改，请刷新后重试。");
        }
        if (input.type === "preference") set.run(input.key, input.value, revision);
        else insert.run(input.id, input.type === "open" ? 1 : 0, revision);
      }
      const count = this.#db.query<{ total: number; active: number }, []>("SELECT count(*) AS total, count(*) FILTER (WHERE present = 1) AS active FROM membership").get();
      if (!count || count.active > 256 || count.total > 1024) throw new WebError(409, "workbench_full", "打开的会话数量已达上限。");
      this.#db.query("UPDATE meta SET initialized = 1, revision = ? WHERE id = 1").run(revision);
    });
    update.immediate();
  }

  close(): void { this.#db.close(); }
}
