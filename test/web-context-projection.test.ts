import { expect, test } from "bun:test";
import { projectWebExtraReply, webExtraRequest, webExtraWrites, type WebContextSnapshot } from "../src/web-extra-management.ts";

const request = webExtraRequest.parse({ surface: "context", input: { action: "show" } });
const count = { entries: 1, textBytes: 17 };
const snapshot: WebContextSnapshot = { source: "context", capturedAt: 1, model: { provider: "fixture", id: "org/model" },
  systemPrompt: { textBytes: 42 }, activeTools: 0, messages: {
    user: count, assistant: count, toolResult: count, branchSummary: null, compactionSummary: null, custom: null, bashExecution: null,
  } };

test("context is an exact read and the result only projects the documented aggregate fields", () => {
  expect(webExtraWrites(request)).toBe(false);
  expect(webExtraRequest.safeParse({ surface: "context", input: { action: "show", enabled: true } }).success).toBe(false);
  const result = { snapshot: { ...snapshot, raw: { cwd: "/private/cwd" }, model: { ...snapshot.model, url: "http://private" },
    messages: { ...snapshot.messages, user: { ...count, sourceText: "private source" } } } };
  expect(projectWebExtraReply({ ok: true, result }, request)).toEqual({ ok: true, result: { snapshot } });
  expect(projectWebExtraReply({ ok: true, result: { snapshot: null } }, request)).toEqual({ ok: true, result: { snapshot: null } });
});

test("context rejects invalid counts and model IDs that would reveal paths", () => {
  for (const invalid of [{ ...snapshot, activeTools: -1 }, { ...snapshot, systemPrompt: { textBytes: 1.5 } },
    { ...snapshot, model: { provider: "fixture", id: "/private/cwd" } }, { ...snapshot, model: { provider: "fixture", id: "C:/private/cwd" } }]) {
    expect(() => projectWebExtraReply({ ok: true, result: { snapshot: invalid } }, request)).toThrow();
  }
});
