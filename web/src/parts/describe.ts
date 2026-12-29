import type { Definition, HistoryEvent, RunStatus } from "../../../core/types.ts";
import { isDecision } from "../../../core/types.ts";

export const money = (micros: number) => `$${(micros / 1e6).toFixed(4)}`;
export const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
export const when = (t: number) => {
  const d = new Date(t);
  return d.toDateString() === new Date().toDateString() ? clock(t) : `${d.toLocaleDateString([], { day: "numeric", month: "short" })}, ${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
};
export const took = (ms: number) => (ms < 1000 ? `${ms} ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : ms < 3600000 ? `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s` : `${(ms / 3600000).toFixed(1)} h`);
export const STATUS: Record<RunStatus, string> = { running: "Running", parked: "Stopped", undoing: "Undoing", completed: "Finished", undone: "Undone", cancelled: "Cancelled" };

/** One plain line for each event, and how loudly the ruler should mark it. */
export function describe(def: Definition, e: HistoryEvent): { text: string; tone: "fact" | "decision" | "bad" | "good" } {
  const n = "key" in e ? `“${def.steps.find((s) => s.id === e.key.replace("~undo", ""))?.name ?? e.key}”${e.key.endsWith("~undo") ? " (undo)" : ""}` : "";
  const tone = isDecision(e) ? "decision" as const : "fact" as const;
  switch (e.type) {
    case "run.started": return { text: `Run started by ${e.by}`, tone: "good" };
    case "step.scheduled": return { text: `${n} is ready`, tone };
    case "step.skipped": return { text: `${n} is not needed`, tone };
    case "attempt.started": return { text: `${e.worker} took ${n}, try ${e.attempt}`, tone };
    case "attempt.completed": return { text: `${n} finished${e.port === "out" ? "" : `: ${e.port}`}${e.reused ? ". The service had already done it" : ""}`, tone: "good" };
    case "attempt.failed": return { text: `${n} failed: ${e.error.message}`, tone: "bad" };
    case "attempt.timed_out": return { text: `${n} got no reply in time`, tone: "bad" };
    case "attempt.lost": return { text: `${e.worker} went silent during ${n}. Its lease ran out`, tone: "bad" };
    case "budget.blocked": return { text: `${n} was not called. It could cost ${money(e.neededMicros)} and pass the ${money(e.limitMicros)} limit`, tone: "bad" };
    case "retry.scheduled": return { text: `${n} will be tried again${e.dueAt > e.at ? ` in ${took(e.dueAt - e.at)}` : " now"}`, tone };
    case "step.dead": return { text: `${n} is out of tries`, tone: "bad" };
    case "approval.decided": return { text: `${e.by} ${e.approved ? "approved" : "declined"} ${n}${e.comment ? `: ${e.comment}` : ""}`, tone: "good" };
    case "approval.expired": return { text: `Nobody answered ${n} in time`, tone: "bad" };
    case "timer.fired": return { text: `${n} is over`, tone: "good" };
    case "undo.scheduled": return { text: `${n} is next`, tone };
    case "run.completed": return { text: "Run finished", tone: "good" };
    case "run.parked": return { text: `Run stopped at ${n} and is waiting for a person`, tone: "bad" };
    case "run.undone": return { text: "Everything that can be undone was undone", tone: "good" };
    case "run.redriven": return { text: `${e.by} sent the run on from where it stopped`, tone: "good" };
    case "run.undo_requested": return { text: `${e.by} asked to undo the finished steps`, tone: "good" };
    case "run.cancelled": return { text: `${e.by} cancelled the run`, tone: "bad" };
  }
}
