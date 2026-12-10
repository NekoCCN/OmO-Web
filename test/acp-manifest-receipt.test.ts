import { expect, test } from "bun:test";
import { ExtensionReceiptWindow } from "../src/extension-receipt.ts";

async function receipt(command: string, result: object) {
  const window = new ExtensionReceiptWindow(command);
  window.observe({ id: "notice-1", message: `OMO_EXT_V1 ${JSON.stringify({ version: 1, command, ok: true, result })}` });
  await Promise.resolve();
  window.close();
  return window.result();
}

test("ACP inventory reports an empty configured manifest without exposing its local path", async () => {
  expect(await receipt("acp-model", { agents: [], manifest: "/home/fixture/secret-manifest.json" })).toMatchObject({
    result: { agents: [], manifestConfigured: true },
  });
  expect(await receipt("acp-model", { agents: [] })).toMatchObject({ result: { agents: [], manifestConfigured: false } });
  const other = await receipt("prompts", { agents: [], manifest: "/home/fixture/secret-manifest.json" });
  expect(JSON.stringify(other)).not.toMatch(/secret-manifest|manifestConfigured/u);
  expect(JSON.stringify(await receipt("acp-model", { agents: [], manifest: "/home/fixture/secret-manifest.json" }))).not.toContain("secret-manifest");
});
