// Serialized into the opaque frame. The port carries local identifiers only;
// the parent owns authentication and resolves all operations against one lease.
function installLinkStreams(port, resolve) {
  const receivers = new Map();
  let next = 0;
  const post = port.postMessage.bind(port);
  port.onmessage = ({ data }) => receivers.get(data.id)?.(data);
  function destination(value, socket) {
    const url = new URL(value, resolve(""));
    if (socket && url.protocol === "ws:") url.protocol = "http:";
    if (socket && url.protocol === "wss:") url.protocol = "https:";
    if (socket && url.hash) throw new DOMException("WebSocket URL contains a fragment", "SyntaxError");
    resolve(url);
    const path = url.pathname + url.search;
    if (socket) url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    return { path, url: url.href, origin: url.origin };
  }
  function emit(target, event) {
    target.dispatchEvent(event);
    const handler = target['on' + event.type];
    if (typeof handler === 'function') {
      try { handler.call(target, event); } catch (error) { reportError(error); }
    }
  }
  class WebSocket extends EventTarget {
    #id = ++next;
    #state = 0;
    #queue = Promise.resolve();
    #buffered = 0;
    #protocol = "";
    extensions = "";
    binaryType = "blob";
    get readyState() { return this.#state; }
    get bufferedAmount() { return this.#buffered; }
    get protocol() { return this.#protocol; }
    constructor(url, protocols = []) {
      super();
      const target = destination(url, true);
      this.url = target.url;
      const list = typeof protocols === 'string' ? [protocols] : Array.from(protocols);
      if (new Set(list).size !== list.length || list.some(p => !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(p))) {
        throw new DOMException('Invalid WebSocket protocols', 'SyntaxError');
      }
      receivers.set(this.#id, e => {
        if (e.type === 'open' && this.#state === 0) {
          this.#state = 1;
          this.#protocol = e.protocol ?? '';
          emit(this, new Event('open'));
        } else if (e.type === 'message' && this.#state === 1) {
          const data = e.binary && this.binaryType !== 'arraybuffer' ? new Blob([e.data]) : e.data;
          emit(this, new MessageEvent('message', { data, origin: target.origin }));
        } else if (e.type === 'ack') this.#buffered = Math.max(0, this.#buffered - e.bytes);
        else if (e.type === 'error' || e.type === 'close') {
          receivers.delete(this.#id);
          this.#state = 3;
          if (e.type === 'error') emit(this, new Event('error'));
          emit(this, new CloseEvent('close', { code: typeof e.code === 'number' ? e.code : 1006,
            reason: e.reason ?? '', wasClean: e.type === 'close' && (e.wasClean ?? e.code !== 1006) }));
        }
      });
      post({ action:'open', kind:'ws', id:this.#id, path:target.path, protocols:list });
    }
    send(value) {
      if (!this.#state) throw new DOMException('Still connecting', 'InvalidStateError');
      if (this.#state !== 1) return;
      const binary = value instanceof Blob || value instanceof ArrayBuffer || ArrayBuffer.isView(value);
      const data = binary ? new Blob([value]) : String(value);
      const bytes = binary ? data.size : new TextEncoder().encode(data).length;
      if (bytes > 262144 || this.#buffered + bytes > 1048576) throw new DOMException('Stream message or queue too large', 'QuotaExceededError');
      this.#buffered += bytes;
      this.#queue = this.#queue.then(async () => post({ action:'send', id:this.#id, binary, data:binary ? await data.arrayBuffer() : data }));
    }
    close(code = 1000, reason = '') {
      if (!Number.isInteger(code) || (code !== 1000 && (code < 3000 || code > 4999))) throw new DOMException('Invalid close code','InvalidAccessError');
      if (new TextEncoder().encode(reason).length > 123) throw new DOMException('Close reason too long','SyntaxError');
      if (this.#state >= 2) return;
      this.#state = 2;
      this.#queue.then(() => post({action:'close', id:this.#id, code, reason:String(reason)}));
    }
  }
  class EventSource extends EventTarget {
    #id;
    #state = 0;
    #timer;
    #last = '';
    #retry = 3000;
    get readyState() { return this.#state; }
    constructor(url, options = {}) {
      super();
      const target = destination(url, false);
      this.url = target.url;
      this.withCredentials = Boolean(options?.withCredentials);
      const connect = () => {
        this.#id = ++next;
        receivers.set(this.#id, e => {
          if (typeof e.lastEventId === 'string') this.#last = e.lastEventId;
          if (Number.isFinite(e.retry)) this.#retry = Math.max(250, Math.min(2147483647,e.retry));
          if (e.type === 'open') {
            this.#state = 1;
            emit(this, new Event('open'));
          } else if (e.type === 'message') {
            emit(this, new MessageEvent(e.event || 'message', { data:e.data, lastEventId:this.#last, origin:target.origin }));
          } else if (e.type === 'error' || e.type === 'close') {
            receivers.delete(this.#id);
          this.#state = e.type === 'close' || e.fatal ? 2 : 0;
            if (this.#state === 0) this.#timer = setTimeout(connect, this.#retry);
            emit(this, new Event('error'));
          }
        });
        post({ action:'open', kind:'sse', id:this.#id, path:target.path, lastEventId:this.#last });
      };
      connect();
    }
    close() {
      clearTimeout(this.#timer);
      this.#state = 2;
      if (receivers.delete(this.#id)) post({action:'close',id:this.#id});
    }
  }
  for (const type of [WebSocket, EventSource]) {
    const names = type === WebSocket ? ['CONNECTING','OPEN','CLOSING','CLOSED'] : ['CONNECTING','OPEN','CLOSED'];
    names.forEach((key, value) => {
      for (const obj of [type,type.prototype]) Object.defineProperty(obj,key,{value,enumerable:true});
    });
  }
  window.WebSocket = WebSocket;
  window.EventSource = EventSource;
}
