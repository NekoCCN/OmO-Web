import { describe, expect, test } from "bun:test";
import { webExtraRequest, webExtraWrites } from "../src/web-extra-management.ts";
import { buildExtraExtensionInput, getExtraExtensionCommand, isExtraExtensionFieldActive, SESSION_MODES, sessionModeById } from "../src/web/extra-extension-actions.ts";

function operation(command: string, id: string) {
  const match = getExtraExtensionCommand(command)?.operations.find((entry) => entry.id === id);
  if (!match) throw new Error(`Missing /${command} ${id}`);
  return match;
}

describe("Extra OmO Extension action definitions", () => {
  test.each([
    ["mode", "show"], ["prompts", "list"], ["auto-compact", "show"], ["subagent-model", "list"],
    ["acp-model", "list"], ["agent-detail", "status"], ["actions", "list"], ["background", "list"],
  ])("/%s opens on its read operation", (name, initial) => {
    const command = getExtraExtensionCommand(name);
    expect(command?.initialOperation).toBe(initial);
    expect(operation(name, initial).effect).toBe("read");
    expect(operation(name, initial).confirmation).toBeUndefined();
  });

  test("unrecognized names have no entry", () => {
    for (const name of ["herdr-status", "planner", "MODE", "constructor"]) {
      expect(getExtraExtensionCommand(name)).toBeUndefined();
    }
  });

  test("prompt text is multiline, and an update does not overwrite unspecified fields", () => {
    const add = operation("prompts", "add");
    expect(add.fields.find(({ key }) => key === "text")?.kind).toBe("textarea");
    expect(buildExtraExtensionInput(add, { name: "review", text: "  first\nsecond\n" })).toEqual({
      ok: true, input: { action: "add", name: "review", text: "  first\nsecond\n", mode: "start-and-compact" },
    });
    const update = operation("prompts", "update");
    expect(buildExtraExtensionInput(update, { name: "review" }).ok).toBe(false);
    expect(buildExtraExtensionInput(update, { name: "review", text: "", nextName: "review-v2", enabled: "false" })).toEqual({
      ok: true, input: { action: "update", name: "review", nextName: "review-v2", enabled: false },
    });
  });

  test("confirmation is separate from form values", () => {
    const remove = operation("prompts", "remove");
    expect(buildExtraExtensionInput(remove, { name: "review", confirm: "true" })).toMatchObject({ ok: false });
    expect(buildExtraExtensionInput(remove, { name: "review" }, true)).toEqual({
      ok: true, input: { action: "remove", name: "review", confirm: true },
    });

    const verify = operation("acp-model", "verify");
    expect(verify.confirmation?.kind).toBe("paid");
    expect(buildExtraExtensionInput(verify, { role: "external-demo" }).ok).toBe(false);
    expect(buildExtraExtensionInput(verify, { role: "external-demo" }, true)).toEqual({
      ok: true, input: { action: "health", role: "external-demo", verify: true, confirm: true },
    });
    expect(buildExtraExtensionInput(operation("acp-model", "health"), { role: "external-demo", verify: "true" }, true)).toEqual({
      ok: true, input: { action: "health", role: "external-demo" },
    });
  });

  test("all five modes switch live; no Standard planning override", () => {
    expect(getExtraExtensionCommand("mode")?.operations.map(op => op.id)).toEqual(["show", "switch"]);
    expect(SESSION_MODES.map((mode) => mode.id)).toEqual(["omo", "standard", "bot", "senpi", "chat"]);
    expect(sessionModeById("senpi")?.detail[0]).toContain("原生编码工具面");
    expect(sessionModeById("chat")?.detail[0]).toContain("只读检索");
    for (const value of ["omo", "standard", "bot", "senpi", "chat"]) {
      const req = webExtraRequest.parse({ surface: "mode", input: { value } });
      expect(webExtraWrites(req)).toBe(true);
      expect(webExtraRequest.safeParse({ surface: "mode", input: { value, collaboration: "plan" } }).success).toBe(false);
    }
    expect(webExtraWrites(webExtraRequest.parse({ surface: "mode", input: {} }))).toBe(false);
    for (const value of ["liner", "pure", "purechat"]) {
      expect(webExtraRequest.safeParse({ surface: "mode", input: { value } }).success).toBe(false);
    }
  });

  test("mode switch accepts every live mode through one form", () => {
    const live = operation("mode", "switch");
    expect(live.boundary?.kind).toBe("native-result");
    for (const value of ["omo", "standard", "bot", "senpi", "chat"]) {
      expect(buildExtraExtensionInput(live, { value })).toEqual({ ok: true, input: { value } });
    }
  });

  test("compaction uses numeric percentages and no confirm on previews", () => {
    const preview = operation("auto-compact", "preview");
    expect(buildExtraExtensionInput(preview, { percent: "45" }, true)).toEqual({
      ok: true, input: { action: "preview", percent: 45 },
    });
    expect(buildExtraExtensionInput(preview, { percent: "45.5" }).ok).toBe(false);
  });

  test.each([19, 20, 39, 80, 81, 45.5])("compaction forms and API enforce integer thresholds from 20 to 80: %d", percent => {
    const valid = [20, 39, 80].includes(percent);
    for (const action of ["preview", "set"]) {
      const input: Record<string, string | number | boolean> = { action, percent };
      if (action === "set") input.confirm = true;
      const built = buildExtraExtensionInput(operation("auto-compact", action), { percent: String(percent) }, true);
      expect(built.ok).toBe(valid);
      if (valid) expect(built).toEqual({ ok: true, input });
      expect(webExtraRequest.safeParse({ surface: "auto-compact", input }).success).toBe(valid);
    }
  });

  test("route fields preserve structured binding, explicit null, and omission", () => {
    const binding = operation("subagent-model", "set-binding");
    const target = { section: "categories", name: "worker" };
    expect(binding.fields.some(({ kind }) => kind === "json")).toBe(false);
    const fields = { ...target, backend: "external-demo", model: "m" };
    expect(buildExtraExtensionInput(binding, fields, true)).toEqual({
      ok: true, input: { action: "set", kind: "native", section: "categories", name: "worker", field: "acpBinding",
        value: { backend: "external-demo", model: "m" }, confirm: true },
    });
    expect(buildExtraExtensionInput(binding, { ...fields, reasoningMode: "id", reasoning: "default" }, true)).toEqual({
      ok: true, input: { action: "set", kind: "native", section: "categories", name: "worker", field: "acpBinding",
        value: { backend: "external-demo", model: "m", reasoning: "default" }, confirm: true },
    });
    expect(buildExtraExtensionInput(binding, { ...fields, reasoningMode: "default", reasoning: "ignored" }, true)).toEqual({
      ok: true, input: { action: "set", kind: "native", section: "categories", name: "worker", field: "acpBinding",
        value: { backend: "external-demo", model: "m", reasoning: null }, confirm: true },
    });
    expect(buildExtraExtensionInput(binding, { ...fields, modelMode: "default" }, true)).toEqual({
      ok: true, input: { action: "set", kind: "native", section: "categories", name: "worker", field: "acpBinding",
        value: { backend: "external-demo", model: null }, confirm: true },
    });
    expect(buildExtraExtensionInput(binding, { ...fields, modelMode: "default", reasoningMode: "id", reasoning: "high" }, true)).toMatchObject({ ok: false, field: "reasoningMode" });
    expect(buildExtraExtensionInput(binding, { ...fields, model: "" }, true)).toMatchObject({ ok: false, field: "model" });
    expect(buildExtraExtensionInput(binding, fields)).toMatchObject({ ok: false, kind: "confirmation-required" });
    const advanced = operation("subagent-model", "set-binding-json");
    expect(advanced.advanced).toBe(true);
    expect(buildExtraExtensionInput(advanced, { ...target, value: "{broken}" }, true).ok).toBe(false);
    expect(buildExtraExtensionInput(advanced, { ...target, value: '{"backend":"external-demo","model":null}' }, true)).toEqual({
      ok: true, input: { action: "set", kind: "native", section: "categories", name: "worker", field: "acpBinding",
        value: { backend: "external-demo", model: null }, confirm: true },
    });
    const clear = operation("subagent-model", "clear-binding");
    expect(buildExtraExtensionInput(clear, target).ok).toBe(false);
    expect(buildExtraExtensionInput(clear, target, true)).toEqual({
      ok: true, input: { action: "set", kind: "native", section: "categories", name: "worker", field: "acpBinding", value: null, confirm: true },
    });
    const probe = operation("subagent-model", "probe-binding");
    expect(buildExtraExtensionInput(probe, target)).toEqual({
      ok: true, input: { action: "probe", kind: "native", section: "categories", name: "worker" },
    });
    expect(buildExtraExtensionInput(probe, { ...target, modelMode: "default" })).toEqual({
      ok: true, input: { action: "probe", kind: "native", section: "categories", name: "worker", model: null },
    });
    expect(buildExtraExtensionInput(probe, { ...target, modelMode: "id", model: "null" })).toEqual({
      ok: true, input: { action: "probe", kind: "native", section: "categories", name: "worker", model: "null" },
    });
    expect(buildExtraExtensionInput(operation("acp-model", "clear-default"), { role: "external-demo" }, true)).toEqual({
      ok: true, input: { action: "set", role: "external-demo", model: null, confirm: true },
    });
  });

  test("browser visibility and submission use the same conditional field rules", () => {
    const binding = operation("subagent-model", "set-binding");
    const visible = (values: Record<string, string>) => binding.fields.filter((field) => isExtraExtensionFieldActive(binding, field, values)).map(({ key }) => key);
    expect(visible({})).toContain("model");
    expect(visible({})).not.toContain("reasoning");
    expect(visible({ modelMode: "default" })).not.toContain("model");
    expect(visible({ reasoningMode: "id" })).toContain("reasoning");
  });

  test("session reads match upstream keys and omit UI-only operation IDs", () => {
    expect(buildExtraExtensionInput(operation("agent-detail", "status"), { taskId: "st_demo" })).toEqual({
      ok: true, input: { taskId: "st_demo" },
    });
    for (const command of ["actions", "background"]) {
      expect(buildExtraExtensionInput(operation(command, "list"), {})).toEqual({ ok: true, input: {} });
    }
  });

  test("each form declares only the request keys supported by its upstream operation", () => {
    const contracts = {
      mode: { show: "", switch: "value" },
      prompts: { list: "action", get: "action name", add: "action mode name text", update: "action enabled mode name nextName text", remove: "action confirm name" },
      "auto-compact": { show: "action", preview: "action percent", set: "action confirm percent", reset: "action confirm" },
      "subagent-model": {
        list: "action kind",
        "show-native": "action kind name section",
        "show-external": "action kind name",
        create: "action confirm description instructions kind model name section",
        "set-native": "action confirm field kind name section value",
        "probe-external": "action kind name",
        "probe-binding": "action backend kind model name section",
        "set-binding": "action confirm field kind name section value",
        "set-binding-json": "action confirm field kind name section value",
        "clear-binding": "action confirm field kind name section value",
        "set-external": "action confirm field kind name value",
      },
      "acp-model": {
        list: "action", models: "action role", health: "action model role", verify: "action confirm model role verify",
        "set-default": "action confirm model role", "clear-default": "action confirm model role",
        enable: "action confirm role", disable: "action confirm role",
      },
      "agent-detail": { status: "taskId" }, actions: { list: "" }, background: { list: "" },
    };
    for (const [name, expected] of Object.entries(contracts)) {
      const actual = Object.fromEntries(getExtraExtensionCommand(name)?.operations.map((op) => [
        op.id,
        [...new Set([...Object.keys(op.fixed), ...op.fields.map(({ key, target }) => target?.[0] ?? key), ...(op.confirmation ? ["confirm"] : [])])].sort().join(" "),
      ]) ?? []);
      expect(actual).toEqual(expected);
    }
  });
});
