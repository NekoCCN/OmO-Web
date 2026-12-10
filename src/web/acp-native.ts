// allow: SIZE_OK — contextual inspector lifecycles and the two dispatch forms share one bounded ACP transport.
import { newClientMessageId, sessionPath } from "./api.ts";
import { catalogue, createAcpBackends, manifestRows, type AcpAvailability, type AcpBackend } from "./acp-backends.ts";
import { canBrowseAcp, createAcpRoutes, dagCapability, groupName, nativeModel, nativeModelChoices, routeFrom, routeKey } from "./acp-routes.ts";
import { button, byId, el, field, notice, object, option, str, type Wire } from "./dom.ts";
import { tr } from "./locale.ts";

type AcpTab = "agents" | "dag" | "tools";
type Dispatch = "agent" | "dag";
type Surface = "backends" | "routes" | Dispatch;
export type AcpContext = {
  readonly sessionId: string;
  readonly viewKey: object;
  readonly tab: AcpTab;
  readonly availability: AcpAvailability;
};
export type AcpMountOptions = {
  readonly request: (path: string, body: { readonly surface: Surface; readonly input: Wire }, signal: AbortSignal) => Promise<Wire>;
  readonly readOptions?: (path: string, signal: AbortSignal) => Promise<Wire>;
  readonly onAccepted?: (surface: Dispatch, sessionId: string) => void;
};
type Region = { open?(): void; sync(): void; close(): void };
type Binding = { context: AcpContext; readonly lifetime: AbortController; directory?: Region;
  routes?: Region; disclosure?: Region };
type Port = {
  live(): boolean;
  availability(): AcpAvailability;
  request(surface: "backends" | "routes", input: Wire, signal: AbortSignal): Promise<Wire>;
  readOptions(signal: AbortSignal): Promise<Wire>;
  pendingRoute(key: string): boolean;
  dispatch(surface: Dispatch, input: Wire): Promise<void>;
};

const availabilityText: Record<AcpAvailability, string> = {
  ready: "", connecting: tr("正在连接 Native…", "Connecting to Native…"), offline: tr("Native 已断开。", "Native is offline."),
  busy: tr("本轮结束后可操作。", "Available after the current turn."), unavailable: tr("当前会话不可用。", "Current session unavailable."),
};
const errors = new Map([
  ["unsupported", tr("当前 Native 不支持 ACP。", "This runtime does not support ACP.")],
  ["not_found", tr("此 Web 服务不支持 ACP。", "This Web server does not support ACP.")],
  ["manifest_unavailable", tr("ACP 清单无效或无法读取。", "The ACP manifest is invalid or unreadable.")],
  ["session_changed", tr("会话已切换。", "The session changed.")],
  ["session_unavailable", tr("当前会话不可用。", "Current session unavailable.")],
  ["session_busy", availabilityText.busy],
  ["unknown_role", tr("角色已不可用。", "This role is no longer available.")],
  ["unknown_route", tr("路由已不可用。", "This route is no longer available.")],
  ["model_override_unsupported", tr("此路由只能继承模型。", "This route can only inherit its model.")],
  ["incompatible_route", tr("此路由不能通过 ACP 运行。", "This route cannot run through ACP.")],
  ["route_pending_restart", tr("绑定将在下次启动 OmO 后生效。", "The binding applies when OmO next starts.")],
  ["route_exists", tr("路由已存在。", "This route already exists.")],
  ["route_disabled", tr("路由已停用。", "This route is disabled.")],
  ["invalid_reasoning", tr("当前原生模型不支持此 Thinking 档位。", "The native model does not support this Thinking level.")],
  ["inherits_parent", tr("此路由跟随父会话。", "This route follows the parent session.")],
  ["native_routes_unavailable", tr("无法读取原生路由。", "Could not load native routes.")],
  ["backend_disabled", tr("后端已停用。", "Backend disabled.")],
  ["external_auth_required", tr("需要登录后端。", "Backend sign-in required.")],
  ["model_unavailable", tr("所选模型已不可用。", "The selected model is no longer available.")],
  ["effects_not_admitted", tr("Native 未接受此操作。", "Native did not admit this action.")],
  ["dispatch_rejected", tr("Native 拒绝启动。", "Native rejected the start.")],
  ["definition_conflict", tr("DAG 启动标识冲突。", "The DAG start ID conflicted.")],
  ["invalid_arguments", tr("Native 拒绝了表单参数。", "Native rejected the form values.")],
]);
const deadline = 40_000;
const maxNodes = 16;
const maxPrompt = 8_000;
const maxName = 120;
const dagRequestBudget = 64 * 1024;
const adapterDefault = tr("适配器默认", "Adapter default");
const outcomeUnknown = tr("启动结果未确认。请先检查运行记录。", "Start not confirmed. Check running activity first.");

function isRead(surface: Surface, input: Wire) {
  if (surface === "routes") return input.action === "list" || input.action === "show" || input.action === "probe";
  return surface === "backends" && (input.action === "list" || input.action === "models" ||
    input.action === "health" && input.verify !== true);
}

class AcpFailure extends Error {
  constructor(readonly code: string) {
    super(errors.get(code) ?? tr("ACP 操作未完成。", "ACP action did not complete."));
  }
}

