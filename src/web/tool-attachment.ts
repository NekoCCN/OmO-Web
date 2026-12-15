import { el, object, str } from "./dom.ts";
import { tr, uiLocale } from "./locale.ts";
import { imageFilename, previewImage, previewLimit } from "./local-image.ts";

const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const bytes = new Intl.NumberFormat(uiLocale, { style: "unit", unit: "byte" });
const scaled = new Intl.NumberFormat(uiLocale, { maximumFractionDigits: 1 });
const units = ["KiB", "MiB", "GiB", "TiB", "PiB"] as const;

export function attachmentReceipt(sessionId: string | undefined, output: unknown) {
  if (!sessionId || !idPattern.test(sessionId) || !Array.isArray(output) || output.length !== 1) return;
  const part = object(output[0]);
  const text = str(part.text);
  if (part.type !== "text" || !text || text.length > 2048) return;
  let receipt;
  try { receipt = object(JSON.parse(text)); }
  catch (error) {
    if (error instanceof SyntaxError) return;
    throw error;
  }
  const { omoWebAttachment, id, name, size } = receipt;
  if (Object.keys(receipt).length !== 4 || omoWebAttachment !== 1 || typeof id !== "string" || !idPattern.test(id) ||
    typeof name !== "string" || !name || name.length > 255 || /[:\\/\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(name) ||
    typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) return;
  return { sessionId, id, name, size };
}

export function formatSize(size: number) {
  let value = size;
  let unit: (typeof units)[number] | undefined;
  for (const next of units) {
    if (value < 1024) break;
    value /= 1024;
    unit = next;
  }
  return unit ? `${scaled.format(value)} ${unit}` : bytes.format(value);
}

type Attachment = { sessionId: string; id: string; name: string; size?: number };
export const fileFormat = (name: string) => /\.([a-z0-9]{1,5})$/iu.exec(name)?.[1]?.toUpperCase() ?? "FILE";
const checks = new WeakMap<HTMLAnchorElement, () => void>();
function refreshAttachments() {
  if (!document.hidden) for (const node of document.querySelectorAll<HTMLAnchorElement>("a.tool-attachment")) checks.get(node)?.();
}
if (typeof window !== "undefined") {
  window.addEventListener("focus", refreshAttachments);
  document.addEventListener("visibilitychange", refreshAttachments);
}

export function attachmentLink({ sessionId, id, name, size }: Attachment): HTMLAnchorElement {
  const input = size === undefined;
  const url = `/api/sessions/${sessionId}/attachments/${id}`;
  const anchor = el("a", "tool-attachment");
  anchor.dataset.direction = input ? "input" : "output";
  const tag = el("span", "tool-attachment-format", fileFormat(name));
  tag.setAttribute("aria-hidden", "true");
  const action = el("span", "tool-attachment-action", tr("核验中", "Checking"));
  const meta = el("span", "tool-attachment-size numerical");
  const direction = input ? tr("已上传", "Uploaded") : tr("助手发送", "From assistant");
  meta.textContent = size === undefined ? direction : `${direction} · ${formatSize(size)}`;
  anchor.append(tag, el("bdi", "tool-attachment-name", name), meta, action);
  let busy = false;
  let preview: HTMLElement | undefined;
  function unavailable(missing: boolean) {
    preview?.remove();
    preview = undefined;
    anchor.removeAttribute("href");
    anchor.removeAttribute("download");
    anchor.dataset.status = missing ? "missing" : "offline";
    action.textContent = missing ? tr("不可用", "Unavailable") : tr("未核实", "Unverified");
    meta.textContent = missing ? tr("未找到文件或已不可用", "File not found or unavailable") : tr("暂时无法核实文件", "Could not check file");
  }
  async function check() {
    if (busy || !anchor.isConnected) return;
    busy = true;
    try {
      const response = await fetch(`${url}?probe=1`, { cache: "no-store", signal: AbortSignal.timeout(8000) });
      if (!response.ok) return unavailable([403, 404, 410].includes(response.status));
      const info = object(await response.json());
      if (info.input !== input || info.name !== name || typeof info.size !== "number" || !Number.isSafeInteger(info.size) ||
          info.size < 0 || (size !== undefined && info.size !== size)) return unavailable(true);
      anchor.href = url;
      anchor.download = name;
      anchor.dataset.status = "ready";
      meta.textContent = `${direction} · ${formatSize(info.size)}`;
      action.textContent = tr("下载 ↓", "Download ↓");
      if (!preview && imageFilename.test(name) && info.size <= previewLimit) {
        preview = el("span", "attachment-preview");
        anchor.prepend(preview);
        void previewImage(preview, url, name);
      }
    } catch { unavailable(false); }
    finally { busy = false; }
  }
  checks.set(anchor, check);
  queueMicrotask(check);
  return anchor;
}

// Only recognize the exact suffix emitted by Sessions.action, not arbitrary
// filenames in a user message. The server remains authoritative for each ID.
export function uploadedFiles(text: string, sessionId: string | undefined): HTMLElement | undefined {
  if (!sessionId || !idPattern.test(sessionId)) return;
  const header = "Attached files on this machine (read the indicated path to access each file):\n";
  const start = text.lastIndexOf(header);
  if (start < 0 || (start && !text.slice(0, start).endsWith("\n\n"))) return;
  const lines = text.slice(start + header.length).split("\n");
  if (lines.length > 16) return;
  const files: Attachment[] = [];
  for (const line of lines) {
    if (line.length > 10000) return;
    const match = /^- ("(?:[^"\\]|\\.)*"): ("(?:[^"\\]|\\.)*")$/u.exec(line);
    if (!match) return;
    let name: string, path: string;
    try { name = JSON.parse(match[1]); path = JSON.parse(match[2]); } catch { return; }
    if (!name || name.length > 255 || /[:\\/\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(name)) return;
    const parts = path.replaceAll("\\", "/").split("/");
    const file = parts.at(-1) ?? "";
    const id = parts.at(-4) === ".omo_web" && parts.at(-3) === "attach_file" && file === name ? parts.at(-2)
      : parts.at(-2) === "attachments" ? /^([a-f0-9-]+)\.input(?:\.[a-z0-9]{1,16})?$/iu.exec(file)?.[1] : undefined;
    if (!id || !idPattern.test(id)) return;
    files.push({ sessionId, name, id });
  }
  const group = el("div", "stack stack--tight uploaded-files");
  if (start) group.append(el("p", "plain", text.slice(0, start - 2)));
  for (const file of files) group.append(attachmentLink(file));
  return group;
}
