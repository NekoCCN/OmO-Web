const role = "external-fixture";
const saved = { role, enabled: true, managed: true, managedModel: null, registered: true };

export function listAgents(ctx) {
  ctx.calls.push("list");
  return { manifest: ctx.noManifest ? undefined : "/private/manifest.json", agents: ctx.agents ?? [
    { ...saved, backend: "fixture", boundRoles: [ctx.cwd], boundCategories: [], module: "/private/adapter.mjs" },
  ] };
}

export async function agentModels(ctx, role) {
  ctx.calls.push("models");
  await ctx.duringModels?.();
  return { ...saved, role, status: "ready", supportsModelOverride: true, selected: "catalogue/v2",
    models: [{ id: "catalogue/v2", label: "Example Model", ref: `acp:${role}/catalogue/v2`, selectable: true }] };
}

export async function discoverToolModels(ctx) {
  return { roles: [await agentModels(ctx, role)], truncated: false };
}

export async function probeAgent(ctx, role, options) {
  ctx.calls.push(["health", options]);
  return { ...saved, role, health: { status: "ready", verification: options.verify ? "passed" : "not_run",
    model: { selected: "catalogue/v2", choices: [] }, stderr: "PRIVATE output" } };
}

export async function setAgentModel(ctx, role, model) {
  ctx.calls.push(["set", role, model]);
  if (ctx.error) throw ctx.error;
  return { ...saved, role, managedModel: model, changed: true, restartRequired: true };
}

export async function setAgentEnabled(ctx, role, enabled) {
  ctx.calls.push(["enable", role, enabled]);
  return { ...saved, role, enabled, changed: true, restartRequired: true };
}

export async function manageRoutes(ctx, input) {
  ctx.calls.push(input);
  const route = { kind: "native", section: "agents", name: "worker", description: "Worker route", profile: "/private/profile" };
  if (input.action === "list") {
    if (ctx.routeError) throw ctx.routeError;
    const native = ctx.routes ?? [route];
    return { routes: input.kind === "native" ? native : [...native, { kind: "external", name: role, ...saved }] };
  }
  if (input.action === "create") {
    return { kind: "native", section: input.section, name: input.name, changed: true, scope: "user_config", restartRequired: true };
  }
  if (input.action === "set") {
    if (input.field === "acpBinding") return { ...route, acpBinding: input.value, changed: true, scope: "next_staged_runtime" };
    const { section, name, field, value } = input;
    return { section, name, field, value, changed: true, scope: "user_config" };
  }
  return ctx.routes?.find(row => row.section === input.section && row.name === input.name) ?? route;
}