function status() {
  const node = el("p", "notice small");
  node.setAttribute("role", "status");
  node.hidden = true;
  return node;
}

function report(node: HTMLElement, text = "", tone?: "error" | "success") {
  node.classList.toggle("error", tone === "error");
  node.classList.toggle("acp-success", tone === "success");
  notice(node, text);
}

function abortable<T>(signal: AbortSignal, request: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const result = request();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    void result.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export function mountAcpNative(options: AcpMountOptions) {
  const box = (id: string) => byId(id, HTMLElement);
  const btn = (id: string) => byId(id, HTMLButtonElement);
  const agents = box("acp-agent-directory"), routes = box("subagent-route-panel");
  routes.hidden = false;
  const dag = box("dag-acp-panel"), dagTrigger = btn("dag-acp-models");
  const backends = box("acp-backend-panel"), backendTrigger = btn("acp-settings");
  const sections = { agents: box("subagent-extra"), dag: box("dag-acp-actions"), tools: box("acp-capability") };
  const pendingRoutes = new WeakMap<object, Set<string>>();
  const listeners = new AbortController();
  let active: Binding | undefined;

  function port(binding: Binding, branch: AbortSignal = binding.lifetime.signal) {
    const live = () => active === binding && !branch.aborted;
    const availability = () => live() ? binding.context.availability : "unavailable";
    async function request(surface: Surface, input: Wire, signal?: AbortSignal) {
      const browsing = isRead(surface, input);
      const timeout = AbortSignal.timeout(deadline);
      const lifetime = signal ? AbortSignal.any([signal, branch, timeout]) : browsing ? AbortSignal.any([branch, timeout]) : timeout;
      try {
        const reply = await abortable(lifetime, () => {
          const state = availability();
          if (!canBrowseAcp(state)) throw new AcpFailure("session_unavailable");
          if (!browsing && state !== "ready") throw new AcpFailure("session_busy");
          return options.request(`${sessionPath(binding.context.sessionId)}/acp`, { surface, input }, lifetime);
        });
        if (!live()) throw new AcpFailure("session_changed");
        if (reply.ok !== true) throw new AcpFailure(str(reply.code));
        if (!reply.result || typeof reply.result !== "object" || Array.isArray(reply.result)) throw new AcpFailure("");
        return object(reply.result);
      } catch (error) {
        if (error instanceof AcpFailure) throw error;
        const code = str(object(error).code);
        if (code) throw new AcpFailure(code);
        throw error;
      }
    }
    return { live, availability, request, pendingRoute: (key: string) => pendingRoutes.get(binding.context.viewKey)?.has(key) === true,
      async readOptions(signal: AbortSignal) {
        const reader = options.readOptions;
        if (!reader || !canBrowseAcp(availability())) throw new AcpFailure("session_unavailable");
        const read = AbortSignal.any([branch, signal, AbortSignal.timeout(deadline)]);
        return abortable(read, () => reader(`${sessionPath(binding.context.sessionId)}/options`, read));
      },
      async dispatch(surface: Dispatch, input: Wire) {
        if ((await request(surface, input)).accepted !== true) throw new AcpFailure("");
      },
    };
  }

  function toggle(tab: Exclude<AcpTab, "agents">, trigger: HTMLButtonElement, host: HTMLElement) {
    const binding = active;
    if (!binding || binding.context.tab !== tab) return;
    if (binding.disclosure) {
      binding.disclosure.close(); binding.disclosure = undefined;
      trigger.focus({ preventScroll: true });
      trigger.scrollIntoView({ block: "nearest" });
      return;
    }
    const lifetime = new AbortController(), api = port(binding, lifetime.signal);
    const onAccepted = (surface: Dispatch) => options.onAccepted?.(surface, binding.context.sessionId);
    const controller: Region = tab === "dag" ? dagRegion(host, api, onAccepted, () => document.activeElement === trigger)
      : createAcpBackends(host, api);
    binding.disclosure = { sync: controller.sync, close() {
      lifetime.abort(); controller.close(); host.hidden = true; trigger.setAttribute("aria-expanded", "false");
    } };
    host.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    controller.open?.();
    controller.sync();
  }

  for (const [tab, trigger, host] of [["dag", dagTrigger, dag], ["tools", backendTrigger, backends]] as const) {
    trigger.addEventListener("click", () => toggle(tab, trigger, host), { signal: listeners.signal });
  }
  dag.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.isComposing || dag.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    toggle("dag", dagTrigger, dag);
  }, { signal: listeners.signal });

  function clear() {
    const previous = active;
    active = undefined;
    if (previous) {
      previous.lifetime.abort(); previous.directory?.close(); previous.routes?.close(); previous.disclosure?.close();
      sections[previous.context.tab].hidden = true;
    }
  }

  return {
    sync(context?: AcpContext) {
      if (listeners.signal.aborted) return;
      if (active && (!context || active.context.viewKey !== context.viewKey || active.context.sessionId !== context.sessionId ||
          active.context.tab !== context.tab)) clear();
      if (!context) return;
      if (!active) {
        const binding: Binding = active = { context, lifetime: new AbortController() };
        sections[context.tab].hidden = false;
        if (context.tab === "agents") {
          const api = port(binding);
          const agentHeading = box("acp-agent-heading");
          agentHeading.tabIndex = -1;
          binding.routes = createAcpRoutes(routes, { ...api, agentsHeading: agentHeading, onRouteChanged: (route, bindingChanged) => {
            if (!bindingChanged) return;
            const key = binding.context.viewKey, pending = pendingRoutes.get(key) ?? new Set<string>();
            pending.add(routeKey(route));
            pendingRoutes.set(key, pending);
            binding.directory?.sync();
          } });
          binding.routes.open?.();
          binding.directory = agentsRegion(agents, api, surface => options.onAccepted?.(surface, context.sessionId));
        }
      }
      active.context = context;
      active.routes?.sync();
      active.directory?.sync();
      active.disclosure?.sync();
    },
    dispose() { clear(); listeners.abort(); },
  };
}

