import { codeBlock, el, list, notice, object, pretty, str } from "./dom.ts";
import type { Wire } from "./dom.ts";
import { tr } from "./locale.ts";
import { attachmentLink, attachmentReceipt } from "./tool-attachment.ts";
import { linkReceipt, renderLink } from "./tool-link.ts";
import type { Api } from "./api.ts";
import { projectToolCard, renderToolCard } from "./tool-card.ts";
import { boundedRaw, fileChange } from "./tool-file-diff.ts";
import { ToolGroupView } from "./tool-group-view.ts";
import { createToolScene, toolOutputLabels } from "./tool-scenes.ts";
import { recapTool, toolGlyphs } from "./tool-semantics.ts";
import type { ToolRecap } from "./tool-semantics.ts";
import type { TranscriptEntry } from "./transcript.ts";
import { genuiToolName, hasGenuiFallback, isGenuiCallId, parseGenuiSurface } from "./genui-schema.ts";
import { renderGenui } from "./genui.ts";
import type { GenuiSelection } from "./genui.ts";

export type ToolTrace = {
  readonly id: string; readonly name: string; readonly args?: unknown; readonly output?: unknown;
  readonly genui?: unknown;
  readonly afterMessage?: string | null;
  readonly stage: "running" | "done" | "error";
};

const states = {
  running: { label: tr("运行中", "Running"), icon: "M12 4a8 8 0 1 0 8 8" },
  success: { label: tr("成功", "Succeeded"), icon: "m5 12 4 4L19 6" },
  error: { label: tr("失败", "Failed"), icon: "m6 6 12 12M18 6 6 18" },
  unknown: { label: tr("未见结果", "No result"), icon: "M6 12h12" },
  incomplete: { label: tr("结果不完整", "Incomplete result"), icon: "M12 4v10m0 5v1" },
} as const;
const toolOutput = tr("工具输出", "Tool output");

const clipped = (message?: Wire): boolean => message?.truncated === true || message?.partial === true;
const hasPayload = (result: Wire): boolean => typeof result.content === "string" || Array.isArray(result.content);

function toolState(call?: Wire, trace?: ToolTrace, result?: Wire): keyof typeof states {
  if (result?.isError === true || str(result?.errorMessage) || trace?.stage === "error") return "error";
  if (clipped(call) || clipped(result) || (result?.isError === false && !hasPayload(result))) return "incomplete";
  if (result?.isError === false || trace?.stage === "done") return "success";
  return !result && trace?.stage === "running" ? "running" : "unknown";
}

function glyph(path: SVGPathElement, size = "16"): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [name, value] of Object.entries({
    viewBox: "0 0 24 24", width: size, height: size, "aria-hidden": "true",
    fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round",
  })) svg.setAttribute(name, value);
  svg.append(path);
  return svg;
}

type RenderOutputPart = (part: Wire) => HTMLElement | undefined;

export class ToolDisplay {
  readonly node = el("article", "message message--tool");
  private readonly details = el("details", "tool-details");
  private readonly label = el("span", "tool-label");
  private readonly target = el("span", "tool-target path");
  private readonly operation = el("span", "tool-operation small muted");
  private readonly preview = el("span", "tool-preview small muted");
  private readonly compactFacts = el("span", "tool-card-inline small muted");
  private readonly status = el("span", "tool-state-text");
  private readonly icon = document.createElementNS("http://www.w3.org/2000/svg", "path");
  private readonly kindIcon = document.createElementNS("http://www.w3.org/2000/svg", "path");
  private readonly identity = el("p", "tool-name small muted", tr("工具名：", "Tool name: "));
  private readonly name = el("code");
  private readonly args = codeBlock("");
  private readonly argsSection = el("div", "stack stack--tight");
  private readonly rawArgs = el("details", "tool-raw-args");
  private readonly output = el("div", "tool-output stack stack--tight");
  private readonly outputLabel = el("p", "small muted", toolOutputLabels.unknown);
  private readonly empty = el("p", "muted small");
  private readonly outputSection = el("div", "tool-result stack stack--tight");
  private readonly body = el("div", "fold-body stack stack--tight");
  private card?: HTMLElement;
  private cardKey?: string;
  private scene?: ReturnType<typeof createToolScene>;
  private lastName?: string;
  private lastArgs?: unknown;
  private lastOutput?: unknown;
  private lastRawDiff = "";
  private renderFileBody?: () => void;
  private fileKey?: readonly unknown[];
  private fileRawArgs: unknown;
  private group?: ToolGroupView;
  private attachment?: HTMLAnchorElement;
  private attachmentKey?: string;
  private link?: HTMLElement;
  private linkKey?: string;
  private genui?: HTMLElement;
  private genuiKey?: string;

