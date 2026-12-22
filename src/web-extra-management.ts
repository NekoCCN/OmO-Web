import { z } from "zod";
import { projectExtensionResult } from "./extension-receipt.ts";
import { WebError } from "./protocol.ts";
import type { WireObject } from "./protocol.ts";

export const WEB_EXTRA_RPC = "omo.web.extra";
export const WEB_EXTRA_BYTES = 64 * 1024;
const title = z.string().min(1).max(256);
const text = z.string().min(1).max(32 * 1024);
const promptEntry = z.object({ name: title, text, mode: z.enum(["start-and-compact", "always"]), enabled: z.boolean() });
const mode = z.enum(["start-and-compact", "always"]);
const percent = z.number().int().min(40).max(100);
const prompts = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({ action: z.literal("get"), name: title }),
  z.strictObject({ action: z.literal("add"), name: title, text, mode: mode.optional(), enabled: z.boolean().optional() }),
  z.strictObject({ action: z.literal("update"), name: title, nextName: title.optional(), text: text.optional(),
    mode: mode.optional(), enabled: z.boolean().optional() }).refine(input =>
    input.nextName !== undefined || input.text !== undefined || input.mode !== undefined || input.enabled !== undefined),
  z.strictObject({ action: z.literal("remove"), name: title, confirm: z.literal(true) }),
]);
export const webExtraRequest = z.discriminatedUnion("surface", [
  z.strictObject({ surface: z.literal("prompts"), input: prompts }),
  z.strictObject({ surface: z.literal("mode"), input: z.strictObject({
    value: z.enum(["omo", "standard", "bot", "liner", "chat", "pure", "purechat"]).optional(),
    collaboration: z.literal("plan").optional(),
  }).refine(input => input.collaboration === undefined || input.value === "standard") }),
  z.strictObject({ surface: z.literal("auto-compact"), input: z.discriminatedUnion("action", [
    z.strictObject({ action: z.literal("show") }),
    z.strictObject({ action: z.literal("preview"), percent }),
    z.strictObject({ action: z.literal("set"), percent, confirm: z.literal(true) }),
    z.strictObject({ action: z.literal("reset"), confirm: z.literal(true) }),
  ]) }),
  z.strictObject({ surface: z.literal("context"), input: z.strictObject({ action: z.literal("show") }) }),
]);
export type WebExtraRequest = z.infer<typeof webExtraRequest>;

export function webExtraWrites(request: WebExtraRequest): boolean {
  switch (request.surface) {
    case "prompts": return request.input.action !== "list" && request.input.action !== "get";
    case "mode": return request.input.value === "omo" || request.input.value === "standard" || request.input.value === "bot";
    case "auto-compact": return request.input.action === "set" || request.input.action === "reset";
    case "context": return false;
  }
}

const resultShape = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), result: z.record(z.string(), z.unknown()) }),
  z.object({ ok: z.literal(false), code: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/u) }),
]);

const count = z.number().int().nonnegative();
const contextCount = z.object({ entries: count, textBytes: count });
const contextResult = z.object({ snapshot: z.object({
  source: z.literal("context"),
  capturedAt: count,
  model: z.object({ provider: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/iu),
    id: z.string().regex(/^(?=.{1,512}$)(?:[a-z0-9][a-z0-9._@+-]*\/)*[a-z0-9][a-z0-9._@+-]*(?::[a-z0-9][a-z0-9._@+-]*)*$/iu) }).nullable(),
  systemPrompt: z.object({ textBytes: count }),
  messages: z.object({ user: contextCount, assistant: contextCount, toolResult: contextCount,
    branchSummary: contextCount.nullable(), compactionSummary: contextCount.nullable(),
    custom: contextCount.nullable(), bashExecution: contextCount.nullable() }),
  activeTools: count.nullable(),
}).nullable() });
export type WebContextSnapshot = NonNullable<z.infer<typeof contextResult>["snapshot"]>;

export function projectWebExtraReply(raw: WireObject, request: WebExtraRequest) {
  const parsed = resultShape.safeParse(raw);
  if (!parsed.success || Buffer.byteLength(JSON.stringify(raw)) > WEB_EXTRA_BYTES) {
    throw new WebError(502, "extra_result_unconfirmed", "未确认 Extra 操作结果，请先查看状态。");
  }
  const receipt = parsed.data;
  if (!receipt.ok) return receipt;
  if (request.surface === "context") {
    const context = contextResult.safeParse(receipt.result);
    if (!context.success) throw new WebError(502, "extra_result_unconfirmed", "未确认上下文构成。");
    return { ok: true, result: context.data } as const;
  }
  const result = projectExtensionResult(receipt.result);
  if (request.surface === "prompts") {
    // This body belongs to the explicitly requested saved prompt, not host diagnostics.
    const prompt = promptEntry.safeParse(receipt.result.prompt);
    if (prompt.success) return { ok: true, result: { ...Object(result), prompt: prompt.data } } as const;
  }
  return { ok: true, result } as const;
}
