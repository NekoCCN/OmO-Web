import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";

export const AUTH_DB_FILENAME = "web-auth.sqlite";
export const MAX_PERSISTED_SESSIONS = 1024;

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export type PersistedSession = {
  readonly tokenHash: string;
  readonly origin: string;
  readonly expires: number;
};

function bindingFor(password: string, salt: string): string {
  return scryptSync(password, salt, 32).toString("hex");
}

/**
 * SQLite store for remembered Web sign-ins.
 *
 * Only token hashes are persisted, never raw tokens, passwords, or the
 * Basic-auth digest (sha256 of the encoded credential), which would be
 * password-equivalent. The password binding is a salted scrypt verifier:
 * it invalidates every remembered session when the password changes
 * without being usable as a credential itself.
 */
export class AuthPersistence {
  readonly #db: Database;
  #closed = false;

  static revokeDisabled(dataDir: string): void {
    const path = join(dataDir, AUTH_DB_FILENAME);
    if (!existsSync(path)) return;
    const db = new Database(path, { create: false, strict: true });
    try {
      db.exec("PRAGMA busy_timeout = 5000");
      db.exec("DELETE FROM sessions");
    } finally {
      db.close();
    }
  }

  constructor(dataDir: string, password: string) {
    mkdirSync(dataDir, { recursive: true });
    const path = join(dataDir, AUTH_DB_FILENAME);
    const db = new Database(path, { create: true, strict: true });
    try {
      chmodSync(path, 0o600);
    } catch {
      if (process.platform !== "win32") {
        db.close();
        throw new Error("Cannot secure auth database file.");
      }
    }
    try {
      db.exec("PRAGMA busy_timeout = 5000");
      db.transaction(() => {
        const version = db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version;
        if (version === 0) {
          db.exec(`CREATE TABLE meta (id INTEGER PRIMARY KEY CHECK (id = 1), salt TEXT NOT NULL, binding TEXT NOT NULL);
            INSERT INTO meta (id, salt, binding) VALUES (1, '', '');
            CREATE TABLE sessions (token_hash TEXT PRIMARY KEY NOT NULL, origin TEXT NOT NULL, expires INTEGER NOT NULL);
            CREATE INDEX sessions_expires ON sessions (expires);
            PRAGMA user_version = 1;`);
        } else if (version !== 1) {
          throw new Error(`Unsupported auth database version: ${version}`);
        }
        const meta = db.query<{ salt: string; binding: string }, []>("SELECT salt, binding FROM meta WHERE id = 1").get();
        if (!meta) throw new Error("Invalid auth database schema.");
        if (!meta.salt) {
          const salt = randomBytes(32).toString("hex");
          db.query("UPDATE meta SET salt = ?, binding = ? WHERE id = 1").run(salt, bindingFor(password, salt));
        } else {
          const expected = Buffer.from(meta.binding, "hex");
          const actual = Buffer.from(bindingFor(password, meta.salt), "hex");
          if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
            db.exec("DELETE FROM sessions");
            const salt = randomBytes(32).toString("hex");
            db.query("UPDATE meta SET salt = ?, binding = ? WHERE id = 1").run(salt, bindingFor(password, salt));
          }
        }
        db.exec("DELETE FROM sessions WHERE expires <= ?", [Date.now()]);
        db.exec(`DELETE FROM sessions WHERE token_hash NOT IN (
          SELECT token_hash FROM sessions ORDER BY expires DESC LIMIT ${MAX_PERSISTED_SESSIONS})`);
      }).immediate();
      this.#db = db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  list(): PersistedSession[] {
    this.#requireOpen();
    return this.#db.query<{ token_hash: string; origin: string; expires: number }, []>(
      "SELECT token_hash, origin, expires FROM sessions ORDER BY expires").all()
      .map(row => ({ tokenHash: row.token_hash, origin: row.origin, expires: row.expires }));
  }

  insert(session: PersistedSession): void {
    this.#requireOpen();
    this.#db.query("INSERT INTO sessions (token_hash, origin, expires) VALUES (?, ?, ?) " +
      "ON CONFLICT(token_hash) DO UPDATE SET origin = excluded.origin, expires = excluded.expires")
      .run(session.tokenHash, session.origin, session.expires);
  }

  remove(tokenHash: string): void {
    if (this.#closed) return;
    this.#db.query("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
  }

  pruneExpired(now: number): void {
    if (this.#closed) return;
    this.#db.exec("DELETE FROM sessions WHERE expires <= ?", [now]);
  }

  count(): number {
    this.#requireOpen();
    return this.#db.query<{ total: number }, []>("SELECT count(*) AS total FROM sessions").get()?.total ?? 0;
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#db.close();
  }

  #requireOpen(): void {
    if (this.#closed) throw new Error("Auth persistence is closed.");
  }
}
