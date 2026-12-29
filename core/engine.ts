import type { AiInput, AiProvider } from "./ai.ts";
import type { Clock } from "./clock.ts";
import { nextFire } from "./cron.ts";
import { render } from "./expr.ts";
import { canClaim, idempotencyKey, isOver, isSettling, record, scopeOf, stateAt, verifyReplay, type ReplayReport } from "./history.ts";
import type { Store } from "./store.ts";
import type { Definition, Effect, Fact, Fault, FaultKind, HistoryEvent, JsonObject, Lease, RunRecord, RunState, ScheduleRecord, Settings, VersionRecord, WorkerView, WorkflowRecord } from "./types.ts";
import type { WorkerMessage, WorkerTask } from "./worker.ts";

/** A refusal the caller can act on. The API maps it to a status code. */
export class Refusal extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

/** The engine's end of a connection to a worker, in-process or in another process. */
export interface WorkerLink {
  id: string;
  incarnation: number;
  capacity: number;
  send(t: WorkerTask): void;
  cancel(runId: string, key: string, token: number): void;
}

export type EngineMessage =
  | { type: "history"; runId: string; events: HistoryEvent[]; run: RunRecord }
  | { type: "effect"; effect: Effect }
  | { type: "faults"; runId: string; faults: Fault[] }
  | { type: "workers"; workers: WorkerView[] }
  | { type: "workflow"; workflow: WorkflowRecord }
  | { type: "workflow.deleted"; id: string }
  | { type: "schedules"; schedules: ScheduleRecord[] }
  | { type: "settings"; settings: Settings }
  | { type: "reset" };

export interface EngineOptions {
  store: Store;
  clock: Clock;
  ai: AiProvider;
  emit?: (m: EngineMessage) => void;
  leaseMs?: number;
  tickMs?: number;
  keepRuns?: number;
}

interface Live { def: Definition; state: RunState; run: RunRecord }

export class Engine {
  readonly store: Store;
  readonly leaseMs: number;
  private clock: Clock;
  private ai: AiProvider;
  private emit: (m: EngineMessage) => void;
  private tickMs: number;
  private keepRuns: number;
  private live = new Map<string, Live>();
  /** When each run next needs attention. Runs waiting on a worker or a person are not in here. */
  private wake = new Map<string, number>();
  private links = new Map<string, WorkerLink>();
  private leases = new Map<string, Lease>();
  private timer: unknown = null;
  private poked = false;
  private stopped = true;

  constructor(o: EngineOptions) {
    this.store = o.store;
    this.clock = o.clock;
    this.ai = o.ai;
    this.emit = o.emit ?? (() => {});
    this.leaseMs = o.leaseMs ?? 3000;
    this.tickMs = o.tickMs ?? 100;
    this.keepRuns = o.keepRuns ?? 200;
    for (const l of this.store.list<Lease>("leases")) this.leases.set(`${l.runId}/${l.key}`, l);
    for (const r of this.store.list<RunRecord>("runs")) if (r.status === "running" || r.status === "undoing") this.plan(this.load(r.id));
  }

  // ------------------------------------------------------------ housekeeping

  start() {
    this.stopped = false;
    const loop = () => {
      if (this.stopped) return;
      this.tick();
      this.timer = this.clock.setTimeout(loop, this.tickMs);
    };
    loop();
  }
  stop() {
    this.stopped = true;
    this.clock.clearTimeout(this.timer);
  }
  private poke() {
    if (this.poked || this.stopped) return;
    this.poked = true;
    this.clock.setTimeout(() => { this.poked = false; if (!this.stopped) this.tick(); }, 0);
  }
  get aiProvider() { return this.ai; }

  private load(runId: string): Live {
    const have = this.live.get(runId);
    if (have) return have;
    const run = this.store.get<RunRecord>("runs", runId);
    if (!run) throw new Refusal(404, "That run does not exist");
    const def = this.version(run.workflowId, run.version).definition;
    const l = { def, state: stateAt(def, this.store.readEvents(runId)), run };
    if (!isOver(l.state)) this.live.set(runId, l);
    return l;
  }

