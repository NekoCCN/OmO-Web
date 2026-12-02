import { RequestError, sessionPath } from "./api.ts";
import type { Api } from "./api.ts";
import { byId, num, object } from "./dom.ts";
import type { GenerationSpeed } from "../stream-speed.ts";
import { tr } from "./locale.ts";

export const thinkingLabels: Readonly<Record<string, string>> = {
  off: tr("关闭", "Off"), minimal: tr("极低", "Minimal"), low: tr("低", "Low"), medium: tr("中", "Medium"),
  high: tr("高", "High"), xhigh: tr("极高", "Extra high"), max: tr("最高", "Maximum"),
};

export function readGenerationSpeed(value: unknown): GenerationSpeed | undefined {
  const data = object(value);
  const tokensPerSecond = num(data.tokensPerSecond);
  const measuredAt = num(data.measuredAt);
  return tokensPerSecond !== undefined && tokensPerSecond > 0 && measuredAt !== undefined && measuredAt >= 0
    ? { tokensPerSecond, measuredAt } : undefined;
}

export function bindProjectRules(api: Api, activeSession: () => string | undefined): () => void {
  const disclosure = byId("runtime-instructions", HTMLDetailsElement);
  const status = byId("runtime-instructions-status", HTMLElement);
  const text = byId("runtime-instructions-text", HTMLPreElement);
  const unavailable = tr("读取失败，重新展开可重试。", "Read failed. Reopen to retry.");
  let active: AbortController | undefined;

  function reset(): void {
    active?.abort();
    active = undefined;
    text.hidden = true;
    text.textContent = "";
    status.textContent = "";
  }

  disclosure.addEventListener("toggle", async () => {
    reset();
    const id = activeSession();
    if (!disclosure.open || !id) return;
    const request = active = new AbortController();
    const current = () => active === request && disclosure.open && activeSession() === id;
    status.textContent = tr("读取 AGENTS.md…", "Loading AGENTS.md…");
    try {
      const data = await api.request(`${sessionPath(id)}/instructions`, undefined,
        AbortSignal.any([request.signal, AbortSignal.timeout(18_000)]));
      if (!current()) return;
      switch (data.status) {
        case "ok":
          if (data.file !== "AGENTS.md" || typeof data.content !== "string") {
            status.textContent = tr("未能验证 AGENTS.md 原文。", "Could not verify the contents of AGENTS.md.");
            break;
          }
          text.textContent = data.content;
          text.hidden = !data.content;
          status.textContent = data.content ? tr("已加载。", "Loaded.") : tr("空文件。", "Empty file.");
          break;
        case "missing": status.textContent = tr("工作目录没有 AGENTS.md。", "No AGENTS.md in the working directory."); break;
        case "unsupported": status.textContent = tr("当前连接不支持读取项目规则。", "Project rules unavailable on this connection."); break;
        case "refused": status.textContent = tr("宿主拒绝读取。", "Host refused the read."); break;
        case "too_large": status.textContent = tr("AGENTS.md 超过读取上限。", "AGENTS.md exceeds the read limit."); break;
        case "unavailable":
        default: status.textContent = unavailable;
      }
    } catch (error) {
      if (!current()) return;
      status.textContent = error instanceof RequestError && [401, 403, 409].includes(error.status)
        ? tr("读取被拒绝，或当前会话连接已变化。", "The read was refused or the session connection changed.")
        : error instanceof RequestError && error.status === 404 && error.code === "not_found"
        ? tr("当前 Web 服务不支持读取项目规则。", "This Web server does not support reading project rules.")
        : unavailable;
    } finally {
      if (active === request) active = undefined;
    }
  });

  return () => {
    disclosure.open = false;
    reset();
  };
}
