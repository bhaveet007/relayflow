import { systemClock } from "../core/clock.ts";
import { ServiceError, type ServiceCall, type ServiceReply } from "../core/sandbox.ts";
import { Worker } from "../core/worker.ts";
import type { FromChild, ToChild } from "./processes.ts";
import { aiFromEnv, httpFromEnv } from "./providers.ts";

const send = (m: FromChild) => process.send?.(m);
const open = new Map<number, { ok: (r: ServiceReply) => void; no: (e: Error) => void }>();
let n = 0;
const ask = (op: "call" | "undo") => (call: ServiceCall) =>
  new Promise<ServiceReply>((ok, no) => { open.set(++n, { ok, no }); send({ type: "service", id: n, op, call }); });

const worker = new Worker({
  clock: systemClock, ai: aiFromEnv(process.env),
  services: { call: ask("call"), undo: ask("undo"), http: httpFromEnv(process.env) },
  send: (message) => send({ type: "message", message }),
  crash: () => process.kill(process.pid, "SIGKILL"),
});
process.on("message", (raw) => {
  const m = raw as ToChild;
  if (m.type === "task") worker.receive(m.task);
  else if (m.type === "cancel") worker.cancel(m.runId, m.key, m.token);
  else {
    const p = open.get(m.id);
    open.delete(m.id);
    if (m.ok) p?.ok(m.response as ServiceReply); else p?.no(new ServiceError(m.code, m.message, m.retryable));
  }
});
process.on("disconnect", () => process.exit(0));
send({ type: "ready" });