type NativeRoute = ReturnType<typeof routeFrom>;
type RunTarget = { readonly key: string; readonly role: string; readonly backend: string; readonly label: string; readonly defaultModel?: string;
  readonly native?: NativeRoute; readonly kind?: "agent" | "category" };
type DagKind = "agent" | "category";
type DagTarget = { readonly source: "acp"; readonly kind: DagKind } & RunTarget |
  { readonly source: "native"; readonly key: string; readonly role: string; readonly label: string; readonly kind: DagKind;
    readonly model: "route" | "native"; readonly route: NativeRoute };
type Roster = { readonly backends: readonly AcpBackend[]; readonly routes: readonly NativeRoute[] };

function nativeTargets({ backends, routes }: Roster, api: Port): readonly RunTarget[] {
  const known = new Map(backends.map(row => [row.role, row]));
  return routes.flatMap(route => {
    if (!route.binding || route.problem || route.backendEnabled !== true || api.pendingRoute(routeKey(route))) return [];
    const backend = known.get(route.binding.backend);
    if (!backend?.enabled) return [];
    const names = route.section === "agents" ? backend.boundRoles : backend.boundCategories;
    if (!names.includes(route.name)) return [];
    const kind = route.section === "agents" ? "agent" : "category";
    return [{ key: routeKey(route), role: route.name, backend: backend.role, label: `${route.name} · ${groupName(route)}`,
      defaultModel: route.binding.model ?? undefined, kind, native: route }];
  });
}

const externalTarget = (row: AcpBackend): RunTarget => ({ key: row.role, role: row.role, backend: row.role, label: row.role });
const dispatchSelection = (target: RunTarget, model: string) =>
  ({ role: target.role, ...(target.kind ? { kind: target.kind } : {}), ...(model ? { model } : {}) });

function directory(host: HTMLElement, api: Port, render: (rows: Roster, content: HTMLElement) => Region | undefined): Region {
  const availability = status(), feedback = status(), content = el("div", "stack stack--tight acp-region-body");
  const controller = new AbortController();
  let phase: "initial" | "pending" | "loaded" | "failed" = "initial";
  let region: Region | undefined;
  host.replaceChildren(availability, feedback, content);
  async function load() {
    if (!api.live() || !canBrowseAcp(api.availability()) || phase === "pending") return;
    phase = "pending";
    content.replaceChildren();
    report(feedback, tr("正在读取 ACP 名册…", "Loading ACP directory…"));
    try {
      const data = await api.request("backends", { action: "list" }, controller.signal);
      if (!api.live() || controller.signal.aborted) return;
      phase = "loaded";
      if (data.manifestConfigured === false) {
        report(feedback, tr("Native 未载入 ACP 清单。", "No ACP manifest loaded by Native."));
        return;
      }
      const rows = manifestRows(data);
      if (!rows) throw new AcpFailure("");
      if (!rows.size) {
        report(feedback, data.manifestConfigured === true ? tr("ACP 清单中没有外部代理。", "No external agents in the ACP manifest.")
          : tr("未报告 ACP 清单。", "ACP manifest was not reported."));
        return;
      }
      const backends = [...rows.values()];
      let routes: readonly NativeRoute[] = [], routeIssue = "";
      if (backends.some(row => row.boundRoles.length || row.boundCategories.length)) {
        try {
          const data = await api.request("routes", { action: "list", kind: "native" }, controller.signal);
          if (!Array.isArray(data.routes)) throw new AcpFailure("");
          routes = data.routes.map(routeFrom);
          if (data.truncated === true) routeIssue = tr("原生路由列表仅显示部分结果。", "The native route list is incomplete.");
        } catch (error) {
          routeIssue = error instanceof AcpFailure && error.code ? error.message : tr("无法读取原生路由。", "Could not load native routes.");
        }
      }
      if (!api.live() || controller.signal.aborted) return;
      report(feedback, routeIssue);
      region = render({ backends, routes }, content);
      region?.sync();
    } catch (error) {
      if (!api.live() || controller.signal.aborted) return;
      phase = "failed";
      report(feedback, error instanceof AcpFailure && error.code ? error.message : tr("无法读取 ACP 名册。", "Could not load the ACP directory."), "error");
      if (!(error instanceof AcpFailure) || !["unsupported", "not_found"].includes(error.code)) {
        content.append(button(tr("重试", "Retry"), () => void load(), "small"));
      }
    }
  }
  return { sync() {
    const state = api.availability();
    notice(availability, state === "busy" ? "" : availabilityText[state]);
    if (phase === "initial" && canBrowseAcp(api.availability())) void load();
    region?.sync();
  }, close() { controller.abort(); region?.close(); host.replaceChildren(); } };
}

