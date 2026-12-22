import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

const MAX_BYTES = 64 * 1024;
const MODE_RECEIPT = "OMO_EXT_V1 ";
const OPERATION_ERRORS = new Set([
  "invalid_arguments", "confirmation_required", "unknown_prompt", "prompt_exists", "conflict", "command_failed", "unsupported",
  "session_unavailable", "session_busy", "effects_not_admitted", "cancelled", "result_too_large",
]);
const LIVE_MODES = ["omo", "standard", "bot"];
const RESTART_MODES = ["senpi", "chat"];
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
    case "context":
      if (input.action === "show" && Object.keys(input).length === 1) return false;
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
  // Older packages accept Standard but still inject a mode prompt. Do not
  // report their live switch or broader Chat policy as the new contract.
  const fiveModes = planning.MODE_OPTIONS?.some(option => option.value === "senpi");
  return { handler: mode, fiveModes };
}

async function modeOperation(pi, registration, ctx, input) {
  const handler = registration?.handler;
  if (!registration?.fiveModes && (input.value === "standard" || RESTART_MODES.includes(input.value))) refuse("unsupported");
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

const textBytes = value => typeof value === "string" ? Buffer.byteLength(value, "utf8") : 0;
const modelProvider = /^[a-z0-9][a-z0-9._-]{0,127}$/iu;
const modelId = /^(?=.{1,512}$)(?:[a-z0-9][a-z0-9._@+-]*\/)*[a-z0-9][a-z0-9._@+-]*(?::[a-z0-9][a-z0-9._@+-]*)*$/iu;

function contextSnapshot(pi, event, ctx) {
  const messages = { user: { entries: 0, textBytes: 0 }, assistant: { entries: 0, textBytes: 0 },
    toolResult: { entries: 0, textBytes: 0 }, branchSummary: null, compactionSummary: null, custom: null, bashExecution: null };
  for (const message of event.messages) {
    const role = message?.role;
    if (!Object.hasOwn(messages, role) || (role === "bashExecution" && message.excludeFromContext)) continue;
    // Native can normalize these roles to `user` before delivering the hook.
    const count = messages[role] ??= { entries: 0, textBytes: 0 };
    count.entries += 1;
    if (role === "branchSummary" || role === "compactionSummary") count.textBytes += textBytes(message.summary);
    else if (role === "bashExecution") count.textBytes += textBytes(message.command) + textBytes(message.output);
    else if (Array.isArray(message.content)) {
      for (const block of message.content) if (block?.type === "text") count.textBytes += textBytes(block.text);
    } else count.textBytes += textBytes(message.content);
  }
  const { provider, id } = ctx.model ?? {};
  const tools = pi.getActiveTools?.();
  return { source: "context", capturedAt: Date.now(),
    model: typeof provider === "string" && modelProvider.test(provider) && typeof id === "string" && modelId.test(id)
      ? { provider, id } : null,
    systemPrompt: { textBytes: textBytes(ctx.getSystemPrompt?.()) }, messages,
    activeTools: Array.isArray(tools) ? tools.length : null };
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
  pi.on("session_start", (_event, ctx) => { session = { ctx, snapshot: null }; });
  pi.on("session_shutdown", () => { session = undefined; });
  const reset = () => { if (session) session.snapshot = null; };
  pi.on("session_tree", reset);
  pi.on("session_compact", event => { if (event.accepted) reset(); });
  // Only `context` exposes source. The later full-transcript and HTTP hooks
  // are shared by projections such as summaries and must not replace this view.
  pi.on("context", (event, ctx) => {
    if (session && event.source === "agent" && ctx.isIdle() === false) session.snapshot = contextSnapshot(pi, event, ctx);
  }, { mutatesMessages: false });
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
      if (surface === "context") return { ok: true, result: { snapshot: captured.snapshot } };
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