  /** The one way history grows: check, fold, decide and store in a single transaction. */
  private write(runId: string, facts: Fact[], also: (events: HistoryEvent[], s: RunState) => void = () => {}): RunState {
    const l = this.load(runId);
    const now = this.clock.now();
    const state = structuredClone(l.state);
    const events = record(l.def, state, facts, now);
    const run = this.summarise(l.run, l.def, state);
    this.store.transaction(() => {
      this.store.appendEvents(runId, l.state.seq, events);
      this.store.put("runs", runId, run);
      also(events, state);
    });
    const nl = { def: l.def, state, run };
    if (isOver(state)) { this.live.delete(runId); this.wake.delete(runId); for (const [k, le] of this.leases) if (le.runId === runId) this.dropLease(k); }
    else { this.live.set(runId, nl); this.plan(nl); }
    this.emit({ type: "history", runId, events, run });
    this.poke();
    return state;
  }

  private plan(l: Live) {
    let at = Infinity;
    const settling = isSettling(l.state);
    for (const t of Object.values(l.state.tasks)) {
      if (canClaim(l.state, t)) at = Math.min(at, t.dueAt);
      else if (t.status === "waiting" && t.dueAt && l.state.status === "running" && !settling) at = Math.min(at, t.dueAt);
    }
    if (at === Infinity) this.wake.delete(l.run.id); else this.wake.set(l.run.id, at);
  }

  private summarise(run: RunRecord, def: Definition, s: RunState): RunRecord {
    const name = (key: string) => def.steps.find((d) => d.id === s.tasks[key]?.stepId)?.name ?? key;
    const tasks = Object.values(s.tasks);
    const pick = (st: string) => tasks.find((t) => t.status === st);
    const person = tasks.find((t) => t.status === "waiting" && t.waitFor === "person");
    const busy = pick("running");
    const back = pick("backoff");
    const note = s.status === "completed" ? "Finished"
      : s.status === "undone" ? "Undone"
      : s.status === "cancelled" ? "Cancelled"
      : s.status === "parked" ? `Stopped at “${name(s.parked!.key)}”`
      : s.status === "undoing" ? "Undoing finished steps"
      : busy ? `Running “${name(busy.key)}”`
      : back ? `Retrying “${name(back.key)}”`
      : person ? `Waiting for approval: “${name(person.key)}”`
      : pick("waiting") ? "Waiting on a timer" : "Queued";
    return { ...run, status: s.status, updatedAt: s.updatedAt, endedAt: s.endedAt, events: s.seq, note, waitingKey: s.status === "running" && person && !isSettling(s) ? person.key : null };
  }

  private counter(name: string): number {
    const n = (this.store.get<number>("meta", name) ?? 0) + 1;
    this.store.put("meta", name, n);
    return n;
  }
  private dropLease(id: string) {
    this.leases.delete(id);
    this.store.delete("leases", id);
  }

  // ------------------------------------------------------------ the heartbeat

  tick() {
    const now = this.clock.now();
    for (const [id, l] of [...this.leases]) {
      const kind = l.timeoutAt <= now ? "attempt.timed_out" : l.expiresAt <= now ? "attempt.lost" : null;
      if (!kind) continue;
      const run = this.store.get<RunRecord>("runs", l.runId);
      if (!run || isOver(this.load(l.runId).state)) { this.dropLease(id); continue; }
      const fact: Fact = kind === "attempt.lost" ? { type: kind, key: l.key, token: l.token, worker: l.worker } : { type: kind, key: l.key, token: l.token };
      this.write(l.runId, [fact], () => this.dropLease(id));
      this.links.get(l.worker)?.cancel(l.runId, l.key, l.token);
      this.emitWorkers();
    }
    for (const [runId, at] of [...this.wake]) if (at <= now) this.advance(runId, now);
    this.runSchedules(now);
  }

