import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkbenchState, workbenchMutation } from "../src/workbench-state.ts";

export class WorkbenchFixture {
  readonly #root = mkdtempSync(join(tmpdir(), "ow-fixture-"));
  readonly #store = new WorkbenchState(this.#root);
  readonly #streams = new Set<ReadableStreamDefaultController<string>>();

  stream(): Response {
    let controller: ReadableStreamDefaultController<string>;
    return new Response(new ReadableStream<string>({
      start: client => { controller = client; this.#streams.add(client); client.enqueue(": ready\n\n"); },
      cancel: () => { this.#streams.delete(controller); },
    }).pipeThrough(new TextEncoderStream()), { headers: { "Content-Type": "text/event-stream" } });
  }

  async request(request: Request, changed?: () => void): Promise<Response> {
    if (request.method === "POST") {
      this.#store.mutate(workbenchMutation.parse(await request.json()));
      for (const client of this.#streams) client.enqueue('event: omo\ndata: {"type":"workbench-state-changed"}\n\n');
      changed?.();
    }
    return Response.json(this.#store.snapshot());
  }

  [Symbol.dispose](): void {
    this.#store.close();
    rmSync(this.#root, { recursive: true, force: true });
  }
}
