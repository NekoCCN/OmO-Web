// allow: SIZE_OK — one in-place navigation and transaction lifecycle for native ACP routes.
import { button, el, errorText, field, notice, object, option, str } from "./dom.ts";
import type { Wire } from "./dom.ts";
import { tr } from "./locale.ts";
import type { AcpAvailability, AcpEditorOptions } from "./acp-backends.ts";

type Target = { readonly kind: "native"; readonly section: "agents" | "categories"; readonly name: string };
type Binding = { readonly backend: string; readonly model: string | null; readonly reasoning?: string };
type Route = Target & {
  readonly binding: Binding | null;
  readonly backendEnabled?: boolean;
  readonly primary: string;
  readonly followsParent: boolean;
  readonly reasoning: string;
  readonly description: string;
  readonly status: string;
  readonly missing: boolean;
  readonly problem: string;
};
type Page = {
  readonly node: HTMLElement;
  readonly heading: HTMLHeadingElement;
  readonly body: HTMLElement;
  readonly message: HTMLElement;
  readonly opener?: HTMLElement;
  scrollTop: number;
};
type Choice = { readonly id: string; readonly label: string };
type Action = "bind" | "thinking" | "clear-thinking" | "clear-binding";
type Edit = { readonly route: Route; readonly action: Action; readonly value: Binding | null };
type NativeField = "model" | "reasoning" | "description";
type NativeEdit = { readonly action: "create"; readonly description?: string; readonly model?: string } |
  { readonly action: "set"; readonly field: NativeField; readonly value: string | null };

const availabilityText = {
  ready: "", connecting: tr("正在连接 OmO…", "Connecting to OmO…"), offline: tr("OmO 已断开", "OmO is offline"),
  busy: tr("本轮结束后可保存。", "Save after the current turn."), unavailable: tr("路由不可用", "Routes unavailable"),
} as const;
export const canBrowseAcp = (availability: AcpAvailability) => availability === "ready" || availability === "busy";
const actionText = {
  bind: tr("保存 ACP 绑定", "Save ACP binding"), thinking: tr("保存 Thinking", "Save Thinking"),
  "clear-thinking": tr("清除 Thinking", "Clear Thinking"), "clear-binding": tr("清除绑定", "Clear binding"),
} as const;
const adapterDefault = tr("适配器默认", "Adapter default");
const unreported = tr("未报告", "Not reported");
const notBound = tr("未绑定", "Not bound");
const nextRuntime = tr("下次启动 OmO 后生效。", "Applies when OmO next starts.");
const readDeadline = 35_000;
const pageSize = 3;
const portableModel = (id: string) => id.length > 0 && id.length <= 160 && id !== "[redacted]" &&
  !/[\s\p{Cc}\p{Cf}\p{Cs}]/u.test(id);
const routeName = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u;
const reasoningId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
const disabledRoute = () => tr("原生路由已停用或不存在。", "This native route is disabled or missing.");
export const groupName = ({ section }: Pick<Target, "section">) => section === "agents" ? tr("角色", "Role") : tr("分类", "Category");
export const nativeModel = (route: Route) => route.followsParent ? tr("跟随父会话", "Follows parent") : route.primary || unreported;
const bindingModel = (binding: Binding) => binding.model ?? adapterDefault;
export const routeKey = ({ section, name }: Pick<Target, "section" | "name">) => `${section}:${name}`;
export function nativeModelChoices({ models }: Wire) {
  if (!Array.isArray(models)) throw new Error(tr("无法读取原生模型。", "Could not load native models."));
  const choices = new Map<string, string>();
  for (const entry of models) {
    const row = object(entry), provider = str(row.provider), model = str(row.id);
    if (provider && model) choices.set(`${provider}/${model}`, str(row.name));
  }
  return choices;
}
const targetOf = ({ kind, section, name }: Target): Target => ({ kind, section, name });
const sameTarget = (wire: Wire, target: Target) => wire.kind === target.kind && wire.section === target.section && wire.name === target.name;
const sameBinding = (left: Binding | null, right: Binding | null) =>
  left?.backend === right?.backend && left?.model === right?.model && left?.reasoning === right?.reasoning;

function invalidReceipt(): never {
  throw new Error(tr("无法识别原生回执。", "Unrecognized Native receipt."));
}

function bindingFrom(value: unknown): Binding | null {
  if (value == null) return null;
  const { backend, model, reasoning } = object(value);
  if (typeof backend !== "string" || !backend || (model !== null && (typeof model !== "string" || !model)) ||
    (reasoning != null && (typeof reasoning !== "string" || model === null || !reasoningId.test(reasoning)))) return invalidReceipt();
  return { backend, model, ...(typeof reasoning === "string" ? { reasoning } : {}) };
}

export function routeFrom(value: unknown): Route {
  const row = object(value);
  if (row.kind !== "native" || (row.section !== "agents" && row.section !== "categories") ||
    typeof row.name !== "string" || !row.name) return invalidReceipt();
  return {
    kind: row.kind, section: row.section, name: row.name, binding: bindingFrom(row.acpBinding),
    backendEnabled: typeof row.acpBackendEnabled === "boolean" ? row.acpBackendEnabled : undefined,
    primary: str(row.primary), followsParent: typeof row.nativeFollowsParent === "boolean" ? row.nativeFollowsParent : row.followsParent === true,
    reasoning: str(row.reasoning), description: str(row.description), status: str(row.status), missing: row.missing === true,
    problem: row.status === "disabled" || row.missing === true ? disabledRoute() : str(row.acpIncompatibility),
  };
}

