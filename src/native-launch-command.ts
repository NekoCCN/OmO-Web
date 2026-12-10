import { resolve } from "node:path";

export function nativeCommand(env: NodeJS.ProcessEnv, platform: NodeJS.Platform,
  bun: string): [string, ...string[]] {
  const command = env.OMO_WEB_BIN || "omo";
  const script = platform === "win32" ? env.OMO_WEB_NATIVE_SCRIPT : undefined;
  if (script) return [bun, "--no-env-file", script];
  if (/[/\\]/u.test(command) && /\.(?:m?js|cjs)$/iu.test(command)) {
    return [bun, "--no-env-file", resolve(command)];
  }
  return [command];
}
