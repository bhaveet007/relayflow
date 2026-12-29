import { useEffect, useState } from "react";
import { can } from "../../../core/api.ts";
import { nextFire } from "../../../core/cron.ts";
import { makeStep } from "../../../core/graph.ts";
import type { Definition, JsonObject, RunRecord, RunStatus, ScheduleRecord, WorkflowRecord } from "../../../core/types.ts";
import { act, getState, loadRun, say, useApp } from "../app-state.ts";
import { edgePath, outline, H, W, bounds } from "../board/geometry.ts";
import { STATUS, took, when } from "../parts/describe.ts";
import { become, Shell } from "../parts/Shell.tsx";
import { Dialog, Empty, Field, Status } from "../parts/ui.tsx";
import { go, linkTo } from "../router.ts";
import { startRun } from "../run-actions.ts";
import { ApproveBody } from "./Run.tsx";

function Thumb({ def }: { def: Definition }) {
  const b = bounds(def);
  return (
    <svg className="thumb" viewBox={`${b.x - 44} ${b.y - 30} ${b.w + 88} ${b.h + 60}`} aria-hidden="true">
      {def.edges.map((e) => <path key={e.id} d={edgePath(def, e)} />)}
      {def.steps.map((s) => <g key={s.id} transform={`translate(${s.x} ${s.y})`}><path className="solid" d={outline(s.kind)} /><path d={`M18 ${H / 2}H${W * 0.7}`} /></g>)}
    </svg>
  );
}

const BLANK = (): Definition => ({
  onFailure: "park", aiLimitMicros: 20000,
  steps: [makeStep("trigger", "start", 0, 0), makeStep("http", "call", 288, 0)],
  edges: [{ id: "start.out-call", from: "start", port: "out", to: "call" }],
});

export function WorkflowsPage() {
  const { workflows, runs, schedules } = useApp((s) => s.data!);
  const role = useApp((s) => s.role)!;
  const create = async () => {
    const w = await act<WorkflowRecord>("POST", "/api/workflows", { name: "New workflow", summary: "", draft: BLANK() });
    if (w) go(`/workflows/${w.id}`);
  };
  return (
    <Shell>
      <div className="page">
        <div className="page-head"><h1>Workflows</h1>{can(role, "edit") && <button className="btn signal" onClick={() => void create()}>New workflow</button>}</div>
        {!workflows.length && <Empty title="No workflows yet">A Builder can draw the first one.</Empty>}
        <ul className="sheets">
          {workflows.map((w) => {
            const last = runs.find((r) => r.workflowId === w.id);
            const sch = schedules.find((s) => s.workflowId === w.id && s.enabled);
            return (
              <li key={w.id}>
                <a {...linkTo(`/workflows/${w.id}`)} className="sheet-art" tabIndex={-1} aria-hidden="true"><Thumb def={w.draft} /></a>
                <div className="sheet-text">
                  <h2><a {...linkTo(`/workflows/${w.id}`)}>{w.name}</a></h2>
                  <p>{w.summary || "No description"}</p>
                  <dl><div><dt>Rev</dt><dd>{w.version || "Draft"}</dd></div><div><dt>Steps</dt><dd>{w.draft.steps.length}</dd></div><div><dt>Schedule</dt><dd>{sch ? sch.cron : "None"}</dd></div>
                    <div><dt>Last run</dt><dd>{last ? <a {...linkTo(`/runs/${last.id}`)}>{STATUS[last.status]}</a> : "Never"}</dd></div></dl>
                </div>
                <div className="sheet-go">{can(role, "run") && w.version > 0 && <button className="btn" onClick={() => void startRun(w.id)}>Run</button>}<a className="btn" {...linkTo(`/workflows/${w.id}`)}>Open</a></div>
              </li>
            );
          })}
        </ul>
      </div>
    </Shell>
  );
}

