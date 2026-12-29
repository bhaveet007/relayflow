import { DatabaseSync, type StatementSync } from "node:sqlite";
import { ConflictError, type Store, type Table } from "../core/store.ts";
import type { HistoryEvent } from "../core/types.ts";

/** One file, write-ahead log, full sync: a step that was recorded stays recorded after a power cut. */
export class SqliteStore implements Store {
  private db: DatabaseSync;
  private depth = 0;
  private q: Record<"get" | "put" | "del" | "list" | "maxSeq" | "addEvent" | "events" | "delEvents", StatementSync>;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS records (tbl TEXT NOT NULL, key TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY (tbl, key)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS events (run_id TEXT NOT NULL, seq INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY (run_id, seq)) WITHOUT ROWID;
    `);
    const p = (s: string) => this.db.prepare(s);
    this.q = {
      get: p("SELECT json FROM records WHERE tbl = ? AND key = ?"),
      put: p("INSERT INTO records (tbl, key, json) VALUES (?, ?, ?) ON CONFLICT (tbl, key) DO UPDATE SET json = excluded.json"),
      del: p("DELETE FROM records WHERE tbl = ? AND key = ?"),
      list: p("SELECT json FROM records WHERE tbl = ?"),
      maxSeq: p("SELECT COALESCE(MAX(seq), 0) AS n FROM events WHERE run_id = ?"),
      addEvent: p("INSERT INTO events (run_id, seq, json) VALUES (?, ?, ?)"),
      events: p("SELECT json FROM events WHERE run_id = ? ORDER BY seq"),
      delEvents: p("DELETE FROM events WHERE run_id = ?"),
    };
  }
  transaction<T>(fn: () => T): T {
    if (this.depth) return fn();
    this.db.exec("BEGIN IMMEDIATE");
    this.depth = 1;
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    } finally { this.depth = 0; }
  }
  appendEvents(runId: string, afterSeq: number, events: HistoryEvent[]) {
    this.transaction(() => {
      if ((this.q.maxSeq.get(runId) as { n: number }).n !== afterSeq) throw new ConflictError(`${runId} has moved past ${afterSeq}`);
      for (const e of events) this.q.addEvent.run(runId, e.seq, JSON.stringify(e));
    });
  }
  readEvents(runId: string) { return this.q.events.all(runId).map((r) => JSON.parse((r as { json: string }).json) as HistoryEvent); }
  deleteEvents(runId: string) { this.q.delEvents.run(runId); }
  get<T>(table: Table, key: string) {
    const r = this.q.get.get(table, key) as { json: string } | undefined;
    return r ? (JSON.parse(r.json) as T) : undefined;
  }
  put(table: Table, key: string, value: unknown) { this.q.put.run(table, key, JSON.stringify(value)); }
  delete(table: Table, key: string) { this.q.del.run(table, key); }
  list<T>(table: Table) { return this.q.list.all(table).map((r) => JSON.parse((r as { json: string }).json) as T); }
  clear() { this.db.exec("DELETE FROM records; DELETE FROM events;"); }
  close() { this.db.close(); }
}