export function dagCapability(value: unknown) {
  const { source, model, backend } = object(value);
  if (source === "native" && (model === "route" || model === "native")) return { source, model } as const;
  if (source === "acp" && model === "acp" && typeof backend === "string" && backend.startsWith("external-")) {
    return { source, model, backend } as const;
  }
}

function enabledBackends({ agents }: Wire): readonly Choice[] {
  if (!Array.isArray(agents)) return invalidReceipt();
  const enabled = new Map<string, Choice>();
  for (const entry of agents) {
    const { role, backend, enabled: selectable } = object(entry);
    if (typeof role !== "string" || !role || typeof selectable !== "boolean") return invalidReceipt();
    if (selectable) enabled.set(role, { id: role, label: str(backend) });
  }
  return [...enabled.values()];
}

function choicesFrom(value: unknown, usable: (id: string) => boolean): readonly Choice[] {
  if (!Array.isArray(value)) return [];
  const choices = new Map<string, Choice>();
  for (const entry of value) {
    const { id, label } = object(entry);
    if (typeof id === "string" && usable(id) && !choices.has(id)) choices.set(id, { id, label: str(label) });
  }
  return [...choices.values()];
}

function probeFrom(wire: Wire, route: Route, binding: Binding) {
  const candidate = bindingFrom(wire.acpBinding);
  const health = object(wire.health);
  if (!sameTarget(wire, route) || candidate?.backend !== binding.backend || candidate.model !== binding.model ||
    !["ready", "auth_required", "unsupported", "unavailable"].includes(str(health.status))) return invalidReceipt();
  return {
    status: health.status, model: object(health.model), reasoning: object(health.reasoning),
    modelOverride: wire.supportsModelOverride === true, thinkingOverride: wire.supportsReasoningOverride === true,
  };
}

function probeIssue(status: unknown) {
  switch (status) {
    case "ready": return "";
    case "auth_required": return tr("ACP 后端需要登录。", "ACP backend requires sign-in.");
    case "unsupported": return tr("此 ACP 适配器不支持该探测。", "This ACP adapter does not support the probe.");
    default: return tr("ACP 后端未就绪。", "ACP backend is not ready.");
  }
}

function facts(...entries: readonly (readonly [string, string])[]) {
  const grid = el("dl", "acp-routes__facts small");
  for (const [label, value] of entries) {
    const row = el("div");
    row.append(el("dt", "muted", label), el("dd", "break", value));
    grid.append(row);
  }
  return grid;
}

function routeModels(route: Route, pending = false) {
  const { binding } = route;
  const models = el("dl", "acp-route-models");
  const ordinary = el("div", "acp-route-model"), acp = el("div", "acp-route-model acp-route-model--acp");
  if (!route.primary && !route.followsParent && !route.reasoning) ordinary.classList.add("acp-route-model--empty");
  acp.classList.add(binding ? "acp-route-model--bound" : "acp-route-model--empty");
  ordinary.append(el("dt", "", tr("原生模型", "Native model")), el("dd", "break", nativeModel(route)));
  if (route.reasoning) ordinary.append(el("dd", "acp-route-meta", `Thinking · ${route.reasoning}`));
  acp.append(el("dt", "", tr("ACP 绑定", "ACP binding")), el("dd", "break", binding?.backend ?? notBound));
  if (binding) acp.append(el("dd", "acp-route-meta break", [bindingModel(binding), binding.reasoning].filter(Boolean).join(" · ")));
  if (pending || binding && route.backendEnabled === false || route.status === "disabled" || route.missing) {
    acp.append(el("dd", "acp-route-meta", pending ? tr("待重启", "Pending restart") : tr("已停用", "Disabled")));
  }
  models.append(ordinary, acp);
  return models;
}

