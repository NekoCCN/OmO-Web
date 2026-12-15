import { type Api, RequestError } from "./api.ts";
import { object, str } from "./dom.ts";

function encode(data: ArrayBuffer) {
  const bytes = new Uint8Array(data);
  let text = "";
  for (let start = 0; start < bytes.length; start += 8192) text += String.fromCharCode(...bytes.subarray(start, start + 8192));
  return btoa(text);
}

type Connection = {
  remote?: string;
  kind: "ws" | "sse";
  poll: AbortController;
  writes: Promise<void>;
  closing: boolean;
  queued: number;
};

// A port belongs to exactly one sandbox document. Never expose the upstream
// handle or accept a server endpoint from a page, even on a subsequent send.
export function bridgeStreams(port: MessagePort, api: Api, lease: string) {
  const endpoint = `${lease}/stream`;
  const channels = new Map<number, Connection>();
  const call = (body: object, signal = AbortSignal.timeout(20000)) => api.request(endpoint, body, signal);
  function release(id: number, conn: Connection, notify = true) {
    if (channels.get(id) === conn) channels.delete(id);
    conn.poll.abort();
    if (notify && conn.remote) void call({ action: "close", id: conn.remote }).catch(() => {});
  }
  function fail(id: number, conn: Connection, error: unknown) {
    if (conn.poll.signal.aborted) return;
    release(id, conn);
    const fatal = error instanceof RequestError && [400, 401, 403, 404].includes(error.status);
    port.postMessage({ id, type: "error", fatal });
  }
  async function read(id: number, conn: Connection, input: object) {
    const opened = await call(input);
    conn.remote = str(opened.id);
    if (!conn.remote) throw new Error("Missing link stream");
    if (conn.poll.signal.aborted) return release(id, conn);
    while (!conn.poll.signal.aborted) {
      const signal = AbortSignal.any([conn.poll.signal, AbortSignal.timeout(25000)]);
      const { events } = await call({ action: "poll", id: conn.remote }, signal);
      if (!Array.isArray(events)) throw new Error("Invalid link stream");
      for (const event of events) {
        if (conn.poll.signal.aborted) return;
        const e = object(event);
        const data = e.binary ? Uint8Array.from(atob(str(e.data)), c => c.charCodeAt(0)).buffer : e.data;
        port.postMessage({ ...e, id, data });
        if (e.type === "close" || e.type === "error") return release(id, conn, false);
      }
    }
  }
  port.onmessage = ({ data }) => {
    const { id, action, kind, path, protocols, lastEventId } = object(data);
    if (typeof id !== "number" || !Number.isSafeInteger(id)) return;
    if (action === "open") {
      if (channels.has(id)) return;
      if (channels.size >= 4 || typeof path !== "string" || !/^\/(?!\/)/.test(path) || /[\\#\p{Cc}]/u.test(path) ||
          path.length > 4096 || (kind !== "ws" && kind !== "sse")) return port.postMessage({ id, type: "error", fatal: true });
      const conn: Connection = { kind, poll: new AbortController(), writes: Promise.resolve(), queued: 0, closing: false };
      channels.set(id, conn);
      const options = kind === "ws" ? { protocols } : lastEventId ? { lastEventId } : {};
      void read(id, conn, { action, kind, path, ...options }).catch(error => fail(id, conn, error));
      return;
    }
    const conn = channels.get(id);
    if (!conn || conn.closing) return;
    if (action === "close") {
      conn.closing = true;
      if (!conn.remote || conn.kind === "sse") {
        release(id, conn);
        return port.postMessage({ id, type: "close", code: 1000 });
      }
    } else if (action !== "send" || conn.kind !== "ws" || !conn.remote) return;
    if (++conn.queued > 256) return fail(id, conn, new Error("Stream queue full"));
    conn.writes = conn.writes.then(async () => {
      if (conn.poll.signal.aborted) return;
      if (action === "close") {
        await call({ action, id: conn.remote, code: data.code, reason: data.reason });
      } else {
        const binary = data.data instanceof ArrayBuffer;
        const bytes = binary ? data.data.byteLength : new TextEncoder().encode(data.data).length;
        if (bytes > 262144) throw new RangeError("Stream message too large");
        await call({ action, id: conn.remote, binary, data: binary ? encode(data.data) : data.data });
        port.postMessage({ id, type: "ack", bytes });
      }
      conn.queued--;
    }).catch(error => fail(id, conn, error));
  };
  return () => {
    port.close();
    for (const [id, conn] of channels) release(id, conn);
  };
}
