// Mode choices require the five-mode Extra launcher.
// The Native command catalogue, not this lookup, determines whether a command is installed.
type Copy = readonly [zh: string, en: string];
type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
type Input = Record<string, JsonValue>;

type FieldMatch = { readonly key: string; readonly value: string };
type FieldBase = {
  readonly key: string;
  readonly label: Copy;
  readonly required?: boolean;
  readonly help?: Copy;
  readonly target?: readonly [key: string, property?: string];
  readonly activeWhen?: FieldMatch;
};
export type ExtraExtensionField = FieldBase & (
  | { readonly kind: "text" | "textarea"; readonly pattern?: string }
  | { readonly kind: "integer"; readonly min?: number; readonly max?: number }
  | { readonly kind: "choice"; readonly choices: readonly Choice[]; readonly initial?: string }
  | { readonly kind: "json"; readonly types: readonly ("object" | "null" | "string")[]; readonly example: string }
);
type Choice = {
  readonly id: string;
  readonly value?: string | boolean | null;
  readonly label: Copy;
  readonly requires?: FieldMatch & { readonly message: Copy };
};

function sessionMode<const Id extends string>(id: Id, name: string, summary: Copy, detail: Copy) {
  const label: Copy = [`${name} · ${summary[0]}`, `${name} · ${summary[1]}`];
  return { id, name, label, detail };
}

export const SESSION_MODES = [
  sessionMode("omo", "OmO", ["完整编排", "Full orchestration"], ["规划检查点 + 多-agent 编排，工具全开", "Planning checkpoint + orchestration, all tools"]),
  sessionMode("standard", "Standard", ["标准工具", "Standard tools"], ["OmO 工具全开，仅去掉模式引导", "OmO tools, mode guidance removed"]),
  sessionMode("bot", "Bot", ["委派执行", "Delegated execution"], ["主会话只派工，写入与 shell 交给子任务", "Main session delegates; edits and shell go to workers"]),
  sessionMode("senpi", "Senpi", ["原生简洁", "Native lean"], ["原生编码工具面：读写、shell、检索与提问，无 OmO 任务/记忆", "Native coding surface: read/write, shell, search and questions; no OmO tasks or memory"]),
  sessionMode("chat", "Chat", ["只读问答", "Read-only Q&A"], ["仅提问与只读检索，禁用 shell 输入", "Questions and read-only search only; shell input refused"]),
] as const;

export type SessionModeId = (typeof SESSION_MODES)[number]["id"];

export function sessionModeById(id: string) {
  return SESSION_MODES.find((mode) => mode.id === id);
}

export function isSessionModeId(id: string): id is SessionModeId {
  return SESSION_MODES.some((mode) => mode.id === id);
}

export type ExtraExtensionOperation = {
  readonly id: string;
  readonly label: Copy;
  readonly effect: "read" | "write" | "inference";
  readonly fixed: Readonly<Input>;
  readonly fields: readonly ExtraExtensionField[];
  readonly help?: Copy;
  readonly advanced?: boolean;
  readonly atLeastOne?: readonly string[];
  readonly confirmation?: { readonly kind: "write" | "destructive" | "paid"; readonly message: Copy };
  readonly boundary?: {
    readonly kind: "native-result" | "next-staged-runtime" | "user-config";
    readonly message: Copy;
  };
};

export type ExtraExtensionCommand = {
  readonly label: Copy;
  readonly initialOperation: string;
  readonly operations: readonly ExtraExtensionOperation[];
};

const choice = (id: string, label: Copy, value: string | boolean = id): Choice => ({ id, label, value });
const exactChoices = (...ids: string[]) => ids.map((id) => choice(id, [id, id]));
const text = (key: string, label: Copy, required = true): ExtraExtensionField => ({ key, kind: "text", label, required });
const textarea = (key: string, label: Copy, required = true): ExtraExtensionField => ({ key, kind: "textarea", label, required });
const select = (key: string, label: Copy, choices: readonly Choice[], options: { required?: boolean; initial?: string } = {}): ExtraExtensionField =>
  ({ key, kind: "choice", label, choices, ...options });
const json = (key: string, label: Copy, types: readonly ("object" | "null" | "string")[], example: string, help: Copy, required = true): ExtraExtensionField =>
  ({ key, kind: "json", label, types, example, help, required });