export function createAcpRoutes(host: HTMLElement, options: AcpEditorOptions & {
  readonly readOptions?: (signal: AbortSignal) => Promise<Wire>;
  readonly agentsHeading?: HTMLElement;
  readonly onRouteChanged?: (route: Route, bindingChanged: boolean) => void;
  readonly pendingRoute?: (key: string) => boolean;
}) {
  const root = el("div", "stack stack--tight acp-routes");
  const availability = el("p", "notice small");
  availability.setAttribute("role", "status");
  const routeSelect = el("select"), switcher = field(tr("正在编辑的路由", "Editing route"), routeSelect);
  switcher.classList.add("acp-route-switch");
  switcher.hidden = true;
  const agentsJump = options.agentsHeading && button(tr("跳到 ACP 代理", "Jump to ACP agents"), () => {
    options.agentsHeading?.focus({ preventScroll: true });
    options.agentsHeading?.scrollIntoView({ block: "start" });
  }, "button--quiet small acp-route-agents");
  root.append(availability);
  if (agentsJump) root.append(agentsJump);
  root.append(switcher);
  const pages: Page[] = [];
  const routes = new Map<string, Route>();
  let updateList: (() => void) | undefined;
  let request: AbortController | undefined;
  let modelRead: AbortController | undefined;
  let deferredRead: (() => void) | undefined;
  let writing: Page | undefined;
  let selectedKey = "";
  const current = () => pages.at(-1);
  const scroll = () => host.closest<HTMLElement>("#details-scroll");
  const available = (mode: "browse" | "write" = "browse") => !writing && !request &&
    (mode === "write" ? options.availability() === "ready" : canBrowseAcp(options.availability()));

  function sync() {
    if (!current()) return;
    const state = options.availability();
    if (agentsJump) agentsJump.hidden = pages.length > 1;
    notice(availability, state === "busy" && !current()?.body.querySelector('[data-acp-request="write"]') ? "" : availabilityText[state]);
    routeSelect.disabled = Boolean(writing) || !canBrowseAcp(state);
    for (const control of root.querySelectorAll<HTMLButtonElement>("[data-acp-request]")) {
      control.setAttribute("aria-disabled", String(!available(control.dataset.acpRequest === "write" ? "write" : "browse")));
    }
    for (const control of root.querySelectorAll<HTMLButtonElement>("[data-acp-back]")) {
      control.setAttribute("aria-disabled", String(Boolean(writing)));
    }
    if (available()) deferredRead?.();
  }

  function report(page: Page, value = "", tone: "error" | "success" | "loading" = "loading") {
    page.message.classList.toggle("error", tone === "error");
    page.message.classList.toggle("acp-routes__success", tone === "success");
    notice(page.message, value);
  }

  function remote(label: string, run: () => void, variant = "", mode: "browse" | "write" = "browse") {
    const control = button(label, () => { if (current()?.node.contains(control) && available(mode)) run(); }, variant);
    control.dataset.acpRequest = mode;
    return control;
  }

  function cancelRead() {
    const pending = request;
    request = undefined;
    deferredRead = undefined;
    pending?.abort();
    modelRead?.abort();
    modelRead = undefined;
  }

  function back() {
    const page = current(), prior = pages.at(-2);
    if (writing || !page || !prior) return;
    cancelRead();
    pages.pop();
    page.node.remove();
    prior.node.hidden = false;
    if (pages.length === 1) {
      selectedKey = "";
      switcher.hidden = true;
    }
    const viewport = scroll();
    if (viewport) viewport.scrollTop = prior.scrollTop;
    const key = page.opener?.dataset.acpChoice;
    const replacement = key === undefined ? undefined :
      [...prior.body.querySelectorAll<HTMLElement>("[data-acp-choice]")].find(control => control.dataset.acpChoice === key);
    const focus = page.opener?.isConnected ? page.opener : replacement ?? prior.body.querySelector("input") ?? prior.heading;
    focus.focus({ preventScroll: true });
    focus.scrollIntoView({ block: "nearest" });
    sync();
  }

  function enter(title: string, { context = "", opener, confirmation = false }: {
    readonly context?: string; readonly opener?: HTMLElement; readonly confirmation?: boolean;
  } = {}): Page {
    const prior = current(), viewport = scroll();
    if (prior) { prior.scrollTop = viewport?.scrollTop ?? 0; prior.node.hidden = true; }
    const node = el("section", "stack acp-routes__page");
    const header = el("header", "acp-routes__header");
    const goBack = prior && !confirmation ? button(tr("← 返回", "← Back"), back, "button--quiet acp-routes__back") : undefined;
    if (goBack) { goBack.dataset.acpBack = ""; header.append(goBack); }
    const heading = el("h3", "acp-routes__title", title);
    heading.tabIndex = -1;
    if (title) header.append(heading);
    if (context) header.append(el("p", "small muted break acp-routes__context", context));
    const message = el("p", "notice small");
    message.hidden = true;
    message.setAttribute("role", "status");
    const body = el("div", `stack acp-routes__body${prior ? "" : " stack--tight"}`);
    if (title) node.append(header);
    node.append(message, body);
    if (!prior) node.classList.add("stack--tight");
    root.append(node);
    const page = { node, heading, body, message, opener, scrollTop: 0 };
    pages.push(page);
    if (prior) {
      heading.focus({ preventScroll: true });
      (switcher.hidden ? header : switcher).scrollIntoView({ block: "nearest" });
    }
    sync();
    return page;
  }

  function read(page: Page, spec: { readonly input: Wire; readonly surface?: "backends"; readonly progress: string },
    apply: (result: Wire) => void) {
    const start = () => {
      if (current() !== page || !available()) return;
      deferredRead = undefined;
      if (page.body.contains(document.activeElement)) page.heading.focus({ preventScroll: true });
      page.body.replaceChildren();
      const controller = request = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(readDeadline)]);
      report(page, spec.progress);
      sync();
      const live = () => current() === page && request === controller;
      const fail = (error: unknown) => {
        if (!live()) return;
        request = undefined;
        report(page, errorText(error), "error");
        page.body.replaceChildren(remote(tr("重试", "Retry"), start, "acp-routes__back"));
        sync();
      };
      signal.addEventListener("abort", () => fail(signal.reason), { once: true });
      void (async () => {
        try {
          const result = await options.request(spec.surface ?? "routes", spec.input, signal);
          if (!live()) return;
          report(page);
          apply(result);
          request = undefined;
          sync();
        } catch (error) { fail(error); }
      })();
    };
    if (available()) start();
    else deferredRead = start;
  }

  type Row = { readonly title: string; readonly detail?: string; readonly badge?: string; readonly key?: string;
    readonly search?: string; readonly run: (opener: HTMLElement) => void };
  function searchable(page: Page, label: string, empty: string, rows: () => readonly Row[]) {
    const input = el("input");
    input.type = "search";
    const list = el("ul", "stack stack--tight acp-routes__rows");
    const noMatches = el("p", "small muted");
    noMatches.setAttribute("role", "status");
    const render = () => {
      const terms = input.value.trim().toLocaleLowerCase().split(/\s+/u);
      const all = rows();
      const matching = all.filter(row => {
        const index = [row.title, row.badge, row.detail, row.search].join(" ").toLocaleLowerCase();
        return terms.every(term => index.includes(term));
      });
      list.replaceChildren(...matching.map(row => {
        const item = el("li");
        const choice = remote(row.title, () => row.run(choice), "acp-routes__row");
        if (row.key !== undefined) choice.dataset.acpChoice = row.key;
        if (row.badge) choice.append(el("span", "acp-routes__badge", row.badge));
        if (row.detail) choice.append(el("span", "small muted acp-routes__subtitle", row.detail));
        item.append(choice);
        return item;
      }));
      notice(noMatches, matching.length ? "" : all.length ? tr("没有匹配项。", "No matches.") : empty);
      sync();
    };
    input.addEventListener("input", render);
    page.body.append(field(label, input), list, noMatches);
    render();
    return render;
  }

  const rowFor = ({ id, label }: Choice, run: Row["run"], badge = ""): Row =>
    ({ title: id, detail: label && label !== id ? label : undefined, badge, run });

  function browse() {
    const page = enter("");
    read(page, { input: { action: "list", kind: "native" }, progress: tr("正在读取路由…", "Loading routes…") }, wire => {
      if (!Array.isArray(wire.routes)) return invalidReceipt();
      for (const route of wire.routes.map(routeFrom)) routes.set(routeKey(route), route);
      const search = el("input"), tools = el("div", "acp-route-tools"), count = el("p", "small muted acp-route-count");
      const list = el("ul", "acp-route-ledger");
      const pagesBar = el("nav", "acp-route-pages");
      pagesBar.setAttribute("aria-label", tr("路由分页", "Route pages"));
      let index = 0;
      const changePage = (delta: number) => {
        const control = delta < 0 ? prev : next;
        if (control.getAttribute("aria-disabled") === "true") return;
        index += delta;
        render();
      };
      const prev = button(tr("上页", "Prev"), () => changePage(-1), "button--quiet small");
      const next = button(tr("下页", "Next"), () => changePage(1), "button--quiet small");
      prev.setAttribute("aria-label", tr("上一页路由", "Previous route page"));
      next.setAttribute("aria-label", tr("下一页路由", "Next route page"));
      pagesBar.append(count, prev, next);
      const create = remote(tr("新建路由", "New route"), () => nativeEditor(create), "button--primary small");
      search.type = "search";
      search.placeholder = tr("筛选路由", "Filter routes");
      search.setAttribute("aria-label", tr("搜索角色或分类", "Search roles or categories"));
      count.setAttribute("role", "status");
      tools.append(search, create);
      page.body.append(tools, list, pagesBar);
      const render = () => {
        const terms = search.value.trim().toLocaleLowerCase().split(/\s+/u);
        const matched = orderedRoutes().filter(route => {
          const index = [route.name, groupName(route), nativeModel(route), route.binding?.backend, route.binding?.model].join(" ").toLocaleLowerCase();
          return terms.every(term => index.includes(term));
        });
        const lastPage = Math.max(0, Math.ceil(matched.length / pageSize) - 1);
        index = Math.min(lastPage, Math.max(0, index));
        const start = index * pageSize, end = Math.min(start + pageSize, matched.length);
        const range = lastPage ? `${start + 1}–${end} / ${matched.length}` : String(matched.length);
        const countLabel = routes.size ? (matched.length ? tr(`${range} 项路由`, `${range} routes`) : tr("没有匹配项。", "No matches."))
          : tr("未报告原生角色或分类。", "No native routes reported.");
        notice(count, wire.truncated === true ? `${countLabel} · ${tr("仅部分结果", "Partial results")}` : countLabel);
        prev.hidden = next.hidden = !lastPage;
        prev.setAttribute("aria-disabled", String(index === 0));
        next.setAttribute("aria-disabled", String(index === lastPage));
        list.replaceChildren(...matched.slice(start, end).map(route => {
          const key = routeKey(route), item = el("li", "acp-route-ledger__row");
          item.dataset.routeKey = key;
          const identity = el("div", "row acp-route-ledger__identity");
          const group = groupName(route);
          const edit = remote(tr("编辑", "Edit"), () => showRoute(route, edit), "button--quiet small acp-route-edit");
          edit.dataset.acpChoice = key;
          edit.setAttribute("aria-label", tr(`编辑 ${route.name}（${group}）`, `Edit ${route.name} (${group})`));
          identity.append(el("strong", "break", route.name), el("span", "acp-routes__badge", group));
          item.append(identity, edit, routeModels(route, options.pendingRoute?.(key)));
          return item;
        }));
        sync();
      };
      search.addEventListener("input", () => { index = 0; render(); });
      updateList = render;
      render();
    });
  }

  function orderedRoutes() {
    const priority = (route: Route) => route.binding ? 2 : route.primary || route.reasoning || route.followsParent ? 1 : 0;
    return [...routes.values()].sort((left, right) => priority(right) - priority(left));
  }

  function renderRouteSelect() {
    routeSelect.replaceChildren(...orderedRoutes().map(route => option(`${route.name} · ${groupName(route)}`, routeKey(route))));
    routeSelect.value = selectedKey;
    routeSelect.title = routeSelect.selectedOptions[0]?.text ?? "";
  }

  routeSelect.addEventListener("change", () => {
    const [directory, detail] = pages;
    const target = routes.get(routeSelect.value);
    if (!directory || !detail?.opener || !target || writing || !canBrowseAcp(options.availability())) {
      routeSelect.value = selectedKey;
      return;
    }
    const directoryScroll = directory.scrollTop;
    cancelRead();
    for (const page of pages.splice(1)) page.node.remove();
    showRoute(target, detail.opener);
    directory.scrollTop = directoryScroll;
    routeSelect.focus({ preventScroll: true });
  });

  function showRoute(target: Route, opener: HTMLElement) {
    selectedKey = routeKey(target);
    renderRouteSelect();
    switcher.hidden = false;
    const page = enter(target.name, { context: groupName(target), opener });
    read(page, { input: { action: "show", ...targetOf(target) }, progress: tr("正在读取已保存设置…", "Loading saved settings…") }, wire => {
      if (!sameTarget(wire, target)) return invalidReceipt();
      const route = routeFrom(wire);
      routes.set(routeKey(route), route);
      detail(page, route);
    });
  }

  function detail(page: Page, route: Route) {
    const { binding } = route;
    page.body.replaceChildren();
    const saved = el("section", "panel stack stack--tight acp-routes__saved");
    saved.append(el("h4", "", tr("已保存", "Saved configuration")), facts(
      [tr("原生模型", "Native model"), nativeModel(route)],
      [tr("原生 Thinking", "Native Thinking"), route.reasoning || unreported],
      [tr("ACP 后端", "ACP backend"), binding?.backend ?? notBound],
      ...(binding ? [[tr("ACP 模型", "ACP model"), bindingModel(binding)], ["ACP Thinking", binding.reasoning ?? adapterDefault]] as const : []),
    ));
    if (route.description) saved.append(el("p", "small muted break", route.description));
    page.body.append(saved);
    if (route.problem) page.body.append(el("p", "notice warning small", route.problem));
    if (binding && route.backendEnabled === false) {
      page.body.append(el("p", "notice warning small", tr("已绑定后端已停用；不会回退到原生模型。", "Saved backend is disabled; it will not fall back to the native model.")));
    }

    if (!route.missing && route.status !== "disabled") {
      const fields = el("div", "row");
      function edit(label: string, field: NativeField) {
        const action = remote(label, () => nativeEditor(action, { route, field }), field === "model" ? "small acp-routes__native-model-action" : "small");
        fields.append(action);
      }
      if (!route.followsParent) {
        edit(tr("编辑原生模型", "Edit native model"), "model");
        edit(tr("编辑原生 Thinking", "Edit native Thinking"), "reasoning");
      }
      edit(tr("编辑描述", "Edit description"), "description");
      page.body.append(fields);
    }
    const actions = el("div", "row");
    if (!route.problem) {
      const choose = remote(tr("选择 ACP 后端", "Choose ACP backend"), () => pickBackend(route, choose), "button--primary");
      actions.append(choose);
      if (binding?.model && route.backendEnabled === true) {
        const thinking = remote(tr("更改 Thinking", "Change Thinking"), () => pickThinking({ route, value: binding, action: "thinking" }, thinking));
        actions.append(thinking);
      }
    }
    if (binding?.reasoning) {
      const clear = remote(actionText["clear-thinking"], () => confirm({ route, action: "clear-thinking", value: { backend: binding.backend, model: binding.model } }, clear));
      actions.append(clear);
    }
    if (binding) {
      const clear = remote(actionText["clear-binding"], () => confirm({ route, action: "clear-binding", value: null }, clear), "button--danger");
      actions.append(clear);
    }
    if (actions.childElementCount) page.body.append(actions);
    sync();
  }

  function nativeEditor(opener: HTMLElement, edit?: { readonly route: Route; readonly field: NativeField }) {
    const modelLabel = tr("原生模型 ID", "Native model ID"), thinkingLabel = tr("原生 Thinking", "Native Thinking");
    const descriptionLabel = tr("描述", "Description");
    const page = enter(edit ? opener.textContent || tr("编辑路由", "Edit route") : tr("新建路由", "New route"),
      { opener, context: edit ? `${groupName(edit.route)} · ${edit.route.name}` : "" });
    const form = el("form", "acp-routes__editor"), controls = el("fieldset", "stack stack--tight acp-editor-fields");
    form.append(controls);
    const section = el("select"), name = el("input"), model = el("input"), reasoning = el("input"), description = el("textarea");
    section.append(option(tr("角色", "Role"), "agents"), option(tr("分类", "Category"), "categories"));
    name.maxLength = 80; name.required = true; name.pattern = "[A-Za-z0-9][A-Za-z0-9_.\\-]{0,79}";
    model.maxLength = 160; model.dir = "ltr"; model.spellcheck = false;
    reasoning.maxLength = 64; reasoning.dir = "ltr"; reasoning.spellcheck = false;
    description.maxLength = 4096; description.rows = 3;
    if (!edit) {
      controls.append(field(tr("类型", "Type"), section), field(tr("名称", "Name"), name), field(descriptionLabel, description),
        nativeCatalogue(page, model, modelLabel));
      controls.append(el("p", "small muted", nextRuntime));
    } else {
      const { route, field: key } = edit;
      switch (key) {
        case "model": model.required = true; controls.append(nativeCatalogue(page, model, modelLabel, route)); break;
        case "reasoning": reasoning.value = route.reasoning; reasoning.required = true; controls.append(field(thinkingLabel, reasoning)); break;
        case "description": description.value = route.description; controls.append(field(descriptionLabel, description)); break;
      }
    }
    const submit = el("button", "button button--primary", edit ? tr("保存修改", "Save changes") : tr("创建路由", "Create route"));
    submit.type = "submit";
    submit.dataset.acpRequest = "write";
    const actions = el("div", "row");
    actions.append(submit);
    controls.append(actions);
    const fieldValue = (key: NativeField) => key === "model" ? model.value.trim() : key === "reasoning" ? reasoning.value.trim() : description.value.trim();
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (current() !== page || !available("write")) return;
      const modelId = model.value.trim(), nativeDescription = description.value.trim();
      if ((modelId && !portableModel(modelId)) || (edit?.field === "model" && !modelId)) {
        const manual = model.closest("details");
        if (manual) { manual.open = true; model.disabled = false; }
        report(page, tr("输入有效的原生模型 ID。", "Enter a valid native model ID."), "error"); model.focus(); return;
      }
      if (edit?.field === "reasoning" && !reasoningId.test(reasoning.value.trim())) {
        report(page, tr("输入有效的 Thinking 档位。", "Enter a valid Thinking level."), "error"); reasoning.focus(); return;
      }
      if (nativeDescription.includes("\0")) {
        report(page, tr("输入有效的描述。", "Enter a valid description."), "error"); description.focus(); return;
      }
      if (edit) void saveNative(page, controls, targetOf(edit.route), { action: "set", field: edit.field, value: fieldValue(edit.field) || null });
      else if ((section.value === "agents" || section.value === "categories") && routeName.test(name.value)) {
        void saveNative(page, controls, { kind: "native", section: section.value, name: name.value }, { action: "create",
          ...(nativeDescription ? { description: nativeDescription } : {}), ...(modelId ? { model: modelId } : {}) });
      }
    });
    page.body.append(form);
    sync();
  }

  function nativeCatalogue(page: Page, manual: HTMLInputElement, label: string, route?: Route) {
    const wrap = el("div", "stack stack--tight acp-native-model"), select = el("select"), feedback = el("p", "notice small");
    const result = el("div", "acp-native-model__result");
    const modelId = el("p", "small muted break");
    const disclosure = el("details", "acp-native-model__manual");
    const retry = button(tr("重试", "Retry"), () => load(), "button--quiet small");
    const currentId = route?.primary || "";
    const composeLabel = tr("原生模型目录", "Native model catalog");
    const catalog = field(composeLabel, select);
    manual.value = currentId;
    manual.autocomplete = "off";
    manual.disabled = true;
    select.dir = "ltr";
    select.append(option(currentId ? tr(`${currentId} · 已保存`, `${currentId} · Saved`) : tr("选择模型", "Choose a model"), currentId));
    select.disabled = true;
    select.title = currentId;
    retry.hidden = feedback.hidden = true;
    feedback.setAttribute("role", "status");
    disclosure.append(el("summary", "", tr("手动输入模型 ID", "Enter model ID manually")), field(label, manual));
    if (route) wrap.append(facts([tr("当前原生模型", "Current native model"), nativeModel(route)]));
    modelId.hidden = true;
    result.append(feedback, retry);
    wrap.append(catalog, modelId, result, disclosure);
    if (!options.readOptions) {
      catalog.hidden = result.hidden = true;
      disclosure.open = true;
      manual.disabled = false;
    }
    const chosen = () => {
      select.title = select.value;
      notice(modelId, !disclosure.open && select.value !== currentId ? select.value : "");
      if (!disclosure.open) manual.value = select.value;
    };
    const syncControls = () => {
      manual.disabled = !disclosure.open;
      select.disabled = disclosure.open || select.options.length < 2;
    };
    select.addEventListener("change", chosen);
    disclosure.addEventListener("toggle", () => {
      chosen();
      syncControls();
    });
    disclosure.addEventListener("click", event => { if (writing && event.target instanceof HTMLElement && event.target.closest("summary")) event.preventDefault(); });

    function load() {
      const read = options.readOptions;
      if (!read || current() !== page || modelRead || writing || !canBrowseAcp(options.availability())) return;
      const controller = modelRead = new AbortController();
      const live = () => current() === page && modelRead === controller && !controller.signal.aborted;
      notice(feedback, tr("正在读取模型…", "Loading models…"));
      feedback.classList.remove("error");
      retry.hidden = true;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(readDeadline)]);
      void read(signal).then(result => {
        if (!live()) return;
        const choices = nativeModelChoices(result);
        choices.delete(currentId);
        const models = [...choices].filter(([id]) => portableModel(id) && !id.startsWith("acp:") && !id.startsWith("external-task/"));
        for (const [id, name] of models) select.append(option(name && name !== id ? `${name} · ${id}` : id, id));
        syncControls();
        notice(feedback, models.length ? tr(`${models.length} 个可选模型`, `${models.length} selectable ${models.length === 1 ? "model" : "models"}`) :
          tr("没有其他模型。", "No other models."));
      }).catch(() => {
        if (!live()) return;
        feedback.classList.add("error");
        notice(feedback, tr("无法读取原生模型。", "Could not load native models."));
        retry.hidden = false;
      }).finally(() => { if (modelRead === controller) modelRead = undefined; });
    }
    if (options.readOptions) {
      const start = () => { deferredRead = undefined; load(); };
      if (canBrowseAcp(options.availability())) start();
      else deferredRead = start;
    }
    return wrap;
  }

  async function saveNative(page: Page, controls: HTMLFieldSetElement, target: Target, change: NativeEdit) {
    writing = page;
    controls.disabled = true;
    report(page, tr("正在保存…", "Saving…"));
    sync();
    try {
      const receipt = await options.request("routes", { ...target, ...change, confirm: true });
      if (current() !== page) return;
      if (!sameTarget(receipt, target) || receipt.scope !== "user_config" || typeof receipt.changed !== "boolean") return invalidReceipt();
      if (change.action === "create") {
        if (receipt.changed !== true || receipt.restartRequired !== true) return invalidReceipt();
        cancelRead();
        page.body.replaceChildren(facts([groupName(target), target.name]));
        report(page, tr("已创建 · 下次启动 OmO 生效", "Created · next OmO runtime"), "success");
        page.heading.focus({ preventScroll: true });
        return;
      }
      if (receipt.field !== change.field || (change.field === "description" ? receipt.value !== null && typeof receipt.value !== "string"
        : receipt.value !== change.value)) return invalidReceipt();
      const route = routes.get(routeKey(target)), previous = pages.at(-2);
      if (!route || !previous) return invalidReceipt();
      cancelRead();
      const updated = change.field === "model" ? { ...route, primary: str(receipt.value) }
        : { ...route, [change.field]: str(receipt.value) };
      routes.set(routeKey(target), updated);
      options.onRouteChanged?.(updated, false);
      updateList?.();
      pages.pop();
      page.node.remove();
      previous.node.hidden = false;
      detail(previous, updated);
      report(previous, receipt.changed ? tr("已保存", "Saved") : tr("已保存设置未变更", "Saved configuration unchanged"), "success");
      previous.heading.focus({ preventScroll: true });
      previous.heading.scrollIntoView({ block: "nearest" });
    } catch (error) {
      if (current() === page) report(page, tr(`未确认保存：${errorText(error)}`, `Save not confirmed: ${errorText(error)}`), "error");
    } finally {
      controls.disabled = false;
      writing = undefined;
      sync();
    }
  }

  function pickBackend(route: Route, opener: HTMLElement) {
    const page = enter(tr("选择 ACP 后端", "Choose ACP backend"), { context: route.name, opener });
    read(page, { surface: "backends", input: { action: "list" }, progress: tr("正在读取后端…", "Loading backends…") }, wire => {
      const backends = enabledBackends(wire);
      searchable(page, tr("搜索后端", "Search backends"), tr("没有已启用的 ACP 后端。", "No enabled ACP backends."), () =>
        backends.map(backend => rowFor(backend, button => pickModel(route, backend.id, button),
          backend.id === route.binding?.backend ? tr("已保存", "Saved") : "")));
    });
  }

  function pickModel(route: Route, backend: string, opener: HTMLElement) {
    const page = enter(tr("选择 ACP 模型", "Choose ACP model"), { context: `${route.name} · ${backend}`, opener });
    const value = { backend, model: null };
    read(page, { input: { action: "probe", ...targetOf(route), backend }, progress: tr("正在探测后端…", "Probing backend…") }, wire => {
      const probe = probeFrom(wire, route, value);
      const issue = probeIssue(probe.status);
      if (issue) throw new Error(issue);
      const selected = str(probe.model.selected);
      const models = probe.modelOverride ? choicesFrom(probe.model.choices, portableModel) : [];
      page.body.append(facts([tr("适配器报告", "Adapter reported"), selected || unreported]));
      const useDefault = remote(adapterDefault, () => confirm({ route, value, action: "bind" }, useDefault), "acp-routes__row");
      if (route.binding?.backend === backend && route.binding.model === null) {
        useDefault.append(el("span", "acp-routes__badge", tr("已保存", "Saved")));
      }
      page.body.append(useDefault);
      if (!models.length) page.body.append(el("p", "small muted", probe.modelOverride
        ? tr("没有可选的已公布模型。", "No selectable advertised models.")
        : tr("此适配器不支持选择模型。", "This adapter does not support model overrides.")));
      else searchable(page, tr("搜索模型", "Search models"), "", () => models.map(model => rowFor(model, button => {
        const candidate = { backend, model: model.id };
        const edit = { route, value: candidate, action: "bind" } as const;
        if (probe.thinkingOverride) pickThinking(edit, button);
        else confirm(edit, button);
      }, backend === route.binding?.backend && model.id === route.binding.model ? tr("已保存", "Saved") : "")));
    });
  }

  function pickThinking(edit: Edit & { readonly value: Binding }, opener: HTMLElement) {
    const { route, value, action } = edit;
    const { backend, model } = value;
    if (model === null) return;
    const page = enter(tr("选择 ACP Thinking", "Choose ACP Thinking"), { context: `${route.name} · ${backend} / ${model}`, opener });
    const selected = route.binding?.backend === backend && route.binding.model === model ? route.binding.reasoning : undefined;
    read(page, { input: { action: "probe", ...targetOf(route), backend, model }, progress: tr("正在探测指定模型的 Thinking…", "Probing Thinking for the selected model…") }, wire => {
      const probe = probeFrom(wire, route, value);
      const choices = choicesFrom(probe.reasoning.choices, id => reasoningId.test(id));
      const issue = probeIssue(probe.status) || (!probe.thinkingOverride ? tr("此适配器不支持覆盖 Thinking。", "This adapter does not support Thinking overrides.")
        : probe.model.selected !== model ? tr("适配器未确认所选模型。", "Adapter did not confirm the selected model.")
        : !choices.length ? tr("此模型未公布 Thinking 档位。", "This model did not advertise Thinking levels.") : "");
      const savedThinking = [tr("已保存 Thinking", "Saved Thinking"), selected ?? (action === "bind" ? tr("无此模型的覆盖", "No override for this model") : adapterDefault)] as const;
      const defaultValue = { backend, model };
      if (issue) {
        report(page, issue, probe.status === "ready" ? "loading" : "error");
        page.body.append(facts(savedThinking));
        if (action === "bind") {
          const next = remote(tr("不设置 Thinking，继续", "Continue without Thinking"), () => confirm({ route, action, value: defaultValue }, next));
          page.body.append(next);
        }
        return;
      }
      page.body.append(facts(savedThinking, [tr("适配器报告", "Adapter reported"), str(probe.reasoning.selected) || unreported]));
      const useDefault = remote(adapterDefault, () => confirm({ route, action, value: defaultValue }, useDefault), "acp-routes__row");
      page.body.append(useDefault);
      const list = el("ul", "stack stack--tight acp-routes__rows");
      for (const choice of choices) {
        const row = el("li");
        const select = remote(choice.id, () => confirm({ route, action, value: { ...defaultValue, reasoning: choice.id } }, select), "acp-routes__row");
        if (choice.id === selected) select.append(el("span", "acp-routes__badge", tr("已保存", "Saved")));
        if (choice.label && choice.label !== choice.id) select.append(el("span", "small muted acp-routes__subtitle", choice.label));
        row.append(select);
        list.append(row);
      }
      page.body.append(list);
    });
  }

  function confirm(edit: Edit, opener: HTMLElement) {
    const { route, value, action } = edit;
    if (sameBinding(route.binding, value)) {
      const page = current();
      if (page) report(page, tr("已保存此设置。", "Already saved."));
      return;
    }
    const page = enter(actionText[action], { context: `${groupName(route)} · ${route.name}`, opener, confirmation: true });
    const destructive = action === "clear-binding";
    page.body.append(value ? facts([tr("后端", "Backend"), value.backend], [tr("模型", "Model"), bindingModel(value)], ["Thinking", value.reasoning ?? adapterDefault])
      : el("p", "small", tr(`清除 ${route.binding?.backend ?? "ACP"} 的已保存绑定。`, `Remove the saved binding to ${route.binding?.backend ?? "ACP"}.`)));
    page.body.append(el("p", "small muted", nextRuntime));
    const actions = el("div", "row");
    const cancel = button(tr("取消", "Cancel"), back, "button--quiet");
    cancel.dataset.acpBack = "";
    const apply = remote(tr("确认", "Confirm"), () => void save(page, edit), destructive ? "button--danger" : "button--primary", "write");
    actions.append(cancel, apply);
    page.body.append(actions);
    sync();
  }

  async function save(page: Page, { route, value }: Edit) {
    writing = page;
    report(page, tr("正在保存…", "Saving…"));
    sync();
    try {
      const receipt = await options.request("routes", { action: "set", ...targetOf(route), field: "acpBinding", value, confirm: true });
      if (current() !== page) return;
      if (!sameTarget(receipt, route) || typeof receipt.changed !== "boolean" || !Object.hasOwn(receipt, "acpBinding")) return invalidReceipt();
      const binding = bindingFrom(receipt.acpBinding);
      if (!sameBinding(binding, value)) return invalidReceipt();
      const updated = { ...route, binding, backendEnabled: binding === null ? undefined
        : binding.backend === route.binding?.backend ? route.backendEnabled : true };
      routes.set(routeKey(route), updated);
      options.onRouteChanged?.(updated, receipt.changed);
      updateList?.();
      for (const view of pages.splice(2)) view.node.remove();
      const selected = current();
      if (selected) {
        selected.node.hidden = false;
        const viewport = scroll();
        if (viewport) viewport.scrollTop = selected.scrollTop;
        detail(selected, updated);
        report(selected, receipt.changed ? tr("已保存 · 下次启动 OmO 生效", "Saved · next OmO runtime") : tr("已保存设置未变更", "Saved configuration unchanged"), "success");
        selected.heading.focus({ preventScroll: true });
        selected.heading.scrollIntoView({ block: "nearest" });
      }
    } catch (error) {
      if (current() === page) report(page, tr(`未确认保存：${errorText(error)}`, `Save not confirmed: ${errorText(error)}`), "error");
    } finally { writing = undefined; sync(); }
  }

  root.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.isComposing) return;
    const input = event.target;
    if (input instanceof HTMLInputElement && input.type === "search" && input.value) {
      input.value = "";
      input.dispatchEvent(new Event("input"));
    } else if (pages.length > 1) back();
    else return;
    event.preventDefault();
    event.stopPropagation();
  });

  return {
    open() {
      if (!pages.length) { host.replaceChildren(root); browse(); }
      else sync();
    },
    close() {
      cancelRead();
      pages.splice(0).forEach(page => page.node.remove());
      routes.clear();
      selectedKey = "";
      switcher.hidden = true;
      updateList = undefined;
      host.replaceChildren();
    },
    sync,
  };
}
