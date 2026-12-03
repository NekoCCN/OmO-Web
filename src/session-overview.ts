import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { z } from "zod";
import { historyQuarantineSupported } from "./cli-history.ts";
import type { ScopedSummary } from "./cli-history.ts";
import { historyProfileStore, indexProfileJournal, readProfileJournalPage, scanHistoryProfile,
  summarizeProfileJournal, verifyProfileJournal } from "./cli-history-profile.ts";
import type { ProfileJournal, ProfileJournalIndex } from "./cli-history-profile.ts";
import { decodeTranscriptCursor, encodeTranscriptCursor, jsonBytes, projectTranscriptRow, snapshotStateTooLarge, staleTranscript,
  TRANSCRIPT_CONTENT_BYTES, TRANSCRIPT_CURSOR_CONTENT, TRANSCRIPT_CURSOR_PAGE, TRANSCRIPT_PAGE_BYTES,
  TRANSCRIPT_PAGE_ROWS, TRANSCRIPT_TTL_MS } from "./transcript-pages.ts";
import { WebError } from "./protocol.ts";

const GROUP_PAGE_SIZE = 16;
const SESSION_PAGE_SIZE = 24;
const CATALOG_TTL_MS = 5 * 60_000;
const MAX_SNAPSHOTS = 4;
const MAX_TOKENS = 24_576;
const JOURNAL_INDEX_CACHE_COUNT = 4;
const JOURNAL_INDEX_STAGING_COUNT = 2;
const JOURNAL_PAGE_MAX_DROPS = 128;
const EMPTY_INDEX: ProfileJournalIndex = { rows: [], edits: new Map(), truncated: false };

