import { Where } from "../parts/Where.tsx";
import { useEffect, useState } from "react";
import { emptyState, record } from "../../../core/history.ts";
import { makeStep } from "../../../core/graph.ts";
import type { Definition, HistoryBody, Role, RunState, WorkerView } from "../../../core/types.ts";
import { signIn, useApp } from "../app-state.ts";
import { Board, useMedia } from "../board/Board.tsx";
import { Credits, HowButton, ThemeButton } from "../parts/Shell.tsx";

const ROLES: { role: Role; name: string; can: string }[] = [
  { role: "builder", name: "Builder", can: "Draw workflows, run them and break them on purpose" },
  { role: "approver", name: "Approver", can: "Answer the requests that wait for a person" },
  { role: "viewer", name: "Viewer", can: "Follow every run and look back through it" },
];

const mk = (kind: Parameters<typeof makeStep>[0], id: string, name: string, x: number, y: number) => ({ ...makeStep(kind, id, x, y), name });
const def: Definition = {
  onFailure: "park", aiLimitMicros: 1e6,
  steps: [mk("trigger", "a", "Order cancelled", 0, 0), mk("http", "b", "Send the refund", 288, 72), mk("http", "c", "Email the customer", 576, 144)],
  edges: [{ id: "1", from: "a", port: "out", to: "b" }, { id: "2", from: "b", port: "out", to: "c" }],
};
const started = (key: string, attempt: number, worker: string, token: number): HistoryBody => ({ type: "attempt.started", key, attempt, worker, token, reservedMicros: 0 });
const finished = (key: string, token: number, reused = false): HistoryBody => ({ type: "attempt.completed", key, token, output: {}, port: "out", costMicros: 0, reused });

/** The picture is drawn by the product's own core: these facts go in, it decides the rest. */
const SCRIPT: { wait: number; say: string; facts: (now: number) => HistoryBody[]; dead?: boolean }[] = [
  { wait: 900, say: "An order is cancelled.", facts: () => [{ type: "run.started", key: "a", input: {}, trigger: "webhook", by: "" }] },
  { wait: 1900, say: "Worker 1 sends the refund.", facts: () => [started("b", 1, "worker-1", 1)] },
  { wait: 3000, say: "Worker 1 dies before it can report back.", dead: true, facts: () => [] },
  { wait: 2000, say: "Worker 2 picks up the same step.", facts: () => [{ type: "attempt.lost", key: "b", token: 1, worker: "worker-1" }, started("b", 2, "worker-2", 2)] },
  { wait: 1700, say: "The refund already went out, so it is not sent again.", facts: () => [finished("b", 2, true), started("c", 1, "worker-2", 3)] },
  { wait: 3600, say: "One refund, one email, nothing lost.", facts: () => [finished("c", 3)] },
];

export function SignIn() {
  const link = useApp((s) => s.link);
  const still = useMedia("(prefers-reduced-motion: reduce)");
  const [scene, setScene] = useState<{ i: number; state: RunState; dead: WorkerView[] }>({ i: -1, state: emptyState(def), dead: [] });
  const [busy, setBusy] = useState<Role | null>(null);

  useEffect(() => {
    let i = -1;
    let state = emptyState(def);
    let t: ReturnType<typeof setTimeout>;
    const step = () => {
      i = (i + 1) % SCRIPT.length;
      if (!i) state = emptyState(def);
      const s = SCRIPT[i]!;
      state = structuredClone(state);
      record(def, state, s.facts(Date.now()), Date.now());
      setScene({ i, state, dead: s.dead ? [{ id: "worker-1", incarnation: 1, alive: false, busy: [{ runId: "x", key: "b", expiresAt: Date.now() + 3000 }] }] : [] });
      if (still && i === SCRIPT.length - 1) return;
      t = setTimeout(step, still ? 0 : s.wait);
    };
    t = setTimeout(step, 400);
    return () => clearTimeout(t);
  }, [still]);

  const enter = async (role: Role) => { setBusy(role); await signIn(role); setBusy(null); };
  return (
    <div className="signin">
      <header className="signin-top"><Brand /><span><HowButton /><ThemeButton /></span></header>
      <main>
        <section className="signin-copy">
          <h1>Workflows that pick up where they stopped</h1>
          <p className="lead">Draw the work your team repeats. If a server dies halfway, the run carries on from the same step, and nobody gets refunded twice.</p>
          <div className="roles">
            <h2>Look around as</h2>
            {ROLES.map((r) => (
              <button key={r.role} className="role" disabled={link !== "ready" || busy !== null} onClick={() => void enter(r.role)}>
                <b>Explore as {r.name}</b><span>{r.can}</span><i aria-hidden="true">→</i>
              </button>
            ))}
            <p className="quiet">{link === "starting" ? "Starting the engine…" : link === "failed" ? "The engine could not start in this browser. Try a recent Chrome, Edge, Firefox or Safari." : link === "offline" ? "The server cannot be reached. Trying again." : "No account needed. All data here is made up."}</p>
            <Where />
          </div>
        </section>
        <section className="signin-art" aria-label="Example of a run surviving a dead worker">
          <Board def={def} label="Example drawing" state={scene.i < 0 ? emptyState(def) : scene.state} workers={scene.dead} runId="x" follow
            title={<><div><b>Sheet</b>Example run</div><div><b>Note</b><span aria-live="off">{SCRIPT[Math.max(0, scene.i)]!.say}</span></div></>} />
        </section>
      </main>
      <Credits />
    </div>
  );
}
export const Brand = () => (
  <span className="brand"><svg width="26" height="20" viewBox="0 0 26 20" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M0 4h8v12h18" /><circle cx="8" cy="10" r="4" fill="var(--signal)" stroke="none" /></svg>Relayflow</span>
);
