import type { HistoryEvent } from "./types.ts";

export type Table = "workflows" | "versions" | "runs" | "leases" | "faults" | "schedules" | "effects" | "dedupe" | "meta";
export const TABLES: Table[] = ["workflows", "versions", "runs", "leases", "faults", "schedules", "effects", "dedupe", "meta"];

export class ConflictError extends Error {}

/**
 * Storage the engine needs. Everything inside `transaction` lands together or
 * not at all: a completed step, the decisions that follow and the released
 * lease are one write.
 */
export interface Store {
  transaction<T>(fn: () => T): T;
  /** Fails when the history has moved on since the caller read it. */
  appendEvents(runId: string, afterSeq: number, events: HistoryEvent[]): void;
  readEvents(runId: string): HistoryEvent[];
  deleteEvents(runId: string): void;
  get<T>(table: Table, key: string): T | undefined;
  put(table: Table, key: string, value: unknown): void;
  delete(table: Table, key: string): void;
  list<T>(table: Table): T[];
  clear(): void;
}

export type WriteOp =
  | { op: "put"; table: Table; key: string; value: unknown }
  | { op: "delete"; table: Table; key: string }
  | { op: "events"; runId: string; events: HistoryEvent[] }
  | { op: "deleteEvents"; runId: string }
  | { op: "clear" };

/** In memory, with rollback. The browser build mirrors its writes to IndexedDB. */
export class MemoryStore implements Store {
  private tables = new Map<Table, Map<string, unknown>>(TABLES.map((t) => [t, new Map<string, unknown>()]));
  private events = new Map<string, HistoryEvent[]>();
  private depth = 0;
  private undoLog: (() => void)[] = [];
  private pending: WriteOp[] = [];
  private onCommit: (ops: WriteOp[]) => void;

  constructor(onCommit: (ops: WriteOp[]) => void = () => {}) {
    this.onCommit = onCommit;
  }

  transaction<T>(fn: () => T): T {
    this.depth++;
    try {
      const out = fn();
      this.depth--;
      if (!this.depth) this.commit();
      return out;
    } catch (e) {
      this.depth--;
      if (!this.depth) {
        for (const u of this.undoLog.reverse()) u();
        this.undoLog = [];
        this.pending = [];
      }
      throw e;
    }
  }
  private commit() {
    this.undoLog = [];
    const ops = this.pending;
    this.pending = [];
    if (ops.length) this.onCommit(ops);
  }
  private write(op: WriteOp, undo: () => void) {
    this.pending.push(op);
    this.undoLog.push(undo);
    if (!this.depth) this.commit();
  }

  appendEvents(runId: string, afterSeq: number, events: HistoryEvent[]) {
    const have = this.events.get(runId) ?? [];
    if ((have.at(-1)?.seq ?? 0) !== afterSeq) throw new ConflictError(`${runId} has moved past ${afterSeq}`);
    const copy = structuredClone(events);
    this.events.set(runId, [...have, ...copy]);
    this.write({ op: "events", runId, events: copy }, () => (have.length ? this.events.set(runId, have) : this.events.delete(runId)));
  }
  readEvents(runId: string) { return structuredClone(this.events.get(runId) ?? []); }
  deleteEvents(runId: string) {
    const have = this.events.get(runId);
    if (!have) return;
    this.events.delete(runId);
    this.write({ op: "deleteEvents", runId }, () => this.events.set(runId, have));
  }
  get<T>(table: Table, key: string) { return structuredClone(this.tables.get(table)!.get(key)) as T | undefined; }
  put(table: Table, key: string, value: unknown) {
    const t = this.tables.get(table)!;
    const was = t.get(key);
    const had = t.has(key);
    const copy = structuredClone(value);
    t.set(key, copy);
    this.write({ op: "put", table, key, value: copy }, () => (had ? t.set(key, was) : t.delete(key)));
  }
  delete(table: Table, key: string) {
    const t = this.tables.get(table)!;
    if (!t.has(key)) return;
    const was = t.get(key);
    t.delete(key);
    this.write({ op: "delete", table, key }, () => t.set(key, was));
  }
  list<T>(table: Table) { return [...this.tables.get(table)!.values()].map((v) => structuredClone(v)) as T[]; }
  clear() {
    for (const t of this.tables.values()) t.clear();
    this.events.clear();
    this.pending.push({ op: "clear" });
    if (!this.depth) this.commit();
  }
  /** Fills an empty store from a saved copy without echoing the writes back. */
  hydrate(rows: { table: Table; key: string; value: unknown }[], events: { runId: string; event: HistoryEvent }[]) {
    for (const r of rows) this.tables.get(r.table)?.set(r.key, r.value);
    for (const e of events) {
      const list = this.events.get(e.runId) ?? [];
      list.push(e.event);
      this.events.set(e.runId, list);
    }
    for (const l of this.events.values()) l.sort((a, b) => a.seq - b.seq);
  }
}
