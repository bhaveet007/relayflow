import { evaluate, readsOf, render, renderAll } from "./expr.ts";
import type { Decision, Definition, HistoryBody, HistoryEvent, Json, JsonObject, RunState, StepDef, StepError, TaskState, WaitFor } from "./types.ts";
import { isDecision } from "./types.ts";

/**
 * A run is its history. `apply` folds one event into the state, `advance`
 * works out what must happen next. Neither reads a clock, a random number or
 * anything else outside its arguments, which is what makes a run replayable.
 */
export const UNDO = "~undo";
export const undoKey = (stepId: string) => stepId + UNDO;
export const isUndoKey = (key: string) => key.endsWith(UNDO);
export const MAX_LOST = 5;

/** The same for every attempt and every re-drive, so a receiver can spot repeats. */
export const idempotencyKey = (runId: string, key: string) => `${runId}/${key}`;

function task(key: string): TaskState {
  return {
    key, stepId: key.replace(UNDO, ""), undo: isUndoKey(key), status: "pending", waitFor: "worker", attempt: 0, used: 0, lost: 0, token: 0, worker: "",
    startedAt: 0, dueAt: 0, input: null, output: null, port: "out", error: null, reservedMicros: 0, costMicros: 0, uncertain: false, reused: false, endSeq: 0, attempts: [],
  };
}

export function emptyState(def: Definition): RunState {
  return {
    status: "running", input: {}, trigger: "", by: "", tasks: Object.fromEntries(def.steps.map((s) => [s.id, task(s.id)])),
    undoRequested: false, parked: null, aiLimitMicros: def.aiLimitMicros, aiSpentMicros: 0, aiReservedMicros: 0, seq: 0, startedAt: 0, updatedAt: 0, endedAt: null,
  };
}

export const isOver = (s: RunState) => s.status === "completed" || s.status === "undone" || s.status === "cancelled";

function endAttempt(s: RunState, t: TaskState, ev: HistoryEvent, outcome: TaskState["attempts"][number]["outcome"], message: string): void {
  const a = t.attempts.at(-1);
  if (a) { a.endedAt = ev.at; a.outcome = outcome; a.message = message; }
  t.endSeq = ev.seq;
  t.worker = "";
  // A call with an unknown result may still have been charged, so its reserve is kept as spent.
  const known = outcome === "completed";
  s.aiReservedMicros -= t.reservedMicros;
  const cost = known && ev.type === "attempt.completed" ? ev.costMicros : t.reservedMicros;
  s.aiSpentMicros += cost;
  t.costMicros += cost;
  t.reservedMicros = 0;
}
function fail(t: TaskState, error: StepError): void {
  t.status = "failed";
  t.error = error;
}

