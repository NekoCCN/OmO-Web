import { expect, test } from "bun:test";
import observer from "../native/web-terminal-observer.mjs";

function rig() {
  const listeners = new Map<string, ((data: unknown) => void)[]>();
  const emitted: { name: string; data: unknown }[] = [];
  const handlers = new Map<string, (data: unknown) => unknown>();
  const pi = {
    events: {
      on: (channel: string, handler: (data: unknown) => void) => {
        listeners.set(channel, [...(listeners.get(channel) ?? []), handler]);
        return () => {};
      },
    },
    rpc: {
      emit: (name: string, data: unknown) => { emitted.push({ name, data }); },
      handle: (name: string, handler: (data: unknown) => unknown) => { handlers.set(name, handler); },
    },
    executeTool: () => { throw new Error("executeTool must never be called"); },
    registerTool: () => { throw new Error("registerTool must never be called"); },
  };
  observer(pi);
  const fire = (channel: string, data: unknown) =>
    (listeners.get(channel) ?? []).forEach(handler => handler(data));
  return { fire, emitted, handlers };
}

test("observer stays silent until the first confirmed wake, even an empty one", () => {
  const { fire, emitted, handlers } = rig();
  expect(handlers.get("omo.terminal.background.get")?.({})).toEqual({ status: "no_snapshot" });
  expect(emitted).toEqual([]);
  fire("wake_source_state", { source: "terminal-monitors", activeCount: 0, monitors: [] });
  expect(emitted).toEqual([]);
  expect(handlers.get("omo.terminal.background.get")?.({})).toEqual({ status: "no_snapshot" });
  fire("wake_source_state", { source: "terminal-background-sessions", activeCount: 0, items: [] });
  expect(handlers.get("omo.terminal.background.get")?.({}))
    .toEqual({ status: "ok", activeCount: 0, items: [], truncated: false });
  expect(emitted).toEqual([{ name: "omo.terminal.background",
    data: { activeCount: 0, items: [], truncated: false } }]);
});

test("observer forwards a bounded roster and republishes on subscribe", () => {
  const { fire, emitted, handlers } = rig();
  fire("wake_source_state", { source: "terminal-background-sessions", activeCount: 1,
    items: [{ id: "bash_7", description: "sleep 60", startedAtMs: 1_710_000_000_000 }] });
  expect(handlers.get("omo.terminal.background.get")?.({}))
    .toEqual({ status: "ok", activeCount: 1, truncated: false,
      items: [{ id: "bash_7", description: "sleep 60", startedAtMs: 1_710_000_000_000 }] });
  emitted.length = 0;
  fire("senpi:extension-rpc-subscribed", undefined);
  expect(emitted).toEqual([{ name: "omo.terminal.background",
    data: { activeCount: 1, truncated: false,
      items: [{ id: "bash_7", description: "sleep 60", startedAtMs: 1_710_000_000_000 }] } }]);
});

test("observer validates atomically and never clobbers the cache with bad input", () => {
  const { fire, emitted, handlers } = rig();
  fire("wake_source_state", { source: "terminal-background-sessions", activeCount: 1,
    items: [{ id: "bash_7", description: "sleep", startedAtMs: 1 }] });
  emitted.length = 0;
  fire("wake_source_state", { source: "terminal-background-sessions", activeCount: 2,
    items: [{ id: "bash_7", startedAtMs: 1 }] });
  expect(emitted).toEqual([]);
  expect(handlers.get("omo.terminal.background.get")?.({}))
    .toEqual({ status: "ok", activeCount: 1, truncated: false,
      items: [{ id: "bash_7", description: "sleep", startedAtMs: 1 }] });
  fire("wake_source_state", { source: "terminal-background-sessions", activeCount: 1,
    items: [{ id: "mon_2", startedAtMs: 1 }] });
  expect(emitted).toEqual([]);
});

test("observer is read-only: one fixed request, no tool surface", () => {
  const { handlers } = rig();
  expect([...handlers.keys()]).toEqual(["omo.terminal.background.get"]);
});

test("read-only observer recovers monitor lifecycle when RPC events are not delivered", () => {
  const { fire, handlers } = rig();
  const read = () => handlers.get("omo.terminal.background.get")?.({});
  const row = { id: "watch_1", description: "Check completion", paused: false, startedAtMs: 1 };
  fire("terminal_monitor_state", { activeCount: 1, monitors: [{ ...row, command: "PRIVATE", filter: "PRIVATE" }] });
  expect(read()).toMatchObject({ monitor: { activeCount: 1, monitors: [row] } });
  expect(JSON.stringify(read())).not.toContain("PRIVATE");
  fire("terminal_monitor_state", { activeCount: 0, monitors: [] });
  fire("terminal_monitor_ended", { ...row, endedAtMs: 2, reason: "exit", exitCode: 0, fireCount: 1 });
  expect(read()).toMatchObject({ monitor: { activeCount: 0, monitors: [] },
    ended: [{ id: row.id, reason: "exit" }] });
});
