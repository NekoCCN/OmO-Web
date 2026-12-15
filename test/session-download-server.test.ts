import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rename, rm, utimes, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sessionDirName } from "../src/cli-history.ts";
import { sessionKey } from "../src/protocol.ts";
import { startApp } from "../src/server.ts";
import { WorkspaceAccess } from "../src/workspace-access.ts";
import { terminalFixture } from "./terminal-socket-fixture.ts";

const engine = fileURLToPath(new URL("./engine-fixture.ts", import.meta.url));
const cleanups: (() => Promise<void> | void)[] = [];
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

async function launch(options: Parameters<typeof startApp>[0]) {
  const app = await startApp(options);
  cleanups.push(() => app.stop());
  return app;
}

const downloadPath = (scope: string, id: string, path: string, extra = "") =>
  `/api/downloads/${scope}/${id}?path=${encodeURIComponent(path)}${extra}`;

test("web downloads confine relative paths but accept readable absolute paths for the saved session", async () => {
  const root = await scratch("omo-session-dl-web-");
  const ws = join(root, "ws");
  const other = join(root, "other");
  const data = join(root, "data");
  await mkdir(join(ws, "docs"), { recursive: true });
  await mkdir(other, { recursive: true });
  await mkdir(join(data, "sessions"), { recursive: true });
  await writeFile(join(ws, "docs", "report.doc"), "web bytes");
  await writeFile(join(root, "outside.txt"), "outside bytes");
  const id = sessionKey.parse("11111111-1111-4111-8111-111111111111");
  const policy = await WorkspaceAccess.fromConfig([ws, other]);
  const key = await policy.exact(ws);
  expect(key).toBeDefined();
  await writeFile(join(data, "sessions", `${id}.json`), JSON.stringify({
    id, cwd: ws, name: "fixture", updatedAt: 1, archived: false, settled: false, workspaceKey: key,
  }));
  const app = await launch({ dataDir: data, workspaces: [ws, other], port: 0,
    engineCommand: ["native-must-not-start"] });
  const get = (path: string, init?: RequestInit) => fetch(new URL(path, app.url), init);
  const token = String((await (await get("/api/bootstrap")).json() as { token: unknown }).token);

  const probe = (paths: string[]) => get(`/api/downloads/web/${id}?probe=1&` + new URLSearchParams(paths.map(path => ["path", path])));
  const real = ["docs/report.doc", join(root, "outside.txt")];
  const checked = await probe([...real, "docs", "missing.txt", "../outside.txt", "/api/messages"]);
  expect(checked.status).toBe(200);
  expect(await checked.json()).toEqual({ available: real });
  expect((await probe(Array(17).fill("a.txt"))).status).toBe(400);

  const relative = await get(downloadPath("web", id, "docs/report.doc"));
  expect(relative.status).toBe(200);
  expect(relative.headers.get("content-disposition")).toContain("filename*=UTF-8''report.doc");
  expect(await relative.text()).toBe("web bytes");
  const unchanged = await get(downloadPath("web", id, "docs/report.doc"), { headers: { "If-None-Match": relative.headers.get("etag") ?? "" } });
  expect(unchanged.status).toBe(304);
  expect(await unchanged.text()).toBe("");

  const absolute = await get(downloadPath("web", id, join(ws, "docs", "report.doc")));
  expect(absolute.status).toBe(200);
  expect(await absolute.text()).toBe("web bytes");
  const outside = await get(downloadPath("web", id, join(root, "outside.txt")));
  expect(outside.status).toBe(200);
  expect(await outside.text()).toBe("outside bytes");

  const ranged = await get(downloadPath("web", id, "docs/report.doc"), {
    headers: { Range: "bytes=4-" },
  });
  expect(ranged.status).toBe(206);
  expect(await ranged.text()).toBe("bytes");

  expect((await get(downloadPath("web", id, "../outside.txt"))).status).toBe(403);
  expect((await get(downloadPath("web", id, "/api/sessions/x"))).status).toBe(403);
  expect((await get(downloadPath("web", id, "missing.txt"))).status).toBe(404);
  expect((await get(`/api/downloads/web/${id}`)).status).toBe(400);
  expect((await get(downloadPath("web", id, "docs/report.doc", "&cwd=/etc"))).status).toBe(400);
  expect((await get(downloadPath("web", id, "docs/report.doc", "&path=docs%2Freport.doc"))).status).toBe(400);
  expect((await get(downloadPath("web", id, "docs/report.doc"), { method: "POST",
    headers: { Origin: app.url.origin, "Content-Type": "application/json", "X-OmO-Token": token },
    body: "{}", })).status).toBe(405);
  expect((await get(downloadPath("web", "22222222-2222-4222-8222-222222222222", "docs/report.doc"))).status).toBe(404);
  expect((await get(`/api/downloads/web/${id}?path=%2E%2E%2Foutside.txt`)).status).toBe(403);

  await rename(ws, `${ws}-moved`);
  expect((await probe(real)).status).toBe(404);
  expect((await get(downloadPath("web", id, "docs/report.doc"))).status).toBe(404);
});

