const prefix = "omo-web-draft:";
const ttl = 7 * 24 * 60 * 60 * 1000;
const limit = 16;
const maxText = 32_000;

type StoredDraft = { readonly text: string; readonly savedAt: number };

function read(key: string, now: number): StoredDraft | undefined {
  const raw = localStorage.getItem(key);
  if (raw === null) return;
  let row: Partial<StoredDraft> | null;
  try { row = JSON.parse(raw); }
  catch (error) { if (!(error instanceof SyntaxError)) throw error; row = null; }
  if (row && typeof row.text === "string" && row.text.length <= maxText &&
      typeof row.savedAt === "number" && row.savedAt <= now && now - row.savedAt < ttl) {
    return { text: row.text, savedAt: row.savedAt };
  }
  localStorage.removeItem(key);
}

function collect(now: number): void {
  const keys = Object.keys(localStorage).filter(key => key.startsWith(prefix));
  const entries = keys.flatMap(key => {
    const value = read(key, now);
    return value ? [{ key, savedAt: value.savedAt }] : [];
  });
  entries.sort((a, b) => b.savedAt - a.savedAt);
  for (const { key } of entries.slice(limit)) localStorage.removeItem(key);
}

export function restoreComposerDraft(id: string): string {
  try {
    const now = Date.now();
    collect(now);
    return read(prefix + id, now)?.text ?? "";
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    return "";
  }
}

export function saveComposerDraft(id: string, text: string): void {
  try {
    const key = prefix + id;
    if (!text.trim() || text.length > maxText || text.trimStart().startsWith("/")) {
      localStorage.removeItem(key);
      return;
    }
    const now = Date.now();
    if (localStorage.getItem(key) === null) collect(now);
    localStorage.setItem(key, JSON.stringify({ savedAt: now, text }));
    if (Object.keys(localStorage).filter(key => key.startsWith(prefix)).length > limit) collect(now);
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
  }
}

export function forgetComposerDraft(id: string, text: string): void {
  try {
    const key = prefix + id;
    if (read(key, Date.now())?.text === text) localStorage.removeItem(key);
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
  }
}
