import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Engine } from "../core/engine.ts";
import type { WorkerHost } from "../core/pool.ts";
import { ServiceError, type Sandbox, type ServiceCall } from "../core/sandbox.ts";
import type { WorkerMessage, WorkerTask } from "../core/worker.ts";

export type ToChild =
  | { type: "task"; task: WorkerTask }
  | { type: "cancel"; runId: string; key: string; token: number }
  | { type: "reply"; id: number; ok: true; response: unknown }
  | { type: "reply"; id: number; ok: false; code: string; message: string; retryable: boolean };
export type FromChild =
  | { type: "ready" }
  | { type: "message"; message: WorkerMessage }
  | { type: "service"; id: number; op: "call" | "undo"; call: ServiceCall };

/** Each worker is an operating system process. Killing one is a real SIGKILL. */
export class ProcessHost implements WorkerHost {
  private children = new Map<string, ChildProcess>();
  private births = new Map<string, number>();
  private engine: Engine;
  private sandbox: Sandbox;
  constructor(engine: Engine, sandbox: Sandbox) { this.engine = engine; this.sandbox = sandbox; }

  pid(id: string) { return this.children.get(id)?.pid; }

  start(id: string) {
    if (this.children.has(id)) return;
    const incarnation = (this.births.get(id) ?? 0) + 1;
    this.births.set(id, incarnation);
    const child = fork(fileURLToPath(new URL("./worker-process.ts", import.meta.url)), [], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
    this.children.set(id, child);
    const send = (m: ToChild) => { if (child.connected) child.send(m, () => { /* a dead worker is handled by its lease */ }); };
    child.on("message", (raw) => {
      if (this.children.get(id) !== child) return;
      const m = raw as FromChild;
      if (m.type === "ready") this.engine.attach({ id, incarnation, capacity: 4, send: (task) => send({ type: "task", task }), cancel: (runId, key, token) => send({ type: "cancel", runId, key, token }) });
      else if (m.type === "message") this.engine.onWorker(m.message);
      else {
        try { send({ type: "reply", id: m.id, ok: true, response: this.sandbox[m.op](m.call) }); }
        catch (e) { send({ type: "reply", id: m.id, ok: false, ...(e instanceof ServiceError ? { code: e.code, message: e.message, retryable: e.retryable } : { code: "SERVICE_ERROR", message: "The service failed", retryable: true }) }); }
      }
    });
    child.on("error", () => this.gone(id, child));
    child.on("exit", () => this.gone(id, child));
  }
  private gone(id: string, child: ChildProcess) {
    if (this.children.get(id) !== child) return;
    this.children.delete(id);
    this.engine.detach(id);
  }
  kill(id: string) {
    const child = this.children.get(id);
    if (!child) return;
    this.gone(id, child);
    child.kill("SIGKILL");
  }
  killAll() { for (const id of [...this.children.keys()]) this.kill(id); }
}
