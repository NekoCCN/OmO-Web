import { expect, test } from "bun:test";
import { removeCliJournals } from "../src/web/cli-history-removal.ts";

const cwd = "/workspace";
const ids = Array.from({ length: 35 }, (_, i) => i.toString(16).padStart(64, "0"));

test("confirmed removal sends sequential, bounded requests and keeps each row's result", async () => {
  const sent: object[] = [];
  let release: () => void = () => {};
  const firstPending = new Promise<void>(resolve => { release = resolve; });
  const running = removeCliJournals({ cwd, ids }, {
    current: () => true,
    async request(path, body) {
      expect(path).toBe("/api/cli-history/delete");
      sent.push(body);
      if (sent.length === 1) await firstPending;
      return { results: body.ids.map(id => ({ id, status: id === ids[1] ? "in_use" : "deleted" })) };
    },
  });
  expect(sent).toEqual([{ cwd, ids: ids.slice(0, 32), confirm: true }]);
  release();
  const receipt = await running;
  expect(sent[1]).toEqual({ cwd, ids: ids.slice(32), confirm: true });
  expect(receipt.get(ids[0])).toBe("deleted");
  expect(receipt.get(ids[1])).toBe("in_use");
  expect(receipt.get(ids[34])).toBe("deleted");
});

test("an unrelated or malformed result cannot hide a row or trigger a retry", async () => {
  let sent = 0;
  const receipt = await removeCliJournals({ cwd, ids }, {
    current: () => true,
    async request(_path, body) {
      ++sent;
      return { results: body.ids.map((id, i) => ({ id: i === 0 ? ids[34] : id, status: "deleted" })) };
    },
  });
  expect(sent).toBe(1);
  expect(receipt.get(ids[0])).toBe("outcome_unknown");
  expect(receipt.get(ids[34])).toBe("not_sent");
});

test("confirmed outcomes are kept but later chunks are not sent after access changes", async () => {
  let current = true;
  const receipt = await removeCliJournals({ cwd, ids }, {
    current: () => current,
    async request(_path, body) {
      current = false;
      return { results: body.ids.map(id => ({ id, status: "deleted" })) };
    },
  });
  expect(receipt.get(ids[31])).toBe("deleted");
  expect(receipt.get(ids[32])).toBe("not_sent");
});

test("the scoped removal carries a typed refusal to the original row", async () => {
  const reasons: unknown[] = [];
  const receipt = await removeCliJournals({ cwd, ids: ids.slice(0, 1) }, {
    current: () => true,
    async request() {
      return { results: [{ id: ids[0], status: "unverified", reason: "registration-unverified" }] };
    },
    onRefusal: (id, reason) => reasons.push({ id, reason }),
  });
  expect(receipt.get(ids[0])).toBe("unverified");
  expect(reasons).toEqual([{ id: ids[0], reason: "registration-unverified" }]);
});
