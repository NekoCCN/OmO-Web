import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

const MAX_BYTES = 64 * 1024;
const MODE_RECEIPT = "OMO_EXT_V1 ";
const OPERATION_ERRORS = new Set([
  "invalid_arguments", "confirmation_required", "unknown_prompt", "prompt_exists", "conflict", "command_failed", "unsupported",
  "session_unavailable", "session_busy", "effects_not_admitted", "cancelled", "result_too_large",
]);
const LIVE_MODES = ["omo", "standard", "bot"];
const RESTART_MODES = ["liner", "chat", "pure", "purechat"];
const isRecord = value => value !== null && typeof value === "object" &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const fail = code => ({ ok: false, code });
function refuse(code) { throw Object.assign(new Error(code), { code }); }

function inputEffect(surface, input) {
  // Only flat Extra operation data crosses this boundary. The pinned operations
  // below still own field validation, confirmations, and business decisions.
  if (!isRecord(input) || Object.values(input).some(value => typeof value !== "string" && typeof value !== "boolean" && !Number.isFinite(value))) {
    refuse("invalid_arguments");
  }
  switch (surface) {
    case "mode":
      if (Object.keys(input).some(key => key !== "value")) refuse("invalid_arguments");
      if (input.value === undefined || RESTART_MODES.includes(input.value)) return false;
      if (LIVE_MODES.includes(input.value)) return true;
      break;
    case "prompts":
      if ([undefined, "list", "get"].includes(input.action)) return false;
      if (["add", "update", "remove"].includes(input.action)) return true;
      break;
    case "auto-compact":
      if ([undefined, "show", "preview"].includes(input.action)) return false;
      if (["set", "reset"].includes(input.action)) return true;
      break;
  }
  refuse("invalid_arguments");
}

function privateStdio(pi, argv, marker) {
  if (!/^[a-f0-9]{64}$/u.test(marker ?? "") || pi.sessionContext?.omo_web_acp !== marker) return false;
  const args = argv.slice(0, argv.includes("--") ? argv.indexOf("--") : argv.length);
  const one = (flag, value) => {
    const positions = args.flatMap((arg, index) => arg === flag || arg.startsWith(`${flag}=`) ? [index] : []);
    return positions.length === 1 && args[positions[0]] === flag && (value === undefined || args[positions[0] + 1] === value);
  };
  return one("--mode", "rpc") && one("--multi-session") && one("--session-runtime", "in-process") &&
    !args.some(arg => /^--(?:listen|headless|hand)(?:=|$)/u.test(arg));
}

const moduleUrl = path => typeof path === "string" && isAbsolute(path) ? pathToFileURL(path).href : undefined;
const load = url => url ? import(url).catch(() => refuse("unsupported")) : refuse("unsupported");

async function registerPlanningGuide(pi, url) {
  if (!url) return;
  const planning = await load(url).catch(() => undefined);
  if (typeof planning?.default !== "function") return;
  let mode;
  // Register the original extension exactly once through Native. Capture its
  // own mode handler, which closes over the same mode as its policy hooks.
  await planning.default(Object.create(pi, { registerCommand: { value(name, spec) {
    if (name === "mode") mode = spec.handler;
    pi.registerCommand(name, spec);
  } } }));
  return mode;
}

async function modeOperation(pi, handler, ctx, input) {
  // Package discovery can also load planning-guide. A second closure would
  // act on the same tools independently. Never report a shadow mode as live.
  const commands = pi.getCommands?.().filter(row => row.source === "extension" && /^mode(?::\d+)?$/u.test(row.name));
  if (typeof handler !== "function" || commands?.length !== 1 || commands[0].name !== "mode") refuse("unsupported");
  let receipt;
  const context = Object.create(ctx, { ui: { value: { notify(line) {
    if (typeof line === "string" && line.startsWith(MODE_RECEIPT)) receipt = JSON.parse(line.slice(MODE_RECEIPT.length));
  } } } });
  // Private seam for the pinned closure: the branch prefix is constant, only
  // one validated value can be serialized, and no Native command RPC is used.
  await handler(`--json ${JSON.stringify(input)}`, context);
  if (receipt?.version !== 1 || receipt.command !== "mode" || typeof receipt.ok !== "boolean") refuse("unsupported");
  if (!receipt.ok) refuse(receipt.error?.code);
  return receipt.result;
}