function dagTargets(value: readonly unknown[], api: Port) {
  const targets = new Map<string, DagTarget>();
  for (const entry of value) {
    const row = object(entry), capability = dagCapability(row.dag);
    if (!capability) continue;
    if (row.kind === "external") {
      if (capability.source !== "acp" || row.name !== capability.backend) continue;
      const role = capability.backend;
      targets.set(role, { source: "acp", key: role, role, label: role, backend: role, kind: "agent" });
      continue;
    }
    const route = routeFrom(row), key = routeKey(route);
    if (api.pendingRoute(key)) continue;
    const kind = route.section === "agents" ? "agent" : "category";
    const role = route.name, label = `${role} · ${groupName(route)}`;
    if (capability.source === "native" && !route.binding) targets.set(key, { ...capability, key, role, label, kind, route });
    if (capability.source === "acp" && route.binding?.backend === capability.backend) {
      targets.set(key, { source: "acp", key, role, label, kind, native: route, backend: capability.backend,
        defaultModel: route.binding.model ?? undefined });
    }
  }
  return targets;
}

function modelField(api: Port, id: string) {
  const select = el("select"), message = status(), wrap = el("div", "stack stack--tight");
  select.id = id;
  select.dir = "ltr";
  const retry = button(tr("重试读取模型", "Retry models"), () => load(target), "small");
  wrap.append(field(tr("模型", "Model"), select), message, retry);
  let read: AbortController | undefined, target: RunTarget | undefined, ready = false, deferred = false;
  function load(next?: RunTarget) {
    read?.abort();
    ready = false;
    target = next;
    const defaultLabel = !next ? tr("先选择路由", "Choose a route first")
      : next.defaultModel ? tr(`${next.defaultModel} · 已绑定`, `${next.defaultModel} · Bound default`) : adapterDefault;
    select.replaceChildren(option(defaultLabel, ""));
    select.disabled = true;
    retry.hidden = true;
    report(message);
    deferred = Boolean(next && !canBrowseAcp(api.availability()));
    if (!next || deferred) return;
    const controller = read = new AbortController();
    report(message, tr("正在读取模型…", "Loading models…"));
    void (async () => {
      const native = next.native;
      if (native) {
        if (api.pendingRoute(next.key)) throw new AcpFailure("route_pending_restart");
        const saved = routeFrom(await api.request("routes", { action: "show", kind: native.kind,
          section: native.section, name: native.name }, controller.signal));
        if (routeKey(saved) !== next.key || saved.missing) throw new AcpFailure("unknown_route");
        if (saved.problem || !saved.binding) throw new AcpFailure("incompatible_route");
        if (saved.backendEnabled !== true) throw new AcpFailure("backend_disabled");
        if (saved.binding.backend !== next.backend || saved.binding.model !== native.binding?.model ||
            saved.binding.reasoning !== native.binding?.reasoning) throw new AcpFailure("route_pending_restart");
        controller.signal.throwIfAborted();
      }
      const data = await api.request("backends", { action: "models", role: next.backend }, controller.signal);
      if (!api.live() || controller.signal.aborted) return;
      const group = catalogue(data);
      if (group?.role !== next.backend) throw new AcpFailure("");
      if (data.enabled !== true || group.report.status === "auth_required" || group.report.status === "disabled") {
        report(message, errors.get(group.report.status === "auth_required" ? "external_auth_required" : "backend_disabled"), "error");
        retry.hidden = false;
        return;
      }
      ready = true;
      select.disabled = false;
      if (group.report.status !== "ready") {
        report(message, next.defaultModel ? tr("未能读取模型，只能用已绑定模型。", "Models not available. Bound default only.")
          : tr("未能读取模型，只能用适配器默认。", "Models not available. Adapter default only."));
        retry.hidden = false;
        return;
      }
      const models = new Map(group.writable ? group.models.filter(model => model.dispatchable &&
        !model.id.startsWith("acp:") && !model.id.startsWith("external-task/")).map(model => [model.id, model.label]) : []);
      for (const [model, label] of models) select.append(option(label === model ? model : `${label} · ${model}`, model));
      if (!models.size) report(message, tr("未通告可选模型。", "No selectable models advertised."));
      else report(message);
    })().catch(error => {
      if (!api.live() || controller.signal.aborted) return;
      report(message, error instanceof AcpFailure && error.code ? error.message : tr("无法读取模型。", "Could not load models."), "error");
      retry.hidden = error instanceof AcpFailure && ["unknown_route", "incompatible_route", "backend_disabled", "route_pending_restart"].includes(error.code);
    });
  }
  return { wrap, select, load, sync() {
    if (deferred && canBrowseAcp(api.availability())) load(target);
  }, close: () => read?.abort(), get ready() { return ready; } };
}

