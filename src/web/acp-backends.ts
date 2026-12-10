// allow: SIZE_OK — one scoped list/detail workflow; the host owns only its lifecycle and transport.
import { button, el, field, list, notice, object, str } from "./dom.ts";
import type { Wire } from "./dom.ts";
import { tr } from "./locale.ts";

type Availability = "ready" | "connecting" | "offline" | "busy" | "unavailable";
type Options = {
  readonly send: (invocation: "/acp-model" | "/subagent-model", input: Wire, signal?: AbortSignal) => Promise<Wire>;
  readonly availability: () => Availability;
  readonly insertRef: (ref: string) => boolean;
  readonly selectionOnly?: boolean;
};
type Saved = { readonly enabled: boolean; readonly managed: boolean; readonly managedModel: string | null };
type Backend = Saved & { readonly role: string; readonly boundRoles: readonly string[]; readonly boundCategories: readonly string[] };
type Report = { readonly status: string; readonly selected: string; readonly verification?: string; readonly count: number };
type Model = { readonly id: string; readonly label: string; readonly ref: string; readonly dispatchable: boolean; readonly reason: string };
type Catalogue = {
  readonly role: string; readonly report: Report; readonly models: readonly Model[]; readonly writable: boolean;
};
type Change = { readonly action: "disable" | "enable" } | { readonly action: "set"; readonly model: string | null };
type Effect = Change | { readonly action: "health"; readonly run: () => void };

const rolePattern = /^external-[a-z0-9][a-z0-9-]*$/;
const portableModel = (id: string) => id !== "[redacted]" && id.length > 0 && id.length <= 160 && !/[\s\p{Cc}\p{Cf}\p{Cs}]/u.test(id);
const adapterDefault = tr("适配器默认", "Adapter default");
const setupManifest = tr("用 ACP 清单启动 Native：OMO_EXTERNAL_SUBAGENTS_MANIFEST。",
  "Start Native with an ACP manifest: OMO_EXTERNAL_SUBAGENTS_MANIFEST.");
const waiting: Record<Exclude<Availability, "ready">, string> = {
  connecting: tr("正在连接 Native…", "Connecting to Native…"), offline: tr("Native 已断开。", "Native is offline."),
  busy: tr("本轮结束后可操作。", "Available after the current turn."), unavailable: tr("当前会话不可用。", "Current session unavailable."),
};
const statuses = new Map([
  ["ready", tr("就绪", "Ready")], ["auth_required", tr("需要登录后端", "Backend sign-in required")],
  ["unsupported", tr("不支持预检", "Preflight unsupported")], ["unavailable", tr("后端不可用", "Backend unavailable")],
]);
const modelReasons = new Map([
  ["backend_disabled", tr("后端已停用", "Backend disabled")], ["override_unsupported", tr("只读通告", "Advertised only")],
  ["non_portable_model_id", tr("模型 ID 不可派发", "Model ID cannot be dispatched")],
]);
const failures = new Map([
  ["manifest_unavailable", tr("ACP 清单无法读取或无效。", "The ACP manifest could not be read or is invalid.")],
  ["config_changed", tr("清单已变化，未保存。请重新打开后端列表。", "Manifest changed; nothing was saved. Reopen the backend list.")],
  ["config_busy", tr("另有设置正在保存。", "Another change is being saved.")],
  ["unknown_role", tr("清单中已无此后端。", "This backend is no longer in the manifest.")],
  ["external_auth_required", tr("后端需要登录，未保存。", "Backend sign-in required; nothing was saved.")],
  ["external_model_read_only", tr("此后端的默认模型只读。", "This backend’s default model is read-only.")],
  ["external_model_unconfirmed", tr("后端未确认此模型，未保存。", "The backend could not confirm this model; nothing was saved.")],
]);

function saved({ enabled, managed, managedModel }: Wire): Saved | undefined {
  if (typeof enabled === "boolean" && typeof managed === "boolean" && (managedModel === null || typeof managedModel === "string")) {
    return { enabled, managed, managedModel };
  }
}

function manifestRows(data: Wire) {
  if (!Array.isArray(data.agents)) return;
  const rows = new Map<string, Backend>();
  for (const value of list(data.agents)) {
    const row = object(value), role = str(row.role), state = saved(row);
    if (!rolePattern.test(role) || !state || rows.has(role)) return;
    rows.set(role, { role, ...state, boundRoles: list(row.boundRoles).map(str).filter(Boolean),
      boundCategories: list(row.boundCategories).map(str).filter(Boolean) });
  }
  return rows;
}

