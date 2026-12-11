import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp } from "../src/server.ts";
import type { AppSettings } from "../src/server.ts";
import { catalog } from "./genui-catalog-fixture.ts";

const surface = {
  version: 1,
  title: " Release status ",
  summary: " Two checks remain. ",
  blocks: [
    { type: "text", text: " Staging is ready. " },
    { type: "table", columns: [" Check ", "State"], rows: [["Build", " Passed "]] },
    { type: "progress", label: " Checks ", value: 2, max: 4 },
    { type: "choices", label: " Next ", options: [" Review ", "Wait"] },
  ],
};

async function nativeModule(name: "web-genui" | "web-genui-schema") {
  const url = new URL(`../native/${name}.mjs`, import.meta.url);
  expect(await Bun.file(url).exists(), `missing Native module: ${name}`).toBe(true);
  return import(url.href);
}

test("normalizes all four GenUI blocks to detached immutable data", async () => {
  const { parseGenuiSurface } = await nativeModule("web-genui-schema");
  const input = structuredClone(surface);
  const normalized = parseGenuiSurface(input);
  expect(normalized).toEqual({
    version: 1,
    title: "Release status",
    summary: "Two checks remain.",
    blocks: [
      { type: "text", text: "Staging is ready." },
      { type: "table", columns: ["Check", "State"], rows: [["Build", "Passed"]] },
      { type: "progress", label: "Checks", value: 2, max: 4 },
      { type: "choices", label: "Next", options: ["Review", "Wait"] },
    ],
  });
  input.blocks[1]?.rows?.[0]?.push("mutation");
  expect(normalized.blocks[1].rows[0]).toEqual(["Build", "Passed"]);
  expect(Object.isFrozen(normalized.blocks[1].rows[0])).toBe(true);
});

const invalidInputs: Record<string, unknown> = {
  version: { ...surface, version: 3 },
  blank: { ...surface, summary: "  " },
  title: { ...surface, title: "x".repeat(121) },
  extra: { ...surface, action: "send" },
  empty: { ...surface, blocks: [] },
  blockCount: { ...surface, blocks: Array(13).fill({ type: "text", text: "status" }) },
  unknownBlock: { ...surface, blocks: [{ type: "iframe", src: "https://example.com" }] },
  activeField: { ...surface, blocks: [{ type: "choices", label: "Next", options: ["Review"], onSelect: "send" }] },
  rowWidth: { ...surface, blocks: [{ type: "table", columns: ["A", "B"], rows: [["A"]] }] },
  cell: { ...surface, blocks: [{ type: "table", columns: ["A"], rows: [[7]] }] },
  zeroMax: { ...surface, blocks: [{ type: "progress", label: "Status", value: 0, max: 0 }] },
  infinite: { ...surface, blocks: [{ type: "progress", label: "Status", value: Infinity, max: Infinity }] },
  overflow: { ...surface, blocks: [{ type: "progress", label: "Status", value: 5, max: 4 }] },
  sparse: { ...surface, blocks: [{ type: "choices", label: "Next", options: Array(1) }] },
  control: { ...surface, blocks: [{ type: "text", text: "\u001b[31m" }] },
  unicodeBytes: { ...surface, blocks: Array(3).fill({ type: "text", text: "界".repeat(1900) }) },
  rawBytes: { ...surface, blocks: Array(9).fill({ type: "text", text: `${" ".repeat(1900)}x` }) },
};

test("rejects unsupported, active, malformed and oversized GenUI inputs", async () => {
  const { parseGenuiSurface } = await nativeModule("web-genui-schema");
  for (const [reason, input] of Object.entries(invalidInputs)) {
    expect(parseGenuiSurface(input), reason).toBeUndefined();
  }
  const blocks = Array.from({ length: 3 }, () => ({ type: "text", text: "界".repeat(1700) }));
  const tail = { type: "text", text: "" };
  blocks.push(tail);
  const input = { ...surface, blocks };
  const bytes = () => new TextEncoder().encode(JSON.stringify(input)).length;
  tail.text = "x".repeat(16 * 1024 - bytes());
  expect(bytes()).toBe(16 * 1024);
  expect(parseGenuiSurface(input)).toBeDefined();
  tail.text += "x";
  expect(parseGenuiSurface(input)).toBeUndefined();
});

type GenuiTool = {
  readonly name: string;
  readonly parameters: { readonly properties: { readonly blocks: { readonly items: unknown } } };
  readonly execute: (id: string, input: unknown) => Promise<{
    readonly content: readonly { readonly type: string; readonly text: string }[];
    readonly details?: { readonly genui?: unknown };
  }>;
};

