import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BoundedMessagesFrame } from "../src/bounded-messages.ts";
import { browserEvent, transcriptMessage } from "../src/protocol.ts";
import { TranscriptCache } from "../src/transcript-pages.ts";
import { fileChange } from "../src/web/tool-file-diff.ts";

const nativePatch = "--- a.txt\n+++ a.txt\n@@ -1,2 +1,2 @@\n context\n-old\n+new\n";
const nativeDiff = " 1 context\n-2 old\n+2 new";
const edit = {
  role: "toolResult", toolName: "edit", toolCallId: "edit-1", isError: false,
  content: [{ type: "text", text: "Successfully replaced 1 block(s) in a.txt." }],
  details: { diff: nativeDiff, patch: nativePatch, firstChangedLine: 2, unrelated: "do not send" },
};

test("file diff receipt survives Native bounded history and live message projection, without arbitrary details", () => {
  const expected = {
    role: "toolResult", toolName: "edit", toolCallId: "edit-1", isError: false,
    content: edit.content, fileChange: { patch: nativePatch },
  };
  const root = mkdtempSync(join(tmpdir(), "omo-file-diff-history-"));
  const cache = new TranscriptCache(root);
  try {
    const capture = cache.begin("owner", () => {}, async () => {});
    const frame = new BoundedMessagesFrame("history", "web", row => capture.append(row));
    frame.write(JSON.stringify({
      type: "response", id: "history", command: "get_messages", success: true, data: { messages: [
        edit, { ...edit, toolCallId: "too-long", content: "x".repeat(200 * 1024) },
      ] },
    }));
    frame.finish();
    cache.commit(capture);
    expect(capture.page().messages).toEqual([
      expected, expect.objectContaining({ toolCallId: "too-long", truncated: true }),
    ]);
    expect(capture.page().messages[1]).not.toHaveProperty("fileChange");
  } finally {
    cache.stop();
    rmSync(root, { recursive: true, force: true });
  }
  expect(browserEvent({ type: "message_end", message: edit })).toEqual({ type: "message_end", message: expected });
  expect(browserEvent({ type: "message_update", message: edit })?.message).not.toHaveProperty("fileChange");
  expect(transcriptMessage({ ...edit, details: { diff: nativeDiff } })?.fileChange).toEqual({ diff: nativeDiff });
  expect(transcriptMessage({ ...edit, isError: true })).not.toHaveProperty("fileChange");
  expect(transcriptMessage({ ...edit, toolName: "read" })).not.toHaveProperty("fileChange");
  expect(transcriptMessage({ ...edit, toolCallId: "" })).not.toHaveProperty("fileChange");
  expect(transcriptMessage({ ...edit, partial: true })).toMatchObject({ partial: true });
  expect(transcriptMessage({ ...edit, details: { patch: "😀".repeat(10_000) } })?.fileChange).toEqual({ omitted: true });
  expect(transcriptMessage({ ...edit, toolName: "write", details: { operation: "update", patch: nativePatch } })?.fileChange)
    .toEqual({ patch: nativePatch });
  expect(transcriptMessage({ ...edit, toolName: "write", details: { patch: nativePatch } })).not.toHaveProperty("fileChange");
});

test("compares only submitted edit excerpts, retaining context and final-newline evidence", () => {
  const edits = [
    { oldText: "keep\r\nold\r\nsame\r\nlast", newText: "keep\r\nnew\r\nsame\r\nlast\r\n" },
    { oldText: "gone\n", newText: "" },
  ];
  const change = fileChange("edit", { edits: JSON.stringify(edits) }, {});
  expect(change.source).toBe("excerpts");
  expect(change.lines).toEqual([
    ["mark", "@@ 1 @@"], ["text", " keep"], ["remove", "-old"], ["add", "+new"], ["text", " same"],
    ["remove", "-last"], ["mark", "\\ No newline at end of excerpt"], ["add", "+last"],
    ["mark", "@@ 2 @@"], ["remove", "-gone"],
  ]);
  expect(fileChange("edit", { oldText: "missing replacement" }, {}).source).toBeUndefined();
});

test("patch file markers are separate from literal context and a delete has no invented removals", () => {
  const patch = [
    "*** Begin Patch", "*** Update File: a.txt", "@@", " *** Delete File: context.txt", "-old", "+new",
    "*** Update File: move.txt", "*** Move to: renamed.txt", "*** Delete File: gone.txt", "*** End Patch",
  ].join("\r\n");
  expect(fileChange("apply_patch", patch, {})).toMatchObject({
    source: "patch", deletedContentsMissing: true,
    lines: [
      ["mark", "*** Update File: a.txt"], ["mark", "@@"], ["text", " *** Delete File: context.txt"],
      ["remove", "-old"], ["add", "+new"], ["mark", "*** Update File: move.txt"],
      ["mark", "*** Move to: renamed.txt"], ["mark", "*** Delete File: gone.txt"],
    ],
  });
  expect(fileChange("apply_patch", patch.replace("*** End Patch", "+fake\n*** End Patch"), {}).source).toBeUndefined();
  expect(fileChange("edit", {}, { diff: nativeDiff })).toMatchObject({
    source: "native", lines: [["text", " 1 context"], ["remove", "-2 old"], ["add", "+2 new"]],
  });
});