type OperationOptions = Omit<ExtraExtensionOperation, "id" | "label" | "effect" | "fixed" | "fields">;
const read = (id: string, label: Copy, fixed: Input = {}, fields: readonly ExtraExtensionField[] = [], options: OperationOptions = {}): ExtraExtensionOperation =>
  ({ id, label, effect: "read", fixed, fields, ...options });
const confirmWrite = { kind: "write", message: ["保存此更改？", "Save this change?"] } as const;
const write = (id: string, label: Copy, fixed: Input, fields: readonly ExtraExtensionField[] = [], options: OperationOptions = {}): ExtraExtensionOperation =>
  ({ id, label, effect: "write", fixed, fields, confirmation: confirmWrite, ...options });

const promptName = text("name", ["名称", "Name"]);
const promptText: Copy = ["提示词正文", "Prompt text"];
const schedules = [choice("start-and-compact", ["会话开始及压缩后", "On start and after compaction"]), choice("always", ["每轮", "Every turn"])];
const schedule = (initial?: string) => select("mode", ["应用时机", "Schedule"], schedules, { initial });
const percent: ExtraExtensionField = {
  key: "percent", kind: "integer", label: ["压缩阈值 (%)", "Compaction threshold (%)"], required: true, min: 20, max: 80,
  help: ["请输入 20 到 80 的整数，不能超过当前模型的自适应基线。", "Enter an integer from 20 to 80, no higher than the model’s adaptive baseline."],
};
const nativeSection = select("section", ["路由类型", "Route type"], [choice("agents", ["角色", "Role"]), choice("categories", ["分类", "Category"])],
  { required: true, initial: "agents" });
const nativeRoute = [nativeSection, text("name", ["路由名称", "Route name"])];
const externalRoute = text("name", ["外部角色", "External role"]);
const acpRole = text("role", ["ACP 后端角色", "ACP backend role"]);
const modelId: Copy = ["模型 ID", "Model ID"];
const adapterDefault: Copy = ["适配器默认", "Adapter default"];
function modelFields(target: NonNullable<FieldBase["target"]>, optional: boolean): ExtraExtensionField[] {
  return [
    { key: "modelMode", kind: "choice", label: ["模型选择", "Model selection"], target,
      initial: optional ? "omit" : "id", required: true, choices: [
        ...(optional ? [{ id: "omit", label: ["不指定模型", "Omit model"] as const }] : []),
        { id: "default", label: adapterDefault, value: null },
        { id: "id", label: ["指定模型 ID", "Use model ID"] },
      ] },
    { key: "model", kind: "text", label: modelId, target, required: true, activeWhen: { key: "modelMode", value: "id" } },
  ];
}
const candidateModel = modelFields(["model"], true);
const bindingFields: ExtraExtensionField[] = [
  { ...text("backend", ["ACP 后端角色", "ACP backend role"]), target: ["value", "backend"] },
  ...modelFields(["value", "model"], false),
  { key: "reasoningMode", kind: "choice", label: ["思考档位", "Thinking"], target: ["value", "reasoning"],
    initial: "omit", required: true, choices: [
      { id: "omit", label: ["不指定档位", "Omit Thinking"] },
      { id: "default", label: adapterDefault, value: null },
      { id: "id", label: ["指定档位 ID", "Use Thinking ID"], requires: {
        key: "modelMode", value: "id", message: ["指定思考档位前请先指定模型 ID。", "Choose an explicit model ID before setting Thinking."],
      } },
    ], help: ["不指定或选适配器默认都会移除原有档位覆盖。", "Omitting Thinking or choosing Adapter default removes a saved override."] },
  { key: "reasoning", kind: "text", label: ["思考档位 ID", "Thinking ID"], target: ["value", "reasoning"],
    required: true, activeWhen: { key: "reasoningMode", value: "id" } },
];
const preflightCopy: Copy = ["打开预检会话，不发送模型请求。", "Opens a preflight session without sending a model prompt."];
const stagedBoundary: ExtraExtensionOperation["boundary"] = {
  kind: "next-staged-runtime",
  message: ["保存后仅在新启动的 ACP Native 运行环境生效，不改变当前会话或任务。",
    "Takes effect only in a newly staged ACP Native runtime; current sessions and tasks keep their routes."],
};
const nativeConfigBoundary: ExtraExtensionOperation["boundary"] = {
  kind: "user-config",
  message: ["写入 Native 用户配置；项目覆盖仍优先。使用新路由前请重新启动 Native。",
    "Writes Native user configuration; project overrides still take precedence. Restart Native before using changed routes."],
};