  constructor(private readonly renderOutputPart: RenderOutputPart, private readonly selectGenui?: GenuiSelection, private readonly linkApi?: Api) {
    const summary = el("summary", "tool-summary");
    const chevron = el("span", "tool-chevron");
    chevron.setAttribute("aria-hidden", "true");
    const subject = el("span", "tool-subject");
    const kind = glyph(this.kindIcon);
    kind.classList.add("tool-kind-icon");
    this.compactFacts.hidden = true;
    subject.append(kind, this.label, this.operation, this.target, this.preview, this.compactFacts);
    const state = el("span", "tool-state");
    state.append(glyph(this.icon), this.status);
    summary.append(chevron, subject, " ", state);

    this.identity.append(this.name);
    this.rawArgs.append(el("summary", "", tr("原始参数", "Raw arguments")));
    this.argsSection.append(el("p", "small muted", tr("调用参数", "Call arguments")));
    this.output.tabIndex = 0;
    this.output.setAttribute("role", "region");
    this.output.setAttribute("aria-label", toolOutput);
    this.outputSection.append(this.outputLabel, this.output, this.empty);
    this.body.append(this.identity);
    this.details.append(summary, this.body);
    this.node.append(this.details);
    this.details.addEventListener("toggle", () => {
      if (this.details.open) this.renderFileBody?.();
      else if (this.fileKey) {
        this.scene?.file?.render();
        this.fileKey = undefined;
      }
    });
    this.rawArgs.addEventListener("toggle", () => this.renderFileBody?.());
  }

  get open(): boolean { return this.details.open; }
  set open(value: boolean) { this.details.open = value; }

  groupWith(members: readonly HTMLElement[]): HTMLDetailsElement {
    this.group ??= new ToolGroupView();
    return this.group.update(members);
  }

  private updateCard(recap: ToolRecap, output: unknown): void {
    const projection = projectToolCard(recap, output);
    const repeatedRecap = Boolean(recap.preview && !recap.dispatchRoutes);
    const key = projection && JSON.stringify([recap.kind, projection, repeatedRecap]);
    if (this.cardKey === key) return;
    this.cardKey = key;
    this.card?.remove();
    this.card = undefined;
    notice(this.compactFacts, projection && "facts" in projection
      ? projection.facts.map(([label, value]) => `${label} ${value}`).join(" · ") : "");
    if (!projection) return;
    const card = el("div", "tool-card-preview");
    if (repeatedRecap) card.dataset.repeatRecap = "";
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", recap.kind === "todo" ? "m3 12 6 6L21 6" : toolGlyphs[recap.kind]);
    const emblem = glyph(path, "0");
    emblem.classList.add("tool-card-emblem");
    card.append(emblem, renderToolCard(projection));
    this.node.append(card);
    this.card = card;
  }

  private updateGenui(raw: unknown, sessionId: string | undefined, callId: string | undefined): void {
    const surface = sessionId && callId && parseGenuiSurface(raw);
    const payload = surface ? JSON.stringify(surface) : undefined;
    const key = payload ? JSON.stringify([sessionId, callId, payload]) : undefined;
    if (this.genuiKey === key) return;
    this.genuiKey = key;
    this.genui?.remove();
    this.genui = undefined;
    if (!surface || !sessionId || !callId || !payload) return;
    const select = this.selectGenui;
    this.genui = renderGenui(surface, { sessionId, callId, payload }, select && (selection => surface.version === 2
      ? select(sessionId, selection, "form") : select(sessionId, selection)));
    this.node.append(this.genui);
  }

