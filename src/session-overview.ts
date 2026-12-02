import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { z } from "zod";
import { historyQuarantineSupported } from "./cli-history.ts";
import type { ScopedSummary } from "./cli-history.ts";
import { historyProfileStore, scanHistoryProfile, summarizeProfileJournal } from "./cli-history-profile.ts";
import type { ProfileJournal } from "./cli-history-profile.ts";
import { WebError } from "./protocol.ts";

const GROUP_PAGE_SIZE = 16;
const SESSION_PAGE_SIZE = 24;
const CATALOG_TTL_MS = 5 * 60_000;
const MAX_SNAPSHOTS = 4;
const MAX_TOKENS = 24_576;

export const overviewId = z.string().regex(/^[a-f0-9]{64}$/u);
const groupQuery = z.strictObject({ q: z.string().max(256).optional(), cursor: overviewId.optional() });
const sessionQuery = z.strictObject({ cursor: overviewId.optional() });
type Kind = "group" | "group-page" | "session-page" | "selection";
type Cursor = { readonly offset: number; readonly filter: string };
type SessionCursor = { readonly offset: number; readonly groupId: string };
type Group = Awaited<ReturnType<typeof scanHistoryProfile>>["groups"][number];
type Token =
  | { readonly kind: "group"; readonly group: Group }
  | { readonly kind: "group-page"; readonly page: Cursor }
  | { readonly kind: "session-page"; readonly page: SessionCursor }
  | { readonly kind: "selection"; readonly row: ProfileJournal; readonly name: string };
type Catalog = Awaited<ReturnType<typeof scanHistoryProfile>> & {
  readonly key: string;
  readonly expiresAt: number;
  readonly tokens: Map<string, Token>;
};
const stale = () => new WebError(409, "history_catalog_stale", "会话目录已更新，请刷新。");

function params(search: URLSearchParams) {
  const result = Object.fromEntries(search);
  if (Object.keys(result).length !== search.size) throw new WebError(400, "invalid_request", "请求参数不正确。");
  return result;
}

/** Instance-local bounded snapshots. Tokens never serialize a filename, native
 * ID, directory identity, offset, or filter; none are WorkspaceAccess grants. */
export class SessionOverview {
  readonly #profile: string | undefined;
  readonly #secret = randomBytes(32);
  readonly #catalogs = new Map<string, Catalog>();
  #scanning: Promise<Catalog> | undefined;

  constructor(profile: string | undefined) {
    this.#profile = profile === undefined ? undefined : resolve(profile);
  }

  async #fresh(): Promise<Catalog> {
    this.#scanning ??= (async () => {
      const scanned = await scanHistoryProfile(this.#profile);
      const now = Date.now();
      const catalog: Catalog = { ...scanned, key: randomUUID(), expiresAt: now + CATALOG_TTL_MS, tokens: new Map() };
      for (const [id, previous] of this.#catalogs) {
        if (previous.expiresAt <= now || this.#catalogs.size >= MAX_SNAPSHOTS) this.#catalogs.delete(id);
      }
      this.#catalogs.set(catalog.key, catalog);
      return catalog;
    })().finally(() => { this.#scanning = undefined; });
    return this.#scanning;
  }

  #lookup(id: string) {
    for (const catalog of this.#catalogs.values()) {
      if (catalog.expiresAt <= Date.now()) continue;
      const token = catalog.tokens.get(id);
      if (token) return { catalog, token };
    }
    return undefined;
  }

  #issue(catalog: Catalog, identity: readonly (string | number)[], token: Token) {
    const id = createHmac("sha256", this.#secret).update(JSON.stringify([catalog.key, token.kind, ...identity])).digest("hex");
    catalog.tokens.delete(id);
    catalog.tokens.set(id, token);
    if (catalog.tokens.size > MAX_TOKENS) {
      const oldest = catalog.tokens.keys().next();
      if (!oldest.done) catalog.tokens.delete(oldest.value);
    }
    return id;
  }

  async #current(catalog: Catalog) {
    return catalog.expiresAt > Date.now() && catalog.profileKey !== undefined &&
      (await historyProfileStore(this.#profile))?.profileKey === catalog.profileKey;
  }

  async groups(search: URLSearchParams) {
    const { cursor, q } = groupQuery.parse(params(search));
    const filter = q?.trim().toLowerCase() ?? "";
    const saved = cursor === undefined ? undefined : this.#lookup(cursor);
    if (cursor !== undefined && (saved?.token.kind !== "group-page" || saved.token.page.filter !== filter ||
        !await this.#current(saved.catalog))) throw stale();
    const latest = [...this.#catalogs.values()].at(-1);
    const searchable = cursor === undefined && filter && latest && await this.#current(latest) ? latest : undefined;
    const catalog = saved?.catalog ?? searchable ?? await this.#fresh();
    const offset = saved?.token.kind === "group-page" ? saved.token.page.offset : 0;
    const matches = filter ? catalog.groups.filter(group => group.cwd.toLowerCase().includes(filter)) : catalog.groups;
    const groups = matches.slice(offset, offset + GROUP_PAGE_SIZE).map(group => ({
      id: this.#issue(catalog, [group.cwd], { kind: "group", group }),
      cwd: group.cwd, sessionCount: group.journals.length,
    }));
    const next = offset + GROUP_PAGE_SIZE;
    const nextCursor = next < matches.length
      ? this.#issue(catalog, [filter, next], { kind: "group-page", page: { filter, offset: next } }) : null;
    return { available: catalog.available, removalSupported: historyQuarantineSupported(),
      truncated: catalog.truncated, groups, nextCursor };
  }

  async sessions(groupId: string, search: URLSearchParams) {
    const { cursor } = sessionQuery.parse(params(search));
    const selected = this.#lookup(groupId);
    if (selected?.token.kind !== "group" || this.#profile === undefined) throw stale();
    const { catalog, token: { group } } = selected;
    const page = cursor === undefined ? undefined : catalog.tokens.get(cursor);
    if ((cursor !== undefined && (page?.kind !== "session-page" || page.page.groupId !== groupId)) ||
        !await this.#current(catalog)) throw stale();
    const offset = page?.kind === "session-page" ? page.page.offset : 0;
    const sessions: { id: string; name: string; updatedAt: number }[] = [];
    for (const row of group.journals.slice(offset, offset + SESSION_PAGE_SIZE)) {
      const name = await summarizeProfileJournal(this.#profile, row);
      if (name === undefined) continue;
      const id = this.#issue(catalog, [groupId, row.filename, row.nativeSessionId, row.journal.stamp],
        { kind: "selection", row, name });
      sessions.push({ id, name, updatedAt: row.updatedAt });
    }
    if (!await this.#current(catalog)) throw stale();
    const next = offset + SESSION_PAGE_SIZE;
    const nextCursor = next < group.journals.length
      ? this.#issue(catalog, [groupId, next], { kind: "session-page", page: { groupId, offset: next } }) : null;
    return { sessions, nextCursor };
  }

  selection(id: string): ScopedSummary | undefined {
    const selected = this.#lookup(id)?.token;
    if (selected?.kind !== "selection") return;
    const { row, name } = selected;
    return { id, name, cwd: row.cwd, updatedAt: row.updatedAt, nativeSessionId: row.nativeSessionId, journal: row.journal };
  }
}