const commands: Readonly<Record<string, ExtraExtensionCommand>> = {
  mode: {
    label: ["会话模式", "Session mode"], initialOperation: "show", operations: [
      read("show", ["查看模式", "Show mode"]),
      { id: "switch", label: ["切换实时模式", "Switch live mode"], effect: "write", fixed: {},
        fields: [select("value", ["模式", "Mode"], SESSION_MODES.map((mode) => choice(mode.id, mode.label)), { required: true })],
        boundary: { kind: "native-result", message: ["五种模式均在当前会话热切换；若本会话以 --session-mode 启动，请普通重开后再切换。",
          "All five modes switch live in this session. If launched with --session-mode, reopen normally before switching."] } },
    ],
  },
  prompts: {
    label: ["提示词库", "Prompt library"], initialOperation: "list", operations: [
      read("list", ["列出提示词", "List prompts"], { action: "list" }),
      read("get", ["读取正文", "Read prompt"], { action: "get" }, [promptName]),
      write("add", ["新增提示词", "Add prompt"], { action: "add" }, [promptName, textarea("text", promptText), schedule("start-and-compact")],
        { confirmation: undefined, help: ["新增后默认停用。", "New prompts are disabled by default."] }),
      write("update", ["编辑提示词", "Edit prompt"], { action: "update" }, [promptName, text("nextName", ["新名称", "New name"], false),
        textarea("text", promptText, false), schedule(), select("enabled", ["启用状态", "Status"], [
          choice("true", ["启用", "Enabled"], true), choice("false", ["停用", "Disabled"], false),
        ])], { atLeastOne: ["nextName", "text", "mode", "enabled"], confirmation: undefined }),
      write("remove", ["删除提示词", "Delete prompt"], { action: "remove" }, [promptName], {
        confirmation: { kind: "destructive", message: ["永久删除这条提示词？", "Permanently delete this prompt?"] },
      }),
    ],
  },
  "auto-compact": {
    label: ["自动压缩", "Auto-compaction"], initialOperation: "show", operations: [
      read("show", ["查看配置", "Show settings"], { action: "show" }),
      read("preview", ["预览阈值", "Preview threshold"], { action: "preview" }, [percent]),
      write("set", ["保存阈值", "Save threshold"], { action: "set" }, [percent], {
        help: ["仅保存用户配置，不执行压缩。", "Saves user settings without running compaction."],
      }),
      write("reset", ["清除自定义阈值", "Clear custom threshold"], { action: "reset" }, [], {
        confirmation: { kind: "destructive", message: ["移除用户配置中的阈值覆盖？", "Remove the threshold override from user settings?"] },
      }),
    ],
  },
  "subagent-model": {
    label: ["子代理路由", "Subagent routes"], initialOperation: "list", operations: [
      read("list", ["列出路由", "List routes"], { action: "list" }, [select("kind", ["筛选路由", "Route filter"], [
        choice("native", ["原生", "Native"]), choice("external", ["外部", "External"]),
      ])]),
      read("show-native", ["查看原生路由", "Show native route"], { action: "show", kind: "native" }, nativeRoute),
      read("show-external", ["查看外部路由", "Show external route"], { action: "show", kind: "external" }, [externalRoute]),
      write("create", ["创建原生路由", "Create native route"], { action: "create", kind: "native" }, [...nativeRoute,
        textarea("description", ["描述", "Description"], false), textarea("instructions", ["指令", "Instructions"], false),
        text("model", modelId, false)], { boundary: nativeConfigBoundary }),
      write("set-native", ["编辑原生路由", "Edit native route"], { action: "set", kind: "native" }, [...nativeRoute,
        select("field", ["修改字段", "Field to edit"], [choice("model", modelId), choice("reasoning", ["思考档位", "Thinking level"]),
          choice("description", ["描述", "Description"])], { required: true }),
        json("value", ["新值", "New value"], ["string", "null"], '"new value"',
          ["字符串需加引号；清除描述用 null。", "Quote strings; use null to clear the description."])], { boundary: nativeConfigBoundary }),
      read("probe-external", ["预检外部路由", "Preflight external route"], { action: "probe", kind: "external" }, [externalRoute], { help: preflightCopy }),
      read("probe-binding", ["预检 ACP 绑定", "Preflight ACP binding"], { action: "probe", kind: "native" }, [...nativeRoute,
        text("backend", ["候选后端", "Candidate backend"], false), ...candidateModel], {
        help: ["留空后端和模型时检查已保存的绑定；只填后端则检查其默认模型。不发送模型请求。",
          "Omit backend and model to check the saved binding; supply only a backend for its default model. Sends no model prompt."],
      }),
      write("set-binding", ["配置 ACP 绑定", "Configure ACP binding"], { action: "set", kind: "native", field: "acpBinding" },
        [...nativeRoute, ...bindingFields], { boundary: stagedBoundary }),
      write("set-binding-json", ["高级：编辑绑定 JSON", "Advanced: edit binding JSON"], { action: "set", kind: "native", field: "acpBinding" }, [...nativeRoute,
        json("value", ["绑定 JSON", "Binding JSON"], ["object"], '{"backend":"external-example","model":null}',
          ["填写 backend、model（模型 ID 或 null）及可选 reasoning（档位 ID 或 null）。",
            "Set backend, model (ID or null), and optional reasoning (ID or null)."])], { boundary: stagedBoundary, advanced: true }),
      write("clear-binding", ["清除 ACP 绑定", "Clear ACP binding"], { action: "set", kind: "native", field: "acpBinding", value: null }, nativeRoute, {
        boundary: stagedBoundary,
        confirmation: { kind: "destructive", message: ["移除此 ACP 绑定并恢复原生路由？", "Remove this ACP binding and restore native routing?"] },
      }),
      write("set-external", ["编辑外部角色默认模型", "Edit external role default"], { action: "set", kind: "external", field: "model" }, [externalRoute,
        json("value", modelId, ["string", "null"], '"model-id"', ["输入带引号的模型 ID，或用 null 恢复适配器默认模型。",
          "Enter a quoted model ID or null to restore the adapter default."])], { boundary: stagedBoundary }),
    ],
  },
  "acp-model": {
    label: ["ACP 模型与后端", "ACP models and backends"], initialOperation: "list", operations: [
      read("list", ["列出后端", "List backends"], { action: "list" }, [], { help: ["只读取清单，不启动后端。", "Reads the manifest without starting backends."] }),
      read("models", ["查看模型目录", "Browse model catalogue"], { action: "models" }, [{ ...acpRole, required: false }], {
        help: ["不发送模型请求。留空查看已启用后端，也可指定一个已禁用的后端。",
          "Sends no model prompt. Leave blank for enabled backends, or specify a backend including a disabled one."],
      }),
      read("health", ["预检后端", "Preflight backend"], { action: "health" }, [acpRole, ...candidateModel], { help: preflightCopy }),
      { id: "verify", label: ["验证模型（可能计费）", "Verify model (may incur cost)"], effect: "inference",
        fixed: { action: "health", verify: true }, fields: [acpRole, ...candidateModel], confirmation: {
          kind: "paid", message: ["向所选后端发送一次真实模型请求？可能计费或消耗额度。", "Send one real model request to this backend? It may incur cost or use quota."],
        } },
      write("set-default", ["设置外部角色默认模型", "Set external role default"], { action: "set" }, [acpRole, text("model", modelId)], { boundary: stagedBoundary }),
      write("clear-default", ["恢复适配器默认模型", "Restore adapter default"], { action: "set", model: null }, [acpRole], { boundary: stagedBoundary }),
      write("enable", ["启用后端", "Enable backend"], { action: "enable" }, [acpRole], { boundary: stagedBoundary }),
      write("disable", ["禁用后端", "Disable backend"], { action: "disable" }, [acpRole], { boundary: stagedBoundary }),
    ],
  },
  "agent-detail": {
    label: ["任务状态", "Task status"], initialOperation: "status", operations: [
      read("status", ["读取本会话任务状态", "Read task status in this session"], {}, [{
        key: "taskId", label: ["任务 ID", "Task ID"], kind: "text", required: true, pattern: "^st_[A-Za-z0-9_-]{1,96}$",
        help: ["填入 st_ 开头的 Native 任务 ID。", "Enter a Native task ID starting with st_."],
      }]),
    ],
  },
  actions: {
    label: ["侧栏操作", "Sidebar actions"], initialOperation: "list", operations: [read("list", ["列出操作", "List actions"])],
  },
  background: {
    label: ["后台任务", "Background jobs"], initialOperation: "list", operations: [read("list", ["读取任务与监视器", "Read jobs and monitors"])],
  },
};

