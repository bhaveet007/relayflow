/// <reference lib="webworker" />
import { nameFor } from "../../core/region.ts";
import { Api, type ApiReply } from "../../core/api.ts";
import { RuleProvider } from "../../core/ai.ts";
import { systemClock } from "../../core/clock.ts";
import { Engine, type EngineMessage } from "../../core/engine.ts";
import { LocalHost } from "../../core/pool.ts";
import { Sandbox } from "../../core/sandbox.ts";
import { seedRuns, seedSamples } from "../../core/samples.ts";
import { MemoryStore, type Table, type WriteOp } from "../../core/store.ts";
import type { HistoryEvent } from "../../core/types.ts";

/** The demo's backend: the same engine and API as the server, running in this browser. */
export type ToDemo = { type: "open"; steal: boolean } | { type: "signin"; id: number; role: unknown } | { type: "request"; id: number; method: string; path: string; body: unknown; token: string | null };
export type FromDemo =
  | { type: "ready"; saved: boolean }
  | { type: "locked" }
  | { type: "displaced" }
  | { type: "failed"; message: string }
  | { type: "reply"; id: number; reply: ApiReply }
  | { type: "event"; event: EngineMessage };

const post = (m: FromDemo) => self.postMessage(m);
const DB = nameFor("relayflow");

function openDb(): Promise<IDBDatabase> {
  return new Promise((ok, no) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore("records", { keyPath: ["table", "key"] });
      r.result.createObjectStore("events", { keyPath: ["runId", "event.seq"] });
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
    r.onblocked = () => no(new Error("blocked"));
  });
}
const all = <T>(db: IDBDatabase, name: string) => new Promise<T[]>((ok, no) => {
  const r = db.transaction(name).objectStore(name).getAll();
  r.onsuccess = () => ok(r.result as T[]);
  r.onerror = () => no(r.error);
});

/** Commits are written in order, one transaction at a time, so the saved copy is always a real past state. */
class Writer {
  private queue: WriteOp[] = [];
  private busy = false;
  private db: IDBDatabase | null = null;
  attach(db: IDBDatabase) { this.db = db; }
  push(ops: WriteOp[]) {
    if (!this.db) return;
    this.queue.push(...ops);
    this.flush();
  }
  stop() { this.db = null; this.queue = []; }
  private flush() {
    if (this.busy || !this.queue.length || !this.db) return;
    this.busy = true;
    const ops = this.queue;
    this.queue = [];
    const tx = this.db.transaction(["records", "events"], "readwrite");
    const records = tx.objectStore("records");
    const events = tx.objectStore("events");
    for (const o of ops) {
      if (o.op === "put") records.put({ table: o.table, key: o.key, value: o.value });
      else if (o.op === "delete") records.delete([o.table, o.key]);
      else if (o.op === "events") for (const event of o.events) events.put({ runId: o.runId, event });
      else if (o.op === "deleteEvents") events.delete(IDBKeyRange.bound([o.runId, 0], [o.runId, Infinity]));
      else { records.clear(); events.clear(); }
    }
    const next = () => { this.busy = false; this.flush(); };
    tx.oncomplete = next;
    tx.onabort = () => { post({ type: "ready", saved: false }); this.stop(); this.busy = false; };
  }
}

let api: Api | null = null;

async function boot() {
  const writer = new Writer();
  const store = new MemoryStore((ops) => writer.push(ops));
  let saved = true;
  try {
    const db = await openDb();
    const rows = await all<{ table: Table; key: string; value: unknown }>(db, "records");
    const events = await all<{ runId: string; event: HistoryEvent }>(db, "events");
    store.hydrate(rows, events);
    writer.attach(db);
  } catch { saved = false; }

  const ai = new RuleProvider();
  let ready: Api | null = null;
  const emit = (event: EngineMessage) => post({ type: "event", event: ready ? ready.outgoing(event) : event });
  const engine = new Engine({ store, clock: systemClock, ai, emit, keepRuns: 60 });
  const sandbox = new Sandbox(store, Date.now, (effect) => emit({ type: "effect", effect }));
  const host = new LocalHost(engine, { clock: systemClock, ai, sandbox });
  const workerIds = ["worker-1", "worker-2"];
  ready = new Api({ engine, host, mode: "demo", workerIds, newToken: () => crypto.randomUUID() });
  if (!engine.workflows().length && !engine.runs().length) { seedSamples(engine); seedRuns(engine); }
  engine.start();
  for (const id of workerIds) host.start(id);
  api = ready;
  post({ type: "ready", saved });
  return () => { engine.stop(); writer.stop(); for (const id of workerIds) host.kill(id); api = null; };
}

/** Only one tab may run the engine, or two of them would race on the same saved data. */
async function open(steal: boolean) {
  if (!("locks" in navigator)) { await boot(); return; }
  let stop: (() => void) | null = null;
  try {
    await navigator.locks.request(`${DB}-engine`, steal ? { steal: true } : { ifAvailable: true }, async (lock) => {
      if (!lock) { post({ type: "locked" }); return; }
      stop = await boot();
      await new Promise(() => {});
    });
  } catch (e) {
    if (stop) { (stop as () => void)(); post({ type: "displaced" }); }
    else post({ type: "failed", message: e instanceof Error ? e.message : "" });
  }
}

self.onmessage = (e: MessageEvent<ToDemo>) => {
  const m = e.data;
  if (m.type === "open") { void open(m.steal).catch(() => post({ type: "failed", message: "" })); return; }
  if (!api) { post({ type: "reply", id: m.id, reply: { status: 503, body: { error: "The demo is still starting" } } }); return; }
  if (m.type === "signin") {
    try { post({ type: "reply", id: m.id, reply: { status: 200, body: api.signIn(m.role) } }); }
    catch { post({ type: "reply", id: m.id, reply: { status: 400, body: { error: "Choose a role" } } }); }
    return;
  }
  post({ type: "reply", id: m.id, reply: api.handle(m) });
};
