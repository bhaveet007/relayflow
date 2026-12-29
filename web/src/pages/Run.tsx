import { useEffect, useMemo, useRef, useState } from "react";
import { stateAt, undoKey, type ReplayReport } from "../../../core/history.ts";
import { can } from "../../../core/api.ts";
import { ACTIONS } from "../../../core/sandbox.ts";
import type { FaultKind, HistoryEvent, JsonObject, RunState, StepDef } from "../../../core/types.ts";
import { act, killBusyWorker, loadRun, markGuide, say, useApp, type RunDetail } from "../app-state.ts";
import { Board, lookOf } from "../board/Board.tsx";
import { clock, describe, money, took } from "../parts/describe.ts";
import { Icon } from "../parts/icons.tsx";
import { become, Shell } from "../parts/Shell.tsx";
import { Dialog, Empty, Field, JsonView, Status } from "../parts/ui.tsx";
import { linkTo } from "../router.ts";
import { startRun } from "../run-actions.ts";

export function RunPage({ id }: { id: string }) {
  const d = useApp((s) => s.details[id]);
  const [missing, setMissing] = useState(false);
  useEffect(() => { if (!d) loadRun(id).catch(() => setMissing(true)); }, [id, d]);
  if (d) return <RunView key={id} d={d} />;
  return <Shell>{missing ? <Empty title="This run does not exist" action={<a className="btn" {...linkTo("/runs")}>See all runs</a>}>It may have been cleared. Only recent runs are kept.</Empty> : <p className="loading">Loading the run…</p>}</Shell>;
}

type Tab = "step" | "calls" | "log";

