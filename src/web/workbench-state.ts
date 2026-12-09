import { Api, RequestError } from "./api.ts";
import { list, object } from "./dom.ts";

type Key = "theme" | "palette" | "language" | "effects";
type Preference = { readonly type: "preference"; readonly key: Key; readonly value: string };
type Membership = { readonly type: "open"; readonly id: string } | { readonly type: "remove"; readonly id: string };
type Navigation = { readonly type: "navigation"; readonly archived: boolean };
type Operation = Preference | Membership | Navigation;
type Snapshot = {
  readonly initialized: boolean;
  readonly revision: number;
  readonly sessions: readonly string[];
  readonly preferences: Readonly<Record<Exclude<Key, "effects">, string> & { effects?: string }>;
  readonly navigation: { readonly archived: boolean };
};
type Pending = { readonly operation: Operation; readonly resolve: () => void; readonly reject: (error: unknown) => void; base?: number };
const choices: Readonly<Record<Key, readonly string[]>> = {
  theme: ["system", "light", "dark"],
  palette: ["default", "sakura", "teal", "lavender", "glacier"],
  language: ["zh-CN", "en"],
  effects: ["gentle", "strong", "vivid"],
};
const keys: Readonly<Record<Key, string>> = {
  theme: "omo-web-theme", palette: "omo-web-palette", language: "omo-web-language", effects: "omo-web-effects",
};
const validId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/u.test(value);

function snapshot(value: unknown): Snapshot {
  const data = object(value);
  const preferences = object(data.preferences);
  const sessions = list(data.sessions);
  if (typeof data.initialized !== "boolean" || typeof data.revision !== "number" ||
    !Number.isSafeInteger(data.revision) || data.revision < 0 ||
    sessions.length > 256 || !sessions.every(validId) ||
    !Object.entries(choices).every(([key, values]) => key === "effects" && preferences[key] === undefined ||
      typeof preferences[key] === "string" && values.includes(preferences[key] as string))) {
    throw new Error("Invalid workbench state response");
  }
  let archived = false;
  if (data.navigation !== undefined) {
    const navigation = object(data.navigation);
    if (typeof navigation.archived !== "boolean") throw new Error("Invalid workbench state response");
    archived = navigation.archived;
  }
  return { initialized: data.initialized, revision: data.revision, sessions: sessions as string[],
    preferences: { theme: String(preferences.theme), palette: String(preferences.palette), language: String(preferences.language),
      ...(typeof preferences.effects === "string" ? { effects: preferences.effects } : {}) },
    navigation: { archived } };
}

export function createWorkbenchState(api: Api, legacyIds: readonly string[], apply: (state: Snapshot) => void,
  failed: (error: unknown) => void) {
  const legacyPreferences: Partial<Record<Key, string>> = {};
  for (const key of ["theme", "palette", "language", "effects"] as const) {
    try {
      const value = localStorage.getItem(keys[key]);
      if (value && choices[key].includes(value)) legacyPreferences[key] = value;
    } catch (error) { if (!(error instanceof DOMException)) throw error; }
  }
  const migration = { type: "migrate", sessions: [...new Set(legacyIds.filter(validId))].slice(0, 256), preferences: legacyPreferences };
  let current: Snapshot | undefined;
  let supported: boolean | undefined;
  let running = false;
  let refreshRequested = false;
  let retry = 0;
  const pending: Pending[] = [];

  function present(): void {
    if (!current) return;
    const sessions = new Set(current.sessions);
    const preferences = { ...current.preferences };
    let archived = current.navigation.archived;
    for (const { operation } of pending) {
      if (operation.type === "open") sessions.add(operation.id);
      else if (operation.type === "remove") sessions.delete(operation.id);
      else if (operation.type === "navigation") archived = operation.archived;
      else if (operation.key !== "language") preferences[operation.key] = operation.value;
    }
    apply({ ...current, sessions: [...sessions], preferences, navigation: { archived } });
  }

  function accept(value: unknown): void {
    const next = snapshot(value);
    if (!current || next.revision >= current.revision) current = next;
    present();
  }

  function schedule(): void {
    if (retry) return;
    retry = window.setTimeout(() => { retry = 0; void refresh(); }, 1000);
  }

  async function refresh(): Promise<void> {
    if (running) { refreshRequested = true; return; }
    if (!api.token || supported !== true) return;
    running = true;
    try {
      let state = snapshot(await api.request("/api/workbench-state", undefined, AbortSignal.timeout(10000)));
      if (!state.initialized) {
        const { effects, ...legacy } = migration.preferences;
        state = snapshot(await api.request("/api/workbench-state", { ...migration,
          preferences: state.preferences.effects === undefined ? legacy : { ...legacy, ...(effects ? { effects } : {}) },
        }, AbortSignal.timeout(10000)));
      }
      accept(state);
      while (pending.length) {
        const item = pending[0];
        if (!item || !current) break;
        item.base ??= current.revision;
        try {
          const result = await api.request("/api/workbench-state", { ...item.operation, base: item.base }, AbortSignal.timeout(10000));
          pending.shift();
          const next = snapshot(result);
          for (const following of pending) {
            if (following.base === undefined) continue;
            const a = item.operation;
            const b = following.operation;
            if ((a.type === "preference" && b.type === "preference" && a.key === b.key) ||
              ("id" in a && "id" in b && a.id === b.id) ||
              (a.type === "navigation" && b.type === "navigation")) following.base = next.revision;
          }
          accept(next);
          item.resolve();
        } catch (error) {
          if (!(error instanceof RequestError) || error.status >= 500 || error.status === 401 || error.code === "token_refused") throw error;
          pending.shift();
          failed(error);
          item.reject(error);
          accept(await api.request("/api/workbench-state", undefined, AbortSignal.timeout(10000)));
        }
      }
    } catch (error) {
      failed(error);
      schedule();
    } finally {
      running = false;
      if (refreshRequested) { refreshRequested = false; void refresh(); }
    }
  }

  return {
    configure(available: boolean): void {
      supported = available;
      if (supported) return;
      current = undefined;
      clearTimeout(retry);
      retry = 0;
      for (const item of pending.splice(0)) item.resolve();
    },
    refresh,
    supported: () => supported === true,
    ready: () => supported === false || current?.initialized === true,
    mutate(operation: Operation): Promise<void> {
      if (supported === false) return Promise.resolve();
      if (operation.type === "preference" && operation.key === "effects" && current && current.preferences.effects === undefined) return Promise.resolve();
      return new Promise((resolve, reject) => {
        pending.push({ operation, base: operation.type === "navigation" ? undefined : current?.revision, resolve, reject });
        present();
        void refresh();
      });
    },
  };
}
