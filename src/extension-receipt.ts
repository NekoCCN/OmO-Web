import { WebError, type WireObject } from "./protocol.ts";

const PREFIX = "OMO_EXT_V1 ";
const MAX_BYTES = 64 * 1024;
const MAX_DEPTH = 64;

type ExtensionReceipt = { version: 1; command: string } &
  ({ ok: true; result: unknown } | { ok: false; error: { code: string; message: string } });

export function serializeExtensionInput(input: WireObject): string {
  let json: string;
  try {
    json = JSON.stringify(input, (_key, value: unknown) => {
      if (typeof value === "number" && !Number.isFinite(value)) throw new RangeError();
      return value;
    }).replace(/\u2028|\u2029/gu, char => char === "\u2028" ? "\\u2028" : "\\u2029");
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw new WebError(400, "invalid_request", "命令参数无法安全序列化。");
  }
  if (Buffer.byteLength(json) > MAX_BYTES) {
    throw new WebError(413, "extension_input_too_large", "命令参数超过 64 KiB。");
  }
  return json;
}

const invalid = () => new WebError(502, "extension_receipt_invalid", "OmO 返回了无效的命令结果。");
const tooLarge = () => new WebError(502, "extension_receipt_too_large", "OmO 命令结果超过 64 KiB。");
const objectValue = (value: unknown): value is WireObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Match structural diagnostics, not arbitrary slash-separated model IDs or
// stored prompt text. ACP health has a public `auth` status, not an auth token.
const hostField = /^(?:prototype|constructor|cwd|workdir|workingdirectory|homedir|rootdir|agentdir|profiledir|basedir|directory|file(?:name)?|path|sessionfile|manifest|module|argv|arguments|args|cmd|command(?:line)?|launch(?:command|args|argv)|executable|binary|env(?:ironment)?|headers?|stderr|stdout|stack(?:trace)?|baseurl|endpoint|\w*(?:apikey|token|password|passwd|secret|credential)s?|authorization|cookies?)$/iu;
const pathField = /(?:Paths?|Files?|Director(?:y|ies)|[_-](?:paths?|files?|director(?:y|ies)))$/u;

function redactText(value: string): string {
  return value
    .replace(/(["'`])(?:~?\/|[a-z]:[\\/]|\\\\|\.\.?\/)[^\r\n]*?\1/giu, "[redacted]")
    .replace(/(?:^|\s)--?[a-z][\w-]*(?:=(?:"[^"\n]*"|'[^'\n]*'|[^\s;,]+))+/gimu, " [redacted]")
    .replace(/\b(?:bearer|basic)\s+[a-z\d._~+/=-]+/giu, "[redacted]")
    .replace(/(?:--)?\b(?:api[-_]?key|[\w-]*token|password|passwd|secret|credentials?|authorization|cookie)(?:\s*[:=]\s*|\s+)(?:"[^"\n]*"|'[^'\n]*'|[^\s;,]+)(?=\s|$|[;,])/giu, "[redacted]")
    .replace(/\b(?:https?|file):\/\/[^\s<>"'`]+/giu, "[redacted]")
    .replace(/(^|[\s(=:\["'`])(?:~?\/(?!\s|$)|[a-z]:[\\/]|\\\\|\.\.?\/)[^\s<>"'`()\[\],;]+/gimu, "$1[redacted]");
}

export function projectExtensionResult(value: unknown, depth = 0, parent?: string): unknown {
  if (depth > MAX_DEPTH) throw invalid();
  if (typeof value === "string") return redactText(value);
  if (typeof value === "number" && !Number.isFinite(value)) throw invalid();
  if (Array.isArray(value)) return value.map(item => projectExtensionResult(item, depth + 1));
  if (!objectValue(value)) return value;
  return Object.fromEntries(Object.entries(value).flatMap(([key, child]) => {
    if (hostField.test(key.replace(/[-_]/gu, "")) || pathField.test(key) || key === "__proto__" || redactText(key) !== key) return [];
    if (key === "machineCommand") {
      return typeof child === "string" && /^\/[A-Za-z0-9_-]{1,64} --json$/u.test(child) ? [[key, child]] : [];
    }
    // This is user-authored content, not a diagnostic. Retain exact bytes.
    if (depth === 1 && parent === "prompt" && key === "text" && typeof child === "string") return [[key, child]];
    return [[key, projectExtensionResult(child, depth + 1, key)]];
  }));
}

function parseReceipt(frame: WireObject & { message: string }, command: string): ExtensionReceipt {
  if (!frame.message.startsWith(PREFIX) || typeof frame.id !== "string" || !frame.id ||
      frame.secret === true || frame.private === true || frame.privateInput) throw invalid();
  const raw = frame.message.slice(PREFIX.length);
  if (Buffer.byteLength(raw) > MAX_BYTES) throw tooLarge();
  let value: unknown;
  try { value = JSON.parse(raw); } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw invalid();
  }
  if (!objectValue(value) || value.version !== 1 || value.command !== command) throw invalid();
  const envelope = { version: 1, command } as const;
  let receipt: ExtensionReceipt;
  if (value.ok === true && Object.hasOwn(value, "result") && !Object.hasOwn(value, "error")) {
    const projected = projectExtensionResult(value.result);
    const result = command === "acp-model" && objectValue(value.result) && Array.isArray(value.result.agents) && objectValue(projected)
      ? { ...projected, manifestConfigured: typeof value.result.manifest === "string" && value.result.manifest.length > 0 }
      : projected;
    receipt = { ...envelope, ok: true, result };
  } else if (value.ok === false && !Object.hasOwn(value, "result") && objectValue(value.error) &&
      typeof value.error.code === "string" && /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/u.test(value.error.code) &&
      typeof value.error.message === "string") {
    receipt = { ...envelope, ok: false, error: { code: value.error.code, message: redactText(value.error.message) } };
  } else throw invalid();
  if (Buffer.byteLength(JSON.stringify(receipt)) > MAX_BYTES) throw tooLarge();
  return receipt;
}

export class ExtensionReceiptWindow {
  #open = true;
  #frame?: WireObject & { message: string };
  #ambiguous = false;
  #failed = false;

  constructor(readonly command: string) {}

  observe(frame: WireObject & { message: string }): void {
    // Peers process multiple wire frames synchronously per read. Order this
    // observation against the continuation on the original prompt promise,
    // not against its enclosing action (which can await other work).
    queueMicrotask(() => {
      if (!this.#open) return;
      if (this.#frame) this.#ambiguous = true;
      else this.#frame = frame;
    });
  }

  observeError(frame: WireObject): boolean {
    if (frame.event !== "command" || frame.extensionPath !== `command:${this.command}`) return false;
    queueMicrotask(() => { if (this.#open) this.#failed = true; });
    return true;
  }

  close(): void { this.#open = false; }

  result(): ExtensionReceipt {
    if (this.#failed) throw new WebError(502, "extension_handler_failed", "OmO 扩展未能确认操作。更改可能已生效，请先检查状态，不要直接重复提交。");
    if (this.#ambiguous) throw new WebError(502, "extension_receipt_ambiguous", "OmO 返回了多条命令结果，无法确认归属。");
    if (!this.#frame) throw new WebError(502, "extension_receipt_missing", "OmO 未随请求返回命令结果。请先确认状态，不要直接重复提交。");
    return parseReceipt(this.#frame, this.command);
  }
}