function RunView({ d }: { d: RunDetail }) {
  const { run, definition: def, events } = d;
  const role = useApp((s) => s.role)!;
  const workers = useApp((s) => s.data!.workers);
  const pace = useApp((s) => s.data!.settings.pace);
  const operate = can(role, "operate");
  const [cut, setCut] = useState<number | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("step");
  const [report, setReport] = useState<ReplayReport | null>(null);
  const [limit, setLimit] = useState("0.0200");
  const last = events.at(-1)!.seq;
  const live = cut === null || cut >= last;
  const seq = live ? last : cut;
  const state = useMemo(() => stateAt(def, events, seq), [def, events, seq]);
  const over = ["completed", "undone", "cancelled"].includes(run.status);

  const busy = def.steps.find((s) => ["running", "waiting", "dead", "backoff", "scheduled"].includes(state.tasks[undoKey(s.id)]?.status ?? state.tasks[s.id]!.status));
  const lastDone = useRef<string | null>(null);
  if (busy) lastDone.current = busy.id;
  const stepId = picked ?? busy?.id ?? lastDone.current ?? def.steps.at(-1)!.id;
  const step = def.steps.find((s) => s.id === stepId)!;

  const holding = workers.filter((w) => w.busy.some((b) => b.runId === run.id));
  const now = events.find((e) => e.seq === seq)!;

  return (
    <Shell fill>
      <div className="run-page">
        <div className="page-bar">
          <div className="page-title">
            <a {...linkTo(`/workflows/${run.workflowId}`)} className="crumb">{run.workflowName}</a>
            <h1>Run {run.number}</h1><Status s={run.status} />
            <span className="quiet hide-s">{run.status === "completed" || run.status === "undone" ? `Took ${took(run.endedAt! - run.startedAt)}` : run.note}</span>
          </div>
          <div className="actions">
            {operate && !over && run.status !== "parked" && <button className="btn signal" disabled={!holding.some((w) => w.alive)} onClick={() => void killBusyWorker(run.id)}>Kill the worker</button>}
            {operate && <button className="btn" aria-pressed={pace === 3} onClick={() => void act("PUT", "/api/settings", { pace: pace === 3 ? 1 : 3 })}>Slow motion{pace === 3 ? ": on" : ""}</button>}
            {operate && !over && run.status !== "parked" && run.status !== "undoing" && <button className="btn" onClick={() => void act("POST", `/api/runs/${run.id}/undo`, { reason: "" })}>Stop and undo</button>}
            {operate && !over && <button className="btn" onClick={() => void act("POST", `/api/runs/${run.id}/cancel`)}>Cancel</button>}
            {can(role, "run") && over && <button className="btn" onClick={() => void startRun(run.workflowId, { input: state.input, version: run.version, sourceRunId: run.id })}>Run again</button>}
            <button className="btn" onClick={async () => { const r = await act<ReplayReport>("GET", `/api/runs/${run.id}/verify`); if (r) setReport(r); }}>Check replay</button>
          </div>
        </div>

        <div className="crew" aria-label="Workers">
          {workers.map((w) => {
            const job = w.busy.find((b) => b.runId === run.id);
            const name = job && def.steps.find((s) => s.id === job.key.replace("~undo", ""))?.name;
            return (
              <div key={w.id} className={`worker${w.alive ? "" : " dead"}${job ? " busy" : ""}`}>
                <b>{w.id}</b>
                <span>{!w.alive ? (job ? `Dead, still holding “${name}”` : "Dead") : job ? `On “${name}”` : w.busy.length ? "Busy with another run" : "Idle"}</span>
                {operate && (w.alive ? <button key="kill" className="text-btn" onClick={async () => { if (await act("POST", `/api/workers/${w.id}/kill`)) markGuide("kill"); }}>Kill</button> : <button key="start" className="text-btn" onClick={() => void act("POST", `/api/workers/${w.id}/start`)}>Start again</button>)}
              </div>
            );
          })}
          <div className="worker money"><b>AI spend</b><span>{money(state.aiSpentMicros + state.aiReservedMicros)} of {money(state.aiLimitMicros)}</span></div>
        </div>

        <div className="run-grid">
          <div className="run-left">
            <Board def={def} label={`Drawing of run ${run.number}`} state={state} workers={live ? workers : []} runId={run.id} faults={live && !over ? d.faults : []} selected={stepId} onSelect={(s) => { setPicked(s); if (s) setTab("step"); }} follow
              title={<><div><b>Title</b>{run.workflowName}</div><div><b>Rev</b>{run.version}</div><div><b>Sheet</b>Run {run.number}</div></>} />
            <Ruler d={d} seq={seq} live={live} onSeek={(n) => { setCut(n >= last ? null : n); if (n < last) markGuide("rewind"); }} />
          </div>

          <div className="side">
            {!live && <div className="notice"><p><b>You are looking at the past.</b> Event {seq} of {last}: {describe(def, now).text}</p><button className="btn small" onClick={() => setCut(null)}>Back to {over ? "the end" : "live"}</button></div>}
            {live && run.waitingKey && <Approve d={d} stepKey={run.waitingKey} />}
            {live && run.status === "parked" && state.parked && (
              <div className="notice bad">
                <p><b>Stopped at “{def.steps.find((s) => s.id === state.parked!.key.replace("~undo", ""))?.name}”.</b> {state.parked.error.message}. Finished steps are kept.</p>
                {operate ? <>
                  {state.parked.error.code === "SPEND_LIMIT" && <Field label="New AI limit for this run, in dollars"><input inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} /></Field>}
                  <div className="row">
                    <button className="btn signal small" onClick={() => void act("POST", `/api/runs/${run.id}/redrive`, state.parked!.error.code === "SPEND_LIMIT" ? { aiLimitMicros: Math.round(Number(limit) * 1e6) } : {})}>{d.faults.length ? "Fix it and carry on" : "Carry on from here"}</button>
                    {state.parked.phase === "forward" && <button className="btn small" onClick={() => void act("POST", `/api/runs/${run.id}/undo`, { reason: "" })}>Undo finished steps</button>}
                  </div>
                </> : <p className="quiet">A Builder can carry on from here or undo it.</p>}
              </div>
            )}
            <div className="tabs" role="tablist">
              {([["step", "Step"], ["calls", `Calls (${d.effects.length})`], ["log", `Log (${last})`]] as [Tab, string][]).map(([t, n]) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{n}</button>)}
            </div>
            <div className="tab-body" role="tabpanel" tabIndex={0}>
              {tab === "step" && <StepPanel d={d} step={step} state={state} live={live && !over} operate={operate} />}
              {tab === "calls" && <Calls d={d} until={live ? Infinity : now.at} />}
              {tab === "log" && <Log d={d} seq={seq} onSeek={(n) => setCut(n >= last ? null : n)} />}
            </div>
          </div>
        </div>
      </div>
      {report && (
        <Dialog title={report.ok ? "The replay matches" : "The replay does not match"} onClose={() => setReport(null)}>
          <div className="prose">
            {report.ok
              ? <><p>The engine was given only the {report.facts} facts of this run: who did what, and what came back. It worked out all {report.decisions} decisions again, and every one is the same as the saved history.</p><p>This is why a restart is safe. The engine can rebuild a run at any point and always reaches the same next step.</p></>
              : <p>Event {report.mismatch?.seq} should be “{report.mismatch?.expected}” but the history has “{report.mismatch?.recorded}”.</p>}
          </div>
        </Dialog>
      )}
    </Shell>
  );
}

