import type { Engine } from "./engine.ts";
import type { AiProvider } from "./ai.ts";
import type { Clock } from "./clock.ts";
import type { Sandbox } from "./sandbox.ts";
import { Worker, type Services } from "./worker.ts";

/** Starts and kills workers. The server swaps this for one that uses real processes. */
export interface WorkerHost {
  start(id: string): void;
  kill(id: string): void;
}

export class LocalHost implements WorkerHost {
  private workers = new Map<string, Worker>();
  private births = new Map<string, number>();
  private engine: Engine;
  private o: { clock: Clock; ai: AiProvider; sandbox: Sandbox; http?: Services["http"]; capacity?: number };
  constructor(engine: Engine, o: LocalHost["o"]) { this.engine = engine; this.o = o; }

  start(id: string) {
    if (this.workers.has(id)) return;
    const n = (this.births.get(id) ?? 0) + 1;
    this.births.set(id, n);
    const w = new Worker({
      clock: this.o.clock, ai: this.o.ai,
      services: { call: async (c) => this.o.sandbox.call(c), undo: async (c) => this.o.sandbox.undo(c), http: this.o.http ?? null },
      send: (m) => void this.engine.onWorker(m),
      crash: () => this.kill(id),
    });
    this.workers.set(id, w);
    this.engine.attach({ id, incarnation: n, capacity: this.o.capacity ?? 4, send: (t) => w.receive(t), cancel: (r, k, t) => w.cancel(r, k, t) });
  }
  kill(id: string) {
    this.workers.get(id)?.kill();
    this.workers.delete(id);
    this.engine.detach(id);
  }
}
