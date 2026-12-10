import { statSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";

function regularFile(path) {
  try { return statSync(path).isFile(); }
  catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
    throw error;
  }
}

// Launch an explicit JS entry or the Native npm shim's known entry directly,
// without running a .cmd file through a shell.
export function nativeLaunchEnv(env) {
  if (process.platform !== "win32") return env;
  const command = env.OMO_WEB_BIN || "omo";
  if ((isAbsolute(command) || /[/\\]/u.test(command)) && /\.(?:m?js)$/iu.test(command)) {
    return { ...env, OMO_WEB_NATIVE_SCRIPT: resolve(command) };
  }
  if (command !== "omo" && basename(command).toLowerCase() !== "omo.cmd") return env;
  // Launcher settings copy process.env into an ordinary object. Windows may
  // spell the inherited PATH key as "Path" in that copy.
  const pathKey = Object.keys(env).find(key => key.toUpperCase() === "PATH");
  for (const candidate of command === "omo" ? (env[pathKey] ?? "").split(delimiter) : [dirname(resolve(command))]) {
    const dir = candidate.replace(/^"(.*)"$/u, "$1");
    if (!dir) continue;
    if (command === "omo" && regularFile(join(dir, "omo.exe"))) return env;
    const npmEntry = resolve(dir, "node_modules", "omo-ai", "bin", "omo.js");
    if (regularFile(npmEntry)) return { ...env, OMO_WEB_NATIVE_SCRIPT: npmEntry };
  }
  return env;
}
