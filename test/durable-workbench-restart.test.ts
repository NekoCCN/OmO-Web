import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createWindowsPasswordFile } from "../packaging/npm/windows-password.js";
import { startApp } from "../src/server.ts";

test("remembered browser login, opened sessions and appearance survive a listener restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "ow-restart-"));
  let app: Awaited<ReturnType<typeof startApp>> | undefined;
  try {
    const workspace = join(root, "workspace");
    await mkdir(workspace);
    const passwordFile = join(root, "password");
    const password = "isolated restart fixture";
    if (process.platform === "win32") await createWindowsPasswordFile(passwordFile, password);
    else await writeFile(passwordFile, password, { mode: 0o600 });
    const settings = {
      dataDir: join(root, "web"), workspaces: [workspace], port: 0,
      webEnv: { OMO_WEB_PASSWORD_FILE: passwordFile },
      engineCommand: [process.execPath, fileURLToPath(new URL("./engine-fixture.ts", import.meta.url))] as const,
    };
    app = await startApp(settings);
    const origin = app.url.origin;
    const send = (path: string, init: RequestInit = {}) =>
      fetch(`${origin}${path}`, { redirect: "manual", signal: AbortSignal.timeout(5000), ...init });
    const login = async (remember: boolean) => {
      const response = await send("/auth/login", {
        method: "POST", headers: { Origin: origin, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ password, ...(remember ? { remember: "1" } : {}) }),
      });
      expect(response.status).toBe(303);
      return response.headers.get("Set-Cookie")!.split(";")[0];
    };
    const remembered = await login(true);
    const temporary = await login(false);
    const before = await send("/api/bootstrap", { headers: { Cookie: remembered } });
    expect(before.status).toBe(200);
    const { token } = await before.json();
    const post = (path: string, body: object, csrf = token) => send(path, {
      method: "POST", headers: { Cookie: remembered, Origin: origin, "Content-Type": "application/json", "X-OmO-Token": csrf },
      body: JSON.stringify(body),
    });
    const opened = await post("/api/sessions", { cwd: workspace, name: "Kept session" });
    expect(opened.status).toBe(201);
    const { session } = await opened.json();
    expect((await post("/api/workbench-state", {
      type: "migrate", sessions: [session.id], preferences: { theme: "dark", palette: "teal", language: "en" },
    })).status).toBe(200);
    await app.stop();
    app = await startApp({ ...settings, port: Number(new URL(origin).port) });
    expect((await send("/api/bootstrap", { headers: { Cookie: temporary } })).status).toBe(401);
    const restored = await send("/api/bootstrap", { headers: { Cookie: remembered } });
    expect(restored.status).toBe(200);
    const bootstrap = await restored.json();
    expect(bootstrap.sessions).toContainEqual(expect.objectContaining({ id: session.id, name: "Kept session", active: false }));
    expect(await (await send("/api/workbench-state", { headers: { Cookie: remembered } })).json()).toMatchObject({
      sessions: [session.id], preferences: { theme: "dark", palette: "teal", language: "en" },
    });
    expect((await post("/auth/logout", {}, bootstrap.token)).status).toBe(200);
    const beforeDisable = await login(true);
    await app.stop();
    const restartPort = Number(new URL(origin).port);
    app = await startApp({ ...settings, port: restartPort, webEnv: {} });
    await app.stop();
    app = await startApp({ ...settings, port: restartPort });
    expect((await send("/api/bootstrap", { headers: { Cookie: remembered } })).status).toBe(401);
    expect((await send("/api/bootstrap", { headers: { Cookie: beforeDisable } })).status).toBe(401);
  } finally {
    try { await app?.stop(); }
    finally { await rm(root, { recursive: true, force: true }); }
  }
});
