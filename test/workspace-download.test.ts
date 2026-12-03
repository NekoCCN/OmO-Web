import { afterEach, expect, test } from "bun:test";
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { WebError } from "../src/protocol.ts";
import { downloadWorkspaceFile, resolveDownloadPath } from "../src/workspace-download.ts";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function scratch(prefix: string): Promise<string> {
  const parent = join(homedir(), ".cache");
  await mkdir(parent, { recursive: true });
  const dir = await realpath(await mkdtemp(join(parent, prefix)));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function codeOf(run: () => unknown): string {
  try {
    const value = run();
    if (value instanceof Promise) throw new Error("expected a synchronous throw");
    throw new Error("expected a throw");
  } catch (error) {
    if (error instanceof WebError) return error.code;
    throw error;
  }
}

async function rejectsWith(promise: Promise<unknown>, code: string) {
  try {
    await promise;
    throw new Error("expected a rejection");
  } catch (error) {
    expect(error).toBeInstanceOf(WebError);
    expect((error as WebError).code).toBe(code);
  }
}

test("portable POSIX resolution keeps relative and in-scope absolute paths", () => {
  expect(resolveDownloadPath("/ws/project", "docs/report.doc", "posix")).toBe("/ws/project/docs/report.doc");
  expect(resolveDownloadPath("/ws/project", "./docs/report.doc", "posix")).toBe("/ws/project/docs/report.doc");
  expect(resolveDownloadPath("/ws/project", "/ws/project/docs/report.doc", "posix")).toBe("/ws/project/docs/report.doc");
  expect(resolveDownloadPath("/ws/project", "docs/../report.doc", "posix")).toBe("/ws/project/report.doc");
});

test("portable absolute paths outside the workspace resolve syntactically", () => {
  expect(resolveDownloadPath("/ws/project", "/ws/other/file", "posix")).toBe("/ws/other/file");
  expect(resolveDownloadPath("/ws/project", "/etc/passwd", "posix")).toBe("/etc/passwd");
  const workspace = "C:\\ws\\project";
  expect(resolveDownloadPath(workspace, "D:\\other\\file.doc", "win32")).toBe("D:\\other\\file.doc");
  expect(resolveDownloadPath(workspace, "D:/other/file.doc", "win32")).toBe("D:\\other\\file.doc");
  expect(resolveDownloadPath(workspace, "C:\\ws\\other\\file", "win32")).toBe("C:\\ws\\other\\file");
});

test("portable POSIX resolution refuses escapes, API paths and invalid input", () => {
  expect(codeOf(() => resolveDownloadPath("/ws/project", "../outside", "posix"))).toBe("download_refused");
  expect(codeOf(() => resolveDownloadPath("/ws/project", ".", "posix"))).toBe("download_refused");
  expect(codeOf(() => resolveDownloadPath("/", "/api/sessions/x", "posix"))).toBe("download_refused");
  expect(codeOf(() => resolveDownloadPath("/ws/project", "", "posix"))).toBe("download_invalid_path");
  expect(codeOf(() => resolveDownloadPath("/ws/project", "a\nb", "posix"))).toBe("download_invalid_path");
  expect(codeOf(() => resolveDownloadPath("/ws/project", "x".repeat(4097), "posix"))).toBe("download_invalid_path");
});

test("portable Windows resolution keeps relative and in-scope absolute paths", () => {
  const workspace = "C:\\ws\\project";
  expect(resolveDownloadPath(workspace, "docs\\report.doc", "win32")).toBe("C:\\ws\\project\\docs\\report.doc");
  expect(resolveDownloadPath(workspace, "docs/report.doc", "win32")).toBe("C:\\ws\\project\\docs\\report.doc");
  expect(resolveDownloadPath(workspace, "C:\\ws\\project\\docs\\report.doc", "win32")).toBe("C:\\ws\\project\\docs\\report.doc");
  expect(resolveDownloadPath(workspace, "C:/ws/project/docs/report.doc", "win32")).toBe("C:\\ws\\project\\docs\\report.doc");
  expect(resolveDownloadPath(workspace, "docs\\..\\report.doc", "win32")).toBe("C:\\ws\\project\\report.doc");
  expect(resolveDownloadPath(workspace, "D:\\ws\\project\\file", "win32")).toBe("D:\\ws\\project\\file");
});

test("portable Windows resolution refuses aliases, devices and escapes", () => {
  const workspace = "C:\\ws\\project";
  for (const input of [
    "../outside",
    "\\\\server\\share\\file",
    "C:file.txt",
    "file.txt:stream",
    "CON",
    "con.txt",
    "sub\\NUL",
    "a<b",
    "trailing.\\file",
  ]) {
    expect(codeOf(() => resolveDownloadPath(workspace, input, "win32")), input).toBe("download_refused");
  }
  expect(codeOf(() => resolveDownloadPath("C:\\", "C:\\api\\sessions\\x", "win32"))).toBe("download_refused");
});

test("platform-mismatched absolute paths are refused", () => {
  expect(codeOf(() => resolveDownloadPath("/ws/project", "C:\\ws\\project\\file", "posix"))).toBe("download_refused");
  expect(codeOf(() => resolveDownloadPath("C:\\ws\\project", "/ws/project/file", "win32"))).toBe("download_refused");
});

test("downloads a relative in-scope file with UTF-8 disposition and a stable ETag", async () => {
  const root = await scratch("omo-dl-file-");
  const workspace = join(root, "ws");
  await mkdir(join(workspace, "docs"), { recursive: true });
  await writeFile(join(workspace, "docs", "文档.doc"), "session bytes");
  const response = await downloadWorkspaceFile(workspace, "docs/文档.doc", new Headers());
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/octet-stream");
  expect(response.headers.get("content-disposition")).toBe(
    "attachment; filename=\"download\"; filename*=UTF-8''%E6%96%87%E6%A1%A3.doc");
  expect(response.headers.get("etag")).toMatch(/^"[^"]+"$/u);
  expect(response.headers.get("accept-ranges")).toBe("bytes");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("content-length")).toBe("13");
  expect(await response.text()).toBe("session bytes");
});

