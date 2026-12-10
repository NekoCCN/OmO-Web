import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

const MAX_BYTES = 64 * 1024;
const ROLE = /^external-[a-z0-9][a-z0-9-]{0,69}$/u;
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/u;
const REASONING = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/u;
const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const MODEL = /^[^\s\p{Cc}\p{Cf}\p{Cs}]{1,160}$/u;
const NATIVE_PIN = /^[^/:]+\/[^/:]+(?:\/[^/:]+)*$/u;
// The protected chains in Native 5.1.99's Task/Workflow target validator.
const BUILTIN_AGENTS = new Set(["explore", "librarian", "plan-consultant", "plan-reviewer",
  "omo-native-code-reviewer", "omo-native-gate-reviewer", "omo-native-qa-executor"]);
const STATUS = ["ready", "auth_required", "unsupported", "unavailable", "disabled"];
const COMMAND_ERRORS = new Set([
  "invalid_arguments", "confirmation_required", "manifest_unavailable", "manifest_read_only", "config_changed",
  "config_busy", "unknown_role", "unknown_route", "external_auth_required", "external_model_read_only",
  "external_model_unconfirmed", "external_reasoning_unconfirmed", "external_backend_disabled", "runtime_incompatible",
  "incompatible_route", "cancelled", "session_unavailable", "effects_not_admitted", "dispatch_rejected", "unsupported",
  "model_unavailable", "backend_disabled", "definition_conflict", "session_busy",
  "native_routes_unavailable", "config_read_only", "route_exists", "route_disabled", "inherits_parent", "invalid_reasoning",
  "route_pending_restart", "model_override_unsupported",
]);

const ok = result => ({ ok: true, result });
const fail = code => ({ ok: false, code });
function refuse(code) { throw Object.assign(new Error(code), { code }); }
const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const matches = (value, pattern) => typeof value === "string" && pattern.test(value);
const modelId = value => matches(value, MODEL) && value.length <= 160 && value !== "[redacted]";
const bareModel = value => modelId(value) && !value.startsWith("acp:") && !value.startsWith("external-task/");
const description = value => typeof value === "string" && value.length <= 4096 && !value.includes("\0");
const nullableModel = value => value === null || modelId(value);
const optional = (value, check) => value === undefined || check(value);
const flag = value => typeof value === "boolean";

function fields(value, required, other = []) {
  if (!isRecord(value) || !required.every(key => Object.hasOwn(value, key)) ||
      Object.keys(value).some(key => !required.includes(key) && !other.includes(key))) refuse("invalid_arguments");
}

function confirmed(value) {
  if (value !== true) refuse("confirmation_required");
  return true;
}

function backendInput(input) {
  if (input.action === "list") { fields(input, ["action"]); return false; }
  if (input.action === "models") {
    fields(input, ["action"], ["role"]);
    if (!optional(input.role, role => matches(role, ROLE))) refuse("invalid_arguments");
    return false;
  }
  if (!matches(input.role, ROLE)) refuse("invalid_arguments");
  switch (input.action) {
    case "health":
      fields(input, ["action", "role"], ["verify", "model", "confirm"]);
      if (!optional(input.verify, flag) || !optional(input.model, nullableModel)) refuse("invalid_arguments");
      if (input.verify === true) return confirmed(input.confirm);
      if (input.confirm !== undefined) refuse("invalid_arguments");
      return false;
    case "set":
      fields(input, ["action", "role", "model"], ["confirm"]);
      if (!nullableModel(input.model)) refuse("invalid_arguments");
      return confirmed(input.confirm);
    case "enable": case "disable":
      fields(input, ["action", "role"], ["confirm"]);
      return confirmed(input.confirm);
    default: refuse("invalid_arguments");
  }
}

