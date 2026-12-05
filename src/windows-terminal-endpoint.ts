import { createHash } from "node:crypto";
import { win32 } from "node:path";

const reserved = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])$/iu;

export function windowsTerminalPath(input: string): string | undefined {
  if (input.length > 4096 || !/^[a-z]:[\\/]/iu.test(input)) return;
  const components = input.slice(3).split(/[\\/]/u);
  if (components.some(part => !part || /[<>:"|?*\p{Cc}\p{Cf}]|[. ]$/u.test(part) ||
      reserved.test(part.split(".", 1)[0]?.trimEnd() ?? ""))) return;
  return win32.normalize(input).toLowerCase();
}

export function windowsTerminalEndpoint(logicalPath: string, secret: Buffer) {
  const canonical = windowsTerminalPath(logicalPath);
  if (!canonical || secret.length !== 32) return;
  // Native uses one hash for metadata and another for the actual local pipe.
  const name = createHash("sha256").update(canonical).digest("hex").slice(0, 16);
  const pipe = createHash("sha256").update(canonical).update(secret).digest("hex").slice(0, 32);
  return { name, address: `\\\\.\\pipe\\senpi-rpc-${pipe}` };
}