test("downloads an absolute in-scope path and supports validated ranges", async () => {
  const root = await scratch("omo-dl-range-");
  const workspace = join(root, "ws");
  await mkdir(workspace, { recursive: true });
  const file = join(workspace, "file.txt");
  await writeFile(file, "0123456789abcdef");
  const full = await downloadWorkspaceFile(workspace, file, new Headers());
  const etag = full.headers.get("etag");
  expect(etag).toMatch(/^"[^"]+"$/u);
  expect(await full.text()).toBe("0123456789abcdef");

  const ranged = await downloadWorkspaceFile(workspace, "file.txt", new Headers({
    Range: "bytes=10-", "If-Range": etag ?? "",
  }));
  expect(ranged.status).toBe(206);
  expect(ranged.headers.get("content-range")).toBe("bytes 10-15/16");
  expect(ranged.headers.get("content-length")).toBe("6");
  expect(ranged.headers.get("etag")).toBe(etag);
  expect(await ranged.text()).toBe("abcdef");

  const stale = await downloadWorkspaceFile(workspace, "file.txt", new Headers({
    Range: "bytes=10-", "If-Range": '"old"',
  }));
  expect(stale.status).toBe(200);
  expect(await stale.text()).toBe("0123456789abcdef");

  const out = await downloadWorkspaceFile(workspace, "file.txt", new Headers({ Range: "bytes=16-" }));
  expect(out.status).toBe(416);
  expect(out.headers.get("content-range")).toBe("bytes */16");
  expect(await out.text()).toBe("");
});

test("serves an empty in-scope file", async () => {
  const root = await scratch("omo-dl-empty-");
  const workspace = join(root, "ws");
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "empty"), "");
  const response = await downloadWorkspaceFile(workspace, "empty", new Headers());
  expect(response.status).toBe(200);
  expect(response.headers.get("content-length")).toBe("0");
  expect(await response.text()).toBe("");
});

