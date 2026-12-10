import { expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { nativeCommand } from "../src/native-launch-command.ts";

test("an explicitly selected CLI JavaScript launcher runs without an executable bit or shell", () => {
  const launcher = resolve("fixture directory", "omo-launch.mjs");
  expect(nativeCommand({ OMO_WEB_BIN: launcher }, "linux", process.execPath))
    .toEqual([process.execPath, "--no-env-file", launcher]);
  expect(nativeCommand({ OMO_WEB_BIN: join("bin", "omo-custom") }, "linux", process.execPath))
    .toEqual([join("bin", "omo-custom")]);
  expect(nativeCommand({}, "linux", process.execPath)).toEqual(["omo"]);
});

test("only the Windows packager may pass an npm shim's resolved script", () => {
  const script = resolve("fixture directory", "omo.js");
  const env = { OMO_WEB_BIN: "omo", OMO_WEB_NATIVE_SCRIPT: script };
  expect(nativeCommand(env, "win32", process.execPath)).toEqual([process.execPath, "--no-env-file", script]);
  expect(nativeCommand(env, "linux", process.execPath)).toEqual(["omo"]);
});
