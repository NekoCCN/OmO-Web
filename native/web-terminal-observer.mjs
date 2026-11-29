/**
 * Read-only bridge: process-local background Shell roster -> RPC.
 *
 * The installed terminal builtin emits `wake_source_state`
 * (source "terminal-background-sessions", items [{id,description,startedAtMs}])
 * only on pi.events, never on pi.rpc, so no RPC client can see the live
 * background session roster. This observer subscribes on the shared event
 * bus and forwards a fixed, bounded projection as
 * `omo.terminal.background`, plus a fixed read `omo.terminal.background.get`
 * that returns the cached roster on demand.
 *
 * Read-only by construction: no tool registered, no executeTool, no input,
 * no creation, no arbitrary RPC handler names. The cache starts undefined;
 * only the first confirmed wake (even an empty one) creates the roster, so
 * absence stays distinguishable from confirmed empty. The cache is a factory
 * closure: per ExtensionRunner per session, never globalThis. It never
 * stores the context across sessions and never forwards raw payloads:
 * descriptions are stripped of control characters and truncated, and no
 * command text is ever read.
 */

const WAKE_SOURCE_STATE = "wake_source_state";
const RPC_SUBSCRIBED = "senpi:extension-rpc-subscribed";
const ROSTER_EVENT = "omo.terminal.background";
const ROSTER_REQUEST = "omo.terminal.background.get";
const SOURCE = "terminal-background-sessions";
const BASH_ID = /^bash_\d+$/u;
const MAX_ITEMS = 256;
const MAX_DESCRIPTION = 320;

function sanitizeDescription(value) {
  if (typeof value !== "string") return undefined;
  const clean = value
    .replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, MAX_DESCRIPTION);
  return clean === "" ? undefined : clean;
}

function projectRoster(data) {
  if (data === null || typeof data !== "object" || Array.isArray(data)) return undefined;
  const { activeCount, items } = data;
  if (!Number.isInteger(activeCount) || activeCount < 0) return undefined;
  if (!Array.isArray(items) || items.length !== activeCount) return undefined;
  const seen = new Set();
  const rows = [];
  for (const item of items) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return undefined;
    const { id, description, startedAtMs } = item;
    if (typeof id !== "string" || !BASH_ID.test(id)) return undefined;
    if (!Number.isInteger(startedAtMs) || startedAtMs < 0) return undefined;
    if (seen.has(id)) return undefined;
    seen.add(id);
    if (rows.length < MAX_ITEMS) {
      const clean = sanitizeDescription(description);
      rows.push({ id, ...(clean === undefined ? {} : { description: clean }), startedAtMs });
    }
  }
  return { activeCount, items: rows, truncated: activeCount > MAX_ITEMS };
}

function isStale(error) {
  if (!(error instanceof Error)) return false;
  return error.constructor?.name === "StaleExtensionContextError" ||
    /StaleExtensionContextError/iu.test(`${error.name} ${error.message}`);
}

export default function webTerminalObserver(pi) {
  if (!pi || typeof pi.events?.on !== "function" || typeof pi.rpc?.emit !== "function" ||
      typeof pi.rpc?.handle !== "function") {
    return;
  }
  let cache;
  const publish = () => {
    if (cache === undefined) return;
    try {
      pi.rpc.emit(ROSTER_EVENT, cache);
    } catch (error) {
      if (!isStale(error)) throw error;
    }
  };
  pi.events.on(WAKE_SOURCE_STATE, (data) => {
    if (data === null || typeof data !== "object" || Array.isArray(data)) return;
    if (data.source !== SOURCE) return;
    const roster = projectRoster({
      activeCount: data.activeCount,
      items: Array.isArray(data.items) ? data.items : undefined,
    });
    if (roster === undefined) return;
    cache = roster;
    publish();
  });
  pi.events.on(RPC_SUBSCRIBED, () => {
    publish();
  });
  pi.rpc.handle(ROSTER_REQUEST, () => (cache === undefined ? { status: "no_snapshot" } : { status: "ok", ...cache }));
}
