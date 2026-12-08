export type SessionDownloadKind = "web" | "history" | "overview" | "live";

export function sessionDownloadBase(kind: SessionDownloadKind, id: string): string | undefined {
  if (/^[a-z0-9-]+$/iu.test(id)) return `/api/downloads/${kind}/${id}`;
}

export function markdownFilePath(href: string): string | undefined {
  // In a Markdown destination a literal query or fragment is not part of
  // the name. A filename containing ? or # can percent-encode it.
  if (/[?#]/u.test(href)) return;
  let path: string;
  try { path = decodeURIComponent(href); }
  catch (error) {
    if (error instanceof URIError) return;
    throw error;
  }
  return localFilePath(path);
}

function localFilePath(path: string): string | undefined {
  if (!path || path.length > 4096 || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(path) ||
      /^(?:[/\\]{2}|\\|~)|[/\\]$/u.test(path)) return;
  const drive = /^[a-z]:[/\\]/iu.test(path);
  if ((drive ? path.slice(2) : path).includes(":")) return;
  if (!/[/\\]/u.test(path) && !/[^.]\.[^./\\]+$/u.test(path)) return;

  if (!drive) {
    const parts = path.split(/[/\\]/u).filter(part => part && part !== ".");
    const resolved: string[] = [];
    for (const part of parts) {
      if (part === "..") resolved.pop();
      else resolved.push(part);
    }
    const internal = /^(?:api|auth)$/iu;
    if (internal.test(parts.find(part => part !== "..") ?? "") || internal.test(resolved[0] ?? "")) return;
  }
  return path;
}

// A directory prefix also identifies extensionless files. Bare names need a
// suffix with a letter so versions and numeric prose remain plain text.
const fileExtension = /[^./\\]\.(?=[\p{L}\p{N}_-]*\p{L})[\p{L}\p{N}_-]{1,24}$/u;
const atom = /["“]([^"”\r\n]+)["”]|(?:^|(?<=[\s("'“‘\[<：:，。；、！？]))(?:(?:[a-z]:[/\\]|\.{1,2}[/\\]|\/(?!\/))[^\r\n"'“”‘’<>{}\[\](),;!?，。；、！？：]{1,512}?\.[\p{L}][\p{L}\p{N}_-]{0,23}(?=$|[\s"'“”‘’<>{}\[\](),;.!?，。；、！？：])|[^\s"'“”‘’<>{}\[\](),;!?，。；、！？：]+)/giu;

function plainFilePath(value: string, allowSpaces: boolean): string | undefined {
  if (!allowSpaces && /\s/u.test(value)) return;
  if (/\s+-{1,2}\w|[|<>`]|\]\(/u.test(value) || /^[\d.]+[/\\][\d.]+$/u.test(value)) return;
  if (/^(?:bun|npm|node|python\d*|cd|cp|mv|cat|ls|git|curl|echo|powershell)\s/iu.test(value)) return;
  if (/%[a-f\d]{2}/iu.test(value) && !markdownFilePath(value)) return;
  if (!/[/\\]/u.test(value) && !fileExtension.test(value)) return;
  if (/\s/u.test(value) && !fileExtension.test(value)) return;
  return localFilePath(value);
}

function fileAnchor(base: string, path: string): HTMLAnchorElement {
  const link = document.createElement("a");
  link.setAttribute("href", `${base}?path=${encodeURIComponent(path)}`);
  link.setAttribute("download", "");
  return link;
}

export function linkPlainFilePaths(fragment: DocumentFragment | Element, base: string): void {
  for (const block of fragment.querySelectorAll<HTMLElement>("pre > code:not([class]), pre > code.language-text, pre > code.language-plaintext")) {
    const lines = block.textContent.split("\n");
    const paths = lines.map(line => plainFilePath(line.trim(), true));
    if (!paths.some(Boolean) || lines.some((line, i) => line.trim() && !paths[i])) continue;
    block.replaceChildren(...lines.flatMap((line, i) => {
      const path = paths[i];
      const ending = i < lines.length - 1 ? "\n" : "";
      if (!path) return [document.createTextNode(line + ending)];
      const link = fileAnchor(base, path);
      link.textContent = line;
      return [link, document.createTextNode(ending)];
    }));
  }
  const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  for (const node of nodes) {
    const parent = node.parentElement;
    if (!parent || parent.closest("a, pre, math, .math-source, button")) continue;
    const text = node.data;
    const code = parent.closest("code");
    if (code) {
      if (code.childNodes.length !== 1) continue;
      const path = plainFilePath(text, true);
      if (!path) continue;
      const link = fileAnchor(base, path);
      code.replaceWith(link);
      link.append(code);
      continue;
    }
    let end = 0;
    const linked = document.createDocumentFragment();
    for (const match of text.matchAll(atom)) {
      const raw = match[1] ?? match[0].replace(/\.+$/u, "");
      const path = plainFilePath(raw, match[1] !== undefined || /^(?:[a-z]:[/\\]|\.{1,2}[/\\]|\/)/iu.test(raw));
      if (!path) continue;
      const index = match.index + Number(match[1] !== undefined);
      linked.append(text.slice(end, index));
      const link = fileAnchor(base, path);
      link.textContent = raw;
      linked.append(link);
      end = index + raw.length;
    }
    if (end) {
      linked.append(text.slice(end));
      node.replaceWith(linked);
    }
  }
}
