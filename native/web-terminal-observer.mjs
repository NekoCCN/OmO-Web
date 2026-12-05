/**
 * Read-only bridge: process-local background Shell and monitor state -> RPC.
 *
 * The installed terminal builtin emits `wake_source_state`
 * (source "terminal-background-sessions", items [{id,description,startedAtMs}])
 * only on pi.events, never on pi.rpc, so no RPC client can see the live
 * background session roster. This observer subscribes on the shared event
 * bus and forwards a fixed, bounded projection as
 * `omo.terminal.background`, plus a fixed read `omo.terminal.background.get`
 * that returns the cached rosters and recent monitor endings on demand.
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
const MONITOR_ID = /^[A-Za-z0-9_-]{1,128}$/u;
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

function monitorFields(row) {
  const description = sanitizeDescription(row?.description);
  if (typeof row?.id !== "string" || !MONITOR_ID.test(row.id) || !description ||
      !Number.isSafeInteger(row.startedAtMs) || row.startedAtMs < 0) return;
  return { id: row.id, description, startedAtMs: row.startedAtMs };
}

export default function webTerminalObserver(pi) {
  if (!pi || typeof pi.events?.on !== "function" || typeof pi.rpc?.emit !== "function" ||
      typeof pi.rpc?.handle !== "function") {
    return;
  }
  let cache;
  let monitor;
  let ended;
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
  pi.events.on("terminal_monitor_state", data => {
    if (!Array.isArray(data?.monitors) || data.activeCount !== data.monitors.length) return;
    const seen = new Set();
    const rows = [];
    for (const row of data.monitors) {
      const fields = monitorFields(row);
      if (!fields || typeof row.paused !== "boolean" || seen.has(fields.id)) return;
      seen.add(fields.id);
      if (rows.length < MAX_ITEMS) rows.push({ ...fields, paused: row.paused });
    }
    monitor = { activeCount: data.activeCount, monitors: rows, truncated: data.activeCount > MAX_ITEMS };
    ended ??= [];
  });
  pi.events.on("terminal_monitor_ended", row => {
    const fields = monitorFields(row);
    if (!fields || !["exit", "timeout", "killed"].includes(row.reason) ||
        !Number.isSafeInteger(row.endedAtMs) || row.endedAtMs < 0 ||
        !Number.isSafeInteger(row.fireCount) || row.fireCount < 0 ||
        (row.exitCode !== null && !Number.isSafeInteger(row.exitCode))) return;
    ended = [...(ended ?? []), { ...fields, reason: row.reason, endedAtMs: row.endedAtMs,
      exitCode: row.exitCode, fireCount: row.fireCount }].slice(-64);
  });
  pi.events.on(RPC_SUBSCRIBED, () => {
    publish();
  });
  pi.rpc.handle(ROSTER_REQUEST, () => (cache === undefined && monitor === undefined && ended === undefined
    ? { status: "no_snapshot" }
    : { status: "ok", ...cache, ...(monitor && { monitor }), ...(ended && { ended }) }));
}