type DagNode = { readonly id: string; readonly source: DagTarget["source"]; readonly kind: DagKind; readonly role: string;
  readonly model?: string; readonly prompt: string; readonly dependsOn: readonly string[] };
type Submission = { readonly input: Wire; readonly lines: readonly string[] };
const modelText = (model: string | undefined) => model || adapterDefault;
const dagSourceText = { native: tr("原生", "Native"), acp: "ACP" };

function dagModel(api: Port, id: string) {
  const wrap = el("div", "acp-dag-model"), acp = modelField(api, id);
  const select = el("select"), title = el("span", "acp-dag-model-label", tr("模型", "Model"));
  const value = el("p", "acp-dag-model-value break"), message = status();
  const retry = button(tr("重试读取模型", "Retry models"), () => read(), "small");
  select.id = `${id}-native`;
  select.dir = "ltr";
  const fieldLabel = field(title.textContent ?? "", select);
  const native = el("div", "stack stack--tight");
  native.append(title, value, fieldLabel, message, retry);
  wrap.append(native, acp.wrap);
  let target: DagTarget | undefined, loading: AbortController | undefined;
  let deferred = false;

  function read() {
    if (target?.source !== "native" || target.model !== "native" || loading || !canBrowseAcp(api.availability())) return;
    deferred = false;
    const request = loading = new AbortController();
    report(message, tr("正在读取模型…", "Loading models…"));
    retry.hidden = true;
    void api.readOptions(request.signal).then(data => {
      if (!api.live() || request.signal.aborted) return;
      const models = nativeModelChoices(data);
      for (const [id, name] of models) select.append(option(name && name !== id ? `${name} · ${id}` : id, id));
      report(message, models.size ? "" : tr("未报告可选模型。", "No selectable models reported."));
    }).catch(() => {
      if (!api.live() || request.signal.aborted) return;
      report(message, tr("无法读取模型，仍可继承。", "Could not load models. Inheritance is available."), "error");
      retry.hidden = false;
    }).finally(() => { if (loading === request) loading = undefined; });
  }

  function load(next?: DagTarget) {
    target = next;
    loading?.abort();
    loading = undefined;
    deferred = false;
    report(message);
    retry.hidden = true;
    const external = next?.source === "acp";
    native.hidden = external;
    acp.wrap.hidden = !external;
    acp.load(external ? next : undefined);
    const nativeTarget = next?.source === "native" ? next : undefined;
    const custom = nativeTarget?.model === "native";
    title.hidden = value.hidden = custom;
    fieldLabel.hidden = !custom;
    value.textContent = nativeTarget ? tr(`${nativeModel(nativeTarget.route)} · 路由继承`, `${nativeModel(nativeTarget.route)} · Inherited from route`)
      : tr("先选择路由", "Choose a route first");
    if (custom) {
      select.replaceChildren(option(tr(`继承 · ${nativeModel(nativeTarget.route)}`, `Inherit · ${nativeModel(nativeTarget.route)}`), ""));
      deferred = true;
      read();
    }
  }
  return { wrap, load, sync() { if (deferred) read(); acp.sync(); }, close() { loading?.abort(); acp.close(); },
    get ready() { return target?.source === "native" || target?.source === "acp" && acp.ready; },
    get value() { return target?.source === "acp" ? acp.select.value : target?.model === "native" ? select.value : ""; },
  };
}

