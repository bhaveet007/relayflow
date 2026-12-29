import { act, GUIDE, killBusyWorker, openGuide, useApp, type GuideStep } from "../app-state.ts";
import { go } from "../router.ts";
import { startRun } from "../run-actions.ts";
import { Icon } from "./icons.tsx";
import { become } from "./Shell.tsx";

const TEXT: Record<GuideStep, { name: string; more: string }> = {
  run: { name: "Run a workflow", more: "Refund triage reads a request, sorts it and decides who should answer." },
  kill: { name: "Kill the worker", more: "Do it while a step is running. The step is cut off in the middle." },
  recover: { name: "Watch it recover", more: "The lease runs out after 3 seconds, then the other worker takes the same step." },
  approve: { name: "Approve the refund", more: "Builders cannot approve. Switch to the Approver and answer." },
  rewind: { name: "Go back in time", more: "Drag the ruler under the drawing to see every step as it was." },
};

export function Guide() {
  const guide = useApp((s) => s.guide);
  const role = useApp((s) => s.role);
  const runs = useApp((s) => s.data!.runs);
  if (!guide.open) return null;
  const now = GUIDE.find((g) => !guide.done.includes(g));
  const mine = runs.find((r) => r.startedBy === "Builder");
  const busy = useApp((s) => s.data!.workers.some((w) => w.alive && w.busy.some((b) => b.runId === mine?.id)));
  const between = mine?.status === "running" && !mine.waitingKey;
  const begin = async () => {
    if (role !== "builder") await become("builder");
    await act("PUT", "/api/settings", { pace: 3 });
    await startRun("refund-triage");
  };
  const waiting = runs.find((r) => r.waitingKey && r.id === mine?.id) ?? (mine?.status === "running" ? undefined : runs.find((r) => r.waitingKey));
  return (
    <aside className="guide" aria-label="Guided tour">
      <b>{now ? `${GUIDE.indexOf(now) + 1} of ${GUIDE.length}: ${TEXT[now].name}` : "Tour finished"}</b>
      <ol aria-hidden="true">{GUIDE.map((g) => <li key={g} className={guide.done.includes(g) ? "done" : g === now ? "now" : ""} />)}</ol>
      <p>{now === "kill" && !busy && !between ? "No step is running right now. Start another run and catch one." : now === "approve" && !waiting ? "The run will stop in a moment and wait for a person." : now ? TEXT[now].more : "Try it on Invoice intake: rig a step to fail every time and watch the finished steps get undone."}</p>
      {now === "run" && <button className="btn signal small" onClick={() => void begin()}>Start it in slow motion</button>}
      {now === "kill" && !busy && !between && <button className="btn signal small" onClick={() => void begin()}>Start a run in slow motion</button>}
      {now === "kill" && role === "builder" && (busy || between) && <button className="btn signal small" onClick={() => void killBusyWorker(mine?.id)}>Kill the busy worker</button>}
      {now === "approve" && role !== "approver" && waiting && <button className="btn signal small" onClick={() => void become("approver", `/runs/${waiting.id}`)}>Continue as Approver</button>}
      {now === "approve" && role === "approver" && waiting && <button className="btn small" onClick={() => go(`/runs/${waiting.id}`)}>Show the request</button>}
      {!now && <button className="btn small" onClick={() => { openGuide(false); go("/workflows/invoice-intake"); }}>Open Invoice intake</button>}
      <button className="icon-btn" onClick={() => openGuide(false)} aria-label="Close the tour">{Icon.close}</button>
    </aside>
  );
}