function catalogue(row: Wire): Catalogue | undefined {
  const role = str(row.role), status = str(row.status), selected = str(row.selected);
  if (!rolePattern.test(role) || !status || typeof row.enabled !== "boolean" || !Array.isArray(row.models)) return;
  const models = list(row.models).map(value => {
    const model = object(value), id = str(model.id), label = str(model.label) || id;
    const ref = portableModel(id) && model.ref === `acp:${role}/${id}` ? model.ref : "";
    return { id, label, ref, dispatchable: Boolean(ref && row.enabled && status === "ready" && model.selectable === true), reason: str(model.reason) };
  });
  return { role, report: { status, selected, count: models.length }, models, writable: status === "ready" && row.supportsModelOverride === true };
}

function liveStatus(className: string) {
  const node = el("p", className);
  node.setAttribute("role", "status");
  node.hidden = true;
  return node;
}

function facts(...entries: ReadonlyArray<readonly [string, string]>) {
  const dl = el("dl", "capability-list small");
  for (const [key, value] of entries) {
    if (!value) continue;
    const row = el("div");
    row.append(el("dt", "", key), el("dd", "muted", value));
    dl.append(row);
  }
  return dl;
}

const onOff = (enabled: boolean) => enabled ? tr("已启用", "Enabled") : tr("已停用", "Disabled");
const reportStatus = (report: Report) => statuses.get(report.status) ?? tr("未报告", "Unreported");
const savedDefault = (backend: Backend) => backend.managedModel ?? adapterDefault;

