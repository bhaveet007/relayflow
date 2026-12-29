import type { AiInput, AiProvider } from "./ai.ts";
import type { Clock } from "./clock.ts";
import { evaluate, truthy } from "./expr.ts";
import { scopeFromValues } from "./history.ts";
import { ServiceError, type ServiceCall, type ServiceReply } from "./sandbox.ts";
import type { FaultKind, Json, JsonObject, Port, StepError, StepKind } from "./types.ts";

/** Everything a worker needs. It never sees the history or the definition. */
export interface WorkerTask {
  runId: string;
  key: string;
  stepId: string;
  undo: boolean;
  kind: StepKind;
  token: number;
  attempt: number;
  input: Json;
  /** Same for every attempt at this step. */
  idempotencyKey: string;
  undoUrl: string;
  fault: FaultKind | null;
  pace: number;
  leaseMs: number;
}
export type WorkerMessage =
  | { type: "heartbeat"; runId: string; key: string; token: number }
  | { type: "completed"; runId: string; key: string; token: number; output: Json; port: Port; costMicros: number; reused: boolean }
  | { type: "failed"; runId: string; key: string; token: number; error: StepError };

export interface HttpCall { method: string; url: string; body: JsonObject; idempotencyKey: string; signal: AbortSignal }
export interface Services {
  call(c: ServiceCall): Promise<ServiceReply>;
  undo(c: ServiceCall): Promise<ServiceReply>;
  /** Null where real requests are not available, such as the browser demo. */
  http: ((c: HttpCall) => Promise<{ output: JsonObject; reused: boolean }>) | null;
}
export interface WorkerOptions {
  clock: Clock;
  services: Services;
  ai: AiProvider;
  send(m: WorkerMessage): void;
  /** Called when a planted fault makes this worker die mid-step. */
  crash(): void;
}

const LATENCY: Record<StepKind, number> = { trigger: 0, delay: 0, approval: 0, condition: 500, transform: 500, http: 1300, ai: 1500 };
class Stopped extends Error {}

export class Worker {
  private o: WorkerOptions;
  private running = new Map<string, AbortController>();
  private dead = false;
  constructor(o: WorkerOptions) { this.o = o; }

  receive(t: WorkerTask) {
    if (this.dead) return;
    const ctl = new AbortController();
    const id = `${t.runId}/${t.key}#${t.token}`;
    this.running.set(id, ctl);
    const beat = () => {
      if (ctl.signal.aborted) return;
      this.o.send({ type: "heartbeat", runId: t.runId, key: t.key, token: t.token });
      timer = this.o.clock.setTimeout(beat, t.leaseMs / 3);
    };
    let timer = this.o.clock.setTimeout(beat, t.leaseMs / 3);
    ctl.signal.addEventListener("abort", () => this.o.clock.clearTimeout(timer));
    this.execute(t, ctl.signal)
      .then((r) => { if (!ctl.signal.aborted) this.o.send({ type: "completed", runId: t.runId, key: t.key, token: t.token, ...r }); })
      .catch((e: unknown) => {
        if (ctl.signal.aborted || e instanceof Stopped) return;
        const error: StepError = e instanceof ServiceError ? { code: e.code, message: e.message, retryable: e.retryable } : { code: "STEP_ERROR", message: e instanceof Error ? e.message : "The step failed", retryable: true };
        this.o.send({ type: "failed", runId: t.runId, key: t.key, token: t.token, error });
      })
      .finally(() => { ctl.abort(); this.running.delete(id); });
  }
  cancel(runId: string, key: string, token: number) { this.running.get(`${runId}/${key}#${token}`)?.abort(); }
  /** Dies on the spot: no goodbye, no result, no more heartbeats. */
  kill() {
    this.dead = true;
    for (const c of this.running.values()) c.abort();
    this.running.clear();
  }

  private sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((ok, no) => {
      if (signal.aborted) return no(new Stopped());
      const h = this.o.clock.setTimeout(ok, ms);
      signal.addEventListener("abort", () => { this.o.clock.clearTimeout(h); no(new Stopped()); });
    });
  }

  private async execute(t: WorkerTask, signal: AbortSignal): Promise<{ output: Json; port: Port; costMicros: number; reused: boolean }> {
    const input = t.input as JsonObject;
    const real = t.kind === "http" && typeof input.url === "string";
    const wait = real || (t.kind === "ai" && this.o.ai.realModel) ? 0 : LATENCY[t.kind] * t.pace;
    await this.sleep(wait * 0.55, signal);
    if (t.fault === "fail") throw new ServiceError("SERVICE_DOWN", "The service answered 503. This failure was planted", true);
    const r = await this.work(t, input, signal);
    if (signal.aborted) throw new Stopped();
    // Both of these happen after the effect has landed, which is the hard case.
    if (t.fault === "crash") { this.o.crash(); throw new Stopped(); }
    if (t.fault === "hang") await new Promise((_, no) => signal.addEventListener("abort", () => no(new Stopped())));
    await this.sleep(wait * 0.45, signal);
    return { port: "out", costMicros: 0, reused: false, ...r };
  }

  private async work(t: WorkerTask, input: JsonObject, signal: AbortSignal): Promise<{ output: Json; port?: Port; costMicros?: number; reused?: boolean }> {
    switch (t.kind) {
      case "condition": {
        const yes = truthy(evaluate(String(input.expression), scopeFromValues(input.values as JsonObject)));
        return { output: { result: yes }, port: yes ? "yes" : "no" };
      }
      case "transform": {
        const scope = scopeFromValues(input.values as JsonObject);
        return { output: Object.fromEntries(Object.entries(input.fields as JsonObject).map(([k, e]) => [k, evaluate(String(e), scope)])) };
      }
      case "ai": return this.o.ai.run(input as unknown as AiInput, signal);
      case "http": {
        const body = (input.body ?? {}) as JsonObject;
        if (typeof input.url === "string") {
          if (!this.o.services.http) throw new ServiceError("SERVER_ONLY", "Real web requests run in the server version only", false);
          const call = t.undo
            ? { method: "POST", url: t.undoUrl, body: { reverses: t.idempotencyKey, result: input.result ?? null }, idempotencyKey: `${t.idempotencyKey}~undo`, signal }
            : { method: String(input.method), url: input.url, body, idempotencyKey: t.idempotencyKey, signal };
          return this.o.services.http(call);
        }
        const c: ServiceCall = { idempotencyKey: t.idempotencyKey, runId: t.runId, stepId: t.stepId, action: String(input.action), body };
        const r = await (t.undo ? this.o.services.undo(c) : this.o.services.call(c));
        return { output: r.response, reused: r.reused };
      }
      default: return { output: null };
    }
  }
}
