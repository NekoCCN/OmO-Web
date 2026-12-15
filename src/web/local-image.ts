import { el } from "./dom.ts";
import { tr } from "./locale.ts";

export const imageFilename = /\.(?:png|jpe?g|gif|webp)$/iu;
export const previewLimit = 12 * 1024 * 1024;

function raster(bytes: Uint8Array): string | undefined {
  const prefix = String.fromCharCode(...bytes.subarray(0, 12));
  if (prefix.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (prefix.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (/^GIF8[79]a/.test(prefix)) return "image/gif";
  if (prefix.startsWith("RIFF") && prefix.endsWith("WEBP")) return "image/webp";
}

// Downloads deliberately use octet-stream. Decode only known raster bytes,
// never insert server markup, and keep the original authenticated download.
export async function previewImage(host: HTMLElement, url: string, label: string) {
  const fail = (reason: string) => {
    host.replaceChildren(el("span", "local-image-missing muted small", `${label} · ${reason}`));
  };
  const controller = new AbortController();
  try {
    const headers = new Headers({ Range: `bytes=0-${previewLimit}` });
    if (host.dataset.etag && host.querySelector("img")) headers.set("If-None-Match", host.dataset.etag);
    const response = await fetch(url, { cache: "no-store", redirect: "error", mode: "same-origin",
      headers, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) });
    if (response.status === 304 && headers.has("If-None-Match")) return;
    if (!response.ok || !response.body) return fail(response.status === 404 ? tr("未找到", "Not found") : tr("不可用", "Unavailable"));
    const large = () => fail(tr("图片过大，无法预览", "Too large to preview"));
    if (Number(response.headers.get("Content-Length")) > previewLimit) return large();
    const reader = response.body.getReader();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > previewLimit) return large();
      chunks.push(value.slice());
    }
    const blob = new Blob(chunks);
    const type = raster(new Uint8Array(await blob.slice(0, 12).arrayBuffer()));
    if (!type) return fail(tr("无法预览", "Preview unavailable"));
    const image = el("img", "local-image");
    image.alt = label;
    const objectUrl = URL.createObjectURL(blob.slice(0, size, type));
    try {
      image.src = objectUrl;
      await image.decode();
      host.dataset.etag = response.headers.get("etag") ?? "";
      host.replaceChildren(image);
    } finally { URL.revokeObjectURL(objectUrl); }
  } catch { fail(tr("无法预览", "Preview unavailable")); }
  finally { controller.abort(); }
}