function Ruler({ d, seq, live, onSeek }: { d: RunDetail; seq: number; live: boolean; onSeek: (n: number) => void }) {
  const { events, definition: def } = d;
  const last = events.at(-1)!.seq;
  const [playing, setPlaying] = useState(false);
  const at = useRef(seq);
  at.current = seq;
  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => {
      const n = at.current + 1;
      if (n >= last) setPlaying(false);
      onSeek(n);
    }, 260);
    return () => clearInterval(t);
  }, [playing, last]);
  const e = events[seq - 1] ?? events.at(-1)!;
  return (
    <div className="ruler">
      <div className="ruler-head">
        <button className="icon-btn" aria-label={playing ? "Pause" : "Play the run from here"} onClick={() => { if (!playing && seq >= last) onSeek(1); setPlaying(!playing); }}>{playing ? Icon.pause : Icon.play}</button>
        <span className="ruler-now"><b>{String(seq).padStart(3, "0")}</b> {clock(e.at)} <span>{describe(def, e).text}</span></span>
        {!live && <button className="text-btn" onClick={() => { setPlaying(false); onSeek(last); }}>{["completed", "undone", "cancelled"].includes(d.run.status) ? "To the end" : "Live"}</button>}
      </div>
      <div className="ruler-track">
        <svg className="ticks" preserveAspectRatio="none" viewBox={`0 0 ${Math.max(1, last - 1)} 40`} aria-hidden="true">
          {events.map((x) => { const t = describe(def, x).tone; return <line key={x.seq} className={`tick t-${t}${x.seq > seq ? " ahead" : ""}`} x1={x.seq - 1} x2={x.seq - 1} y1={40} y2={t === "bad" ? 4 : t === "good" ? 12 : t === "fact" ? 22 : 30} vectorEffect="non-scaling-stroke" />; })}
        </svg>
        <input type="range" min={1} max={last} value={seq} aria-label="Event in the run" aria-valuetext={`Event ${seq} of ${last}. ${describe(def, e).text}`} onChange={(x) => { setPlaying(false); onSeek(Number(x.target.value)); }} />
      </div>
    </div>
  );
}

function Approve({ d, stepKey }: { d: RunDetail; stepKey: string }) {
  const role = useApp((s) => s.role)!;
  const ev = d.events.findLast((e): e is HistoryEvent & { type: "step.scheduled" } => e.type === "step.scheduled" && e.key === stepKey);
  const input = ev?.input as { question: string; details: JsonObject } | undefined;
  return (
    <div className="notice">
      <p><b>{input?.question ?? "This run needs an answer"}</b></p>
      <ApproveBody runId={d.run.id} stepKey={stepKey} details={input?.details ?? {}} />
      {role !== "approver" && <div className="row"><span className="quiet">Only an Approver can answer.</span><button className="btn signal small" onClick={() => void become("approver")}>Continue as Approver</button></div>}
    </div>
  );
}
export function ApproveBody({ runId, stepKey, details }: { runId: string; stepKey: string; details: JsonObject }) {
  const role = useApp((s) => s.role)!;
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const answer = async (approved: boolean) => {
    setBusy(true);
    if (await act("POST", `/api/runs/${runId}/approvals/${stepKey}`, { approved, comment: note })) { markGuide("approve"); say(approved ? "Approved. The run is moving again" : "Declined. The run took the other path"); }
    setBusy(false);
  };
  return <>
    <dl className="facts">{Object.entries(details).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{String(v ?? "")}</dd></div>)}</dl>
    {role === "approver" && <>
      <Field label="Comment (optional)"><input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></Field>
      <div className="row"><button className="btn signal small" disabled={busy} onClick={() => void answer(true)}>Approve</button><button className="btn small" disabled={busy} onClick={() => void answer(false)}>Decline</button></div>
    </>}
  </>;
}

const FAULTS: { kind: FaultKind; sticky: boolean; name: string; more: string }[] = [
  { kind: "fail", sticky: false, name: "Fail once", more: "The service answers with an error, then recovers" },
  { kind: "fail", sticky: true, name: "Fail every time", more: "Tries run out and the run stops or undoes itself" },
  { kind: "hang", sticky: false, name: "Lose the reply", more: "The call lands but no answer comes back" },
  { kind: "crash", sticky: false, name: "Crash after the call", more: "The call lands, then the worker dies before saying so" },
];