async function compactOperation(machine, ctx, input, current) {
  const { model, window } = machine.resolveModelWindow(ctx);
  const settings = await machine.loadUserSettings(ctx.agentDir);
  const { result, next } = machine.machineAction(input, settings.value, model, window);
  if (next && next !== settings.value && JSON.stringify(next) !== JSON.stringify(settings.value)) {
    current();
    await machine.writeSettings(settings.path, settings.source, next);
  }
  return { ...result, scope: "user", file: settings.file };
}

export default async function webExtraManagement(pi) {
  if (pi.sessionKind !== "interactive" || pi.sessionContext?.task_id) return;
  const planningUrl = moduleUrl(process.env.OMO_WEB_EXTRA_PLANNING_MODULE);
  const promptsUrl = moduleUrl(process.env.OMO_WEB_EXTRA_PROMPTS_MODULE);
  const compactUrl = moduleUrl(process.env.OMO_WEB_EXTRA_COMPACT_MODULE);
  const mode = await registerPlanningGuide(pi, planningUrl);
  if (typeof pi.rpc?.handle !== "function") return;
  const ownedStdio = privateStdio(pi, process.argv.slice(2), process.env.OMO_WEB_ACP_CUSTODY);
  let session;
  pi.on("session_start", (_event, ctx) => { session = { ctx }; });
  pi.on("session_shutdown", () => { session = undefined; });
  pi.rpc.handle("omo.web.extra", async (data, owner) => {
    try {
      if (!isRecord(data) || !Object.hasOwn(data, "surface") || !Object.hasOwn(data, "input") || Object.keys(data).length !== 2) {
        refuse("invalid_arguments");
      }
      const { surface, input } = data;
      const effect = inputEffect(surface, input);
      if (Buffer.byteLength(JSON.stringify(data)) > MAX_BYTES) refuse("invalid_arguments");
      const captured = session;
      const current = () => {
        if (!captured || captured !== session) refuse("session_unavailable");
        if (owner?.disconnectSignal?.aborted) refuse(effect ? "effects_not_admitted" : "cancelled");
      };
      current();
      const { ctx } = captured;
      const localEffect = owner === undefined && ownedStdio && ctx.mode === "rpc";
      if (effect && !localEffect && typeof owner?.admit !== "function") refuse("effects_not_admitted");
      if (surface !== "mode" && !isAbsolute(ctx.agentDir ?? "")) refuse("session_unavailable");
      if (surface === "prompts" && ctx.sessionManager.getHeader()?.spawnedBy) refuse("unsupported");
      const api = surface === "prompts" ? await load(promptsUrl) : surface === "auto-compact" ? await load(compactUrl) : undefined;
      const ready = () => {
        current();
        if (effect && ctx.isIdle?.() !== true) refuse("session_busy");
      };
      const run = () => {
        ready();
        if (surface === "mode") return modeOperation(pi, mode, ctx, input);
        if (surface === "prompts" && typeof api.managePrompts === "function") return api.managePrompts(ctx.agentDir, input);
        if (surface === "auto-compact" && ["resolveModelWindow", "loadUserSettings", "machineAction", "writeSettings"]
          .every(key => typeof api[key] === "function")) return compactOperation(api, ctx, input, ready);
        refuse("unsupported");
      };
      let result;
      if (!effect || localEffect) result = await run();
      else {
        current();
        let began = false;
        try { result = await owner.admit(() => { began = true; return run(); }); }
        catch (error) { if (!began) refuse("effects_not_admitted"); throw error; }
      }
      current();
      if (!isRecord(result)) return fail("unsupported");
      const encoded = JSON.stringify({ ok: true, result });
      return Buffer.byteLength(encoded) <= MAX_BYTES ? JSON.parse(encoded) : fail("result_too_large");
    } catch (error) {
      if (OPERATION_ERRORS.has(error?.code)) return fail(error.code);
      if (error?.name === "StaleExtensionContextError") return fail("session_unavailable");
      return fail("unavailable");
    }
  });
}