export function RunsPage() {
  const { runs, workflows } = useApp((s) => s.data!);
  const [st, setSt] = useState<RunStatus | "all">("all");
  const [wf, setWf] = useState("all");
  const list = runs.filter((r) => (st === "all" || r.status === st) && (wf === "all" || r.workflowId === wf));
  return (
    <Shell>
      <div className="page">
        <div className="page-head"><h1>Runs</h1>
          <div className="filters">
            <label><span className="sr">Status</span><select value={st} onChange={(e) => setSt(e.target.value as RunStatus)}><option value="all">Any status</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
            <label><span className="sr">Workflow</span><select value={wf} onChange={(e) => setWf(e.target.value)}><option value="all">Any workflow</option>{workflows.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label>
          </div>
        </div>
        {list.length ? <RunTable list={list} /> : <Empty title={runs.length ? "No runs match" : "Nothing has run yet"}>{runs.length ? "Try another status or workflow." : "Start a workflow and it will show up here."}</Empty>}
      </div>
    </Shell>
  );
}
function RunTable({ list }: { list: RunRecord[] }) {
  return (
    <div className="table-wrap"><table>
      <thead><tr><th>Run</th><th>Workflow</th><th>Status</th><th>Now</th><th>Started</th><th className="num">Took</th></tr></thead>
      <tbody>{list.map((r) => (
        <tr key={r.id} onClick={() => go(`/runs/${r.id}`)}>
          <td><a {...linkTo(`/runs/${r.id}`)} onClick={(e) => { e.stopPropagation(); linkTo(`/runs/${r.id}`).onClick(e); }}>{r.number}</a></td>
          <td>{r.workflowName} <span className="quiet">rev {r.version}</span></td><td><Status s={r.status} /></td><td className="note">{r.note}</td>
          <td>{when(r.startedAt)} <span className="quiet">by {r.startedBy}</span></td><td className="num">{r.endedAt ? took(r.endedAt - r.startedAt) : "Open"}</td>
        </tr>
      ))}</tbody>
    </table></div>
  );
}

export function ApprovalsPage() {
  const waiting = useApp((s) => s.data!.runs).filter((r) => r.waitingKey);
  const role = useApp((s) => s.role)!;
  return (
    <Shell>
      <div className="page narrow">
        <div className="page-head"><h1>Approvals</h1>{role !== "approver" && waiting.length > 0 && <button className="btn signal" onClick={() => void become("approver")}>Continue as Approver</button>}</div>
        {!waiting.length && <Empty title="Nothing is waiting for an answer" action={<button className="btn" onClick={() => void (async () => { if (role !== "builder") await become("builder"); await startRun("refund-triage"); })()}>{role === "builder" ? "Run Refund triage" : "Continue as Builder and run Refund triage"}</button>}>Runs that need a person stop here until someone answers, even for days.</Empty>}
        <ul className="asks">{waiting.map((r) => <Ask key={r.id} r={r} />)}</ul>
        {role !== "approver" && waiting.length > 0 && <p className="quiet">Only an Approver can answer. The check is made by the engine, not only by this page.</p>}
      </div>
    </Shell>
  );
}
function Ask({ r }: { r: RunRecord }) {
  const d = useApp((s) => s.details[r.id]);
  const [ask, setAsk] = useState<{ question: string; details: JsonObject } | null>(null);
  useEffect(() => {
    const find = () => {
      const e = getState().details[r.id]?.events.findLast((x) => x.type === "step.scheduled" && x.key === r.waitingKey);
      if (e?.type === "step.scheduled") setAsk(e.input as unknown as { question: string; details: JsonObject });
    };
    if (ask) return;
    if (d) find(); else void loadRun(r.id).then(find).catch(() => {});
  }, [r, d, ask]);
  return (
    <li>
      <header><h2>{ask?.question ?? "Loading…"}</h2><a {...linkTo(`/runs/${r.id}`)}>Run {r.number}, {r.workflowName}</a></header>
      {ask && <ApproveBody runId={r.id} stepKey={r.waitingKey!} details={ask.details} />}
    </li>
  );
}

export function StoppedPage() {
  const list = useApp((s) => s.data!.runs).filter((r) => r.status === "parked");
  const role = useApp((s) => s.role)!;
  const all = async () => { for (const r of list) await act("POST", `/api/runs/${r.id}/redrive`, {}); say(`${list.length} run${list.length > 1 ? "s" : ""} sent on`); };
  return (
    <Shell>
      <div className="page">
        <div className="page-head"><h1>Stopped runs</h1>{can(role, "operate") && list.length > 1 && <button className="btn signal" onClick={() => void all()}>Carry on with all {list.length}</button>}</div>
        <p className="page-intro">These runs ran out of tries. They keep everything they finished and wait here until someone sends them on.</p>
        {!list.length ? <Empty title="Nothing is stopped">Rig a step to fail every time and its run will land here.</Empty> : (
          <ul className="stops">{list.map((r) => (
            <li key={r.id}>
              <div><h2><a {...linkTo(`/runs/${r.id}`)}>Run {r.number}, {r.workflowName}</a></h2><p>{r.note}</p><p className="quiet">Since {when(r.updatedAt)}</p></div>
              <div className="row">{can(role, "operate") && <><button className="btn signal small" onClick={() => void act("POST", `/api/runs/${r.id}/redrive`, {})}>Carry on</button><button className="btn small" onClick={() => void act("POST", `/api/runs/${r.id}/undo`, { reason: "" })}>Undo</button></>}<a className="btn small" {...linkTo(`/runs/${r.id}`)}>Open</a></div>
            </li>
          ))}</ul>
        )}
      </div>
    </Shell>
  );
}

export function SchedulesPage() {
  const { schedules, workflows } = useApp((s) => s.data!);
  const role = useApp((s) => s.role)!;
  const [edit, setEdit] = useState<string | null>(null);
  return (
    <Shell>
      <div className="page">
        <div className="page-head"><h1>Schedules</h1></div>
        <p className="page-intro">Times are in UTC. If the engine was off when a run was due, it runs once when it comes back.</p>
        <ul className="stops">{workflows.filter((w) => w.version > 0).map((w) => {
          const s = schedules.find((x) => x.workflowId === w.id);
          return (
            <li key={w.id}>
              <div><h2><a {...linkTo(`/workflows/${w.id}`)}>{w.name}</a></h2>
                <p>{s?.enabled ? <><code>{s.cron}</code> Next run {when(s.nextAt)}</> : s ? <><code>{s.cron}</code> Paused</> : "No schedule"}</p>
                {s?.lastRunId && <p className="quiet">Last started <a {...linkTo(`/runs/${s.lastRunId}`)}>{when(s.lastAt!)}</a></p>}{s?.lastProblem && <p className="error-line">{s.lastProblem}</p>}</div>
              {can(role, "edit") && <div className="row">{s && <button className="btn small" onClick={() => void act("PUT", `/api/workflows/${w.id}/schedule`, { cron: s.cron, enabled: !s.enabled })}>{s.enabled ? "Pause" : "Resume"}</button>}<button className="btn small" onClick={() => setEdit(w.id)}>{s ? "Change" : "Add schedule"}</button></div>}
            </li>
          );
        })}</ul>
        {edit && <ScheduleDialog workflowId={edit} was={schedules.find((s) => s.workflowId === edit)} onClose={() => setEdit(null)} />}
      </div>
    </Shell>
  );
}
const PRESETS: [string, string][] = [["* * * * *", "Every minute"], ["*/15 * * * *", "Every 15 minutes"], ["0 9 * * 1-5", "Weekdays at 09:00"], ["0 6 1 * *", "First of the month"]];
export function ScheduleDialog({ workflowId, was, onClose }: { workflowId: string; was: ScheduleRecord | undefined; onClose: () => void }) {
  const [cron, setCron] = useState(was?.cron ?? "* * * * *");
  const next: number[] = [];
  for (let t: number | null = Date.now(); next.length < 3;) { t = nextFire(cron, t); if (t === null) break; next.push(t); }
  return (
    <Dialog title="Schedule" onClose={onClose}>
      <form className="form" onSubmit={async (e) => { e.preventDefault(); if (await act("PUT", `/api/workflows/${workflowId}/schedule`, { cron, enabled: true })) { say("Schedule saved"); onClose(); } }}>
        <div className="row">{PRESETS.map(([c, n]) => <button type="button" key={c} className="btn small" aria-pressed={cron === c} onClick={() => setCron(c)}>{n}</button>)}</div>
        <Field label="Minute, hour, day, month, weekday (UTC)" error={next.length ? undefined : "This is not a valid schedule"}><input className="mono" value={cron} onChange={(e) => setCron(e.target.value)} /></Field>
        {next.length > 0 && <p className="quiet">Next: {next.map(when).join("; ")}</p>}
        <button className="btn signal" disabled={!next.length}>Save schedule</button>
      </form>
    </Dialog>
  );
}
