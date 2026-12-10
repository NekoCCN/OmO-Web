import { WebError, array, record } from "./protocol.ts";
import { dedicatedCommands, terminalOnlyCommands } from "./command-ownership.ts";

const str = (value: unknown): string => typeof value === "string" ? value : "";

export const COMMAND_SOURCES = ["extension", "prompt", "skill"] as const;
export type CommandSource = (typeof COMMAND_SOURCES)[number];

export type NativeCommand = {
  readonly name: string;
  readonly description: string;
  readonly source: CommandSource;
  /** Canonical invocation: `/name` for extension/prompt commands, `$name` for skills. */
  readonly invocation: string;
  readonly machine?: "omo-ext-v1";
};

const SHORT_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const SKILL_NAME = /^skill:[A-Za-z0-9-]{1,64}$/;
const SKILL_SHORT = /^[A-Za-z0-9-]{1,64}$/;
const reservedCommands = new Set([...dedicatedCommands, ...terminalOnlyCommands].map(name => `/${name}`));
const machinePackage = /^git:github\.com\/NekoCCN\/extra-omo-extension(?:@[A-Za-z0-9_-][A-Za-z0-9._/-]{0,254})?$/u;

/** These names have a dedicated Web path or require the local terminal, not the command relay. */
export function refuseRuntimeCommandRelay(text: string): void {
  const head = text.split(/\s/u, 1)[0];
  if (head && reservedCommands.has(head)) {
    throw new WebError(400, "runtime_command_local", "请在 Web 使用该命令的专用入口，或在本机 OmO 终端执行终端专用命令。");
  }
}

export function isCommandSource(value: unknown): value is CommandSource {
  return value === "extension" || value === "prompt" || value === "skill";
}

/** Canonical invocation for a registered command, or undefined when the row is not trusted. */
export function invocationFor(name: string, source: CommandSource): string | undefined {
  if (source === "skill") {
    if (!SKILL_NAME.test(name)) return;
    return `$${name.slice("skill:".length)}`;
  }
  if (!SHORT_NAME.test(name)) return;
  return `/${name}`;
}

/**
 * Project raw `get_commands` rows to browser-safe command rows. Only currently
 * registered extension/prompt/skill commands survive; `sourceInfo` (paths and
 * discovery metadata) is always dropped.
 */
export function projectCommands(value: unknown, extraCommandPaths?: ReadonlySet<string>): NativeCommand[] {
  const entries = array(value).flatMap((entry) => {
    const raw = record(entry);
    const name = str(raw.name);
    const source = raw.source;
    if (!name || !isCommandSource(source)) return [];
    const invocation = invocationFor(name, source);
    if (!invocation || reservedCommands.has(invocation)) return [];
    return [{ name, description: str(raw.description), source, invocation, sourceInfo: record(raw.sourceInfo) }];
  });
  const seen = new Set<string>();
  const ambiguous = new Set<string>();
  for (const { invocation } of entries) {
    if (seen.has(invocation)) ambiguous.add(invocation);
    seen.add(invocation);
  }
  return entries.map(({ sourceInfo, ...row }) => {
    const packageSource = sourceInfo.source;
    const fromPackage = sourceInfo.origin === "package" &&
      typeof packageSource === "string" && packageSource === packageSource.trim() && machinePackage.test(packageSource);
    // Native labels explicit --extension registrations as CLI rather than package resources.
    const fromStartup = packageSource === "cli" && sourceInfo.origin === "top-level" && sourceInfo.scope === "temporary" &&
      typeof sourceInfo.path === "string" && extraCommandPaths?.has(sourceInfo.path);
    const machine = row.source === "extension" && !ambiguous.has(row.invocation) && (fromPackage || fromStartup);
    return machine ? { ...row, machine: "omo-ext-v1" } : row;
  });
}

export function legacySkillInvocation(name: string): string | undefined {
  if (!SKILL_NAME.test(name)) return;
  return `/${name}`;
}

/** Resolve a client-supplied invocation against the current registry, accepting legacy `/skill:name`. */
export function resolveCommand(commands: readonly NativeCommand[], invocation: string): NativeCommand | undefined {
  const direct = commands.find(command => command.invocation === invocation);
  if (direct) return direct;
  if (invocation.startsWith("/skill:")) {
    return commands.find(command =>
      command.source === "skill" && legacySkillInvocation(command.name) === invocation);
  }
  return;
}

const MAX_ARGUMENTS = 2000;
const CONTROL_CHARS = /[\0-\x1f\x7f]/;

/**
 * Compose the single native input line for a resolved command. The invocation
 * is already registry-validated (one token, no whitespace); arguments must be
 * a single line so the composed message cannot grow a second command line or a
 * terminal prefix beyond the validated invocation.
 */
export function composeMessage(command: NativeCommand, args?: string): string {
  const invocation = command.invocation;
  if (!invocation || CONTROL_CHARS.test(invocation) || !/^[//$]/.test(invocation)) {
    throw new WebError(400, "invalid_command", "该命令的调用形式不可用。");
  }
  if (args === undefined) return invocation;
  if (args.length > MAX_ARGUMENTS || CONTROL_CHARS.test(args)) {
    throw new WebError(400, "invalid_arguments", "命令参数限单行，不可过长。");
  }
  const trimmed = args.trim();
  return trimmed ? `${invocation} ${trimmed}` : invocation;
}
