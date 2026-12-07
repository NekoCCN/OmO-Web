import { afterEach, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Engine } from "../src/engine.ts";
import { WebError } from "../src/protocol.ts";

const fixture = fileURLToPath(new URL("./engine-stdio-lifecycle-fixture.ts", import.meta.url));
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  const pending = cleanups.splice(0).reverse();
  let first: unknown;
  for (const cleanup of pending) {
    try {
      await cleanup();
    } catch (error) {
      first ??= error;
    }
  }
  if (first) throw first;
});

function isAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitDead(pid: number, ms = 2_000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  return !isAlive(pid);
}

async function within<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms: ${label}`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function readPids(stateDir: string): Promise<{ launcherPid: number; descendantPid: number } | undefined> {
  try {
    return JSON.parse(await readFile(join(stateDir, "pids.json"), "utf8")) as {
      launcherPid: number;
      descendantPid: number;
    };
  } catch {
    return undefined;
  }
}

async function prepare(mode: string) {
  const stateDir = await mkdtemp(join(tmpdir(), "omo-eng-stdio-"));
  const statuses: boolean[] = [];
  const engine = new Engine(
    [process.execPath, "--no-env-file", fixture, mode, stateDir],
    stateDir,
    () => undefined,
    status => statuses.push(status.online),
    undefined,
    { privateHost: true },
  );
  // Ensure test cleanup always reaps any detached fixture descendant before removing stateDir.
  cleanups.push(async () => {
    const pids = await readPids(stateDir);
    for (const pid of [pids?.descendantPid, pids?.launcherPid]) {
      if (pid && isAlive(pid)) {
        try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
      }
    }
    await within(engine.stop(), 6_000, `afterEach stop (${mode})`).catch(() => undefined);
    await rm(stateDir, { recursive: true, force: true });
  });
  return { stateDir, engine, statuses };
}

describe("stdio Engine lifecycle", () => {
  test("fails boot promptly and reaps same-group descendant when launcher exits holding stdio", async () => {
    const { stateDir, engine } = await prepare("launcher-exit-same-group");
    const sentinel = spawn(process.execPath, ["-e", "setInterval(() => {}, 10_000)"], { stdio: "ignore" });
    cleanups.push(async () => { sentinel.kill("SIGKILL"); });

    const failure = await within(
      engine.probe().then(() => undefined, (error: unknown) => error),
      4_000,
      "engine.probe() on launcher-exit-same-group",
    );
    expect(failure).toBeInstanceOf(WebError);
    expect(failure).toMatchObject({ status: 503, code: "engine_unavailable" });
    expect(engine.status.online).toBe(false);

    await within(engine.stop(), 2_000, "engine.stop() after launcher-exit-same-group");
    const pids = await readPids(stateDir);
    expect(pids?.descendantPid).toBeGreaterThan(0);
    if (process.platform !== "win32" && pids) {
      expect(await waitDead(pids.descendantPid)).toBe(true);
    }
    expect(sentinel.pid !== undefined && isAlive(sentinel.pid)).toBe(true);
  });

  test("fails boot and stops finitely even when an escaped detached descendant retains stdout/stderr", async () => {
    const { stateDir, engine } = await prepare("launcher-exit-detached");

    const failure = await within(
      engine.probe().then(() => undefined, (error: unknown) => error),
      4_000,
      "engine.probe() on launcher-exit-detached",
    );
    expect(failure).toBeInstanceOf(WebError);
    expect(failure).toMatchObject({ status: 503, code: "engine_unavailable" });
    expect(engine.status.online).toBe(false);

    // Must resolve immediately even while the detached descendant still holds stdout/stderr open.
    await within(engine.stop(), 2_000, "engine.stop() on launcher-exit-detached");
    const pids = await readPids(stateDir);
    expect(pids?.descendantPid).toBeGreaterThan(0);
    // Do not sweep detached/unowned PIDs outside the owned process group.
    expect(isAlive(pids!.descendantPid)).toBe(true);
  });

  test("clears wedged boot state after launcher exit with retained stdio so next probe recovers", async () => {
    const { engine } = await prepare("fail-once-then-ok");

    const first = await within(
      engine.probe().then(() => undefined, (error: unknown) => error),
      4_000,
      "first failing probe",
    );
    expect(first).toMatchObject({ status: 503, code: "engine_unavailable" });
    expect(engine.status.online).toBe(false);

    await within(engine.probe(), 5_000, "second recovery probe");
    expect(engine.status.online).toBe(true);
    expect(await engine.requestExisting("ping")).toEqual({ echoed: "ping" });
    await within(engine.stop(), 3_000, "stop after recovery");
  });

  test("stop during stalled stdio boot interrupts handshake finitely and cleans owned tree", async () => {
    const { stateDir, engine, statuses } = await prepare("hang-boot-ignore-eof");
    const sentinel = spawn(process.execPath, ["-e", "setInterval(() => {}, 10_000)"], { stdio: "ignore" });
    cleanups.push(async () => { sentinel.kill("SIGKILL"); });

    const probing = engine.probe().then(() => "resolved" as const, (error: unknown) => error);
    // Wait until the fixture has spawned its descendant and is stuck before handshake completes.
    const deadline = Date.now() + 3_000;
    let pids = await readPids(stateDir);
    while (!pids && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
      pids = await readPids(stateDir);
    }
    expect(pids?.launcherPid).toBeGreaterThan(0);
    expect(pids?.descendantPid).toBeGreaterThan(0);

    // Must complete well before the 12_000ms get_protocol_info timeout.
    await within(engine.stop(), 7_000, "engine.stop() during stalled boot");
    const outcome = await within(probing, 2_000, "probing settlement after stop");
    expect(outcome).toBeInstanceOf(WebError);
    expect(outcome).toMatchObject({ status: 503, code: "engine_unavailable" });
    expect(statuses).not.toContain(true);
    expect(await waitDead(pids!.launcherPid)).toBe(true);
    if (process.platform !== "win32") {
      expect(await waitDead(pids!.descendantPid)).toBe(true);
    }
    expect(sentinel.pid !== undefined && isAlive(sentinel.pid)).toBe(true);
  });

  test("fails in-flight write promptly without replaying when child exits and detached descendant retains stdio", async () => {
    const { stateDir, engine } = await prepare("online-then-exit-mid-write");
    await within(engine.probe(), 5_000, "initial probe");
    expect(engine.status.online).toBe(true);

    const failure = await within(
      engine.requestExisting("prompt", { message: "do-not-replay" }).then(() => undefined, (error: unknown) => error),
      4_000,
      "in-flight prompt on mid-write exit",
    );
    expect(failure).toBeInstanceOf(WebError);
    expect(failure).toMatchObject({ status: 503, code: "engine_unavailable" });
    expect(engine.status.online).toBe(false);

    await within(engine.stop(), 2_000, "stop after mid-write exit");
    const writes = (await readFile(join(stateDir, "writes.log"), "utf8")).trim().split("\n");
    expect(writes).toHaveLength(1);
    expect(writes[0]).toContain(":do-not-replay");
  });

  test("stop finishes promptly when child exits on EOF while same-group descendant retains stdio", async () => {
    const { stateDir, engine } = await prepare("online-with-descendant-eof-exit");
    const sentinel = spawn(process.execPath, ["-e", "setInterval(() => {}, 10_000)"], { stdio: "ignore" });
    cleanups.push(async () => { sentinel.kill("SIGKILL"); });

    await within(engine.probe(), 5_000, "probe online-with-descendant");
    expect(await engine.requestExisting("spawn_descendant")).toEqual({ ok: true });
    const pids = await readPids(stateDir);
    expect(pids?.descendantPid).toBeGreaterThan(0);

    await within(engine.stop(), 3_000, "stop with same-group descendant holding stdio");
    if (process.platform !== "win32" && pids) {
      expect(await waitDead(pids.descendantPid)).toBe(true);
    }
    expect(sentinel.pid !== undefined && isAlive(sentinel.pid)).toBe(true);
  });

  test("restart replaces the live host and reports the fresh one as online", async () => {
    const { stateDir, engine, statuses } = await prepare("restart-counter");
    await within(engine.probe(), 4_000, "probe before restart");
    expect(engine.status.online).toBe(true);
    const boots = async () => (await readFile(join(stateDir, "boots.log"), "utf8")).trim().split("\n").filter(Boolean);
    expect((await boots()).length).toBe(1);

    const first = await within(engine.restart(), 6_000, "engine.restart()");
    expect(first.online).toBe(true);
    expect((await boots()).length).toBe(2);
    // The browser depends on the status callback, not only the receipt.
    expect(statuses.at(-1)).toBe(true);
    // The restarted host answers normally, so the old route is truly replaced.
    await expect(within(engine.request("get_protocol_info", {}), 4_000, "request after restart"))
      .resolves.toMatchObject({ mode: "multi" });
    await within(engine.stop(), 4_000, "stop after restart");
  });

  test("concurrent restart requests share one host replacement", async () => {
    const { stateDir, engine } = await prepare("restart-counter");
    await within(engine.probe(), 4_000, "probe before shared restart");
    const boots = async () => (await readFile(join(stateDir, "boots.log"), "utf8")).trim().split("\n").filter(Boolean);
    const [a, b] = await within(Promise.all([engine.restart(), engine.restart()]), 8_000, "two restarts");
    expect(a.online).toBe(true);
    expect(b.online).toBe(true);
    // One in-flight restart, so exactly one extra boot rather than two races.
    expect((await boots()).length).toBe(2);
    await within(engine.stop(), 4_000, "stop after shared restart");
  });

  test("restart after a stopped engine does not revive it", async () => {
    const { engine, statuses } = await prepare("restart-counter");
    await within(engine.probe(), 4_000, "probe before stop");
    await within(engine.stop(), 4_000, "stop before restart");
    const before = statuses.length;
    const status = await within(engine.restart(), 6_000, "restart after stop");
    expect(status.online).toBe(false);
    expect(statuses.length).toBe(before);
  });

  test("fails promptly with ENOENT message and stops cleanly for a missing stdio binary", async () => {
    const engine = new Engine(
      ["/nonexistent/omo-stdio-missing-binary", "--mode", "rpc"],
      tmpdir(),
      () => undefined,
      () => undefined,
    );
    cleanups.push(async () => engine.stop());

    const failure = await within(
      engine.probe().then(() => undefined, (error: unknown) => error),
      4_000,
      "ENOENT probe",
    );
    expect(failure).toBeInstanceOf(WebError);
    expect(failure).toMatchObject({ status: 503, code: "engine_unavailable" });
    if (failure instanceof WebError) expect(failure.message).toContain("找不到 omo 命令");
    expect(engine.status.online).toBe(false);
    await within(engine.stop(), 2_000, "stop after ENOENT");
  });
});