function launchForm(host: HTMLElement, api: Port, surface: Dispatch, completed: (surface: Dispatch) => void,
  controls: readonly HTMLElement[], collect: () => Submission | string, secondary?: HTMLButtonElement): Region {
  const form = el("form", "stack acp-launch"), body = el("fieldset", "stack stack--tight acp-fields");
  const review = el("button", "button button--primary", surface === "agent" ? tr("检查任务", "Review run") : tr("检查 DAG", "Review DAG"));
  review.type = "submit";
  const feedback = status(), confirmation = el("aside", "acp-confirm stack stack--tight");
  const launchStatus = status();
  confirmation.setAttribute("aria-label", surface === "dag" ? tr("确认 DAG", "Confirm DAG") : tr("确认 ACP 执行", "Confirm ACP execution"));
  confirmation.hidden = true;
  body.append(...controls);
  if (secondary) {
    const actions = el("div", "row row--between acp-dag-actions");
    actions.append(secondary, review);
    body.append(actions);
  } else body.append(review);
  form.append(feedback, body, confirmation);
  host.append(form);
  let submit: Submission | undefined, pending = false, uncertain = false, accepted = false, closed = false;
  let lastDag: { readonly definition: string; readonly id: string } | undefined;
  const live = () => !closed && api.live() && host.contains(form);
  const canReview = () => live() && !pending && canBrowseAcp(api.availability());
  const canStart = () => canReview() && api.availability() === "ready";
  const sync = () => {
    const locked = Boolean(submit || pending);
    if (body.disabled !== locked) body.disabled = locked;
    if (body.hidden !== Boolean(submit)) body.hidden = Boolean(submit);
    review.setAttribute("aria-disabled", String(!canReview() || uncertain || accepted));
    confirm.setAttribute("aria-disabled", String(!submit || !canStart()));
    notice(launchStatus, submit && !canStart() ? availabilityText[api.availability()] : "");
  };
  const cancel = button(tr("取消", "Cancel"), () => dismiss(true), "small");
  const confirm = button(surface === "agent" ? tr("确认运行", "Confirm run") : tr("确认启动", "Confirm start"), () => void start(), "button--primary small");
  function dismiss(focus: boolean) {
    submit = undefined;
    confirmation.hidden = true;
    confirmation.replaceChildren();
    sync();
    if (focus && live()) review.focus({ preventScroll: true });
  }
  async function start() {
    if (!submit || !canStart() || uncertain) return;
    const { input } = submit;
    pending = true;
    dismiss(false);
    report(feedback, tr("正在提交…", "Submitting…"));
    try {
      const definition = surface === "dag" ? JSON.stringify(input) : undefined;
      const requestId = definition !== undefined && lastDag?.definition === definition ? lastDag.id : newClientMessageId();
      if (definition !== undefined) lastDag = { definition, id: requestId };
      await api.dispatch(surface, { ...input, requestId });
      if (!live()) return;
      accepted = true;
      lastDag = undefined;
      report(feedback, tr("Native 已接受。", "Accepted by Native."), "success");
    } catch (error) {
      if (!live()) return;
      const known = error instanceof AcpFailure && errors.has(error.code);
      uncertain = !known;
      report(feedback, known ? error.message : outcomeUnknown, "error");
    } finally {
      pending = false;
      if (live()) {
        sync();
        if (document.activeElement === document.body) {
          feedback.tabIndex = -1; feedback.focus({ preventScroll: true }); feedback.scrollIntoView({ block: "nearest" });
        }
      }
    }
    if (live() && accepted) completed(surface);
  }
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (submit || uncertain || accepted || !canReview()) return;
    const result = collect();
    if (typeof result === "string") { report(feedback, result, "error"); feedback.scrollIntoView({ block: "nearest" }); return; }
    report(feedback);
    submit = result;
    confirmation.hidden = false;
    const summary = el("ul", "stack stack--tight acp-review small"), actions = el("div", "row");
    summary.append(...result.lines.map(line => el("li", "break", line)));
    actions.append(cancel, confirm);
    confirmation.append(el("strong", "small", tr("运行可能计费或消耗额度。", "Running may incur cost or use quota.")), summary, launchStatus, actions);
    sync();
    cancel.focus({ preventScroll: true });
    confirmation.scrollIntoView({ block: "nearest" });
  });
  confirmation.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.isComposing) return;
    event.stopPropagation(); event.preventDefault(); dismiss(true);
  });
  form.addEventListener("input", () => { if (accepted) { accepted = false; report(feedback); sync(); } });
  sync();
  return { sync, close() { closed = true; form.remove(); } };
}

function promptField(id: string) {
  const input = el("textarea");
  input.id = id; input.rows = 3; input.maxLength = maxPrompt;
  return input;
}

const validPrompt = (value: string) => value.length > 0 && value.length <= maxPrompt && !value.includes("\0");

const canRun = (row: AcpBackend) => row.enabled && row.registered === true;

function agentsRegion(host: HTMLElement, api: Port, completed: (surface: Dispatch) => void): Region {
  return directory(host, api, (rows, content) => {
    const roster = el("ul", "acp-results"), detail = el("div", "acp-agent-detail stack stack--tight");
    const launches: { readonly button: HTMLButtonElement; readonly target: RunTarget }[] = [];
    let selected: Region | undefined;
    function open(row: RunTarget, opener: HTMLButtonElement, item: HTMLElement) {
      if (!api.live() || !canBrowseAcp(api.availability())) return;
      closeSelected();
      const model = modelField(api, "acp-agent-model"), prompt = promptField("acp-agent-prompt");
      item.append(detail);
      const form = launchForm(detail, api, "agent", completed, [model.wrap, field(tr("任务", "Task"), prompt)], () => {
        if (!model.ready) return tr("先确认后端模型已就绪。", "Wait for the backend models to be ready.");
        const task = prompt.value.trim(), chosen = model.select.value;
        if (!validPrompt(task)) return tr("输入有效的任务说明。", "Enter a valid task prompt.");
        return { input: { ...dispatchSelection(row, chosen), prompt: task },
          lines: [`${row.label} · ${modelText(chosen || row.defaultModel)}`] };
      });
      selected = { sync() { model.sync(); form.sync(); }, close() {
        model.close(); form.close(); detail.replaceChildren(); detail.remove(); opener.setAttribute("aria-expanded", "false");
      } };
      opener.setAttribute("aria-expanded", "true");
      model.load(row);
      prompt.focus({ preventScroll: true });
      detail.scrollIntoView({ block: "nearest" });
    }
    function closeSelected() { selected?.close(); selected = undefined; }
    detail.id = "acp-agent-run";
    function append(target: RunTarget, model: string | null, state: string, active = true) {
      const item = el("li", "acp-agent-row stack stack--tight"), head = el("div", "row row--between");
      const identity = el("div", "stack acp-agent-identity"), meta = el("div", "row small");
      meta.append(el("span", target.native ? "acp-routes__badge" : `acp-state${active ? " is-enabled" : ""}`, state));
      if (model) meta.append(el("code", "muted break", model));
      identity.append(el("strong", "break", target.role), meta);
      head.append(identity);
      if (active) {
        const launch = button(tr("运行", "Run"), () => {
          if (!host.contains(launch) || host.hidden || api.pendingRoute(target.key)) return;
          if (launch.getAttribute("aria-expanded") === "true") closeSelected();
          else open(target, launch, item);
        }, "small");
        const name = target.native ? `${target.role} (${groupName(target.native)})` : target.role;
        launch.setAttribute("aria-label", tr(`运行 ${name}`, `Run ${name}`));
        launch.setAttribute("aria-controls", detail.id);
        launch.setAttribute("aria-expanded", "false");
        launches.push({ button: launch, target }); head.append(launch);
      }
      item.append(head); roster.append(item);
    }
    for (const row of rows.backends) {
      const state = !row.enabled ? tr("已停用", "Disabled") : row.registered === false ? tr("未注册", "Not registered")
        : row.registered !== true ? tr("未报告注册状态", "Registration not reported") : tr("已启用", "Enabled");
      append(externalTarget(row), row.managedModel, state, canRun(row));
    }
    for (const target of nativeTargets(rows, api)) if (target.native) {
      append(target, target.defaultModel ?? null, groupName(target.native));
    }
    content.append(roster);
    return { sync() {
      for (const { button, target } of launches) {
        const pending = api.pendingRoute(target.key);
        if (pending && button.getAttribute("aria-expanded") === "true") closeSelected();
        button.setAttribute("aria-disabled", String(pending || !canBrowseAcp(api.availability())));
        if (pending) button.textContent = tr("待重启", "Pending restart");
      }
      selected?.sync();
    }, close: closeSelected };
  });
}