  update(call?: Wire, trace?: ToolTrace, result?: Wire, sessionId?: string): void {
    const name = str(call?.name) || trace?.name || str(result?.toolName);
    const args = call?.arguments === undefined ? trace?.args : call.arguments;
    const output = result?.content ?? trace?.output;
    const recap = recapTool(name, args);
    const { kind, label, operation, target, preview, group } = recap;
    const callId = call ? str(call.id) : trace?.id ?? str(result?.toolCallId);
    const attributed = Boolean(callId && result?.role === "toolResult" && result.toolCallId === callId && result.toolName === name);
    const reported = toolState(call, trace, result);
    const state = kind === "modify" && reported === "success" && (!attributed || result?.isError !== false) ? "unknown" : reported;
    const attachment = name === "send_file" && state === "success" && attributed && result?.isError === false
      ? attachmentReceipt(sessionId, result.content) : undefined;
    const link = this.linkApi && name === "send_link" && state === "success" && attributed && result?.isError === false
      ? linkReceipt(sessionId, result.content) : undefined;
    const linkKey = link && JSON.stringify(link);
    if (linkKey !== this.linkKey) {
      this.linkKey = linkKey;
      this.link?.remove();
      this.link = link && this.linkApi ? renderLink(this.linkApi, link) : undefined;
      if (this.link) this.node.append(this.link);
    }
    const attachmentKey = attachment && JSON.stringify(attachment);
    if (attachmentKey !== this.attachmentKey) {
      this.attachment?.remove();
      this.attachmentKey = attachmentKey;
      this.attachment = attachment && attachmentLink(attachment);
      if (this.attachment) this.node.append(this.attachment);
    }
    const stateLabel = state === "unknown" && result ? tr("状态未知", "Unknown status") : states[state].label;
    const kindChanged = this.details.dataset.toolKind !== kind;
    if (kindChanged) {
      this.details.dataset.toolKind = kind;
      const outputLabel = toolOutputLabels[kind];
      this.outputLabel.textContent = outputLabel;
      this.output.setAttribute("aria-label", kind === "unknown" ? toolOutput : outputLabel);
      this.scene?.node.remove();
      this.outputSection.remove();
      this.argsSection.remove();
      this.rawArgs.remove();
      this.scene = createToolScene(kind, this.outputSection);
      this.scene?.file?.receipt.addEventListener("toggle", () => this.renderFileBody?.());
      this.fileKey = undefined;
      this.fileRawArgs = undefined;
      this.lastOutput = undefined;
      this.lastRawDiff = "";
      this.output.replaceChildren();
      this.body.classList.toggle("tool-generic", !this.scene);
      if (this.scene) {
        this.rawArgs.append(this.args);
        this.body.append(this.scene.node, this.rawArgs);
      } else {
        this.argsSection.append(this.args);
        this.body.append(this.argsSection, this.outputSection);
      }
    }
    if (this.details.dataset.groupTool !== group) {
      if (group) this.details.dataset.groupTool = group;
      else delete this.details.dataset.groupTool;
    }
    const previousState = this.details.dataset.state;
    if (previousState !== state) {
      this.details.dataset.state = state;
      this.icon.setAttribute("d", states[state].icon);
      if (state === "running" && this.scene) this.details.dataset.toolMotion = "entry";
      else if (previousState === "running" && (state === "success" || state === "error")) this.details.dataset.toolMotion = "settlement";
      else delete this.details.dataset.toolMotion;
    }
    if (this.status.textContent !== stateLabel) this.status.textContent = stateLabel;
    const displayLabel = attachment ? tr("发送文件", "Send file") : link ? tr("交互链接", "Interactive link") : label;
    this.kindIcon.setAttribute("d", attachment ? "M5 3h10l4 4v14H5ZM14 3v5h5M12 10v7m-3-3 3 3 3-3" : toolGlyphs[link ? "web" : kind]);
    if (this.label.textContent !== displayLabel) this.label.textContent = displayLabel;
    notice(this.operation, operation);
    notice(this.target, target);
    notice(this.preview, preview);
    notice(this.name, link ? name : kind === "unknown" || name.toLowerCase() === label.toLowerCase() ? "" : name);
    this.identity.hidden = this.name.hidden;
    const genui = name === genuiToolName && isGenuiCallId(callId) && state === "success" && !clipped(call) &&
      (!call || call.type === "toolCall") && (!trace || (trace.id === callId && trace.name === name && trace.stage !== "error")) &&
      hasGenuiFallback(output) && (result
        ? attributed && result.isError === false && !result.errorMessage ? result.genui : undefined
        : trace?.stage === "done" ? trace.genui : undefined);
    this.updateGenui(genui, sessionId, callId);

    const inputChanged = kindChanged || this.lastArgs !== args || this.lastName !== name;
    if (inputChanged || this.lastOutput !== output) this.updateCard(recap, output);
    if (inputChanged) {
      this.scene?.update?.(recap);
      this.argsSection.hidden = this.rawArgs.hidden = args === undefined;
      if (kind === "modify") this.args.firstElementChild?.replaceChildren();
      else this.showArgs(pretty(args));
      this.fileRawArgs = undefined;
      this.lastArgs = args;
      this.lastName = name;
    }
    const file = this.scene?.file;
    if (file) {
      const evidence = object(state === "success" && attributed ? result?.fileChange : undefined);
      const rawDiff = str(evidence.patch) || str(evidence.diff);
      const key = [name, args, rawDiff, evidence.omitted];
      this.renderFileBody = () => {
        if (!this.details.open) return;
        if (!this.fileKey || key.some((value, index) => value !== this.fileKey?.[index])) {
          this.fileKey = key;
          file.render(fileChange(name, args, evidence));
        }
        if (this.rawArgs.open && this.fileRawArgs !== args) {
          this.showArgs(boundedRaw(args) ?? tr("原始参数过大，未显示。", "Raw arguments omitted: too large."));
          this.fileRawArgs = args;
        }
        if (file.receipt.open) this.showOutput(output, state, result, boundedRaw(rawDiff) ?? "");
      };
      this.renderFileBody();
    } else {
      this.renderFileBody = undefined;
      this.outputSection.hidden = Boolean(attachment || link);
      this.showOutput(attachment || link ? undefined : output, state, result);
    }
  }

