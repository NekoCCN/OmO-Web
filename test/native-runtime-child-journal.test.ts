import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { appendFile, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { childProjectKey, projectChildMessage, readChildTranscriptPage } from "../src/native-runtime-child-journal.ts";
import { startApp } from "../src/server.ts";

const parent = "01a209d5-0ee0-7a6d-b10b-04a959e9d296";
const child = "01a236b4-0e75-7d23-9cd2-1e18ca157de0";
const taskId = "st_01a236b4";
const cwd = "/home/chulise/ModelProjects/OmO-Web";
const time = Date.parse("2026-12-02T12:21:39.573Z");

function sign(secret: string) {
  return (offset: number, identity: string) =>
    createHmac("sha256", secret).update(`${offset}\0${identity}`).digest("hex");
}

function journalLines() {
  return [
    { type: "session", version: 3, id: child, timestamp: "2026-12-02T12:21:39.573Z", cwd,
      spawnedBy: { parentSessionId: parent, rootSessionId: parent, taskId } },
    { type: "model_change", id: "b1e23839", parentId: null, timestamp: "2026-12-02T12:21:40.890Z",
      provider: "magpie", modelId: "nekoccapi/muse-ember-1.0" },
    { type: "message", id: "b24e2652", parentId: null, timestamp: "2026-12-02T12:21:40.000Z",
      message: { role: "user", timestamp: time, content: [{ type: "text", text: "Fix it at /home/private/secret.txt sk-proj-1234567890abcdef" }] } },
    { type: "message", id: "8e2822ec", parentId: "b24e2652", timestamp: "2026-12-02T12:21:41.000Z",
      message: { role: "assistant", timestamp: time + 1, provider: "magpie", model: "nekoccapi/muse-ember-1.0",
        stopReason: "error", errorMessage: "server_error: NekoCCApi: PRIVATE_DIAGNOSTIC",
        content: [
          { type: "text", text: "First progress" },
          { type: "thinking", thinking: "PRIVATE_THINKING" },
          { type: "toolCall", id: "call_1", name: "read", arguments: { path: "/home/private/file.ts", note: "api_key=supersecret123456" } },
        ] } },
    { type: "message", id: "cebab2f5", parentId: "8e2822ec", timestamp: "2026-12-02T12:21:42.000Z",
      message: { role: "toolResult", timestamp: time + 2, toolCallId: "call_1", toolName: "read",
        content: [{ type: "text", text: "File contents" }], isError: false, details: { secret: "tool-details-private" } } },
    { type: "custom", customType: "permission_mode", id: "0ae026cd", parentId: "cebab2f5",
      timestamp: "2026-12-02T12:21:43.000Z", data: { preset: "PRIVATE_CUSTOM" } },
    { type: "custom_message", customType: "senpi-task.usage", display: false, id: "1bd94b57",
      parentId: "cebab2f5", timestamp: "2026-12-02T12:21:44.000Z", content: "PRIVATE_SENPI_TASK" },
    { type: "message", id: "aftererr01", parentId: "cebab2f5", timestamp: "2026-12-02T12:21:45.000Z",
      message: { role: "assistant", timestamp: time + 3, content: [{ type: "text", text: "After diagnostic" }], stopReason: "stop" } },
  ];
}

async function fixture(root: string, lines = journalLines(), spawnCwd?: string) {
  const agentDir = await realpath(root);
  const bucket = childProjectKey(cwd);
  const tasksDir = join(agentDir, "projects", bucket, "senpi-task", "tasks");
  const sessionsDir = join(agentDir, "projects", bucket, "senpi-task", "children", taskId, "sessions", taskId);
  await mkdir(tasksDir, { recursive: true });
  await mkdir(sessionsDir, { recursive: true });
  await writeFile(join(tasksDir, `${taskId}.json`), JSON.stringify({
    task_id: taskId, parent_session_id: parent, root_session_id: parent, child_session_id: child,
    ...(spawnCwd === undefined ? {} : { spawn_spec: { version: 1, cwd: spawnCwd, prompt: "PRIVATE_PROMPT" } }),
  }));
  const journalPath = join(sessionsDir, `2026-12-02T12-21-38.873Z_${child}.jsonl`);
  await writeFile(journalPath, lines.map(line => JSON.stringify(line)).join("\n") + "\n");
  return { agentDir, journalPath, tasksDir, sessionsDir };
}

test("child journal projects structured messages with redaction and continued parsing", async () => {
  const root = await mkdtemp(join(tmpdir(), "omo-child-journal-"));
  try {
    const { agentDir } = await fixture(root);
    const page = await readChildTranscriptPage({
      agentDir, cwd, parentSessionId: parent, taskId, taskStatus: "completed",
      sign: sign("s1"), verifyWorkspace: async () => undefined,
    });
    expect(page.status).toBe("ok");
    if (page.status !== "ok") throw new Error("expected ok");
    expect(page.source).toBe("journal");
    expect(page.coverage).toBe("full");
    // Only user/assistant/toolResult survive; diagnostic does not stop parsing.
    expect(page.messages.map((m: any) => m.role)).toEqual(["user", "assistant", "toolResult", "assistant"]);
    const text = JSON.stringify(page);
    expect(text).not.toContain("PRIVATE_THINKING");
    expect(text).not.toContain("PRIVATE_DIAGNOSTIC");
    expect(text).not.toContain("PRIVATE_CUSTOM");
    expect(text).not.toContain("PRIVATE_SENPI_TASK");
    expect(text).not.toContain("/home/private");
    expect(text).not.toContain("supersecret");
    expect(text).not.toContain("tool-details-private");
    expect(text).not.toContain("magpie");
    expect(text).not.toContain("errorMessage");
    expect(page.messages[1]?.content).toContainEqual(
      expect.objectContaining({ type: "toolCall", name: "read" }));
    const toolCall = (page.messages[1]?.content as any[]).find((b: any) => b.type === "toolCall");
    expect(JSON.stringify(toolCall.arguments)).not.toContain("/home/private");
    expect(JSON.stringify(toolCall.arguments)).not.toContain("supersecret123456");
    expect(text).toContain("[已隐藏]");
    expect(page.filtered).toBe(true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("projectChildMessage strips thinking, diagnostics and provider metadata", () => {
  const { row, filtered } = projectChildMessage({
    role: "assistant", timestamp: time, provider: "magpie", model: "secret-model",
    errorMessage: "PRIVATE_DIAGNOSTIC", usage: { input: 1 },
    content: [
      { type: "text", text: "Visible /tmp/secret.txt" },
      { type: "thinking", thinking: "PRIVATE_THINKING" },
    ],
  });
  expect(row?.role).toBe("assistant");
  expect(JSON.stringify(row)).not.toContain("PRIVATE_THINKING");
  expect(JSON.stringify(row)).not.toContain("/tmp/secret.txt");
  expect(row).not.toHaveProperty("provider");
  expect(row).not.toHaveProperty("model");
  expect(row).not.toHaveProperty("errorMessage");
  expect(filtered).toBe(true);
  expect(projectChildMessage({ role: "custom", display: true, content: "PRIVATE_CUSTOM" }).row).toBeUndefined();
});

test("child journal redacts sensitive argument keys, including nested", () => {
  const { row, filtered } = projectChildMessage({
    role: "assistant", timestamp: time,
    content: [{ type: "toolCall", id: "call_n", name: "write", arguments: {
      path: "relative/file.ts", note: "keep-me",
      password: "some pass", Token: "opaque", api_key: "k", ACCESS_TOKEN: "t",
      nested: { secret: "deep", userPassword: "deep2", normal: "keep-deep" },
      list: [{ token: "in-list", ok: 1 }],
      author: "keep-author",
    } }],
  });
  expect(filtered).toBe(true);
  const args = ((row?.content as any[]).find((b: any) => b.type === "toolCall").arguments);
  expect(args.password).toBe("[已隐藏]");
  expect(args.Token).toBe("[已隐藏]");
  expect(args.api_key).toBe("[已隐藏]");
  expect(args.ACCESS_TOKEN).toBe("[已隐藏]");
  expect(args.nested.secret).toBe("[已隐藏]");
  expect(args.nested.userPassword).toBe("[已隐藏]");
  expect(args.nested.normal).toBe("keep-deep");
  expect(args.list[0].token).toBe("[已隐藏]");
  expect(args.list[0].ok).toBe(1);
  expect(args.note).toBe("keep-me");
  expect(args.path).toBe("relative/file.ts");
  expect(args.author).toBe("keep-author");
  const json = JSON.stringify(row);
  expect(json).not.toContain("some pass");
  expect(json).not.toContain("opaque");
  // __proto__ must stay an own property, never pollute the prototype.
  const hostile = projectChildMessage({
    role: "assistant", timestamp: time,
    content: [{ type: "toolCall", id: "call_p", name: "read", arguments: JSON.parse('{"__proto__":{"polluted":true},"note":"safe"}') }],
  });
  expect((hostile.row?.content as any[])[0].arguments.note).toBe("safe");
  expect(({} as any).polluted).toBeUndefined();
  expect(Object.prototype).not.toHaveProperty("polluted");
  expect(Object.getPrototypeOf((hostile.row?.content as any[])[0].arguments)).toBe(Object.prototype);
  expect(Object.hasOwn((hostile.row?.content as any[])[0].arguments, "__proto__")).toBe(true);
});

test("child journal paging is bounded, grows, and stales on truncation/replacement", async () => {
  const root = await mkdtemp(join(tmpdir(), "omo-child-journal-"));
  try {
    const header = journalLines()[0];
    const lines: any[] = [header];
    for (let i = 0; i < 90; i++) {
      lines.push({ type: "message", id: `m${i}`, parentId: null, timestamp: `2026-12-02T12:21:4${i % 10}.000Z`,
        message: { role: i % 2 === 0 ? "assistant" : "toolResult", timestamp: time + i,
          toolCallId: `call_${i}`, toolName: "read",
          content: [{ type: "text", text: `Line ${i} ${"x".repeat(120)}` }] } });
    }
    const { agentDir, journalPath } = await fixture(root, lines);
    const first = await readChildTranscriptPage({
      agentDir, cwd, parentSessionId: parent, taskId, taskStatus: "running",
      sign: sign("s1"),
    });
    expect(first.status).toBe("ok");
    if (first.status !== "ok") throw new Error("first must be ok");
    expect(first.messages.length).toBeGreaterThan(0);
    expect(first.messages.length).toBeLessThanOrEqual(40);
    expect(first.next).toBeDefined();
    expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThanOrEqual(256 * 1024);

    // Growing: append while holding the cursor.
    const fresh = { type: "message", id: "appended", parentId: null, timestamp: "2026-12-02T12:22:00.000Z",
      message: { role: "assistant", timestamp: time + 999, content: [{ type: "text", text: "Appended line" }] } };
    await appendFile(journalPath, JSON.stringify(fresh) + "\n");
    const second = await readChildTranscriptPage({
      agentDir, cwd, parentSessionId: parent, taskId, taskStatus: "running",
      cursor: first.next, sign: sign("s1"),
    });
    expect(second.status).toBe("ok");
    if (second.status !== "ok") throw new Error("second must survive growth");
    expect(second.messages.map((m: any) => JSON.stringify(m)).join("\n")).not.toContain("Line 0");

    // Foreign cursor from another binding never validates.
    const foreign = await readChildTranscriptPage({
      agentDir, cwd, parentSessionId: parent, taskId, taskStatus: "running",
      cursor: first.next, sign: sign("other-binding"),
    });
    expect(foreign).toEqual({ status: "stale" });

    // Truncation below the cursor invalidates it.
    const nextOffset = Number((first.next as string).split(".", 1)[0]);
    await truncate(journalPath, Math.max(0, nextOffset - 100));
    const truncated = await readChildTranscriptPage({
      agentDir, cwd, parentSessionId: parent, taskId, taskStatus: "running",
      cursor: first.next, sign: sign("s1"),
    });
    expect(truncated).toEqual({ status: "stale" });

    // Replacement (new inode) invalidates cursors from the old generation.
    const replacement = [header,
      { type: "message", id: "new1", parentId: null, timestamp: "2026-12-02T12:23:00.000Z",
        message: { role: "assistant", timestamp: time + 1000, content: [{ type: "text", text: "Replacement" }] } }];
    const tmpPath = join(dirname(journalPath), "replacement.jsonl");
    await writeFile(tmpPath, replacement.map(l => JSON.stringify(l)).join("\n") + "\n");
    await rename(tmpPath, journalPath);
    const replaced = await readChildTranscriptPage({
      agentDir, cwd, parentSessionId: parent, taskId, taskStatus: "running",
      cursor: first.next, sign: sign("s1"),
    });
    expect(replaced).toEqual({ status: "stale" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("child journal first page ignores corruption beyond the page window", async () => {
  const root = await mkdtemp(join(tmpdir(), "omo-child-journal-"));
  try {
    const header = journalLines()[0];
    const early: any[] = [header];
    for (let i = 0; i < 10; i++) {
      early.push({ type: "message", id: `e${i}`, parentId: null, timestamp: "2026-12-02T12:21:40.000Z",
        message: { role: "assistant", timestamp: time + i, content: [{ type: "text", text: `Early ${i}` }] } });
    }
    const { agentDir, journalPath } = await fixture(root, early);
    await appendFile(journalPath, "NOT_JSON_GARBAGE\n".repeat(5000));
    const page = await readChildTranscriptPage({
      agentDir, cwd, parentSessionId: parent, taskId, taskStatus: "completed", sign: sign("s1"),
    });
    expect(page.status).toBe("ok");
    if (page.status !== "ok") throw new Error("first page must ignore tail garbage");
    expect(page.messages.map((m: any) => JSON.stringify(m)).join("\n")).toContain("Early 0");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("child journal scan bound stops skipped data from monopolizing one request", async () => {
  const root = await mkdtemp(join(tmpdir(), "omo-child-journal-"));
  try {
    const header = journalLines()[0];
    const lines: any[] = [header];
    for (let i = 0; i < 10000; i++) {
      lines.push({ type: "custom", customType: "noise", id: `c${i}`, parentId: null,
        timestamp: "2026-12-02T12:21:40.000Z", data: { payload: "x".repeat(120) } });
    }
    for (let i = 0; i < 5; i++) {
      lines.push({ type: "message", id: `tail${i}`, parentId: null, timestamp: "2026-12-02T12:21:40.000Z",
        message: { role: "assistant", timestamp: time + i, content: [{ type: "text", text: `Tail ${i}` }] } });
    }
    const { agentDir } = await fixture(root, lines);
    const first = await readChildTranscriptPage({
      agentDir, cwd, parentSessionId: parent, taskId, taskStatus: "completed", sign: sign("s1"),
    });
    expect(first.status).toBe("ok");
    if (first.status !== "ok") throw new Error("scan-bound page must be ok");
    // Bounded: first page cannot reach the assistants after ~10000 skips.
    expect(first.messages).toEqual([]);
    expect(first.next).toBeDefined();
    expect(first.next).not.toContain("Tail");
    // Byte progress on every scan-bound page, eventually reaching the tail.
    const offsets = [Number((first.next as string).split(".", 1)[0])];
    let cursor = first.next as string;
    let found = false;
    for (let step = 0; step < 6; step++) {
      const page = await readChildTranscriptPage({
        agentDir, cwd, parentSessionId: parent, taskId, taskStatus: "completed",
        cursor, sign: sign("s1"),
      });
      expect(page.status).toBe("ok");
      if (page.status !== "ok") throw new Error("scan paging must stay ok");
      if (page.messages.some((m: any) => JSON.stringify(m).includes("Tail"))) { found = true; break; }
      if (page.next === undefined) break;
      const nextOffset = Number(page.next.split(".", 1)[0]);
      expect(nextOffset).toBeGreaterThan(offsets.at(-1) as number);
      offsets.push(nextOffset);
      cursor = page.next;
    }
    expect(found).toBe(true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("child journal never emits a no-progress cursor on an unfinished line", async () => {
  const root = await mkdtemp(join(tmpdir(), "omo-child-journal-"));
  try {
    const header = journalLines()[0];
    const complete = { type: "message", id: "done1", parentId: null, timestamp: "2026-12-02T12:21:40.000Z",
      message: { role: "assistant", timestamp: time, content: [{ type: "text", text: "Done" }] } };
    const { agentDir, journalPath } = await fixture(root, [header, complete]);
    await appendFile(journalPath, '{"type":"message","id":"partial"'); // no LF
    const first = await readChildTranscriptPage({
      agentDir, cwd, parentSessionId: parent, taskId, taskStatus: "running", sign: sign("s1"),
    });
    expect(first.status).toBe("ok");
    if (first.status !== "ok") throw new Error("first page must be ok");
    expect(first.messages.map((m: any) => m.content?.[0]?.text)).toEqual(["Done"]);
    expect(first.next).toBeDefined();
    const second = await readChildTranscriptPage({
      agentDir, cwd, parentSessionId: parent, taskId, taskStatus: "running",
      cursor: first.next, sign: sign("s1"),
    });
    expect(second.status).toBe("ok");
    if (second.status !== "ok") throw new Error("second page must be ok");
    expect(second.messages).toEqual([]);
    expect(second.next).toBeUndefined(); // no infinite no-progress cursor
    expect(second.truncated).toBe(true);
    // Unfinished-only journal also terminates without a cursor.
    await writeFile(journalPath, JSON.stringify(header) + "\n" + '{"type":"message","id":"only-partial"');
    const only = await readChildTranscriptPage({
      agentDir, cwd, parentSessionId: parent, taskId, taskStatus: "running", sign: sign("s1"),
    });
    expect(only.status).toBe("ok");
    if (only.status !== "ok") throw new Error("unfinished-only page must be ok");
    expect(only.messages).toEqual([]);
    expect(only.next).toBeUndefined();
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("child journal selects by verified session_path/header when filename suffix differs", async () => {
  const mismatched = "a343ca9f-0957-4d71-8d62-10b6cb41cf7c";
  // Verified session_path (immediate child, header full identity) wins.
  const root1 = await mkdtemp(join(tmpdir(), "omo-child-journal-"));
  try {
    const { agentDir, journalPath } = await fixture(root1);
    const renamed = join(dirname(journalPath), `2026-12-02T12-21-38.873Z_${mismatched}.jsonl`);
    await rename(journalPath, renamed);
    const taskPath = join(agentDir, "projects", childProjectKey(cwd), "senpi-task", "tasks", `${taskId}.json`);
    await writeFile(taskPath, JSON.stringify({
      task_id: taskId, parent_session_id: parent, root_session_id: parent, child_session_id: child,
      host_session: { session_path: renamed, socket: "/tmp/ambient.sock" },
    }));
    const page = await readChildTranscriptPage({
      agentDir, cwd, parentSessionId: parent, taskId, taskStatus: "completed", sign: sign("s1"),
    });
    expect(page.status).toBe("ok");
    if (page.status !== "ok") throw new Error("verified session_path must be selected");
    expect(page.messages.map((m: any) => m.role)).toEqual(["user", "assistant", "toolResult", "assistant"]);
  } finally { await rm(root1, { recursive: true, force: true }); }
  // Bounded header scan finds the journal when session_path is absent.
  const root2 = await mkdtemp(join(tmpdir(), "omo-child-journal-"));
  try {
    const { agentDir, journalPath } = await fixture(root2);
    const renamed = join(dirname(journalPath), `2026-12-02T12-21-38.873Z_${mismatched}.jsonl`);
    await rename(journalPath, renamed);
    const page = await readChildTranscriptPage({
      agentDir, cwd, parentSessionId: parent, taskId, taskStatus: "completed", sign: sign("s1"),
    });
    expect(page.status).toBe("ok");
  } finally { await rm(root2, { recursive: true, force: true }); }
  // Ambient session_path outside the sessions dir is never used.
  const root3 = await mkdtemp(join(tmpdir(), "omo-child-journal-"));
  try {
    const { agentDir, journalPath } = await fixture(root3);
    const renamed = join(dirname(journalPath), `2026-12-02T12-21-38.873Z_${mismatched}.jsonl`);
    await rename(journalPath, renamed);
    const outside = join(root3, "evil.jsonl");
    await writeFile(outside, await readFile(renamed, "utf8"));
    const taskPath = join(agentDir, "projects", childProjectKey(cwd), "senpi-task", "tasks", `${taskId}.json`);
    await writeFile(taskPath, JSON.stringify({
      task_id: taskId, parent_session_id: parent, root_session_id: parent, child_session_id: child,
      host_session: { session_path: outside },
    }));
    const page = await readChildTranscriptPage({
      agentDir, cwd, parentSessionId: parent, taskId, taskStatus: "completed", sign: sign("s1"),
    });
    // Ambient path ignored, bounded header scan still finds the real file.
    expect(page.status).toBe("ok");
  } finally { await rm(root3, { recursive: true, force: true }); }
});

test("child journal refuses symlinks and foreign ownership without serving content", async () => {
  const root = await mkdtemp(join(tmpdir(), "omo-child-journal-"));
  try {
    const { agentDir, journalPath, tasksDir } = await fixture(root);
    // Foreign task file parent.
    await writeFile(join(dirname(tasksDir) + "/tasks", `${taskId}.json`), JSON.stringify({
      task_id: taskId, parent_session_id: "foreign-parent", child_session_id: child,
    }));
    const foreign = await readChildTranscriptPage({
      agentDir, cwd, parentSessionId: parent, taskId, taskStatus: "completed", sign: sign("s1"),
    });
    expect(foreign).toEqual({ status: "ownership_changed" });

    // Restore task file, replace journal with a symlink to an outside copy.
    const outside = join(root, "outside.jsonl");
    await writeFile(outside, await readFile(journalPath, "utf8"));
    await rm(journalPath, { force: true });
    await symlink(outside, journalPath);
    // Restore task file so only the symlink is wrong.
    const bucketTasks = dirname(journalPath) + "/../../../../tasks";
    void bucketTasks;
    const { } = { };
    const taskPath = join(agentDir, "projects", childProjectKey(cwd), "senpi-task", "tasks", `${taskId}.json`);
    await writeFile(taskPath, JSON.stringify({
      task_id: taskId, parent_session_id: parent, child_session_id: child,
    }));
    const linked = await readChildTranscriptPage({
      agentDir, cwd, parentSessionId: parent, taskId, taskStatus: "completed", sign: sign("s1"),
    });
    expect(linked.status).not.toBe("ok");
    expect(JSON.stringify(linked)).not.toContain("First progress");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("child journal reports structured absence and header forgeries distinctly", async () => {
  const root = await mkdtemp(join(tmpdir(), "omo-child-journal-"));
  try {
    const absent = await readChildTranscriptPage({
      agentDir: await realpath(root), cwd, parentSessionId: parent, taskId, taskStatus: "completed", sign: sign("s1"),
    });
    expect(absent).toEqual({ status: "unavailable", reason: "structured_absent" });

    const wrongCwd = journalLines();
    (wrongCwd[0] as any).cwd = "/tmp/other";
    const { agentDir } = await fixture(root, wrongCwd);
    const forged = await readChildTranscriptPage({
      agentDir, cwd, parentSessionId: parent, taskId, taskStatus: "completed", sign: sign("s1"),
    });
    expect(forged).toEqual({ status: "ownership_changed" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("child journal proves isolated checkout cwd via spawn_spec, not parent cwd", async () => {
  const isolated = "/home/chulise/ModelProjects/OmO-Web/.omo/evidence/workbench-persistence-overview/transcript-tree";
  const good = journalLines();
  (good[0] as any).cwd = isolated;
  const root1 = await mkdtemp(join(tmpdir(), "omo-child-journal-"));
  try {
    const { agentDir, journalPath } = await fixture(root1, good, isolated);
    const page = await readChildTranscriptPage({
      agentDir, cwd, parentSessionId: parent, taskId, taskStatus: "completed", sign: sign("s1"),
    });
    expect(page.status).toBe("ok");
    if (page.status !== "ok") throw new Error("isolated checkout must be accepted");
    // Prompt and isolated paths never leak.
    const text = JSON.stringify(page) + await readFile(journalPath, "utf8");
    expect(text).not.toContain("PRIVATE_PROMPT");
    expect(JSON.stringify(page)).not.toContain(isolated);
  } finally { await rm(root1, { recursive: true, force: true }); }

  // Header claims parent cwd while spawn_spec says isolated: forge.
  const forgedParent = journalLines();
  (forgedParent[0] as any).cwd = cwd;
  const root2 = await mkdtemp(join(tmpdir(), "omo-child-journal-"));
  try {
    const { agentDir } = await fixture(root2, forgedParent, isolated);
    const forged = await readChildTranscriptPage({
      agentDir, cwd, parentSessionId: parent, taskId, taskStatus: "completed", sign: sign("s1"),
    });
    expect(forged).toEqual({ status: "ownership_changed" });
  } finally { await rm(root2, { recursive: true, force: true }); }
});

test("child transcript HTTP endpoint validates cursors and reports structured absence", async () => {
  const root = await mkdtemp(join(tmpdir(), "omo-child-journal-http-"));
  let app: Awaited<ReturnType<typeof startApp>> | undefined;
  try {
    const workspace = join(root, "workspace");
    const log = join(root, "fixture-requests.jsonl");
    await mkdir(workspace);
    app = await startApp({ dataDir: join(root, "web"), workspaces: [workspace], port: 0,
      engineCommand: [process.execPath, fileURLToPath(new URL("./native-runtime-engine-fixture.ts", import.meta.url)), "select-output", log] });
    const bootstrap = await fetch(new URL("/api/bootstrap", app.url));
    const { token } = z.object({ token: z.string() }).parse(await bootstrap.json());
    const created = await fetch(new URL("/api/sessions", app.url), {
      method: "POST", headers: { Origin: app.url.origin, "X-OmO-Token": token, "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: workspace, name: "Synthetic session" }),
    });
    expect(created.status).toBe(201);
    const { session } = z.object({ session: z.object({ id: z.string() }) }).parse(await created.json());
    const summary = new URL(`/api/sessions/${session.id}/native-runtime`, app.url);
    const { tasks: { rows: [first] } } = z.object({ tasks: z.object({ rows: z.array(z.object({ key: z.string() })) }) })
      .parse(await (await fetch(summary)).json());
    if (!first) throw new Error("fixture did not return a selectable child");
    const url = new URL(`${summary.pathname}/task/${first.key}/transcript`, app.url);
    expect(await (await fetch(url)).json()).toEqual({ status: "unavailable", reason: "structured_absent" });
    const bad = new URL(url);
    bad.search = "?cursor=bad";
    expect((await fetch(bad)).status).toBe(400);
    const unauthorized = new URL(url.href.replace(/[a-f0-9]{64}(?=\/transcript$)/u, "9".repeat(64)));
    expect(await (await fetch(unauthorized)).json()).toEqual({ status: "not_found" });
    expect((await fetch(url, { method: "POST", headers: { Origin: app.url.origin, "X-OmO-Token": token } })).status).toBe(405);
  } finally {
    try { await app?.stop(); } finally { await rm(root, { recursive: true, force: true }); }
  }
});
