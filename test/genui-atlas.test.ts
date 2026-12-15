import { expect, test } from "bun:test";
import { parseGenuiV2Surface } from "../native/web-genui-v2.mjs";
import { genuiV2Fallback } from "../native/web-genui-v2-fallback.mjs";
import { parseGenuiSurface } from "../src/web/genui-schema.ts";

const packet = (block: object) => ({ version: 2, title: "Demo", summary: "Test", blocks: [{ title: "Example", ...block }] });
const item = { label: "Item", detail: "Details" };
test("Atlas bounds and references are checked, not just field types", () => {
  for (const block of [
    { type: "tree", nodes: [{ ...item, depth: 0 }, { ...item, depth: 2 }] },
    { type: "venn", left: "L", right: "R", leftOnly: ["A"], both: ["A"], rightOnly: ["B"] },
    { type: "palette", colors: [{ label: "a", hex: "#ffffff" }, { label: "b", hex: "red" }] },
    { type: "matching", pairs: [{ left: "a", right: "c" }, { left: "b", right: "c" }], explanation: "test" },
    { type: "ordering", items: ["A", "A"], explanation: "test" },
    { type: "fraction", numerator: 3, denominator: 2, caption: "test" },
    { type: "number-line", min: 0, max: 1, points: [{ label: "A", value: 2 }] },
    { type: "bitfield", fields: [{ ...item, bits: "0".repeat(40) }, { ...item, label: "other", bits: "1".repeat(25) }] },
    { type: "waveform", signals: [{ label: "a", bits: "00" }, { label: "b", bits: "111" }] },
    { type: "waveform", signals: [{ label: "a", bits: "1x" }] },
  ]) expect(parseGenuiV2Surface(packet(block)), block.type).toBeUndefined();
});

test("Atlas gallery examples parse identically on Web and Native with readable text", async () => {
  const types = new Set<string>();
  for (const id of ["relations", "studio", "practice", "diagrams"]) {
    const payload = await Bun.file(`docs/genui-${id}.json`).json();
    const surface = parseGenuiV2Surface(payload);
    if (!surface) throw new Error(`Invalid ${id}`);
    expect(parseGenuiSurface(payload)).toEqual(surface);
    const text = genuiV2Fallback(surface);
    for (const block of surface.blocks) {
      types.add(block.type);
      if ("title" in block && block.title) expect(text).toContain(block.title);
      expect(parseGenuiV2Surface(packet({ ...block, onclick: "bad" }))).toBeUndefined();
    }
  }
  expect(types.size).toBe(24);
});