export function createAcpBackends(host: HTMLElement, options: Options) {
  let session: { readonly root: HTMLElement; readonly availability: HTMLElement; readonly view: HTMLElement } | undefined;
  let pending: { readonly read?: AbortController } | undefined;
  let confirmation: HTMLElement | undefined;
  let needsList = false;
  let backendQuery = "";
  let backends = new Map<string, Backend>();
  const reports = new Map<string, Report>();

  function sync() {
    if (!session) return;
    const availability = options.availability();
    notice(session.availability, availability === "ready" ? "" : waiting[availability]);
    for (const input of session.root.querySelectorAll<HTMLInputElement>("input[type=search]")) {
      input.readOnly = Boolean(confirmation || (pending && !pending.read));
    }
    for (const control of session.root.querySelectorAll("button[data-acp-action]")) {
      const locked = control.getAttribute("data-acp-action") === "back" ? pending !== undefined && !pending.read
        : availability !== "ready" || Boolean(pending) || Boolean(confirmation && !confirmation.contains(control));
      // Do not blur a focused control when a live turn temporarily locks it.
      if (locked) control.setAttribute("aria-disabled", "true");
      else control.removeAttribute("aria-disabled");
    }
    if (needsList && availability === "ready") readList();
  }

  function control(label: string, run: () => void, variant = "", kind: "remote" | "back" = "remote") {
    const node = button(label, () => {
      if (!session?.root.contains(node)) return;
      if (kind === "back" ? pending && !pending.read : options.availability() !== "ready" || pending ||
          (confirmation && !confirmation.contains(node))) return;
      run();
    }, `small ${variant}`);
    node.dataset.acpAction = kind;
    return node;
  }

  function disposeView() {
    pending?.read?.abort();
    pending = undefined;
    confirmation = undefined;
  }

  function show(...children: HTMLElement[]) {
    disposeView();
    session?.view.replaceChildren(...children);
    sync();
  }

  async function request(input: Wire, feedback: HTMLElement, read: boolean, accept: (data: Wire) => boolean, retry?: () => void) {
    if (!session || pending || options.availability() !== "ready") return;
    const owner = session, token = pending = { read: read ? new AbortController() : undefined };
    const current = () => session === owner && pending === token;
    feedback.classList.remove("error");
    notice(feedback, read ? tr("正在读取…", "Reading…") : tr("正在执行…", "Running…"));
    sync();
    let error: unknown;
    try {
      const result = await options.send("/acp-model", input, token.read?.signal);
      if (!current()) return;
      // Accept may navigate; keep the lock until after the receipt is decoded.
      if (accept(result)) return;
    } catch (cause) {
      error = cause;
    } finally {
      if (current()) { pending = undefined; sync(); }
    }
    if (session !== owner || !owner.view.contains(feedback)) return;
    const code = str(object(error).code);
    feedback.classList.add("error");
    notice(feedback, failures.get(code) ?? (read ? tr("读取 ACP 失败。", "Could not read ACP data.")
      : tr("结果未确认。请先检查状态，不要直接重试。", "Outcome unconfirmed. Check the state before trying again.")));
    if (retry) feedback.after(control(tr("重试", "Retry"), retry));
    sync();
  }

  function readList() {
    needsList = false;
    const feedback = liveStatus("notice small");
    show(feedback);
    void request({ action: "list" }, feedback, true, data => {
      const rows = manifestRows(data);
      if (!rows) return false;
      backends = rows;
      if (rows.size) showList();
      else show(el("p", "small muted", data.manifestConfigured === true ? tr("ACP 清单未配置后端。", "No ACP backends configured in the manifest.")
        : tr("Native 未载入 ACP 清单。", "No ACP manifest loaded by Native.")), el("p", "small muted", setupManifest));
      return true;
    }, readList);
  }

  function search(label: string, render: (query: string, start: number, end: number) => readonly HTMLElement[], value = "") {
    const input = el("input");
    input.type = "search"; input.autocomplete = "off"; input.spellcheck = false; input.value = value;
    const group = field(label, input), results = el("ul", "acp-results"), chunk = 24;
    const summary = liveStatus("small muted");
    let offset = 0;
    const more = button(tr("显示更多", "Show more"), () => { if (!confirmation) update(true); }, "small");
    function update(append = false) {
      if (!append) { offset = 0; results.replaceChildren(); }
      const rows = render(input.value, offset, offset + chunk + 1);
      const shown = rows.slice(0, chunk);
      results.append(...shown);
      offset += shown.length;
      more.hidden = rows.length <= chunk;
      notice(summary, offset ? "" : tr("没有匹配项。", "No matches."));
      sync();
      if (append) (shown[0]?.querySelector("button") ?? input).focus();
    }
    input.addEventListener("input", () => { if (!confirmation) update(); });
    update();
    return { input, group, results, summary, more };
  }

  function showList(restore?: string) {
    const browse = control(tr("搜索全部模型", "Search all models"), () => showModels(), "button--primary");
    const rows = search(tr("筛选后端", "Filter backends"), (query, start, end) => {
      backendQuery = query;
      return [...backends.values()].filter(backend => [backend.role, savedDefault(backend), onOff(backend.enabled),
        ...backend.boundRoles, ...backend.boundCategories].join(" ").toLowerCase().includes(query.trim().toLowerCase()))
        .slice(start, end).map(backend => {
          const row = el("li"), open = button("", () => { if (session?.root.contains(open)) showBackend(backend.role, "back"); }, "acp-backend-row");
          open.dataset.role = backend.role;
          open.append(el("strong", "", backend.role), el("span", `acp-state small ${backend.enabled ? "is-enabled" : ""}`, onOff(backend.enabled)),
            el("span", "small muted acp-row-meta", `${savedDefault(backend)} · ${backend.managed ? tr("托管", "Managed") : tr("只读", "Read-only")}`));
          const report = reports.get(backend.role);
          if (report) open.append(el("span", "small muted acp-row-meta", reportStatus(report)));
          row.append(open); return row;
        });
    }, backendQuery);
    show(rows.group, browse, rows.results, rows.summary, rows.more);
    if (restore) (rows.results.querySelector<HTMLButtonElement>(`button[data-role="${restore}"]`) ?? (restore === "all" ? browse : rows.input)).focus();
  }

  function showBackend(role: string, focus: false | "back" | "models", receipt = "") {
    const backend = backends.get(role);
    if (!backend) return;
    const back = control(tr("返回后端", "Back to backends"), () => showList(role), "button--quiet acp-back", "back");
    const identity = el("header", "stack stack--tight acp-identity");
    identity.append(el("h4", "", role), facts(
      [tr("清单状态", "Manifest state"), onOff(backend.enabled)],
      [tr("已保存默认", "Saved default"), `${savedDefault(backend)} · ${backend.managed ? tr("托管", "Managed") : tr("只读", "Read-only")}`],
      [tr("绑定角色", "Bound roles"), backend.boundRoles.join(" · ")],
      [tr("绑定分类", "Bound categories"), backend.boundCategories.join(" · ")],
    ));
    const summary = el("div", "acp-report"), feedback = liveStatus("notice small");
    const toolbar = el("div", "row"), settings = el("div", "row acp-settings");
    const browse = control(tr("查看模型", "Browse models"), () => showModels(role), "button--primary");
    if (options.selectionOnly) {
      show(back, identity, browse);
      if (focus) (focus === "models" ? browse : back).focus();
      return;
    }
    const preflight = control(tr("运行预检", "Run preflight"), () => runHealth());
    const verify = control(tr("验证（可能计费）", "Verify (may cost)"),
      () => ask(role, { action: "health", run: () => runHealth(true) }, verify, feedback));
    toolbar.append(browse, preflight);
    settings.append(verify);
    if (backend.managed && backend.managedModel !== null) {
      const clear = control(tr("清除默认", "Clear saved default"), () => ask(role, { action: "set", model: null }, clear, feedback));
      settings.append(clear);
    }
    const toggle = control(backend.enabled ? tr("停用后端", "Disable backend") : tr("启用后端", "Enable backend"),
      () => ask(role, { action: backend.enabled ? "disable" : "enable" }, toggle, feedback), backend.enabled ? "button--danger" : "");
    settings.append(toggle);

    function renderReport() {
      const report = reports.get(role);
      summary.replaceChildren(report ? facts([tr("上次探测", "Last probe"), reportStatus(report)],
        [tr("报告模型", "Reported model"), report.selected || tr("未报告", "Unreported")],
        [tr("通告模型数", "Advertised models"), report.status === "ready" ? String(report.count) : ""],
        [tr("付费验证", "Paid verification"), report.verification ?? ""]) : el("p", "small muted", tr("尚未探测。", "Not probed yet.")));
    }

    function runHealth(paid = false) {
      void request({ action: "health", role, verify: paid, ...(paid ? { confirm: true } : {}) }, feedback, !paid, data => {
        const health = object(data.health), model = object(health.model), status = str(health.status);
        if (data.role !== role || !status) return false;
        const verification = health.verification === "passed" ? tr("验证通过", "Verification passed")
          : health.verification === "failed" ? tr("验证失败", "Verification failed")
          : paid ? tr("未完成验证", "Verification not completed") : undefined;
        reports.set(role, { status, selected: str(model.selected), count: list(model.choices).length, verification });
        renderReport(); notice(feedback); return true;
      });
    }

    renderReport(); notice(feedback, receipt);
    show(back, identity, summary, toolbar, settings, feedback);
    if (focus) (focus === "models" ? browse : back).focus();
  }

  function showModels(role?: string) {
    const back = control(role ? tr("返回后端详情", "Back to backend") : tr("返回后端", "Back to backends"),
      () => role ? showBackend(role, "models") : showList("all"), "button--quiet acp-back", "back");
    const heading = el("h4", "", role ?? tr("全部模型", "All models"));
    const feedback = liveStatus("notice small"), content = el("div", "stack stack--tight");
    const backend = role ? backends.get(role) : undefined;
    show(back, heading, feedback, content);
    back.focus();
    void request(role ? { action: "models", role } : { action: "models" }, feedback, true, data => {
      const raw = role ? [data] : Array.isArray(data.roles) ? list(data.roles) : undefined;
      if (!raw) return false;
      const groups = raw.flatMap(row => catalogue(object(row)) ?? []);
      if (groups.length !== raw.length || (role && groups[0]?.role !== role)) return false;
      for (const group of groups) reports.set(group.role, group.report);
      notice(feedback);
      if (!groups.length) { content.append(el("p", "small muted", tr("没有已启用的 ACP 后端。", "No enabled ACP backends."))); return true; }
      const entries = groups.flatMap<{ group: Catalogue; model?: Model }>(group =>
        group.models.length ? group.models.map(model => ({ group, model })) : [{ group }]);
      const rows = search(tr("筛选模型", "Filter models"), (query, start, end) => entries.filter(({ group, model }) =>
        [group.role, model?.id, model?.label, model?.ref].join(" ").toLowerCase().includes(query.trim().toLowerCase()))
        .slice(start, end).map(({ group, model }) => {
          const row = el("li", "acp-model-row stack stack--tight");
          if (!model) {
            row.append(el("strong", "", group.role), el("span", "small muted", group.report.status === "ready"
              ? tr("未通告模型", "No advertised models") : reportStatus(group.report)));
            return row;
          }
          const tags = [!role ? group.role : "", model.id !== model.label ? model.id : "",
            model.id === group.report.selected ? tr("当前报告", "Currently reported") : "",
            !model.dispatchable ? modelReasons.get(model.reason) ?? reportStatus(group.report) : ""].filter(Boolean);
          row.append(el("strong", "", model.label || tr("未命名模型", "Unnamed model")));
          if (tags.length) row.append(el("span", "small muted", tags.join(" · ")));
          const actions = el("div", "row"), update = liveStatus("notice small");
          if (model.dispatchable) {
            row.append(el("code", "small", model.ref));
            const insert = control(tr("插入草稿", "Insert into draft"), () => {
              const inserted = options.insertRef(model.ref);
              notice(update, inserted ? tr("已插入草稿，未发送。", "Inserted into draft. Not sent.")
                : tr("无法插入当前草稿。", "Could not insert into the current draft."));
            });
            insert.setAttribute("aria-label", tr(`插入草稿：${model.label}`, `Insert into draft: ${model.label}`));
            actions.append(insert);
          }
          if (!options.selectionOnly && backend?.managed && group.writable && model.ref && model.id !== backend.managedModel) {
            const set = control(tr(`设为默认：${model.label}`, `Set as default: ${model.label}`),
              () => ask(backend.role, { action: "set", model: model.id }, set, update));
            actions.append(set);
          }
          if (actions.childElementCount) row.append(actions, update);
          return row;
        }));
      if (backend) {
        const report = groups[0].report;
        content.append(facts([tr("已保存默认", "Saved default"), savedDefault(backend)],
          [tr("报告模型", "Reported model"), report.selected || tr("未报告", "Unreported")]));
      }
      content.append(rows.group, rows.results, rows.summary, rows.more);
      if (document.activeElement === back) rows.input.focus();
      return true;
    }, () => showModels(role));
  }

  function ask(role: string, effect: Effect, opener: HTMLButtonElement, feedback: HTMLElement) {
    const backend = backends.get(role);
    if (!backend || confirmation) return;
    const panel = confirmation = el("aside", "acp-confirm stack stack--tight");
    panel.setAttribute("aria-label", tr("确认 ACP 操作", "Confirm ACP action"));
    const setting = effect.action === "set";
    const paid = effect.action === "health";
    const label = paid ? tr("确认验证", "Confirm verification") : setting
      ? effect.model === null ? tr("确认清除", "Confirm clear") : tr("确认保存", "Confirm save")
      : effect.action === "enable" ? tr("确认启用", "Confirm enable") : tr("确认停用", "Confirm disable");
    panel.append(el("strong", "small", `${opener.textContent} · ${role}`), el("p", "small", paid
      ? tr("将发送一次模型请求，可能计费或消耗额度。", "Sends one model request. It may incur cost or use quota.")
      : setting ? `${savedDefault(backend)} → ${effect.model ?? adapterDefault}`
      : effect.action === "disable" ? tr("此后端与绑定路由将停用，不回退到原生模型。", "This backend and its bound routes will stop without falling back to a native model.")
      : tr("此后端与绑定路由将恢复。", "This backend and its bound routes will resume.")));
    if (!paid) panel.append(el("p", "small", tr("下次启动 Native 后生效。", "Takes effect on the next Native start.")));
    const row = el("div", "row");
    const cancel = button(tr("取消", "Cancel"), dismiss, "small");
    const confirm = control(label, () => {
      dismiss();
      if (effect.action === "health") { effect.run(); return; }
      void request({ ...effect, role, confirm: true }, feedback, false, data => {
        const next = saved(data);
        if (data.role !== role || !next || data.restartRequired !== true ||
            (effect.action === "set" ? next.managedModel !== effect.model : next.enabled !== (effect.action === "enable"))) return false;
        backends.set(role, { ...backend, ...next });
        showBackend(role, session?.view.contains(document.activeElement) ? "back" : false,
          tr("已保存到清单 · 下次启动 Native 后生效。", "Saved to manifest · Next Native runtime."));
        return true;
      });
    }, paid || effect.action === "disable" ? "button--danger" : "button--primary");
    function dismiss() {
      panel.remove(); confirmation = undefined; sync();
      (opener.isConnected ? opener : session?.view.querySelector("input"))?.focus();
    }
    panel.append(row); row.append(cancel, confirm);
    panel.addEventListener("keydown", event => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault(); event.stopPropagation(); dismiss();
    });
    feedback.before(panel);
    sync();
    cancel.focus({ preventScroll: true });
    panel.scrollIntoView({ block: "nearest" });
  }

  return {
    open() {
      if (session) { sync(); return; }
      const root = el("div", "stack stack--tight acp-backends");
      const availability = liveStatus("notice small"), view = el("div", "stack stack--tight");
      root.append(availability, view);
      host.replaceChildren(root);
      session = { root, availability, view };
      needsList = true;
      sync();
    },
    close() {
      session = undefined; needsList = false; disposeView();
      backendQuery = ""; backends.clear(); reports.clear(); host.replaceChildren();
    },
    sync,
  };
}