function routeInput(input) {
  if (!optional(input.kind, kind => kind === "native" || kind === "external")) refuse("invalid_arguments");
  if (input.action === "list") { fields(input, ["action"], ["kind"]); return false; }
  if (!matches(input.name, NAME)) refuse("invalid_arguments");
  const required = ["action", "name"], target = ["kind", "section"];
  if (input.kind === "external") {
    if (!["show", "probe"].includes(input.action) || !matches(input.name, ROLE) ||
        (input.section !== undefined && input.section !== "agents")) refuse("invalid_arguments");
    fields(input, required, target);
    return false;
  }
  if (input.section !== "agents" && input.section !== "categories") refuse("invalid_arguments");
  switch (input.action) {
    case "show": fields(input, required, target); return false;
    case "probe":
      fields(input, required, [...target, "backend", "model"]);
      if (!optional(input.backend, role => matches(role, ROLE)) || !optional(input.model, nullableModel)) refuse("invalid_arguments");
      return false;
    case "create":
      fields(input, required, [...target, "description", "model", "confirm"]);
      if (!optional(input.description, description) || !optional(input.model, modelId)) refuse("invalid_arguments");
      return confirmed(input.confirm);
    case "set": {
      fields(input, [...required, "field", "value"], [...target, "confirm"]);
      const { value } = input;
      switch (input.field) {
        case "model": if (!modelId(value)) refuse("invalid_arguments"); break;
        case "reasoning": if (!matches(value, REASONING)) refuse("invalid_arguments"); break;
        case "description": if (value !== null && !description(value)) refuse("invalid_arguments"); break;
        case "acpBinding":
          if (value !== null) {
            fields(value, ["backend", "model"], ["reasoning"]);
            if (!matches(value.backend, ROLE) || !nullableModel(value.model) ||
                (value.reasoning != null && (value.model === null || !matches(value.reasoning, REASONING)))) refuse("invalid_arguments");
          }
          break;
        default: refuse("invalid_arguments");
      }
      return confirmed(input.confirm);
    }
    default: refuse("invalid_arguments");
  }
}

function dispatchTarget({ kind, role, model, prompt }) {
  if (!optional(kind, value => value === "agent" || value === "category") || !matches(role, NAME) ||
      !optional(model, bareModel) || typeof prompt !== "string" ||
      prompt.length > 8000 || !prompt.trim() || prompt.includes("\0")) refuse("invalid_arguments");
}

function dispatchInput(surface, input) {
  if (surface === "agent") {
    fields(input, ["requestId", "role", "prompt"], ["kind", "model"]);
    dispatchTarget(input);
  } else {
    fields(input, ["requestId", "name", "nodes"]);
    if (typeof input.name !== "string" || !input.name.trim() || input.name.length > 120 ||
        /[\p{Cc}\p{Cf}\p{Cs}]/u.test(input.name) || !Array.isArray(input.nodes) ||
        input.nodes.length < 1 || input.nodes.length > 16) refuse("invalid_arguments");
    const nodes = new Map();
    for (const node of input.nodes) {
      fields(node, ["id", "role", "prompt", "dependsOn"], ["kind", "model", "source"]);
      dispatchTarget(node);
      if (!optional(node.source, source => source === "native" || source === "acp") ||
          (node.source === "native" && !optional(node.model, model => matches(model, NATIVE_PIN)))) refuse("invalid_arguments");
      if (!matches(node.id, NAME) || nodes.has(node.id) || !Array.isArray(node.dependsOn) ||
          node.dependsOn.length >= input.nodes.length || new Set(node.dependsOn).size !== node.dependsOn.length ||
          node.dependsOn.some(id => !matches(id, NAME))) refuse("invalid_arguments");
      nodes.set(node.id, node.dependsOn);
    }
    const visiting = new Set(), visited = new Set();
    function visit(id) {
      if (visited.has(id)) return;
      if (!nodes.has(id) || visiting.has(id)) refuse("invalid_arguments");
      visiting.add(id);
      nodes.get(id).forEach(visit);
      visiting.delete(id);
      visited.add(id);
    }
    nodes.forEach((_, id) => visit(id));
  }
  if (!matches(input.requestId, REQUEST_ID)) refuse("invalid_arguments");
  return true;
}