  private advance(runId: string, now: number) {
    let l = this.live.get(runId);
    if (!l) { this.wake.delete(runId); return; }
    if (l.state.status === "running" && !isSettling(l.state)) {
      for (const t of Object.values(l.state.tasks)) {
        if (t.status !== "waiting" || !t.dueAt || t.dueAt > now) continue;
        this.write(runId, [t.waitFor === "timer" ? { type: "timer.fired", key: t.key } : { type: "approval.expired", key: t.key }]);
        return;
      }
    }
    for (const key of Object.keys(l.state.tasks)) {
      l = this.live.get(runId);
      const t = l?.state.tasks[key];
      if (!l || !t || !canClaim(l.state, t) || t.dueAt > now) continue;
      const step = l.def.steps.find((s) => s.id === t.stepId)!;
      let reservedMicros = 0;
      if (step.kind === "ai") {
        reservedMicros = this.ai.maxCostMicros(t.input as unknown as AiInput);
        if (l.state.aiSpentMicros + l.state.aiReservedMicros + reservedMicros > l.state.aiLimitMicros) {
          this.write(runId, [{ type: "budget.blocked", key, neededMicros: reservedMicros, limitMicros: l.state.aiLimitMicros }]);
          continue;
        }
      }
      const link = this.freeWorker();
      if (!link) return;
      const token = l.state.seq + 1;
      const attempt = t.attempt + 1;
      const id = `${runId}/${key}`;
      const lease: Lease = { runId, key, token, worker: link.id, expiresAt: now + this.leaseMs, timeoutAt: now + step.timeoutMs };
      const fault = this.store.get<Fault>("faults", id);
      const undoUrl = step.kind === "http" && t.undo ? String(render(step.config.undoUrl, scopeOf(l.def, l.state)) ?? "") : "";
      const input = t.input;
      this.write(runId, [{ type: "attempt.started", key, attempt, worker: link.id, token, reservedMicros }], () => {
        this.store.put("leases", id, lease);
        if (fault && !fault.sticky) this.store.delete("faults", id);
      });
      this.leases.set(id, lease);
      if (fault && !fault.sticky) this.emitFaults(runId);
      link.send({ runId, key, stepId: t.stepId, undo: t.undo, kind: step.kind, token, attempt, input, idempotencyKey: idempotencyKey(runId, t.stepId), undoUrl, fault: fault?.kind ?? null, pace: this.settings().pace, leaseMs: this.leaseMs });
      this.emitWorkers();
    }
  }

  private freeWorker(): WorkerLink | null {
    let best: WorkerLink | null = null;
    let least = Infinity;
    for (const l of this.links.values()) {
      const busy = [...this.leases.values()].filter((x) => x.worker === l.id).length;
      if (busy < l.capacity && busy < least) { best = l; least = busy; }
    }
    return best;
  }

  // ----------------------------------------------------------------- workers

