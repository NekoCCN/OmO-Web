import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp } from "../src/server.ts";

test.skipIf(process.platform !== "linux")("ordinary files upload to the listed folder without overwriting an existing file", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "ow-upload-")));
  const folder = join(base, "workspace");
  await mkdir(folder);
  const app = await startApp({ dataDir: join(base, "web"), workspaces: [folder], port: 0,
    engineCommand: [join(base, "missing-engine")] });
  try {
    const bootstrap = await (await fetch(new URL("/api/bootstrap", app.url))).json();
    const post = (path: string, body: object) => fetch(new URL(path, app.url), { method: "POST",
      headers: { "Content-Type": "application/json", "X-OmO-Token": bootstrap.token }, body: JSON.stringify(body) });
    const created = await post("/api/workspaces/folder", { path: folder, name: "notes" });
    expect(created.status).toBe(201);
    const child = join(folder, "notes");
    const listing = await (await post("/api/workspaces/browse", { path: child })).json();
    const upload = (name: string, body: string | Uint8Array<ArrayBuffer>, path = child, type = "text/plain", token = bootstrap.token) =>
      fetch(new URL(`/api/workspaces/upload?${new URLSearchParams({ path, name, target: listing.uploadTarget ?? "" })}`, app.url), {
        method: "POST", headers: { "Content-Type": type, "X-OmO-Token": token }, body,
      });
    const bytes = "普通文本，保留原始字节。\n";
    const receipt = await upload("review notes.txt", bytes);
    expect(receipt.status).toBe(201);
    expect(await receipt.json()).toMatchObject({ path: child, name: "review notes.txt" });
    expect(await readFile(join(child, "review notes.txt"), "utf8")).toBe(bytes);
    expect((await upload("review notes.txt", "replacement")).status).toBe(409);
    expect((await upload("empty.txt", "")).status).toBe(400);
    expect((await upload("ordinary.txt", "regular bytes", child, "multipart/mixed")).status).toBe(415);
    expect((await upload("missing-token.txt", "test", child, "text/plain", "")).status).toBe(403);
    expect((await upload("unrelated.txt", "test", base)).status).toBe(403);
    expect((await upload("large.txt", new Uint8Array(9 * 1024 * 1024))).status).toBe(413);
    expect(await readFile(join(child, "review notes.txt"), "utf8")).toBe(bytes);
    const duplicate = await Promise.all([upload("parallel.txt", "one"), upload("parallel.txt", "two")]);
    expect(duplicate.map(reply => reply.status).sort()).toEqual([201, 409]);
    expect((await readdir(child)).sort()).toEqual(["parallel.txt", "review notes.txt"]);
    const renamed = join(folder, "renamed");
    await rename(child, renamed);
    await mkdir(child);
    expect((await upload("after-folder-change.txt", "new content")).status).toBe(403);
    expect(await readdir(child)).toEqual([]);
    expect(await readFile(join(renamed, "review notes.txt"), "utf8")).toBe(bytes);
  } finally {
    await app.stop();
    await rm(base, { recursive: true, force: true });
  }
});