test("downloads an absolute file outside every workspace", async () => {
  const root = await scratch("omo-dl-outside-abs-");
  const workspace = join(root, "ws");
  const elsewhere = join(root, "elsewhere");
  await mkdir(workspace, { recursive: true });
  await mkdir(elsewhere, { recursive: true });
  const outside = join(elsewhere, "outside.txt");
  await writeFile(outside, "outside bytes");
  const response = await downloadWorkspaceFile(workspace, outside, new Headers());
  expect(response.status).toBe(200);
  expect(response.headers.get("content-length")).toBe("13");
  expect(response.headers.get("content-disposition")).toContain("filename*=UTF-8''outside.txt");
  expect(await response.text()).toBe("outside bytes");
  // Escaped relative input naming the same outside file stays refused.
  await rejectsWith(downloadWorkspaceFile(workspace, "../elsewhere/outside.txt", new Headers()), "download_refused");
});

test("serves real HTTP Range with Content-Length over the pull stream", async () => {
  const root = await scratch("omo-dl-http-");
  const workspace = join(root, "ws");
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "file.txt"), "0123456789abcdef");
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request: Request) {
      return await downloadWorkspaceFile(workspace, "file.txt", request.headers);
    },
  });
  cleanups.push(() => server.stop(true));
  const url = `http://127.0.0.1:${server.port}/file.txt`;
  const full = await fetch(url);
  expect(full.status).toBe(200);
  expect(full.headers.get("content-length")).toBe("16");
  expect(full.headers.get("content-disposition")).toContain("filename*=UTF-8''file.txt");
  expect(await full.text()).toBe("0123456789abcdef");
  const etag = full.headers.get("etag");
  const ranged = await fetch(url, { headers: { Range: "bytes=10-15", "If-Range": etag ?? "" } });
  expect(ranged.status).toBe(206);
  expect(ranged.headers.get("content-length")).toBe("6");
  expect(ranged.headers.get("content-range")).toBe("bytes 10-15/16");
  expect(await ranged.text()).toBe("abcdef");
});

test("cancelling a partial stream releases the pinned handle", async () => {
  const root = await scratch("omo-dl-cancel-");
  const workspace = join(root, "ws");
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "big.bin"), Buffer.alloc(200 * 1024, 0x61));
  const response = await downloadWorkspaceFile(workspace, "big.bin", new Headers());
  const reader = response.body?.getReader();
  if (!reader) throw new Error("expected a body");
  const first = await reader.read();
  expect(first.value?.length).toBeGreaterThan(0);
  await reader.cancel();
  const again = await downloadWorkspaceFile(workspace, "big.bin", new Headers());
  expect(again.status).toBe(200);
  expect(await again.text()).toHaveLength(200 * 1024);
});

test("refuses escaped relative, missing, directory and link sources without touching external bytes", async () => {
  const root = await scratch("omo-dl-scope-");
  const workspace = join(root, "ws");
  await mkdir(workspace, { recursive: true });
  await mkdir(join(workspace, "dir"));
  await writeFile(join(root, "outside.txt"), "outside bytes");
  await rejectsWith(downloadWorkspaceFile(workspace, "../outside.txt", new Headers()), "download_refused");
  await rejectsWith(downloadWorkspaceFile(workspace, "/api/sessions/x", new Headers()), "download_refused");
  await rejectsWith(downloadWorkspaceFile(workspace, "missing.txt", new Headers()), "download_not_found");
  await rejectsWith(downloadWorkspaceFile(workspace, "dir", new Headers()), "download_refused");
  await rejectsWith(downloadWorkspaceFile(workspace, ".", new Headers()), "download_refused");
  const linkType = process.platform === "win32" ? "junction" : "dir";
  if (process.platform !== "win32") {
    await symlink(join(root, "outside.txt"), join(workspace, "alias.txt"), "file");
    await rejectsWith(downloadWorkspaceFile(workspace, "alias.txt", new Headers()), "download_refused");
  }
  await mkdir(join(root, "target-dir"), { recursive: true });
  await writeFile(join(root, "target-dir", "inside.txt"), "linked bytes");
  await symlink(join(root, "target-dir"), join(workspace, "dir-alias"), linkType);
  await rejectsWith(downloadWorkspaceFile(workspace, "dir-alias/inside.txt", new Headers()), "download_refused");
  await link(join(root, "outside.txt"), join(workspace, "hard.txt"));
  await rejectsWith(downloadWorkspaceFile(workspace, "hard.txt", new Headers()), "download_refused");
});