export const overviewId = z.string().regex(/^[a-f0-9]{64}$/u);
const groupQuery = z.strictObject({ q: z.string().max(256).optional(), cursor: overviewId.optional() });
const sessionQuery = z.strictObject({ cursor: overviewId.optional() });
const transcriptQuery = z.strictObject({ cursor: z.string().min(1).max(256).optional() });
const transcriptContentQuery = z.strictObject({ cursor: z.string().min(1).max(256) });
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
type PublishedIndex = { readonly index: ProfileJournalIndex; readonly identity: Buffer; readonly key: Buffer;
  readonly expiresAt: number; readonly timer: ReturnType<typeof setTimeout> };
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
  /** Bounded in-memory journal indexes: at most JOURNAL_INDEX_CACHE_COUNT
   * published generations with a TRANSCRIPT_TTL_MS lifetime, and at most
   * JOURNAL_INDEX_STAGING_COUNT concurrent first-page index builds. An index
   * retains offsets only, so four published indexes are a few hundred KiB of
   * metadata, never transcript bodies. */
  readonly #indexes = new Map<string, PublishedIndex>();
  #staging = 0;
  #stopped = false;
  #scanning: Promise<Catalog> | undefined;

  stop() {
    this.#stopped = true;
    for (const entry of this.#indexes.values()) clearTimeout(entry.timer);
    this.#indexes.clear();
  }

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

  /** Verified directory for a direct file download. Same catalog/profile
   * freshness gate as transcript selection; workspace authorization is the
   * caller's exact check on the returned cwd. */
  async downloadWorkspace(id: string): Promise<string> {
    const { row } = await this.#selection(id);
    return row.cwd;
  }

  async #selection(id: string) {
    const selected = this.#lookup(id);
    if (selected?.token.kind !== "selection" || this.#profile === undefined) throw stale();
    const { catalog, token: { row } } = selected;
    if (!await this.#current(catalog)) throw stale();
    return { catalog, row };
  }

  #journalScope(catalog: Catalog, row: ProfileJournal) {
    const check = () => { if (catalog.expiresAt <= Date.now()) throw stale(); };
    const verify = async () => {
      if (!await this.#current(catalog) || !await verifyProfileJournal(this.#profile, row)) throw stale();
    };
    return { check, verify };
  }

  #publish(id: string, index: ProfileJournalIndex): PublishedIndex {
    const entry: PublishedIndex = { index, identity: randomBytes(16), key: randomBytes(32),
      expiresAt: Date.now() + TRANSCRIPT_TTL_MS, timer: setTimeout(() => this.#drop(id, entry), TRANSCRIPT_TTL_MS) };
    entry.timer.unref();
    const previous = this.#indexes.get(id);
    if (previous) clearTimeout(previous.timer);
    this.#indexes.set(id, entry);
    while (this.#indexes.size > JOURNAL_INDEX_CACHE_COUNT) {
      const oldest = this.#indexes.keys().next();
      if (oldest.done) break;
      const staleEntry = this.#indexes.get(oldest.value);
      this.#indexes.delete(oldest.value);
      if (staleEntry) clearTimeout(staleEntry.timer);
    }
    return entry;
  }

  #drop(id: string, entry: PublishedIndex): void {
    if (this.#indexes.get(id) === entry) this.#indexes.delete(id);
    clearTimeout(entry.timer);
  }

  #published(id: string): PublishedIndex {
    const entry = this.#indexes.get(id);
    if (!entry || entry.expiresAt <= Date.now()) {
      if (entry) this.#drop(id, entry);
      throw staleTranscript();
    }
    return entry;
  }

  #assertCurrent(id: string, entry: PublishedIndex): void {
    if (entry.expiresAt <= Date.now() || this.#indexes.get(id) !== entry) {
      this.#drop(id, entry);
      throw staleTranscript();
    }
  }

  async #indexed(id: string, entry: PublishedIndex, check: () => void, verify: () => Promise<void>,
    run: () => Promise<unknown> | unknown) {
    try {
      await verify();
      this.#assertCurrent(id, entry);
      const result = await run();
      await verify();
      this.#assertCurrent(id, entry);
      check();
      return result;
    } catch (error) {
      if (error instanceof WebError && ["history_catalog_stale", "transcript_cursor_stale", "history_capture_failed"].includes(error.code)) {
        this.#drop(id, entry);
      }
      throw error;
    }
  }

  async #pageWith(entry: PublishedIndex, row: ProfileJournal, until: number) {
    const id = entry.identity.toString("hex");
    const token = (kind: number, at: number, chunk: number) =>
      encodeTranscriptCursor(entry.identity, entry.key, kind, at, chunk);
    // Charge the worst-case envelope (cursor plus truncation marker) up
    // front so the serialized page always fits the byte budget.
    const envelopeBytes = jsonBytes({ messages: [], page: { id, olderCursor: "x".repeat(55) },
      transcript: { status: "truncated" } });
    if (envelopeBytes > TRANSCRIPT_PAGE_BYTES) throw snapshotStateTooLarge();
    const page = await readProfileJournalPage(this.#profile, row, entry.index, {
      until, maxRows: TRANSCRIPT_PAGE_ROWS, maxBytes: TRANSCRIPT_PAGE_BYTES,
      envelopeBytes, maxDrops: JOURNAL_PAGE_MAX_DROPS,
      assemble: (raw, at) => {
        const projected = projectTranscriptRow(raw, token(TRANSCRIPT_CURSOR_CONTENT, at, 0), true);
        if (!projected) return;
        return { row: projected.row, cost: jsonBytes(projected.row), omitted: projected.omitted };
      },
    });
    if (page === undefined) throw stale();
    // Progress is guaranteed: a page limit, a drop or a full budget always
    // moves nextUntil, so zero rows with no movement would loop forever.
    if (page.rows.length === 0 && page.nextUntil === until && until > 0) throw snapshotStateTooLarge();
    const truncated = page.truncated || page.rows.some(picked => picked.omitted);
    return { messages: page.rows.map(picked => picked.row),
      page: { id, ...(page.nextUntil > 0 ? { olderCursor: token(TRANSCRIPT_CURSOR_PAGE, page.nextUntil, 0) } : {}) },
      ...(truncated ? { transcript: { status: "truncated" as const } } : {}) };
  }

  /** First page indexes the exact selected journal once (offsets only);
   * older pages and content chunks re-open that pinned journal directly. */
  async transcript(id: string, search: URLSearchParams) {
    const { cursor } = transcriptQuery.parse(params(search));
    const { catalog, row } = await this.#selection(id);
    const { check, verify } = this.#journalScope(catalog, row);
    if (cursor !== undefined) {
      const entry = this.#published(id);
      const parsed = decodeTranscriptCursor(entry.identity, entry.key, cursor, false);
      if (parsed.row > entry.index.rows.length) throw staleTranscript();
      return this.#indexed(id, entry, check, verify, () => this.#pageWith(entry, row, parsed.row));
    }
    if (this.#stopped || this.#staging >= JOURNAL_INDEX_STAGING_COUNT) {
      throw new WebError(503, "history_capture_busy", "正在读取其他会话历史，请稍后再试。");
    }
    this.#staging++;
    try {
      await verify();
      check();
      const read = await indexProfileJournal(this.#profile, row);
      if (read === undefined) throw stale();
      const entry = this.#publish(id, read === "unavailable" ? EMPTY_INDEX : read);
      if (read === "unavailable") {
        const result = { messages: [], page: { id: entry.identity.toString("hex") }, transcript: { status: "unavailable" as const } };
        await this.#indexed(id, entry, check, verify, () => result);
        return result;
      }
      return await this.#indexed(id, entry, check, verify, () => this.#pageWith(entry, row, read.rows.length));
    } finally {
      this.#staging--;
    }
  }

  async #contentWith(entry: PublishedIndex, row: ProfileJournal, at: number, chunk: number) {
    let chunks: readonly string[] | undefined;
    const page = await readProfileJournalPage(this.#profile, row, entry.index, {
      until: at + 1, maxRows: 1, maxBytes: TRANSCRIPT_CONTENT_BYTES, envelopeBytes: 0, maxDrops: 0,
      assemble: (raw, readAt) => {
        if (readAt !== at) return;
        const projected = projectTranscriptRow(raw, encodeTranscriptCursor(entry.identity, entry.key, TRANSCRIPT_CURSOR_CONTENT, at, chunk), true);
        if (!projected?.chunks) return;
        chunks = projected.chunks;
        return { row: projected.row, cost: 1, omitted: false };
      },
    });
    if (page === undefined) throw stale();
    if (!page.rows.length || chunks === undefined || chunk >= chunks.length) throw staleTranscript();
    const result = { text: chunks[chunk],
      ...(chunk + 1 < chunks.length ? { nextCursor: encodeTranscriptCursor(entry.identity, entry.key, TRANSCRIPT_CURSOR_CONTENT, at, chunk + 1) } : {}) };
    if (jsonBytes(result) > TRANSCRIPT_CONTENT_BYTES) throw new WebError(502, "history_capture_failed", "无法读取 Web 历史暂存。");
    return result;
  }

  async transcriptContent(id: string, search: URLSearchParams) {
    const { cursor } = transcriptContentQuery.parse(params(search));
    const { catalog, row } = await this.#selection(id);
    const { check, verify } = this.#journalScope(catalog, row);
    const entry = this.#published(id);
    const parsed = decodeTranscriptCursor(entry.identity, entry.key, cursor, true);
    return this.#indexed(id, entry, check, verify, () => this.#contentWith(entry, row, parsed.row, parsed.chunk));
  }
}