export function getExtraExtensionCommand(name: string): ExtraExtensionCommand | undefined {
  return Object.hasOwn(commands, name) ? commands[name] : undefined;
}

export type ExtraExtensionInputResult =
  | { readonly ok: true; readonly input: Input }
  | { readonly ok: false; readonly kind: "invalid-field" | "missing-change" | "confirmation-required"; readonly field?: string; readonly message: Copy };

function fieldValue(field: ExtraExtensionField, values: Readonly<Record<string, string | undefined>>): string | undefined {
  return values[field.key] ?? (field.kind === "choice" ? field.initial : undefined);
}

function matchesField(operation: ExtraExtensionOperation, values: Readonly<Record<string, string | undefined>>, match: FieldMatch): boolean {
  const source = operation.fields.find(({ key }) => key === match.key);
  return source !== undefined && fieldValue(source, values) === match.value;
}

export function isExtraExtensionFieldActive(
  operation: ExtraExtensionOperation,
  field: ExtraExtensionField,
  values: Readonly<Record<string, string | undefined>>,
): boolean {
  return !field.activeWhen || matchesField(operation, values, field.activeWhen);
}

/** Browser controls supply strings (choice IDs, not their JSON values). Blank optional controls are omitted. */
export function buildExtraExtensionInput(
  operation: ExtraExtensionOperation,
  values: Readonly<Record<string, string | undefined>>,
  confirmed = false,
): ExtraExtensionInputResult {
  const input: Input = { ...operation.fixed };
  const groups: Record<string, Input> = {};
  for (const field of operation.fields) {
    if (!isExtraExtensionFieldActive(operation, field, values)) continue;
    const invalid = (message: Copy): ExtraExtensionInputResult => ({ ok: false, kind: "invalid-field", field: field.key, message });
    const raw = fieldValue(field, values);
    if (!raw?.trim()) {
      if (field.required) return invalid(["请填写此项。", "This field is required."]);
      continue;
    }
    let mapped: JsonValue | undefined;
    switch (field.kind) {
      case "text":
      case "textarea":
        if (field.pattern && !new RegExp(field.pattern, "u").test(raw)) return invalid(["格式无效。", "Invalid format."]);
        mapped = raw;
        break;
      case "choice": {
        const selected = field.choices.find(({ id }) => id === raw);
        if (!selected) return invalid(["请选择列出的选项。", "Choose a listed option."]);
        if (selected.requires && !matchesField(operation, values, selected.requires)) return invalid(selected.requires.message);
        mapped = selected.value;
        break;
      }
      case "integer": {
        const value = Number(raw);
        if (!/^-?\d+$/.test(raw) || !Number.isSafeInteger(value) ||
            (field.min !== undefined && value < field.min) || (field.max !== undefined && value > field.max)) {
          return invalid(["请输入范围内的整数。", "Enter an integer in range."]);
        }
        mapped = value;
        break;
      }
      case "json": {
        let value: JsonValue;
        try { value = JSON.parse(raw); } catch { return invalid(["JSON 格式无效。", "Invalid JSON."]); }
        const type = value === null ? "null" : typeof value === "string" ? "string" :
          typeof value === "object" && !Array.isArray(value) ? "object" : undefined;
        if (!type || !field.types.includes(type)) return invalid(["此项不接受该 JSON 类型。", "This field does not accept that JSON type."]);
        mapped = value;
        break;
      }
    }
    if (mapped === undefined) continue;
    const [key, property] = field.target ?? [field.key];
    if (property === undefined) input[key] = mapped;
    else (groups[key] ??= {})[property] = mapped;
  }
  Object.assign(input, groups);
  if (operation.atLeastOne && !operation.atLeastOne.some((key) => Object.hasOwn(input, key))) {
    return { ok: false, kind: "missing-change", message: ["请至少填写一项更改。", "Provide at least one change."] };
  }
  if (operation.confirmation) {
    if (confirmed !== true) return { ok: false, kind: "confirmation-required", message: operation.confirmation.message };
    input.confirm = true;
  }
  return { ok: true, input };
}