  attach(link: WorkerLink) {
    this.links.set(link.id, link);
    this.emitWorkers();
    this.poke();
  }
  /** The connection dropped. Its work may still be going, so leases are left to run out. */
  detach(id: string) {
    this.links.delete(id);
    this.emitWorkers();
  }
  workers(): WorkerView[] {
    const known = new Map<string, WorkerView>();
    for (const l of this.links.values()) known.set(l.id, { id: l.id, incarnation: l.incarnation, alive: true, busy: [] });
    for (const l of this.leases.values()) {
      const w = known.get(l.worker) ?? { id: l.worker, incarnation: 0, alive: false, busy: [] };
      w.busy.push({ runId: l.runId, key: l.key, expiresAt: l.expiresAt });
      known.set(l.worker, w);
    }
    return [...known.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  }
  private emitWorkers() { this.emit({ type: "workers", workers: this.workers() }); }

  /** Returns false when the sender no longer owns the step. Its result is thrown away. */
  onWorker(m: WorkerMessage): boolean {
    const id = `${m.runId}/${m.key}`;
    const lease = this.leases.get(id);
    const now = this.clock.now();
    if (!lease || lease.token !== m.token) return false;
    if (m.type === "heartbeat") {
      if (lease.expiresAt <= now) return false;
      lease.expiresAt = now + this.leaseMs;
      this.store.put("leases", id, lease);
      return true;
    }
    const fact: Fact = m.type === "completed"
      ? { type: "attempt.completed", key: m.key, token: m.token, output: m.output, port: m.port, costMicros: m.costMicros, reused: m.reused }
      : { type: "attempt.failed", key: m.key, token: m.token, error: m.error };
    this.write(m.runId, [fact], () => this.dropLease(id));
    this.emitWorkers();
    return true;
  }

  // -------------------------------------------------------------------- runs

  startRun(o: { workflowId: string; version?: number; input?: JsonObject; trigger: string; by: string; dedupeKey?: string; sourceRunId?: string }): RunRecord {
    const wf = this.workflow(o.workflowId);
    if (!wf.version) throw new Refusal(409, "Publish the workflow before running it");
    const v = this.version(wf.id, o.version ?? wf.version);
    return this.store.transaction(() => {
      if (o.dedupeKey) {
        const seen = this.store.get<{ runId: string }>("dedupe", o.dedupeKey);
        const run = seen ? this.store.get<RunRecord>("runs", seen.runId) : undefined;
        if (run) return run;
      }
      const number = this.counter("run");
      const id = `r${number}`;
      const now = this.clock.now();
      const trig = v.definition.steps.find((s) => s.kind === "trigger")!;
      const input = o.input ?? (trig.kind === "trigger" ? trig.config.sample : {});
      const run: RunRecord = { id, number, workflowId: wf.id, workflowName: wf.name, version: v.version, status: "running", trigger: o.trigger, startedBy: o.by, startedAt: now, updatedAt: now, endedAt: null, events: 0, note: "Queued", waitingKey: null, sourceRunId: o.sourceRunId ?? null };
      this.store.put("runs", id, run);
      if (o.dedupeKey) this.store.put("dedupe", o.dedupeKey, { key: o.dedupeKey, runId: id });
      this.write(id, [{ type: "run.started", key: trig.id, input, trigger: o.trigger, by: o.by }]);
      this.prune();
      return this.store.get<RunRecord>("runs", id)!;
    });
  }

  run(id: string): { run: RunRecord; definition: Definition; events: HistoryEvent[]; effects: Effect[]; faults: Fault[] } {
    const run = this.store.get<RunRecord>("runs", id);
    if (!run) throw new Refusal(404, "That run does not exist");
    return { run, definition: this.version(run.workflowId, run.version).definition, events: this.store.readEvents(id), effects: this.effectsOf(id), faults: this.faultsOf(id) };
  }
  effectsOf(runId: string) { return this.store.list<Effect>("effects").filter((e) => e.runId === runId).sort((a, b) => a.appliedAt - b.appliedAt); }
  faultsOf(runId: string) { return this.store.list<Fault>("faults").filter((f) => f.runId === runId); }
  runs(): RunRecord[] { return this.store.list<RunRecord>("runs").sort((a, b) => b.number - a.number); }
  state(runId: string): RunState { return structuredClone(this.load(runId).state); }
  verify(runId: string): ReplayReport { const r = this.run(runId); return verifyReplay(r.definition, r.events); }

  decide(runId: string, key: string, approved: boolean, by: string, comment: string) {
    const l = this.load(runId);
    const t = l.state.tasks[key];
    if (!t || t.waitFor !== "person") throw new Refusal(404, "There is nothing to approve here");
    if (t.status !== "waiting") throw new Refusal(409, "Someone has already answered this");
    if (l.state.status !== "running" || isSettling(l.state)) throw new Refusal(409, "The run is stopped, so approvals are on hold");
    this.write(runId, [{ type: "approval.decided", key, approved, by, comment }]);
  }
  cancel(runId: string, by: string) {
    const s = this.load(runId).state;
    if (isOver(s)) throw new Refusal(409, "This run has already ended");
    const held = [...this.leases.values()].filter((l) => l.runId === runId);
    this.write(runId, [{ type: "run.cancelled", by }]);
    for (const l of held) this.links.get(l.worker)?.cancel(l.runId, l.key, l.token);
    this.emitWorkers();
  }
  undo(runId: string, by: string, reason: string) {
    const s = this.load(runId).state;
    if (isOver(s)) throw new Refusal(409, "This run has already ended");
    if (s.undoRequested || s.status === "undoing" || s.parked?.phase === "undo") throw new Refusal(409, "This run is already being undone");
    this.write(runId, [{ type: "run.undo_requested", by, reason }]);
  }
  /** Carries on from the step that stopped. Finished steps keep their results. */
  redrive(runId: string, by: string, o: { clearFaults?: boolean; aiLimitMicros?: number } = {}) {
    const s = this.load(runId).state;
    if (s.status !== "parked") throw new Refusal(409, "Only a stopped run can be sent again");
    this.write(runId, [{ type: "run.redriven", by, aiLimitMicros: o.aiLimitMicros ?? 0 }], () => {
      if (o.clearFaults !== false) for (const f of this.faultsOf(runId)) this.store.delete("faults", `${f.runId}/${f.key}`);
    });
    this.emitFaults(runId);
  }
  setFault(runId: string, key: string, kind: FaultKind | null, sticky: boolean) {
    const l = this.load(runId);
    if (isOver(l.state)) throw new Refusal(409, "This run has already ended");
    if (!l.def.steps.some((s) => s.id === key.replace("~undo", ""))) throw new Refusal(404, "That step does not exist");
    const id = `${runId}/${key}`;
    if (kind) this.store.put("faults", id, { runId, key, kind, sticky } satisfies Fault); else this.store.delete("faults", id);
    this.emitFaults(runId);
  }
  private emitFaults(runId: string) { this.emit({ type: "faults", runId, faults: this.faultsOf(runId) }); }

  private prune() {
    const over = this.store.list<RunRecord>("runs").filter((r) => ["completed", "undone", "cancelled"].includes(r.status)).sort((a, b) => a.number - b.number);
    const old = over.slice(0, Math.max(0, over.length - this.keepRuns));
    if (!old.length) return;
    for (const d of this.store.list<{ key: string; runId: string }>("dedupe")) if (old.some((r) => r.id === d.runId)) this.store.delete("dedupe", d.key);
    for (const r of old) {
      this.store.delete("runs", r.id);
      this.store.deleteEvents(r.id);
      for (const e of this.effectsOf(r.id)) this.store.delete("effects", e.key);
      for (const f of this.faultsOf(r.id)) this.store.delete("faults", `${f.runId}/${f.key}`);
    }
  }

  // --------------------------------------------------------------- workflows

  workflow(id: string): WorkflowRecord {
    const w = this.store.get<WorkflowRecord>("workflows", id);
    if (!w) throw new Refusal(404, "That workflow does not exist");
    return w;
  }
  workflows() { return this.store.list<WorkflowRecord>("workflows").sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1)); }
  version(workflowId: string, version: number): VersionRecord {
    const v = this.store.get<VersionRecord>("versions", `${workflowId}@${version}`);
    if (!v) throw new Refusal(404, "That version does not exist");
    return v;
  }
  versions(workflowId: string) { return this.store.list<VersionRecord>("versions").filter((v) => v.workflowId === workflowId).sort((a, b) => b.version - a.version); }
  createWorkflow(o: { name: string; summary: string; draft: Definition; sample?: boolean; id?: string }): WorkflowRecord {
    // Always later than the newest one, so the list keeps the order things were made in.
    const now = Math.max(this.clock.now(), ...this.workflows().map((w) => w.createdAt + 1));
    const id = o.id ?? `w${this.counter("workflow")}`;
    const w: WorkflowRecord = { id, name: o.name, summary: o.summary, draft: o.draft, draftRev: 1, version: 0, sample: o.sample ?? false, createdAt: now, updatedAt: now };
    this.store.put("workflows", id, w);
    this.emit({ type: "workflow", workflow: w });
    return w;
  }
  saveDraft(id: string, rev: number, change: { draft?: Definition; name?: string; summary?: string }): WorkflowRecord {
    const w = this.workflow(id);
    if (w.draftRev !== rev) throw new Refusal(409, "This workflow was changed somewhere else. Reload to see the latest");
    const n = { ...w, ...change, draftRev: rev + 1, updatedAt: this.clock.now() };
    this.store.put("workflows", id, n);
    this.emit({ type: "workflow", workflow: n });
    return n;
  }
  publish(id: string, by: string, note: string): WorkflowRecord {
    const w = this.workflow(id);
    const n = { ...w, version: w.version + 1, updatedAt: this.clock.now() };
    this.store.transaction(() => {
      this.store.put("versions", `${id}@${n.version}`, { workflowId: id, version: n.version, definition: w.draft, note, publishedBy: by, publishedAt: n.updatedAt } satisfies VersionRecord);
      this.store.put("workflows", id, n);
    });
    this.emit({ type: "workflow", workflow: n });
    return n;
  }
  deleteWorkflow(id: string) {
    this.workflow(id);
    if (this.runs().some((r) => r.workflowId === id && !["completed", "undone", "cancelled"].includes(r.status))) throw new Refusal(409, "This workflow still has open runs");
    // Versions stay, so old runs can still be opened.
    this.store.transaction(() => { this.store.delete("workflows", id); this.store.delete("schedules", id); });
    this.emit({ type: "workflow.deleted", id });
    this.emit({ type: "schedules", schedules: this.schedules() });
  }

  // --------------------------------------------------------------- schedules

  schedules() { return this.store.list<ScheduleRecord>("schedules"); }
  setSchedule(workflowId: string, cron: string, enabled: boolean) {
    const w = this.workflow(workflowId);
    if (enabled && !w.version) throw new Refusal(409, "Publish the workflow before scheduling it");
    const nextAt = nextFire(cron, this.clock.now());
    if (nextAt === null) throw new Refusal(400, "That schedule is not valid");
    const was = this.store.get<ScheduleRecord>("schedules", workflowId);
    this.store.put("schedules", workflowId, { workflowId, cron, enabled, nextAt, lastAt: was?.lastAt ?? null, lastRunId: was?.lastRunId ?? null, lastProblem: null } satisfies ScheduleRecord);
    this.emit({ type: "schedules", schedules: this.schedules() });
  }
  private runSchedules(now: number) {
    for (const s of this.schedules()) {
      if (!s.enabled || s.nextAt > now) continue;
      const last = s.lastRunId ? this.store.get<RunRecord>("runs", s.lastRunId) : undefined;
      const open = last && !["completed", "undone", "cancelled"].includes(last.status);
      this.store.transaction(() => {
        // Missed fires collapse into one, and the key stops a crash from starting it twice.
        const run = open ? null : this.startRun({ workflowId: s.workflowId, trigger: "schedule", by: "Schedule", dedupeKey: `sched:${s.workflowId}:${s.nextAt}` });
        this.store.put("schedules", s.workflowId, { ...s, nextAt: nextFire(s.cron, now) ?? 8.64e15, lastAt: run ? now : s.lastAt, lastRunId: run?.id ?? s.lastRunId, lastProblem: open ? "Skipped once: the last run is still open" : null } satisfies ScheduleRecord);
      });
      this.emit({ type: "schedules", schedules: this.schedules() });
    }
  }

  // ---------------------------------------------------------------- settings

  settings(): Settings { return this.store.get<Settings>("meta", "settings") ?? { pace: 1 }; }
  setSettings(s: Settings) { this.store.put("meta", "settings", s); this.emit({ type: "settings", settings: s }); }

  reset(seed: (e: Engine) => void) {
    for (const l of this.leases.values()) this.links.get(l.worker)?.cancel(l.runId, l.key, l.token);
    this.live.clear(); this.wake.clear(); this.leases.clear();
    this.store.transaction(() => { this.store.clear(); seed(this); });
    this.emit({ type: "reset" });
    this.emitWorkers();
  }
}