export function apply(s: RunState, ev: HistoryEvent): void {
  s.seq = ev.seq;
  s.updatedAt = ev.at;
  const t = "key" in ev ? (s.tasks[ev.key] ??= task(ev.key)) : null;
  switch (ev.type) {
    case "run.started":
      s.input = ev.input; s.trigger = ev.trigger; s.by = ev.by; s.startedAt = ev.at;
      Object.assign(t!, { status: "done", input: ev.input, output: ev.input, startedAt: ev.at, endSeq: ev.seq });
      break;
    case "step.scheduled": case "undo.scheduled":
      t!.input = ev.input; t!.dueAt = ev.dueAt;
      t!.waitFor = ev.type === "undo.scheduled" ? "worker" : ev.waitFor;
      t!.status = t!.waitFor === "worker" ? "scheduled" : "waiting";
      t!.startedAt = ev.at;
      if (ev.type === "undo.scheduled") s.status = "undoing";
      break;
    case "step.skipped": t!.status = "skipped"; t!.endSeq = ev.seq; break;
    case "attempt.started":
      t!.status = "running"; t!.attempt = ev.attempt; t!.used++; t!.token = ev.token; t!.worker = ev.worker; t!.error = null;
      t!.reservedMicros = ev.reservedMicros; s.aiReservedMicros += ev.reservedMicros;
      t!.attempts.push({ attempt: ev.attempt, worker: ev.worker, startedAt: ev.at, endedAt: null, outcome: "running", message: "" });
      break;
    case "attempt.completed":
      endAttempt(s, t!, ev, "completed", ev.reused ? "The service had already done this, so nothing was repeated" : "");
      t!.status = "done"; t!.output = ev.output; t!.port = ev.port; t!.uncertain = false; t!.reused = ev.reused; t!.error = null;
      break;
    case "attempt.failed":
      endAttempt(s, t!, ev, "failed", ev.error.message);
      if (ev.error.code === "NO_REPLY") t!.uncertain = true;
      fail(t!, ev.error);
      break;
    case "attempt.timed_out":
      endAttempt(s, t!, ev, "timed out", "No reply before the time limit");
      t!.uncertain = true;
      fail(t!, { code: "TIMED_OUT", message: "No reply before the time limit", retryable: true });
      break;
    case "attempt.lost":
      endAttempt(s, t!, ev, "worker lost", `${ev.worker} stopped responding`);
      t!.uncertain = true; t!.lost++; t!.used--;
      fail(t!, { code: "WORKER_LOST", message: `${ev.worker} stopped responding`, retryable: true });
      break;
    case "budget.blocked":
      t!.endSeq = ev.seq;
      fail(t!, { code: "SPEND_LIMIT", message: "This step could go over the AI spend limit for the run", retryable: false });
      break;
    case "retry.scheduled": t!.status = "backoff"; t!.dueAt = ev.dueAt; break;
    case "step.dead": t!.status = "dead"; t!.error = ev.error; t!.endSeq = ev.seq; break;
    case "approval.decided":
      t!.status = "done"; t!.port = ev.approved ? "yes" : "no"; t!.output = { approved: ev.approved, by: ev.by, comment: ev.comment }; t!.endSeq = ev.seq;
      break;
    case "approval.expired":
      t!.status = "done"; t!.port = "no"; t!.output = { approved: false, by: "", comment: "Nobody answered in time" }; t!.endSeq = ev.seq;
      break;
    case "timer.fired": t!.status = "done"; t!.output = { waited: true }; t!.endSeq = ev.seq; break;
    case "run.parked": s.status = "parked"; s.parked = { key: ev.key, phase: ev.phase, error: ev.error }; break;
    case "run.redriven":
      s.status = s.parked?.phase === "undo" ? "undoing" : "running";
      s.parked = null;
      s.aiLimitMicros = Math.max(s.aiLimitMicros, ev.aiLimitMicros);
      for (const d of Object.values(s.tasks)) if (d.status === "dead") { d.status = "scheduled"; d.used = 0; d.lost = 0; d.dueAt = ev.at; }
      break;
    case "run.undo_requested": s.undoRequested = true; s.parked = null; s.status = "running"; break;
    case "run.completed": s.status = "completed"; s.endedAt = ev.at; break;
    case "run.undone": s.status = "undone"; s.endedAt = ev.at; break;
    case "run.cancelled":
      s.status = "cancelled"; s.endedAt = ev.at; s.parked = null;
      for (const d of Object.values(s.tasks)) {
        if (d.status === "running") { endAttempt(s, d, ev, "failed", "The run was cancelled"); d.status = "dead"; d.uncertain = true; d.error = { code: "CANCELLED", message: "The run was cancelled", retryable: false }; }
        else if (["pending", "scheduled", "waiting", "backoff"].includes(d.status)) d.status = "skipped";
      }
      break;
  }
}

/** A forward failure or an undo request stops new work while running steps finish. */
export function isSettling(s: RunState): boolean {
  return s.status === "running" && (s.undoRequested || Object.values(s.tasks).some((t) => !t.undo && t.status === "dead"));
}
export function canClaim(s: RunState, t: TaskState): boolean {
  if (t.status !== "scheduled" && t.status !== "backoff") return false;
  return t.undo ? s.status === "undoing" : s.status === "running" && !isSettling(s);
}