  private showArgs(formatted: string): void {
    const code = this.args.firstElementChild;
    if (code && code.textContent !== formatted) code.textContent = formatted;
  }

  private showOutput(output: unknown, state: keyof typeof states, result?: Wire, rawDiff?: string): void {
    if (this.lastOutput !== output || this.lastRawDiff !== (rawDiff ?? "")) {
      const content = typeof output === "string" ? [{ type: "text", text: output }] : list(output);
      const omit = rawDiff !== undefined && (content.length > 32 || boundedRaw(output) === undefined);
      const top = this.output.scrollTop;
      const left = this.output.scrollLeft;
      this.output.replaceChildren(...(omit ? [el("p", "small muted", tr("原始回执过大，未显示。", "Raw receipt omitted: too large."))] : content.flatMap(value => {
        const node = this.renderOutputPart(object(value));
        if (node?.tagName === "PRE") node.removeAttribute("tabindex");
        return node ?? [];
      })));
      if (rawDiff) {
        const block = codeBlock(rawDiff);
        block.removeAttribute("tabindex");
        block.setAttribute("aria-label", tr("原始回执差异", "Raw result diff"));
        this.output.append(block);
      }
      this.output.scrollTop = top;
      this.output.scrollLeft = left;
      this.lastOutput = output;
      this.lastRawDiff = rawDiff ?? "";
    }
    this.output.hidden = !this.output.childElementCount;
    this.outputLabel.hidden = this.output.hidden;
    this.empty.hidden = !this.output.hidden;
    const placeholder = state === "running" ? tr("等待工具输出…", "Waiting for tool output…")
      : state === "unknown" && !result ? tr("没有可见工具结果。", "No tool result available.")
      : tr("无可显示输出。", "No output to display.");
    if (this.empty.textContent !== placeholder) this.empty.textContent = placeholder;
  }
}

type GroupSource = {
  readonly entries: readonly TranscriptEntry[]; readonly start: number; readonly liveKey: string;
  readonly tools: ReadonlyMap<string, ToolTrace>; readonly calls: ReadonlyMap<string, number>;
  readonly results: ReadonlyMap<string, number>;
};

export function groupToolCalls({ entries, start, liveKey, tools, calls, results }: GroupSource): ReadonlyMap<string, readonly Wire[]> {
  const groups = new Map<string, readonly Wire[]>();
  let visibleTurn = false;
  let run: Wire[] = [];
  const endRun = () => {
    if (run.length > 1) for (const call of run) groups.set(str(call.id), run);
    run = [];
  };
  for (let index = start; index < entries.length; index++) {
    const entry = entries[index];
    const message = entry?.message;
    if (!entry || !message || message.role !== "assistant" || !visibleTurn || entry.key === liveKey || message.streaming === true ||
      clipped(message) || str(message.errorMessage) || (message.stopReason !== undefined && message.stopReason !== "toolUse" && message.stopReason !== "stop")) {
      endRun();
      if (message?.role === "user") visibleTurn = !clipped(message);
      continue;
    }
    const content = list(message.content).map(object);
    if (!content.length) { endRun(); continue; }
    const callIds = new Set(content.flatMap(part => part.type === "toolCall" ? str(part.id) || [] : []));
    const settled = new Map<string, Wire>();
    // Only results contiguous with their originating assistant can bridge to the next message.
    for (let next = entries[index + 1]?.message; next?.role === "toolResult"; next = entries[index + 1]?.message) {
      const id = str(next.toolCallId);
      if (!callIds.has(id) || settled.has(id) || results.get(id) !== index + 1) break;
      settled.set(id, next);
      index++;
    }
    // A non-tool part breaks the run at its own position, not at the message boundary.
    for (const call of content) {
      const id = str(call.id);
      const name = str(call.name).toLowerCase();
      const result = settled.get(id);
      const trace = tools.get(id);
      const stage = trace?.stage;
      const args = call.arguments === undefined ? trace?.args : call.arguments;
      if (call.type === "toolCall" && calls.get(id) === 1 && recapTool(name, args).group && !clipped(call) &&
        result?.isError === false && hasPayload(result) && !clipped(result) && !str(result.errorMessage) &&
        (!str(result.toolName) || str(result.toolName).toLowerCase() === name) && (stage === undefined || stage === "done")) {
        run.push(call);
      } else endRun();
    }
  }
  endRun();
  return groups;
}

export function visibleToolTarget(node?: HTMLElement): HTMLElement | undefined {
  if (!node) return;
  const group = node.closest(".tool-group:not([open])");
  return group?.querySelector<HTMLElement>(":scope > summary") ?? node;
}
