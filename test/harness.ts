import { RuleProvider, type AiProvider } from "../core/ai.ts";
import type { Clock } from "../core/clock.ts";
import { Engine, type EngineMessage } from "../core/engine.ts";
import { LocalHost } from "../core/pool.ts";
import { Sandbox } from "../core/sandbox.ts";
import { seedSamples } from "../core/samples.ts";
import { MemoryStore, type Store } from "../core/store.ts";
import type { Services } from "../core/worker.ts";

/** Time only moves when a test says so, which makes every run repeatable. */
export class TestClock implements Clock {
  t = Date.UTC(2027, 0, 4, 9, 0, 0);
  private q: { at: number; n: number; fn: () => void }[] = [];
  private n = 0;
  now() { return this.t; }
  setTimeout(fn: () => void, ms: number) {
    const e = { at: this.t + Math.max(0, ms), n: this.n++, fn };
    this.q.push(e);
    return e;
  }
  clearTimeout(h: unknown) { this.q = this.q.filter((e) => e !== h); }
  async advance(ms: number) {
    const end = this.t + ms;
    for (;;) {
      await settle();
      this.q.sort((a, b) => a.at - b.at || a.n - b.n);
      const e = this.q[0];
      if (!e || e.at > end) break;
      this.q.shift();
      this.t = Math.max(this.t, e.at);
      e.fn();
    }
    this.t = end;
    await settle();
  }
}
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

export function rng(seed: number) {
  let a = seed >>> 0;
  const f = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { f, int: (n: number) => Math.floor(f() * n), pick: <T>(l: readonly T[]) => l[Math.floor(f() * l.length)]!, chance: (p: number) => f() < p };
}

export function setup(o: { store?: Store; clock?: TestClock; ai?: AiProvider; http?: Services["http"]; seed?: boolean; workers?: string[] } = {}) {
  const store = o.store ?? new MemoryStore();
  const clock = o.clock ?? new TestClock();
  const ai = o.ai ?? new RuleProvider();
  const messages: EngineMessage[] = [];
  const boot = () => {
    const engine = new Engine({ store, clock, ai, emit: (m) => messages.push(m) });
    const sandbox = new Sandbox(store, () => clock.now());
    const host = new LocalHost(engine, { clock, ai, sandbox, http: o.http ?? null });
    engine.start();
    for (const w of o.workers ?? ["worker-1", "worker-2"]) host.start(w);
    return { engine, host, sandbox };
  };
  const b = boot();
  if (o.seed !== false) seedSamples(b.engine);
  return { store, clock, ai, messages, boot, ...b };
}

export type Rig = ReturnType<typeof setup>;
/** Moves time until the check passes, or fails after a minute of test time. */
export async function until(clock: TestClock, check: () => boolean, limit = 60000) {
  for (let i = 0; i < limit; i += 50) {
    if (check()) return;
    await clock.advance(50);
  }
  throw new Error("Timed out waiting");
}