/** Spread retries out without randomness: the spread comes from the step and attempt. */
export function backoffMs(p: { baseMs: number; factor: number; maxMs: number }, key: string, used: number): number {
  const raw = Math.min(p.maxMs, p.baseMs * p.factor ** (used - 1));
  let h = 2166136261;
  for (const c of `${key}#${used}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return Math.round(raw * (0.8 + ((h >>> 0) % 1000) / 2500));
}

export function scopeOf(def: Definition, s: RunState): JsonObject {
  return { trigger: s.input, steps: Object.fromEntries(def.steps.map((d) => [d.id, s.tasks[d.id]?.output ?? null])) };
}
/** Only the values an expression reads, so a step's input is small and complete. */
function valuesFor(sources: string[], scope: JsonObject): JsonObject {
  const out: JsonObject = {};
  for (const parts of sources.flatMap(readsOf)) out[parts.join(".")] = evaluate(parts.join("."), scope);
  return out;
}
export function scopeFromValues(values: JsonObject): JsonObject {
  const root: JsonObject = {};
  for (const path of Object.keys(values).sort((a, b) => a.length - b.length)) {
    const parts = path.split(".");
    let at = root;
    for (const p of parts.slice(0, -1)) {
      const nx = Object.hasOwn(at, p) ? at[p] : undefined;
      const obj = nx !== null && typeof nx === "object" ? { ...(nx as JsonObject) } : {};
      Object.defineProperty(at, p, { value: obj, enumerable: true, configurable: true, writable: true });
      at = obj;
    }
    Object.defineProperty(at, parts.at(-1)!, { value: values[path] ?? null, enumerable: true, configurable: true, writable: true });
  }
  return root;
}

function plan(step: StepDef, scope: JsonObject, at: number): { waitFor: WaitFor; input: Json; dueAt: number } {
  switch (step.kind) {
    case "condition": return { waitFor: "worker", dueAt: at, input: { expression: step.config.expression, values: valuesFor([step.config.expression], scope) } };
    case "transform": return { waitFor: "worker", dueAt: at, input: { fields: step.config.fields, values: valuesFor(Object.values(step.config.fields), scope) } };
    case "http": return {
      waitFor: "worker", dueAt: at,
      input: step.config.target === "sandbox"
        ? { action: step.config.action, body: renderAll(step.config.body, scope) }
        : { method: step.config.method, url: String(render(step.config.url, scope) ?? ""), body: renderAll(step.config.body, scope) },
    };
    case "ai": return {
      waitFor: "worker", dueAt: at,
      input: {
        task: step.config.task, instructions: step.config.instructions, text: String(render(step.config.input, scope) ?? ""),
        labels: step.config.labels.map((l) => ({ ...l })), fields: step.config.fields.map((f) => ({ ...f })),
      },
    };
    case "approval": return { waitFor: "person", dueAt: step.config.expiresMs ? at + step.config.expiresMs : 0, input: { question: step.config.question, details: renderAll(step.config.details, scope) } };
    case "delay": return { waitFor: "timer", dueAt: at + step.config.ms, input: { ms: step.config.ms } };
    case "trigger": return { waitFor: "worker", dueAt: at, input: null };
  }
}

function undoable(def: Definition, s: RunState): TaskState[] {
  return def.steps
    .filter((d) => d.kind === "http" && d.config.undo)
    .map((d) => s.tasks[d.id]!)
    // An attempt with an unknown result is reversed too: its effect may be out there.
    .filter((t) => t.status === "done" || t.uncertain)
    .sort((a, b) => b.endSeq - a.endSeq);
}

function next(def: Definition, s: RunState, at: number): Decision | null {
  const tasks = Object.values(s.tasks);
  const settling = isSettling(s);

  for (const t of tasks) {
    if (t.status !== "failed") continue;
    const step = def.steps.find((d) => d.id === t.stepId)!;
    const error = t.error!;
    const mayRetry = error.retryable && (t.undo || !settling);
    if (mayRetry && error.code === "WORKER_LOST") {
      if (t.lost < MAX_LOST) return { type: "retry.scheduled", key: t.key, nextAttempt: t.attempt + 1, dueAt: at, reason: error.message };
    } else if (mayRetry && t.used < step.retry.maxAttempts) {
      return { type: "retry.scheduled", key: t.key, nextAttempt: t.attempt + 1, dueAt: at + backoffMs(step.retry, t.key, t.used), reason: error.message };
    }
    return { type: "step.dead", key: t.key, error };
  }

  if (s.status === "undoing" || settling) {
    if (tasks.some((t) => t.status === "running")) return null;
    if (tasks.some((t) => t.undo && (t.status === "scheduled" || t.status === "backoff"))) return null;
    const deadUndo = tasks.find((t) => t.undo && t.status === "dead");
    if (deadUndo) return { type: "run.parked", key: deadUndo.key, phase: "undo", error: deadUndo.error! };
    const list = undoable(def, s);
    if (s.status === "undoing" || s.undoRequested || (def.onFailure === "undo" && list.length)) {
      const t = list.find((d) => !s.tasks[undoKey(d.key)]);
      if (!t) return { type: "run.undone" };
      return { type: "undo.scheduled", key: undoKey(t.key), of: t.key, dueAt: at, input: { ...(t.input as JsonObject), result: t.output } };
    }
    const dead = tasks.find((t) => t.status === "dead")!;
    return { type: "run.parked", key: dead.key, phase: "forward", error: dead.error! };
  }
  if (s.status !== "running") return null;

  let open = false;
  for (const step of def.steps) {
    const t = s.tasks[step.id]!;
    if (t.status === "done" || t.status === "skipped") continue;
    open = true;
    if (t.status !== "pending") continue;
    let waiting = false;
    let reached = false;
    for (const e of def.edges) {
      if (e.to !== step.id) continue;
      const src = s.tasks[e.from]!;
      if (src.status === "done") reached ||= src.port === e.port;
      else if (src.status !== "skipped") waiting = true;
    }
    if (waiting) continue;
    if (!reached) return { type: "step.skipped", key: step.id };
    return { type: "step.scheduled", key: step.id, ...plan(step, scopeOf(def, s), at) };
  }
  return open ? null : { type: "run.completed" };
}

/** Applies facts, then every decision that follows from them. Returns the events to store. */
export function record(def: Definition, s: RunState, bodies: HistoryBody[], at: number): HistoryEvent[] {
  const out: HistoryEvent[] = [];
  const push = (b: HistoryBody) => {
    const ev = structuredClone({ ...b, seq: s.seq + 1, at }) as HistoryEvent;
    apply(s, ev);
    out.push(ev);
  };
  bodies.forEach(push);
  for (let d = next(def, s, at); d; d = next(def, s, at)) push(d);
  return out;
}

export function stateAt(def: Definition, events: HistoryEvent[], seq = Infinity): RunState {
  const s = emptyState(def);
  for (const e of events) {
    if (e.seq > seq) break;
    apply(s, structuredClone(e));
  }
  return s;
}

function stable(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  return `{${Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => `${JSON.stringify(k)}:${stable(x)}`).join(",")}}`;
}

export interface ReplayReport {
  ok: boolean;
  facts: number;
  decisions: number;
  mismatch: { seq: number; expected: string; recorded: string } | null;
}

/** Feeds only the recorded facts back in and checks every decision comes out the same. */
export function verifyReplay(def: Definition, events: HistoryEvent[]): ReplayReport {
  const s = emptyState(def);
  const r: ReplayReport = { ok: true, facts: 0, decisions: 0, mismatch: null };
  const bad = (seq: number, expected: string, recorded: string): ReplayReport => ({ ...r, ok: false, mismatch: { seq, expected, recorded } });
  for (let i = 0; i < events.length; i++) {
    const ev = events[i]!;
    if (ev.seq !== s.seq + 1) return bad(ev.seq, `event ${s.seq + 1}`, `event ${ev.seq}`);
    if (isDecision(ev)) {
      const d = next(def, s, ev.at);
      const { seq: _s, at: _a, ...body } = ev;
      if (!d || stable(d) !== stable(body)) return bad(ev.seq, d?.type ?? "no decision", ev.type);
      r.decisions++;
    } else {
      const d = s.seq ? next(def, s, s.updatedAt) : null;
      if (d) return bad(ev.seq, d.type, ev.type);
      r.facts++;
    }
    apply(s, structuredClone(ev));
  }
  const d = next(def, s, s.updatedAt);
  return d ? bad(s.seq + 1, d.type, "nothing") : r;
}