test("history downloads require the selected directory to stay authorized", async () => {
  const root = await scratch("omo-session-dl-history-");
  const ws = join(root, "ws");
  const profile = join(root, "profile");
  await mkdir(ws, { recursive: true });
  await writeFile(join(ws, "report.doc"), "history bytes");
  const bucket = join(profile, "sessions", sessionDirName(ws));
  await mkdir(bucket, { recursive: true });
  const journal = join(bucket, "2026-11-20T00-00-00-000Z_aaaaaaaa-1111-4111-8111-111111111111.jsonl");
  const header = `${JSON.stringify({ type: "session", version: 3, id: "aaaaaaaa-1111-4111-8111-111111111111",
    timestamp: "2026-11-20T00:00:00.000Z", cwd: ws })}\n`;
  await writeFile(journal, header);
  await utimes(journal, new Date(1_700_000_001_000), new Date(1_700_000_001_000));
  const app = await launch({ dataDir: join(root, "data"), workspaces: [ws], port: 0,
    cliAgentDir: profile, engineCommand: ["native-must-not-start"] });
  const get = (path: string) => fetch(new URL(path, app.url));
  const listed = await (await get(`/api/cli-history?cwd=${encodeURIComponent(ws)}`)).json() as {
    sessions: readonly { id: string }[];
  };
  expect(listed.sessions).toHaveLength(1);
  const id = listed.sessions[0]?.id ?? "";
  expect(id).toMatch(/^[a-f0-9]{64}$/u);

  const downloaded = await get(downloadPath("history", id, "report.doc"));
  expect(downloaded.status).toBe(200);
  expect(await downloaded.text()).toBe("history bytes");
  expect((await get(downloadPath("history", id, "../outside.txt"))).status).toBe(403);
  expect((await get(downloadPath("history", "b".repeat(64), "report.doc"))).status).toBe(404);

  await rename(ws, `${ws}-moved`);
  expect((await get(downloadPath("history", id, "report.doc"))).status).toBe(404);
});

test("overview downloads stay inside the authorized workspace", async () => {
  const root = await scratch("omo-session-dl-overview-");
  const ws = join(root, "ws");
  const outside = join(root, "outside");
  const profile = join(root, "profile");
  await mkdir(ws, { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(join(ws, "report.doc"), "overview bytes");
  await writeFile(join(outside, "report.doc"), "outside-secret");
  async function seed(cwd: string, title: string, durable: string) {
    const bucket = join(profile, "sessions", sessionDirName(cwd));
    await mkdir(bucket, { recursive: true });
    await writeFile(join(bucket, `${title}.jsonl`), [
      JSON.stringify({ type: "session", version: 3, id: durable, cwd }),
      JSON.stringify({ type: "session_info", id: "title", name: title }),
      "",
    ].join("\n"));
  }
  await seed(ws, "In Scope", crypto.randomUUID());
  await seed(outside, "Out Scope", crypto.randomUUID());
  const app = await launch({ dataDir: join(root, "data"), workspaces: [ws], port: 0,
    cliAgentDir: profile, engineCommand: ["native-must-not-start"] });
  const get = (path: string) => fetch(new URL(path, app.url));
  const groups = await (await get("/api/session-overview/groups")).json() as {
    groups: readonly { id: string }[];
  };
  const byName = new Map<string, string>();
  for (const group of groups.groups) {
    const page = await (await get(`/api/session-overview/groups/${group.id}/sessions`)).json() as {
      sessions: readonly { id: string; name: string }[];
    };
    for (const row of page.sessions) byName.set(row.name, row.id);
  }
  const inside = byName.get("In Scope") ?? "";
  const outsideId = byName.get("Out Scope") ?? "";
  expect(inside).toMatch(/^[a-f0-9]{64}$/u);
  expect(outsideId).toMatch(/^[a-f0-9]{64}$/u);

  const downloaded = await get(downloadPath("overview", inside, "report.doc"));
  expect(downloaded.status).toBe(200);
  expect(await downloaded.text()).toBe("overview bytes");
  const refused = await get(downloadPath("overview", outsideId, "report.doc"));
  expect(refused.status).toBe(403);
  expect(await refused.text()).not.toContain("outside-secret");
  expect((await get(downloadPath("overview", "c".repeat(64), "report.doc"))).status).toBe(409);
});

test("live downloads resolve only from the discovered terminal candidate", async () => {
  const terminal = await terminalFixture();
  cleanups.push(() => terminal.close());
  await writeFile(join(terminal.cwd, "report.doc"), "live bytes");
  const app = await launch({
    dataDir: join(dirname(terminal.cwd), "web-dl"), workspaces: [terminal.cwd],
    engineCommand: [process.execPath, engine], port: 0, cliAgentDir: terminal.agentDir,
  });
  const get = (path: string) => fetch(new URL(path, app.url));
  const listed = await (await get("/api/cli-live")).json() as {
    sessions: readonly { id: string }[];
  };
  expect(listed.sessions).toHaveLength(1);
  const id = listed.sessions[0]?.id ?? "";
  expect(id).toMatch(/^[a-f0-9]{64}$/u);

  const downloaded = await get(downloadPath("live", id, "report.doc"));
  expect(downloaded.status).toBe(200);
  expect(await downloaded.text()).toBe("live bytes");
  expect((await get(downloadPath("live", id, "../outside.txt"))).status).toBe(403);
  expect((await get(downloadPath("live", "d".repeat(64), "report.doc"))).status).toBe(404);

  await rename(terminal.cwd, `${terminal.cwd}-moved`);
  expect((await get(downloadPath("live", id, "report.doc"))).status).toBe(404);
});
