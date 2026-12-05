import { expect, test } from "bun:test";
import { windowsTerminalEndpoint } from "../src/windows-terminal-endpoint.ts";

const secret = Buffer.from(Array.from({ length: 32 }, (_, index) => index));
const logical = "C:/Users/Agent/.omo/agent/rpc/tui/t-0123456789abcdef.sock";

test("uses Native's drive-qualified registry hash and secret-bound local pipe address", () => {
  const expected = {
    name: "500943ccb7290cde",
    address: "\\\\.\\pipe\\senpi-rpc-19a75e933551343c6a403898bcf8a2a0",
  };
  expect(windowsTerminalEndpoint(logical, secret)).toEqual(expected);
  expect(windowsTerminalEndpoint(logical.toLowerCase().replaceAll("/", "\\"), secret)).toEqual(expected);
  expect(windowsTerminalEndpoint(logical, Buffer.alloc(32))?.address).not.toBe(expected.address);
});

test("rejects remote, device, relative, aliased and already-pipe input", () => {
  for (const input of [
    "\\\\remote\\agent\\t-0123456789abcdef.sock", "\\\\?\\C:\\agent\\t-0123456789abcdef.sock",
    "\\\\.\\pipe\\senpi-rpc-external", "C:t-0123456789abcdef.sock", "\\agent\\t-0123456789abcdef.sock",
    "C:\\agent\\..\\t-0123456789abcdef.sock", "C:\\agent.\\t-0123456789abcdef.sock",
    `${logical}:stream`,
  ]) {
    expect(windowsTerminalEndpoint(input, secret)).toBeUndefined();
  }
  expect(windowsTerminalEndpoint(logical, secret.subarray(0, 31))).toBeUndefined();
});