function StepPanel({ d, step, state, live, operate }: { d: RunDetail; step: StepDef; state: RunState; live: boolean; operate: boolean }) {
  const ai = useApp((s) => s.data!.ai);
  const t = state.tasks[step.id]!;
  const u = state.tasks[undoKey(step.id)];
  const look = lookOf(state, step, null, Date.now());
  const key = u || (state.status === "undoing" && t.status === "done") ? undoKey(step.id) : step.id;
  const armed = d.faults.find((f) => f.key === key);
  const target = state.tasks[key];
  const breakable = live && operate && step.kind !== "trigger" && step.kind !== "approval" && step.kind !== "delay" && (!target || !["done", "skipped"].includes(target.status));
  return (
    <div className="step-panel">
      <h2>{step.name}</h2>
      <p className="step-line"><span className={`pip st-${look.cls}`} />{look.text || "Not reached yet"}{t.costMicros > 0 && <span className="quiet"> · {money(t.costMicros)}</span>}</p>
      {step.kind === "ai" && <p className="tag-line">{ai.label}</p>}
      {t.error && t.status !== "done" && <p className="error-line">{t.error.message}</p>}
      {breakable && (
        <fieldset className="break">
          <legend>Break this step</legend>
          {FAULTS.map((f) => {
            const on = armed?.kind === f.kind && armed.sticky === f.sticky;
            return <button key={f.name} aria-pressed={on} onClick={() => void act("PUT", `/api/runs/${d.run.id}/faults/${key}`, { kind: on ? null : f.kind, sticky: f.sticky })}><b>{f.name}</b><span>{f.more}</span></button>;
          })}
        </fieldset>
      )}
      <h3>Input</h3><JsonView value={t.input} />
      <h3>Output</h3><JsonView value={t.output} />
      {(t.attempts.length > 0 || u) && <>
        <h3>Tries</h3>
        <ol className="tries">{[...t.attempts, ...(u?.attempts ?? []).map((a) => ({ ...a, undo: true }))].map((a, i) => (
          <li key={i} className={a.outcome === "completed" ? "" : a.outcome === "running" ? "now" : "bad"}>
            <b>{"undo" in a ? "Undo " : "Try "}{a.attempt}</b><span>{a.worker}</span><span>{a.outcome}{a.endedAt ? `, ${took(a.endedAt - a.startedAt)}` : ""}</span>{a.message && <em>{a.message}</em>}
          </li>
        ))}</ol>
      </>}
    </div>
  );
}

function Calls({ d, until }: { d: RunDetail; until: number }) {
  const list = d.effects.filter((e) => e.appliedAt <= until);
  if (!list.length) return <p className="quiet pad">No outside service has been called yet.</p>;
  return (
    <div className="calls">
      <p className="quiet">What the practice services received. A repeat carries the same key, so it is answered but not done again.{until < Infinity && " The counts cover the whole run."}</p>
      {list.map((e) => {
        const a = ACTIONS.find((x) => x.id === e.action);
        return (
          <article key={e.key} className={e.calls > 1 ? "repeat" : ""}>
            <header><b>{a?.title ?? e.action}</b><span>{e.service}</span></header>
            <p><span><b>{e.calls}</b> asked</span><span><b>{e.state === "never" ? 0 : 1}</b> done</span>{e.state !== "applied" && <span className="undone-tag">{e.state === "undone" ? "Undone" : "Blocked"}</span>}{!e.writes && <span className="quiet">read only</span>}</p>
            <code>{e.key}</code>
          </article>
        );
      })}
    </div>
  );
}

function Log({ d, seq, onSeek }: { d: RunDetail; seq: number; onSeek: (n: number) => void }) {
  return (
    <ol className="log">
      {d.events.map((e) => {
        const x = describe(d.definition, e);
        return <li key={e.seq} className={`t-${x.tone}${e.seq === seq ? " now" : e.seq > seq ? " ahead" : ""}`}><button onClick={() => onSeek(e.seq)} aria-current={e.seq === seq}><span>{String(e.seq).padStart(3, "0")}</span><span>{clock(e.at)}</span><span>{x.text}</span></button></li>;
      })}
    </ol>
  );
}