test("render_genui declares portable block objects without recursive schemas", async () => {
  const { default: register } = await nativeModule("web-genui");
  const tools: GenuiTool[] = [];
  register({ registerTool: (tool: GenuiTool) => tools.push(tool) });
  const { parameters } = tools[0];
  expect(JSON.stringify(parameters).includes('"$ref"')).toBe(false);
  expect(JSON.stringify(parameters).length).toBeLessThan(4096);
  expect(parameters.properties.blocks.items).toEqual({
    type: "object",
    properties: { type: { type: "string", enum: expect.arrayContaining(["text", "columns", "tabs", "chart", "form", "flowchart"]) } },
    required: ["type"],
    additionalProperties: true,
  });
  await expect(tools[0].execute("invalid-v2", {
    ...surface, version: 2, blocks: [{ type: "text", text: "status", onClick: "send" }],
  })).rejects.toThrow(/Invalid GenUI surface/);
});

test("render_genui emits the normalized receipt with readable text and rejects invalid calls", async () => {
  const { default: register } = await nativeModule("web-genui");
  const tools: GenuiTool[] = [];
  register({ registerTool: (tool: GenuiTool) => tools.push(tool) });
  expect(tools.map(tool => tool.name)).toEqual(["render_genui"]);
  const [tool] = tools;
  const literal = "<script>alert(1)</script>";
  const result = await tool.execute("call-1", {
    ...surface, blocks: [{ type: "text", text: literal }, ...surface.blocks.slice(1)],
  });
  expect(result.details?.genui).toEqual({ version: 1, title: "Release status", summary: "Two checks remain.", blocks: [
    { type: "text", text: literal },
    { type: "table", columns: ["Check", "State"], rows: [["Build", "Passed"]] },
    { type: "progress", label: "Checks", value: 2, max: 4 },
    { type: "choices", label: "Next", options: ["Review", "Wait"] },
  ] });
  expect(result.content).toHaveLength(1);
  expect(result.content[0]?.type).toBe("text");
  for (const text of ["Release status", "Two checks remain.", literal, "Check", "State", "Build", "Passed", "Checks: 2 / 4", "Next", "Review", "Wait"]) {
    expect(result.content[0]?.text).toContain(text);
  }
  await expect(tool.execute("call-2", invalidInputs.activeField)).rejects.toThrow(/GenUI/);
});

test("Native fallback exposes chart coordinates and workflow states even in inactive tabs", async () => {
  const { default: register } = await nativeModule("web-genui");
  const tools: GenuiTool[] = [];
  register({ registerTool: (tool: GenuiTool) => tools.push(tool) });
  const receipt = await tools[0].execute("catalog", catalog);
  expect(receipt.details?.genui).toEqual(catalog);
  for (const literal of ["[warning] Hold the rollout", "Completed: Mon -5", "Queued: Version 1 3; Version 2 5",
    "Design: 4", "South | 2 | 9", "10–20: 14", "Steady rollout: 3 (2–4)", "Capacity used: 72 % (0–100)",
    "Owner: North team", "— Review notes", "Stage in one region — Limits the first release to one cluster. (93)",
    "Risk score (max 5)", "Review — Check remaining samples [current]", "[x] Confirm rollout scope", "Ready (1)",
    "2026-12-10 09:30: Gate review", "Confidence: 3", "Review time: 09:30", "[Preview only]"]) {
    expect(receipt.content[0]?.text, literal).toContain(literal);
  }
});

test("only an opted-in Web host loads render_genui, without changing the Native profile or serving its source", async () => {
  const root = await mkdtemp(join(tmpdir(), "omo-web-genui-"));
  try {
    const profile = join(root, "profile");
    await mkdir(profile);
    const fixture = `
      import { createInterface } from "node:readline";
      const names = [];
      const args = process.argv.slice(1);
      for (let i = 0; i < args.length; i += 2) {
        if (args[i] !== "--extension") throw new Error("unexpected argument");
        (await import(args[i + 1])).default({ registerTool: tool => names.push(tool.name) });
      }
      for await (const line of createInterface({ input: process.stdin })) {
        const { id, type } = JSON.parse(line);
        const data = type === "get_protocol_info" ? {
          protocolVersion: 1, mode: "multi", serverVersion: names.join(",") || "no-tools"
        } : {};
        console.log(JSON.stringify({ id, type: "response", command: type, success: true, data }));
      }
    `;
    const settings: AppSettings = { dataDir: join(root, "web"), workspaces: [root], cliAgentDir: profile,
      port: 0, terminalObserver: false, engineCommand: [process.execPath, "--no-env-file", "-e", fixture, "--"] };
    async function boot(appSettings: AppSettings, version: string) {
      const app = await startApp(appSettings);
      try {
        const response = await fetch(new URL("/api/bootstrap", app.url), { signal: AbortSignal.timeout(8000) });
        expect(await response.json()).toMatchObject({ engine: { online: true, version } });
        for (const name of ["web-genui.mjs", "web-genui-schema.mjs"]) {
          for (const prefix of ["/native/", "/public/native/"]) {
            expect((await fetch(new URL(`${prefix}${name}`, app.url))).status).toBe(404);
          }
        }
      } finally {
        await app.stop();
      }
    }
    await boot(settings, "no-tools");
    await boot({ ...settings, renderGenui: true }, "render_genui");
    expect(await readdir(profile)).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);