function cycle(nodes: readonly DagNode[]): boolean {
  const dependencies = new Map(nodes.map(node => [node.id, node.dependsOn]));
  const visiting = new Set<string>(), visited = new Set<string>();
  function walk(id: string): boolean {
    if (visiting.has(id)) return true;
    if (visited.has(id)) return false;
    visiting.add(id);
    if (dependencies.get(id)?.some(walk)) return true;
    visiting.delete(id); visited.add(id);
    return false;
  }
  return nodes.some(node => walk(node.id));
}

function dagRegion(host: HTMLElement, api: Port, completed: (surface: Dispatch) => void, focusName: () => boolean): Region {
  const controller = new AbortController(), availability = status(), feedback = status();
  const root = el("div", "acp-region-body");
  const retry = button(tr("重试", "Retry"), () => void load(), "small");
  retry.hidden = true;
  host.replaceChildren(availability, feedback, retry, root);
  let phase: "initial" | "pending" | "loaded" | "failed" = "initial", form: Region | undefined;

  async function load() {
    if (phase === "pending" || !canBrowseAcp(api.availability())) return;
    phase = "pending";
    const retryFocused = document.activeElement === retry;
    retry.hidden = true;
    report(feedback, tr("正在读取 DAG 路由…", "Loading DAG routes…"));
    try {
      const data = await api.request("routes", { action: "list" }, controller.signal);
      if (controller.signal.aborted) return;
      if (!Array.isArray(data.routes)) throw new AcpFailure("native_routes_unavailable");
      const targets = dagTargets(data.routes, api);
      phase = "loaded";
      report(feedback, data.truncated === true ? tr("仅显示部分 DAG 路由。", "Only some DAG routes are shown.")
        : targets.size ? "" : tr("没有可运行的 DAG 路由。", "No runnable DAG routes."));
      if (targets.size) form = build(targets, retryFocused || focusName());
    } catch (error) {
      if (controller.signal.aborted) return;
      phase = "failed";
      report(feedback, error instanceof AcpFailure && error.code ? error.message :
        tr("无法读取 DAG 路由。", "Could not load DAG routes."), "error");
      retry.hidden = false;
      if (retryFocused && document.activeElement === document.body) retry.focus({ preventScroll: true });
    }
  }

  function build(targets: ReadonlyMap<string, DagTarget>, focus: boolean): Region {
    const name = el("input"), nodes = el("div", "stack acp-dag-nodes");
    name.id = "acp-dag-name"; name.maxLength = maxName;
    let count = 0;
    type NodeForm = { index: number; remove: HTMLButtonElement; role: HTMLSelectElement; prompt: HTMLTextAreaElement;
      model: ReturnType<typeof dagModel>; dependencies: HTMLElement; selected: Set<number> };
    const state: NodeForm[] = [];
    const add = button(tr("添加节点", "Add node"), () => append(true), "button--quiet small");
    function refresh() {
      add.disabled = state.length >= maxNodes;
      for (const item of state) {
        item.remove.hidden = state.length === 1;
        item.dependencies.hidden = state.length === 1;
        item.dependencies.replaceChildren(el("legend", "small muted", tr("依赖节点", "Depends on")));
        for (const other of state) {
          if (other === item) continue;
          const input = el("input"), label = el("label", "acp-dependency small");
          input.type = "checkbox"; input.id = `acp-dag-dep-${item.index}-${other.index}`;
          input.checked = item.selected.has(other.index);
          input.addEventListener("change", () => input.checked ? item.selected.add(other.index) : item.selected.delete(other.index));
          label.append(input, el("span", "", tr(`节点 ${other.index}`, `Node ${other.index}`))); item.dependencies.append(label);
        }
      }
    }
    function append(focus = false) {
      if (!api.live() || state.length >= maxNodes) return;
      const index = ++count, node = el("fieldset", "acp-dag-node stack stack--tight"), role = el("select");
      role.id = `acp-dag-role-${index}`; role.dir = "ltr";
      role.append(option(tr("选择路由", "Choose a route"), ""));
      for (const source of ["native", "acp"] as const) {
        const group = el("optgroup");
        group.label = dagSourceText[source];
        for (const row of targets.values()) if (row.source === source) group.append(option(row.label, row.key));
        if (group.childElementCount) role.append(group);
      }
      const model = dagModel(api, `acp-dag-model-${index}`), prompt = promptField(`acp-dag-prompt-${index}`);
      prompt.rows = 2;
      const dependencies = el("fieldset", "acp-dependencies row"), selected = new Set<number>();
      const source = el("span", "acp-dag-source");
      const kind = el("span", "acp-dag-route-kind");
      source.hidden = kind.hidden = true;
      role.addEventListener("change", () => {
        const target = targets.get(role.value);
        notice(source, target ? dagSourceText[target.source] : "");
        notice(kind, target ? target.kind === "agent" ? groupName({ section: "agents" }) : groupName({ section: "categories" }) : "");
        role.title = target?.label ?? "";
        if (target) node.dataset.source = target.source;
        else delete node.dataset.source;
        model.load(target);
      });
      model.load();
      const remove = button(tr("移除节点", "Remove node"), () => {
        if (!api.live() || !nodes.contains(node) || state.length === 1) return;
        state.splice(state.indexOf(item), 1); model.close(); node.remove();
        for (const other of state) other.selected.delete(index);
        refresh(); add.focus({ preventScroll: true });
      }, "button--quiet small");
      const item = { index, remove, role, prompt, model, dependencies, selected };
      const legend = el("legend", "acp-node-title", tr(`节点 ${index}`, `Node ${index}`)), choices = el("div", "acp-dag-choices");
      const actions = el("div", "row row--between acp-dag-node-actions");
      legend.append(source, kind);
      choices.append(field(tr("路由", "Route"), role), model.wrap);
      actions.append(dependencies, remove);
      node.append(legend, choices, field(tr("任务", "Task"), prompt), actions);
      state.push(item); nodes.append(node); refresh();
      if (focus) role.focus();
    }
    append();
    const form = launchForm(root, api, "dag", completed, [field(tr("DAG 名称", "DAG name"), name), nodes], () => {
      const title = name.value.trim();
      if (!title || title.length > maxName || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(title)) return tr("输入有效的 DAG 名称。", "Enter a valid DAG name.");
      const graph: DagNode[] = [], summaries: string[] = [];
      for (const item of state) {
        const target = targets.get(item.role.value), model = item.model.value, prompt = item.prompt.value.trim();
        if (!target || !item.model.ready || !validPrompt(prompt)) {
          return tr(`节点 ${item.index}：选择已就绪的路由与模型，并填写任务。`, `Node ${item.index}: select a ready route and model, and enter a task.`);
        }
        const id = `node-${item.index}`, dependsOn = [...item.selected].map(index => `node-${index}`);
        const { source, kind, role } = target;
        graph.push({ id, source, kind, role, ...(model ? { model } : {}), prompt, dependsOn });
        const chosenModel = model || (source === "native" ? nativeModel(target.route) : modelText(target.defaultModel));
        summaries.push(`${id} · ${dagSourceText[source]} · ${target.label} · ${chosenModel}${dependsOn.length ? ` ← ${dependsOn.join(", ")}` : ""}`);
      }
      if (cycle(graph)) return tr("依赖不能形成环。", "Dependencies contain a cycle.");
      const input = { name: title, nodes: graph };
      const envelope = { surface: "dag", input: { ...input, requestId: "0".repeat(36) } };
      if (new TextEncoder().encode(JSON.stringify(envelope)).length > dagRequestBudget) {
        return tr("DAG 内容过长，请缩短任务说明。", "DAG is too large. Shorten the node prompts.");
      }
      return { input, lines: [title, ...summaries] };
    }, add);
    if (focus) {
      name.focus({ preventScroll: true });
      name.scrollIntoView({ block: "nearest" });
    }
    return { sync() { for (const item of state) item.model.sync(); form.sync(); },
      close() { for (const item of state) item.model.close(); form.close(); } };
  }
  return { sync() {
    const state = api.availability();
    notice(availability, state === "busy" ? "" : availabilityText[state]);
    retry.setAttribute("aria-disabled", String(!canBrowseAcp(api.availability())));
    if (phase === "initial" && canBrowseAcp(api.availability())) void load();
    form?.sync();
  }, close() { controller.abort(); form?.close(); host.replaceChildren(); } };
}
