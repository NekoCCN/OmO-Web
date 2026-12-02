import { el, object, str } from "./dom.ts";
import type { Wire } from "./dom.ts";
import { commandListIndex, isPlainCommandKey, scrollCommandRow } from "./command-list-keys.ts";
import { tr, uiLocale } from "./locale.ts";

type Row = { readonly name: string; readonly detail: string };
type Section =
  | { readonly status: "ok"; readonly rows: readonly Row[]; readonly incomplete: boolean }
  | { readonly status: "unavailable"; readonly reason: "rpc-failed" | "invalid-response" };

const surfaceName = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const commandLabels = new Map([["extension", tr("扩展", "Extension")], ["prompt", tr("提示模板", "Prompt template")], ["skill", tr("技能", "Skill")]]);
const mcpLabels = new Map([
  ["enabled", tr("已启用", "Enabled")], ["disabled", tr("已停用", "Disabled")], ["untrusted", tr("不受信任", "Untrusted")], ["idle", tr("空闲", "Idle")],
  ["connecting", tr("连接中", "Connecting")], ["connected", tr("已连接", "Connected")], ["degraded", tr("降级", "Degraded")], ["suspended", tr("已挂起", "Suspended")],
  ["needs_auth", tr("需要认证", "Authentication required")], ["needs_client_registration", tr("需要注册客户端", "Client registration required")],
]);
const count = new Intl.NumberFormat(uiLocale);

function command(row: Wire): Row | undefined {
  const invocation = str(row.invocation);
  const source = str(row.source);
  const detail = commandLabels.get(source);
  if (!detail) return;
  const valid = source === "skill" ? /^\$[A-Za-z0-9-]{1,64}$/.test(invocation) : /^\/[A-Za-z0-9_-]{1,64}$/.test(invocation);
  if (valid) return { name: invocation, detail };
}

function extension({ name, enabled, origin }: Wire): Row | undefined {
  if (typeof name !== "string" || !surfaceName.test(name) || typeof enabled !== "boolean") return;
  const provenance = origin === "package" ? tr(" · 包来源", " · From package") : origin === "top-level" ? tr(" · 顶层来源", " · Top-level") : "";
  return { name, detail: (enabled ? tr("已启用", "Enabled") : tr("已停用", "Disabled")) + provenance };
}

function mcp({ name, status, toolCount }: Wire): Row | undefined {
  const label = mcpLabels.get(str(status));
  if (!label || typeof name !== "string" || !surfaceName.test(name) ||
    typeof toolCount !== "number" || !Number.isSafeInteger(toolCount) || toolCount < 0) return;
  return { name, detail: tr(`${label} · ${count.format(toolCount)} 个工具`, `${label} · ${count.format(toolCount)} ${toolCount === 1 ? "tool" : "tools"}`) };
}

function readSection(value: unknown, project: (row: Wire) => Row | undefined): Section {
  const raw = object(value);
  if (raw.status !== "ok" || !Array.isArray(raw.rows) || typeof raw.incomplete !== "boolean") {
    return { status: "unavailable", reason: raw.status === "unavailable" && raw.reason === "rpc-failed" ? "rpc-failed" : "invalid-response" };
  }
  const rows = raw.rows.slice(0, 128).flatMap(entry => project(object(entry)) ?? []);
  return { status: "ok", rows, incomplete: raw.incomplete || rows.length !== raw.rows.length };
}

function group(title: string, section: Section): HTMLElement {
  const group = el("section", "subpanel stack stack--tight");
  group.append(el("h3", "", title));
  if (section.status === "unavailable") {
    group.append(el("p", "small muted", section.reason === "rpc-failed"
      ? tr("宿主读取失败。", "Host read failed.")
      : tr("宿主响应无效。", "Invalid host response.")));
    return group;
  }
  if (section.rows.length) {
    const list = el("dl", "capability-list small numerical");
    list.tabIndex = 0;
    list.setAttribute("aria-label", title);
    for (const row of section.rows) {
      const item = el("div");
      item.tabIndex = -1;
      const name = el("dt");
      name.append(el("code", "", row.name));
      item.append(name, el("dd", "muted", row.detail));
      list.append(item);
    }
    list.addEventListener("keydown", event => {
      if (!isPlainCommandKey(event)) return;
      const viewport = list.closest<HTMLElement>(".details-scroll");
      if (!viewport) return;
      const items = Array.from(list.children) as HTMLElement[];
      const index = items.findIndex(item => item === event.target);
      const next = commandListIndex(event.key, index, items, viewport);
      if (next === undefined) return;
      event.preventDefault();
      items[next].focus({ preventScroll: true });
      scrollCommandRow(viewport, items[next]);
    });
    group.append(list);
  }
  if (section.incomplete) {
    group.append(el("p", "small muted", section.rows.length
      ? tr("部分条目未显示。", "Some entries omitted.")
      : tr("清单不完整，无可显示条目。", "Incomplete list, no visible entries.")));
  } else if (!section.rows.length) {
    group.append(el("p", "small muted", tr("原生未报告条目。", "The native host reported no entries.")));
  }
  return group;
}

export function renderCapabilities(data: Wire): HTMLElement[] {
  return [
    group(tr("已加载扩展", "Loaded extensions"), readSection(data.extensions, extension)),
    group(tr("MCP 服务", "MCP servers"), readSection(data.mcpServers, mcp)),
    renderLocalCompatibility(),
    group(tr("已注册命令和技能", "Registered commands and skills"), readSection(data.commands, command)),
  ];
}

export function renderLocalCompatibility(): HTMLElement {
  const section = el("section", "subpanel stack stack--tight");
  section.id = "runtime-compatibility";
  section.append(
    el("h3", "", tr("本机 OmO 终端", "Local OmO terminal")),
    el("p", "small muted", tr("登录、凭据、MCP 私密操作、Shell 和外部编辑器请在本机终端处理。",
      "Use the local terminal for sign-in, credentials, private MCP actions, shell access, and external editors.")),
  );
  return section;
}