const text = (value, length = 160) => typeof value === "string" ? value.slice(0, length)
  .replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, " ")
  .replace(/(?:^|[\s("'`])(?:~?\/|[a-z]:[\\/]|(?:https?|file):\/\/)\S+/giu, " [redacted]") : undefined;
const id = value => modelId(value) ? value : null;
const bool = value => flag(value) ? value : undefined;
const limit = (value, max, project) => Array.isArray(value) ? value.slice(0, max).map(project).filter(Boolean) : [];
function boundedRows(key, raw, count, project, metadata = {}) {
  const rows = [];
  for (const row of limit(raw, count, project)) {
    rows.push(row);
    if (Buffer.byteLength(JSON.stringify({ ...metadata, [key]: rows, truncated: true })) > MAX_BYTES - 64) {
      rows.pop();
      return { ...metadata, [key]: rows, truncated: true };
    }
  }
  return { ...metadata, [key]: rows, ...(raw?.length > count ? { truncated: true } : {}) };
}
const state = row => ({ enabled: bool(row?.enabled), managed: bool(row?.managed), managedModel: id(row?.managedModel) });
const choices = (value, pattern) => limit(value, 40, item => matches(item?.id, pattern)
  ? { id: item.id, label: text(item.label) || item.id } : undefined);
const status = value => STATUS.includes(value) ? value : "unavailable";
const scope = value => value === "next_staged_runtime" ? value : undefined;
const caps = row => ({ supportsModelOverride: row?.supportsModelOverride === true, supportsReasoningOverride: row?.supportsReasoningOverride === true });

function health(row) {
  const option = (value, pattern) => value == null ? undefined : {
    selected: matches(value.selected, pattern) ? value.selected : null, choices: choices(value.choices, pattern),
  };
  return { status: status(row?.status), verification: ["not_run", "passed", "failed"].includes(row?.verification) ? row.verification : undefined,
    model: option(row?.model, MODEL), reasoning: option(row?.reasoning, REASONING) };
}

function catalogue(row) {
  if (!matches(row?.role, ROLE)) return;
  return { role: row.role, ...state(row), ...caps(row), status: status(row.status), selected: id(row.selected),
    reasoning: choices(row.reasoning, REASONING), models: limit(row.models, 40, item => {
      const model = id(item?.id);
      if (!model) return;
      const ref = `acp:${row.role}/${model}`;
      return { id: model, label: text(item.label) || model, ref: item.ref === ref ? ref : null,
        selectable: item.ref === ref && item.selectable === true,
        reason: ["backend_disabled", "override_unsupported", "non_portable_model_id", ...STATUS].includes(item.reason) ? item.reason : undefined };
    }) };
}

function taskRegistry(tools) {
  const task = tools.find(row => row.name === "task");
  // Native 5.1.99 has no structured extension getter for the loaded agent table.
  // Its Task definition renders the loaded tables, excluding disabled and plan-gated agents.
  const description = task?.description ?? "";
  const listed = /^- subagent_type invokes a loaded agent directly\. Available agents: ([^\r\n]*)$/mu.exec(description);
  const categoryHeader = "- category routes to the category worker. Available categories:\n";
  const offset = description.indexOf(categoryHeader);
  if (!listed || offset < 0) return;
  return {
    agents: new Set(listed[1].split(", ").filter(name => matches(name, NAME))),
    categories: new Set([...description.slice(offset + categoryHeader.length).matchAll(/^  - ([a-zA-Z0-9][a-zA-Z0-9_.-]{0,79})(?=:|\r?$)/gmu)]
      .map(([, name]) => name)),
    staged: task.parameters?.properties?.model?.description?.includes("using an exact acp:<external-role>/<model-id> ref") === true,
  };
}

function backendList(result, registered) {
  return boundedRows("agents", result.agents, 64, row => matches(row?.role, ROLE) ? { role: row.role, backend: row.role.slice(9),
    registered: registered(row.role), ...state(row),
    boundRoles: limit(row.boundRoles, 32, name => matches(name, NAME) ? name : undefined),
    boundCategories: limit(row.boundCategories, 32, name => matches(name, NAME) ? name : undefined) } : undefined,
  { manifestConfigured: typeof result.manifest === "string" && result.manifest.length > 0 });
}

function binding(row) {
  if (row === null) return null;
  if (!matches(row?.backend, ROLE) || !nullableModel(row.model)) return;
  return { backend: row.backend, model: row.model,
    reasoning: row.model !== null && matches(row.reasoning, REASONING) ? row.reasoning : undefined };
}

function route(row, descriptionLimit = 512) {
  if (!matches(row?.name, NAME)) return;
  const shown = { kind: row.kind, name: row.name };
  const observation = row.health ? { ...caps(row), health: health(row.health) } : {};
  if (row.kind === "external" && matches(row.name, ROLE)) return { ...shown, ...state(row), ...observation };
  if (row.kind !== "native" || !["agents", "categories"].includes(row.section)) return;
  return { ...shown, section: row.section, primary: row.primary === null ? null : text(row.primary), reasoning: text(row.reasoning, 64),
    description: text(row.description, descriptionLimit), status: text(row.status, 32), missing: bool(row.missing),
    followsParent: bool(row.followsParent), nativeFollowsParent: bool(row.nativeFollowsParent), acpBinding: binding(row.acpBinding),
    savedAcpBinding: binding(row.savedAcpBinding), acpBackendEnabled: bool(row.acpBackendEnabled),
    acpIncompatibility: text(row.acpIncompatibility, 256), changed: bool(row.changed), restartRequired: bool(row.restartRequired),
    scope: row.scope === "user_config" ? row.scope : scope(row.scope), ...observation };
}

function routeResult(input, value, dag) {
  const project = (row, descriptionLimit) => {
    const projected = route(row, descriptionLimit);
    if (!projected) return;
    const capability = dag?.(row);
    return capability ? { ...projected, dag: capability } : projected;
  };
  if (input.action === "list") return boundedRows("routes", value.routes, 80, row => project(row));
  if (input.action !== "set" || input.field === "acpBinding") return project(value, 4096);
  if (value.section !== input.section || value.name !== input.name || value.field !== input.field ||
      typeof value.changed !== "boolean" || value.scope !== "user_config") return;
  const saved = input.field === "description" ? value.value === null ? null : text(value.value, 4096)
    : (input.field === "model" ? id(value.value) ?? undefined : matches(value.value, REASONING) ? value.value : undefined);
  if (saved === undefined) return;
  return { kind: "native", section: value.section, name: value.name, field: value.field, value: saved, changed: value.changed, scope: value.scope };
}

function admitted(request, start) {
  let began = false;
  try {
    return request.admit(() => { began = true; return start(); });
  } catch (error) {
    if (!began) refuse("effects_not_admitted");
    throw error;
  }
}

function privateStdioSession(pi, argv) {
  const marker = process.env.OMO_WEB_ACP_CUSTODY;
  if (!matches(marker, /^[a-f0-9]{64}$/u) || pi.sessionKind !== "interactive" || pi.sessionContext?.omo_web_acp !== marker) return false;
  // Only the launch shape Web owns: explicit multi-session RPC, in-process,
  // no listening endpoint. Unknown or ambiguous launch shapes fail closed.
  const separator = argv.indexOf("--");
  const args = separator === -1 ? argv : argv.slice(0, separator);
  const oneFlag = (flag, value) => {
    const positions = args.flatMap((arg, index) => arg === flag || arg.startsWith(`${flag}=`) ? [index] : []);
    return positions.length === 1 && args[positions[0]] === flag && (value === undefined || args[positions[0] + 1] === value);
  };
  return oneFlag("--mode", "rpc") && oneFlag("--multi-session") && oneFlag("--session-runtime", "in-process") &&
    !args.some(arg => /^--(?:listen|headless|hand)(?:=|$)/u.test(arg));
}

async function backendCall(agents, ctx, input, run, registered) {
  const { action, role, model, verify } = input;
  if (action === "list") return backendList(agents.listAgents(ctx), registered);
  if (action === "models") {
    if (role !== undefined) return catalogue(await agents.agentModels(ctx, role));
    const result = await agents.discoverToolModels(ctx);
    return boundedRows("roles", result.roles, 24, catalogue, { truncated: result.truncated === true });
  }
  if (action === "health") {
    const row = await run(() => agents.probeAgent(ctx, role, { verify: verify === true, model }));
    return { role, ...state(row), ...caps(row), health: health(row.health) };
  }
  const row = await run(() => action === "set" ? agents.setAgentModel(ctx, role, model) : agents.setAgentEnabled(ctx, role, action === "enable"));
  return { role, ...state(row), changed: bool(row.changed), restartRequired: bool(row.restartRequired), scope: scope(row.scope) };
}

const routeKey = (section, name) => `${section}:${name}`;
const categoryKey = name => routeKey("categories", name);
const loadedRoute = (registry, section, name) => (section === "agents" ? registry.agents : registry.categories).has(name);
const nativeModelMode = (section, name) => section === "categories" || BUILTIN_AGENTS.has(name) ? "route" : "native";

function boundKeys(listed) {
  return new Set(listed.flatMap(row => [
    ...(row.boundRoles ?? []).map(name => routeKey("agents", name)),
    ...(row.boundCategories ?? []).map(categoryKey),
  ]));
}

function bootRouting(ctx, agents, routes) {
  const listed = agents.listAgents(ctx).agents;
  const backends = new Map(listed.map(row => [row.role, row]));
  // Extra's bridge reads its manifest once. Preserve that startup view so a
  // saved-but-not-loaded route never falls through to a stock native model.
  const bound = boundKeys(listed);
  const bindings = bound.size ? routes.manageRoutes(ctx, { action: "list", kind: "native" }).then(({ routes }) =>
    new Map(routes.flatMap(row => row.acpBinding && !row.missing ? [[routeKey(row.section, row.name), binding(row.acpBinding)]] : [])))
    .catch(() => undefined) : undefined;
  return { backends, bound, bindings };
}

function resolveRoute(row, source, registry, routing) {
  const { kind, section = "agents", name } = row;
  const { live, savedKeys, boot, loaded } = routing;
  const key = routeKey(section, name);
  if (kind === "external") {
    if (source !== "acp") refuse("incompatible_route");
    if (!boot?.backends.has(name) || !live.has(name)) refuse("unknown_role");
    if (live.get(name).enabled !== true) refuse("backend_disabled");
    // A role newly enabled or redirected since boot must not launch its old adapter.
    if (boot.backends.get(name).enabled !== true || boot.backends.get(name).module !== live.get(name).module) refuse("route_pending_restart");
    return { source, model: "acp", backend: name };
  }
  if (row.status === "disabled") refuse("incompatible_route");
  const saved = binding(row.acpBinding);
  if (row.acpBinding != null && !saved) refuse("incompatible_route");
  const startedBound = boot?.bound.has(key) || loaded?.has(key);
  const nowBound = saved || savedKeys.has(key);
  if (source === "native") {
    if (section === "agents" && (boot?.backends.has(name) || live.has(name))) refuse("incompatible_route");
    if (registry.staged && !boot) refuse("route_pending_restart");
    if (Boolean(startedBound) !== Boolean(nowBound)) refuse("route_pending_restart");
    if (startedBound || nowBound) refuse("incompatible_route");
    return { source, model: nativeModelMode(section, name) };
  }
  if (row.acpIncompatibility) refuse("incompatible_route");
  if (!saved) refuse(startedBound || nowBound ? "route_pending_restart" : "incompatible_route");
  const backend = saved.backend;
  if (row.acpBackendEnabled !== true || live.get(backend)?.enabled !== true) refuse("backend_disabled");
  const startup = loaded?.get(key);
  if (!boot?.bound.has(key) || !startup || startup.backend !== backend || startup.model !== saved.model || startup.reasoning !== saved.reasoning ||
      boot?.backends.get(backend)?.enabled !== true || boot.backends.get(backend)?.module !== live.get(backend).module) {
    refuse("route_pending_restart");
  }
  return { source, model: "acp", backend };
}

async function routingState(agents, ctx, boot) {
  const roster = agents.listAgents(ctx);
  return { roster, boot, live: new Map(roster.agents.map(row => [row.role, row])), savedKeys: boundKeys(roster.agents),
    loaded: await boot?.bindings };
}

function dagCapability(registry, routing, row) {
  if (!loadedRoute(registry, row.section ?? "agents", row.name) || row.missing) return;
  const source = row.kind === "external" || row.acpBinding ? "acp" : "native";
  if (source === "acp" && (!registry.staged || !routing.roster.manifest)) return;
  try { return resolveRoute(row, source, registry, routing); } catch { return; }
}

async function dispatch(pi, agents, routes, ctx, surface, input, owner, run, tools, registry, boot) {
  // 5.1.99 registers workflow (start), not a run_workflow alias. Never retry a write under another name.
  const tool = surface === "agent" ? "task" : "workflow";
  if (typeof pi.executeTool !== "function" || !tools.some(row => row.name === tool) || !registry) refuse("unsupported");
  const routing = await routingState(agents, ctx, boot);
  const verified = new Map();
  const resolved = new Map();
  const targets = [];
  let nativeModels, ordinaryRoutes;
  for (const { kind = "agent", role, source = "acp", model, prompt, id, dependsOn } of surface === "agent" ? [input] : input.nodes) {
    if (source === "acp") {
      if (!routing.roster.manifest) refuse("manifest_unavailable");
      if (!registry.staged) refuse("unsupported");
    }
    const section = kind === "category" ? "categories" : "agents";
    const key = `${source}:${routeKey(section, role)}`;
    const args = { [kind === "category" ? "category" : "subagent_type"]: role, prompt };
    let target = resolved.get(key);
    if (!target) {
      const direct = kind === "agent" && matches(role, ROLE) && (boot?.backends.has(role) || routing.live.has(role));
      if (kind === "agent" && !registry.agents.has(role)) refuse("unknown_role");
      if (source === "native" && kind === "category" && !registry.categories.has(role)) refuse("unknown_route");
      let row;
      if (direct) row = { kind: "external", name: role };
      else if (source === "native") {
        ordinaryRoutes ??= new Map((await routes.manageRoutes(ctx, { action: "list", kind: "native" })).routes
          .map(row => [routeKey(row.section, row.name), row]));
        row = ordinaryRoutes.get(routeKey(section, role));
      } else row = await routes.manageRoutes(ctx, { action: "show", kind: "native", section, name: role });
      if (!direct && (row?.kind !== "native" || row.section !== section || row.name !== role || row.missing === true)) refuse("unknown_route");
      target = resolveRoute(row, source, registry, routing);
      if (kind === "category" && !registry.categories.has(role)) refuse("unknown_route");
      resolved.set(key, target);
    }
    if (model !== undefined) {
      if (target.model === "route") refuse("model_override_unsupported");
      if (target.model === "native") {
        const available = nativeModels ??= await ctx.modelRegistry?.getAvailable?.();
        if (!Array.isArray(available) || !available.some(row => `${row.provider}/${row.id}` === model)) refuse("model_unavailable");
        args.model = model;
      } else {
        const { backend } = target;
        if (!verified.has(backend)) verified.set(backend, await agents.agentModels(ctx, backend));
        const report = verified.get(backend);
        const ref = `acp:${backend}/${model}`;
        if (report.status === "auth_required") refuse("external_auth_required");
        if (report.role !== backend || report.status !== "ready" || report.enabled !== true || report.supportsModelOverride !== true ||
            !report.models.some(row => row.id === model && row.ref === ref && row.selectable === true)) refuse("model_unavailable");
        args.model = ref;
      }
    }
    targets.push(surface === "agent" ? { ...args, run_in_background: true } : { id, ...args, dependsOn });
  }
  const args = surface === "agent" ? targets[0] : { action: "start", definition: { key: input.requestId, name: input.name, nodes: targets } };
  const { details } = await run(() => pi.executeTool(tool, args, owner ? { signal: owner.disconnectSignal } : undefined));
  const hasId = value => typeof value === "string" && value.length > 0;
  if (surface === "dag" && details?.kind === "error" && details.error?.code === "definition_conflict") refuse("definition_conflict");
  if (surface === "agent" ? details?.mode !== "spawn" || details.run_in_background !== true ||
      !hasId(details.task_id) || !["pending", "running", "completed"].includes(details.status) :
      details?.kind !== "started" || !hasId(details.run_id)) refuse("dispatch_rejected");
  return { accepted: true };
}

export default function webAcp(pi) {
  if (typeof pi?.rpc?.handle !== "function") return;
  const ownedStdio = privateStdioSession(pi, process.argv.slice(2));
  const paths = [process.env.OMO_WEB_ACP_AGENTS_MODULE, process.env.OMO_WEB_ACP_ROUTES_MODULE];
  const configured = paths.every(path => typeof path === "string" && isAbsolute(path));
  let modules, session;
  const loadModules = () => modules ??= Promise.all(paths.map(path => import(pathToFileURL(path).href))).catch(() => refuse("unsupported"));
  pi.on("session_start", async (_event, ctx) => {
    // Fresh manifest reads may offer settings changed for the next runtime, but
    // must not make a role added after startup eligible for stock Task fallback.
    const boot = configured ? loadModules().then(([agents, routes]) => bootRouting(ctx, agents, routes))
      .catch(() => undefined) : undefined;
    session = { ctx, boot };
    await (await boot)?.bindings;
  });
  pi.on("session_shutdown", () => { session = undefined; });
  pi.rpc.handle("omo.web.acp", async (data, owner) => {
    try {
      fields(data, ["surface", "input"]);
      const { surface, input } = data;
      if (!isRecord(input)) refuse("invalid_arguments");
      let effect;
      switch (surface) {
        case "agent": case "dag": effect = dispatchInput(surface, input); break;
        case "backends": effect = backendInput(input); break;
        case "routes": effect = routeInput(input); break;
        default: refuse("invalid_arguments");
      }
      if (Buffer.byteLength(JSON.stringify(data)) > MAX_BYTES) refuse("invalid_arguments");
      const captured = session;
      const localEffect = owner === undefined && ownedStdio && captured?.ctx.mode === "rpc";
      const ensureCurrent = () => {
        if (!captured || captured !== session) refuse("session_unavailable");
        if (owner?.disconnectSignal?.aborted) refuse(effect ? "effects_not_admitted" : "cancelled");
      };
      ensureCurrent();
      if (effect && !localEffect && typeof owner?.admit !== "function") refuse("effects_not_admitted");
      if (!configured) refuse("unsupported");
      const [agents, routes] = await loadModules();
      ensureCurrent();
      const run = start => {
        ensureCurrent();
        if (!effect) return start();
        if (!localEffect) return admitted(owner, start);
        if (captured.ctx.isIdle?.() !== true) refuse("session_busy");
        return start();
      };
      const ctx = captured.ctx;
      const tools = pi.getAllTools?.() ?? [];
      const registry = taskRegistry(tools);
      let result;
      if (surface === "routes") {
        const target = input.action !== "list" && input.kind === undefined ? { ...input, kind: "native" } : input;
        const value = await run(() => routes.manageRoutes(ctx, target));
        const routing = registry && tools.some(row => row.name === "workflow") && (input.action === "list" || input.action === "show")
          ? await routingState(agents, ctx, await captured.boot) : undefined;
        result = routeResult(input, value, routing ? row => dagCapability(registry, routing, row) : undefined);
      } else if (surface === "backends" && input.action !== "list") {
        result = await backendCall(agents, ctx, input, run);
      } else {
        const boot = await captured.boot;
        const registered = role => boot?.backends.has(role) === true && registry?.staged === true && registry.agents.has(role);
        ensureCurrent();
        result = surface === "backends" ? await backendCall(agents, ctx, input, run, registered)
          : await dispatch(pi, agents, routes, ctx, surface, input, owner, run, tools, registry, boot);
      }
      ensureCurrent();
      if (!isRecord(result)) return fail("unavailable");
      const encoded = JSON.stringify(result);
      if (Buffer.byteLength(encoded) > MAX_BYTES - 64) return fail("unavailable");
      // In-process and wire callers see the same JSON data: no undefined values or raw native objects.
      return ok(JSON.parse(encoded));
    } catch (error) {
      if (COMMAND_ERRORS.has(error?.code)) return fail(error.code);
      if (["unknown_tool", "inactive_tool"].includes(error?.code)) return fail("unsupported");
      if (["blocked", "invalid_params"].includes(error?.code)) return fail("dispatch_rejected");
      if (error?.name === "StaleExtensionContextError") return fail("session_unavailable");
      return fail("unavailable");
    }
  });
}
