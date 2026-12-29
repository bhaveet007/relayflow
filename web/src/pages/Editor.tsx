import { useEffect, useMemo, useRef, useState } from "react";
import { can } from "../../../core/api.ts";
import { KIND_LABEL, PORTS, diff, makeStep, portLabel, readablePaths, validate, wouldLoop, type Problem } from "../../../core/graph.ts";
import { ACTIONS, findAction } from "../../../core/sandbox.ts";
import type { Definition, JsonObject, Port, StepDef, StepKind, VersionRecord, WorkflowRecord } from "../../../core/types.ts";
import { act, api, say, useApp } from "../app-state.ts";
import { Board } from "../board/Board.tsx";
import { GRID, snap } from "../board/geometry.ts";
import { money, when } from "../parts/describe.ts";
import { Icon, KIND_ICON } from "../parts/icons.tsx";
import { Shell } from "../parts/Shell.tsx";
import { Dialog, Empty, Field } from "../parts/ui.tsx";
import { go, linkTo } from "../router.ts";
import { startRun } from "../run-actions.ts";
import { ScheduleDialog } from "./Lists.tsx";

const KINDS: StepKind[] = ["http", "ai", "condition", "approval", "transform", "delay", "trigger"];

export function hintOf(s: StepDef): string {
  switch (s.kind) {
    case "trigger": return { webhook: "On a webhook", form: "On a form", email: "On an email", schedule: "On a schedule" }[s.config.via];
    case "condition": return s.config.expression;
    case "http": return s.config.target === "sandbox" ? (findAction(s.config.action)?.service ?? "Choose an action") : `${s.config.method} ${s.config.url}`;
    case "transform": return Object.keys(s.config.fields).join(", ");
    case "ai": return { classify: "Pick a label", extract: "Pull out fields", draft: "Write a draft" }[s.config.task];
    case "approval": return s.config.expiresMs ? "Has a deadline" : "Waits for an Approver";
    case "delay": return `${s.config.ms / 1000} seconds`;
  }
}

export function EditorPage({ id }: { id: string }) {
  const w = useApp((s) => s.data!.workflows.find((x) => x.id === id));
  if (!w) return <Shell><Empty title="This workflow does not exist" action={<a className="btn" {...linkTo("/workflows")}>See all workflows</a>} /></Shell>;
  return <Editor w={w} />;
}

function Editor({ w }: { w: WorkflowRecord }) {
  const role = useApp((s) => s.role)!;
  const schedule = useApp((s) => s.data!.schedules.find((x) => x.workflowId === w.id));
  const mayEdit = can(role, "edit");
  const [def, setDef] = useState(w.draft);
  const [selected, setSelected] = useState<string | null>(null);
  const [past, setPast] = useState<Definition[]>([]);
  const [future, setFuture] = useState<Definition[]>([]);
  const [save, setSave] = useState<"saved" | "saving" | "stuck">("saved");
  const [open, setOpen] = useState<"versions" | "schedule" | "input" | "problems" | null>(null);
  const [published, setPublished] = useState<Definition | null>(null);
  const [adding, setAdding] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const viewRef = useRef<{ centre(): [number, number]; refit(): void } | null>(null);
  const rev = useRef(w.draftRev);
  const dirty = useRef<Definition | null>(null);
  const flight = useRef<Promise<unknown> | null>(null);
  const mark = useRef<{ tag: string; at: number }>({ tag: "", at: 0 });

  useEffect(() => { api<VersionRecord[]>("GET", `/api/workflows/${w.id}/versions`).then((v) => setPublished(v[0]?.definition ?? null)).catch(() => {}); }, [w.id, w.version]);
  // Someone else saved: take their copy, unless there are changes here still on the way.
  useEffect(() => { if (w.draftRev > rev.current && !dirty.current && !flight.current) { rev.current = w.draftRev; setDef(w.draft); } }, [w]);

  const flush = async (): Promise<void> => {
    if (flight.current) { await flight.current; return flush(); }
    const next = dirty.current;
    if (!next) return;
    dirty.current = null;
    setSave("saving");
    const p = act<WorkflowRecord>("PUT", `/api/workflows/${w.id}/draft`, { rev: rev.current, draft: next });
    flight.current = p;
    const r = await p;
    flight.current = null;
    if (r) { rev.current = r.draftRev; if (!dirty.current) setSave("saved"); } else setSave("stuck");
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => {
    if (!dirty.current) return;
    const t = setTimeout(() => void flushRef.current(), 400);
    return () => clearTimeout(t);
  }, [def]);
  useEffect(() => () => void flushRef.current(), []);

  /** `tag` groups quick edits of one kind, such as typing, into a single undo step. */
  const change = (next: Definition, tag = "") => {
    const now = Date.now();
    if (!tag || mark.current.tag !== tag || now - mark.current.at > 1500) setPast((p) => [...p.slice(-60), def]);
    mark.current = { tag, at: now };
    setFuture([]);
    dirty.current = next;
    setSave("saving");
    setDef(next);
  };
  const jump = (from: Definition[], setFrom: (d: Definition[]) => void, setTo: (f: (d: Definition[]) => Definition[]) => void) => {
    const d = from.at(-1);
    if (!d) return;
    setFrom(from.slice(0, -1));
    setTo((l) => [...l, def]);
    setEpoch((n) => n + 1);
    dirty.current = d;
    mark.current = { tag: "", at: 0 };
    setSave("saving");
    setDef(d);
  };
  const undo = () => jump(past, setPast, setFuture);
  const redo = () => jump(future, setFuture, setPast);

  const problems = useMemo(() => validate(def), [def]);
  const errors = problems.filter((p) => p.level === "error");
  const changes = useMemo(() => (published ? diff(published, def) : ["Not published yet"]), [published, def]);
  const fresh = w.version > 0 && changes.length === 0;
  const step = def.steps.find((s) => s.id === selected);

  const patch = (id: string, f: (s: StepDef) => StepDef, tag = "") => change({ ...def, steps: def.steps.map((s) => (s.id === id ? f(s) : s)) }, tag && `${tag}:${id}`);
  const add = (kind: StepKind, at?: [number, number]) => {
    if (kind === "trigger" && def.steps.some((s) => s.kind === "trigger")) { say("A workflow has one trigger, and this one already has it"); return; }
    const base = { http: "call", ai: "ai", condition: "check", approval: "approval", transform: "shape", delay: "wait", trigger: "start" }[kind];
    let id = base;
    for (let n = 2; def.steps.some((s) => s.id === id); n++) id = `${base}${n}`;
    let [x, y] = at ?? viewRef.current?.centre() ?? [0, 0];
    if (!at) { x = snap(x - 108); y = snap(y - 44); }
    // Added from a selected step: place it next in line and link it.
    const from = !at && step && kind !== "trigger" ? step : null;
    const port = from ? PORTS[from.kind].find((p) => !def.edges.some((e) => e.from === from.id && e.port === p)) ?? PORTS[from.kind][0]! : null;
    if (from) { x = from.x + 288; y = from.y; }
    while (def.steps.some((s) => Math.abs(s.x - x) < 200 && Math.abs(s.y - y) < 90)) y += GRID * 5;
    const s = makeStep(kind, id, x, y);
    change({ ...def, steps: [...def.steps, s], edges: from && port ? [...def.edges, { id: `${from.id}.${port}-${id}`, from: from.id, port, to: id }] : def.edges });
    setSelected(id);
    setAdding(false);
  };
  const remove = (id: string) => { change({ ...def, steps: def.steps.filter((s) => s.id !== id), edges: def.edges.filter((e) => e.from !== id && e.to !== id) }); setSelected(null); };
  const connect = (from: string, port: Port, to: string) => {
    const eid = `${from}.${port}-${to}`;
    if (def.steps.find((s) => s.id === to)?.kind === "trigger") { say("Nothing can lead into the trigger", true); return; }
    if (def.edges.some((e) => e.id === eid)) return;
    if (wouldLoop(def, from, to)) { say("That link would make a loop", true); return; }
    change({ ...def, edges: [...def.edges, { id: eid, from, port, to }] });
  };

  const publish = async (quiet = false) => {
    if (errors.length) { setOpen("problems"); return false; }
    await flush();
    const r = await act<WorkflowRecord>("POST", `/api/workflows/${w.id}/publish`, { note: "" });
    if (r && !quiet) say(`Published as version ${r.version}`);
    return !!r;
  };
  const run = async (input?: JsonObject) => {
    if (!fresh && !(await publish(true))) return;
    await startRun(w.id, input ? { input } : {});
  };

  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (!mayEdit || !(e.ctrlKey || e.metaKey) || (e.target as HTMLElement).matches("input, textarea, select")) return;
      if (e.key.toLowerCase() === "z") { e.preventDefault(); (e.shiftKey ? redo : undo)(); }
      if (e.key.toLowerCase() === "y") { e.preventDefault(); redo(); }
    };
    addEventListener("keydown", f);
    return () => removeEventListener("keydown", f);
  });

  return (
    <Shell fill>
      <div className="edit-page">
        <div className="page-bar">
          <div className="page-title">
            <a {...linkTo("/workflows")} className="crumb">Workflows</a>
            <NameBox w={w} may={mayEdit} rev={rev} before={flush} />
            <span className="quiet hide-s">{!mayEdit ? `Version ${w.version}. Only a Builder can change it` : save === "saved" ? (fresh ? `Version ${w.version}, saved` : "Draft saved") : save === "saving" ? "Saving…" : "Not saved"}</span>
          </div>
          <div className="actions">
            {mayEdit && <>
              <button className="icon-btn" onClick={undo} disabled={!past.length} aria-label="Undo">{Icon.undo}</button>
              <button className="icon-btn" onClick={redo} disabled={!future.length} aria-label="Redo">{Icon.redo}</button>
              {problems.length > 0 && <button className={`btn${errors.length ? " bad" : ""}`} onClick={() => setOpen("problems")}>{errors.length ? `${errors.length} to fix` : `${problems.length} note${problems.length > 1 ? "s" : ""}`}</button>}
            </>}
            <button className="btn" onClick={() => setOpen("versions")}>Versions</button>
            {mayEdit && <>
              <button className="btn" onClick={() => setOpen("schedule")} disabled={!w.version}>{schedule?.enabled ? "Scheduled" : "Schedule"}</button>
              {!fresh && <button className="btn" onClick={() => void publish()}>Publish</button>}
              <button className="btn" onClick={() => setOpen("input")}>Edit input</button>
              <button className="btn signal" onClick={() => void run()}>{fresh ? "Run" : "Publish and run"}</button>
            </>}
          </div>
        </div>
        <div className={`edit-grid${mayEdit ? "" : " readonly"}`}>
          {mayEdit && (
            <div className={`palette${adding ? " open" : ""}`} aria-label="Steps to add">
              <h2>Add a step</h2>
              {KINDS.map((k) => <button key={k} draggable onDragStart={(e) => { e.dataTransfer.setData("text/x-step", k); e.dataTransfer.effectAllowed = "copy"; }} onClick={() => add(k)}>{KIND_ICON[k]}{KIND_LABEL[k]}</button>)}
              <p>Drag onto the drawing, or click to add after the selected step.</p>
            </div>
          )}
          <Board def={def} label={`Drawing of ${w.name}`} selected={selected} onSelect={(s) => { setSelected(s); setAdding(false); }} summary={hintOf} viewRef={viewRef}
            problems={new Set(errors.flatMap((p) => (p.stepId ? [p.stepId] : [])))}
            {...(mayEdit ? { edit: { connect, remove, removeEdge: (e) => change({ ...def, edges: def.edges.filter((x) => x.id !== e) }), drop: (k, x, y) => add(k, [x, y]),
              move: (sid, x, y, done) => { patch(sid, (s) => ({ ...s, x, y }), "move"); if (done) mark.current = { tag: "", at: 0 }; } } } : {})}
            title={<><div><b>Title</b>{w.name}</div><div><b>Rev</b>{w.version || "0"}{fresh ? "" : "+"}</div><div><b>Steps</b>{def.steps.length}</div></>} />
          {mayEdit && <button className="btn signal add-fab" onClick={() => setAdding(!adding)}>{adding ? "Close" : "Add a step"}</button>}
          <div className="side inspector">
            {step
              ? <Inspector key={`${step.id}/${epoch}`} def={def} step={step} problems={problems.filter((p) => p.stepId === step.id)} may={mayEdit} patch={(f, tag) => patch(step.id, f, tag)} connect={connect} setDef={change} remove={() => remove(step.id)} />
              : <Settings key={epoch} w={w} def={def} may={mayEdit} change={change} changes={changes} fresh={fresh} pick={setSelected} />}
          </div>
        </div>
      </div>
      {open === "versions" && <Versions w={w} may={mayEdit} onClose={() => setOpen(null)} restore={(d, n) => { change(d); setSelected(null); setOpen(null); say(`Version ${n} is now your draft`); }} />}
      {open === "schedule" && <ScheduleDialog workflowId={w.id} was={schedule} onClose={() => setOpen(null)} />}
      {open === "input" && <InputDialog def={def} onClose={() => setOpen(null)} run={(i) => { setOpen(null); void run(i); }} />}
      {open === "problems" && (
        <Dialog title={errors.length ? "Fix these before publishing" : "Worth a look"} onClose={() => setOpen(null)}>
          <ul className="problems">{problems.map((p, i) => <li key={i} className={p.level}><button onClick={() => { setSelected(p.stepId); setOpen(null); }}><b>{def.steps.find((s) => s.id === p.stepId)?.name ?? "Workflow"}</b>{p.message}</button></li>)}</ul>
        </Dialog>
      )}
    </Shell>
  );
}

function NameBox({ w, may, rev, before }: { w: WorkflowRecord; may: boolean; rev: { current: number }; before: () => Promise<void> }) {
  const [name, setName] = useState(w.name);
  if (!may) return <h1>{w.name}</h1>;
  const save = async () => {
    if (name.trim() === w.name) return;
    await before();
    const r = await act<WorkflowRecord>("PUT", `/api/workflows/${w.id}/draft`, { rev: rev.current, name });
    if (r) { rev.current = r.draftRev; setName(r.name); }
  };
  return <h1><input className="name-box" aria-label="Workflow name" value={name} maxLength={80} size={Math.max(8, name.length)} onChange={(e) => setName(e.target.value)} onBlur={() => void save()} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} /></h1>;
}

function Settings(p: { w: WorkflowRecord; def: Definition; may: boolean; change: (d: Definition, tag?: string) => void; changes: string[]; fresh: boolean; pick: (id: string) => void }) {
  const { def, may, change } = p;
  const [limit, setLimit] = useState((def.aiLimitMicros / 1e6).toFixed(4));
  const removeAll = async () => { if (await act("DELETE", `/api/workflows/${p.w.id}`)) { say(`${p.w.name} was deleted`); go("/workflows"); } };
  return (
    <div className="form">
      <h2>Workflow settings</h2>
      <p className="quiet">Select a step to change it.</p>
      <fieldset disabled={!may}>
        <Field label="When a step runs out of tries" hint={def.onFailure === "undo" ? "Refunds, bills and other calls marked as undoable are reversed, last one first." : "The run stops, keeps its finished steps and waits under Stopped."}>
          <select value={def.onFailure} onChange={(e) => change({ ...def, onFailure: e.target.value as Definition["onFailure"] })}><option value="park">Stop and wait for a person</option><option value="undo">Undo the finished steps</option></select>
        </Field>
        <Field label="Most the AI steps of one run may cost, in dollars" hint="Checked before each call, using the most that call could cost.">
          <input inputMode="decimal" value={limit} onChange={(e) => { setLimit(e.target.value); const n = Number(e.target.value); if (e.target.value && n >= 0 && n <= 1000) change({ ...def, aiLimitMicros: Math.round(n * 1e6) }, "limit"); }} />
        </Field>
      </fieldset>
      {!p.fresh && p.w.version > 0 && <><h3>Changed since version {p.w.version}</h3><ul className="plain">{p.changes.map((c) => <li key={c}>{c}</li>)}</ul></>}
      <h3>Steps</h3>
      <ol className="outline">{def.steps.map((s) => <li key={s.id}><button onClick={() => p.pick(s.id)}>{KIND_ICON[s.kind]}<span>{s.name}</span></button></li>)}</ol>
      {may && !p.w.sample && <button className="btn small" onClick={() => void removeAll()}>Delete workflow</button>}
    </div>
  );
}

type Patch = (f: (s: StepDef) => StepDef, tag?: string) => void;
function Inspector(p: { def: Definition; step: StepDef; problems: Problem[]; may: boolean; patch: Patch; connect: (f: string, port: Port, t: string) => void; setDef: (d: Definition) => void; remove: () => void }) {
  const { def, step: s, patch } = p;
  const ai = useApp((x) => x.data!.ai);
  const err = (field: string) => p.problems.find((x) => x.field === field && x.level === "error")?.message;
  const cfg = (c: object, tag = "") => patch((x) => ({ ...x, config: { ...x.config, ...c } }) as StepDef, tag);
  const paths = useMemo(() => readablePaths(def, s.id), [def, s.id]);
  const notes = p.problems.filter((x) => x.field === "links");
  return (
    <div className="form">
      <p className="kind-line">{KIND_ICON[s.kind]}{KIND_LABEL[s.kind]}<code>{s.id}</code></p>
      {notes.map((n) => <p key={n.message} className={n.level === "error" ? "error-line" : "quiet"}>{n.message}</p>)}
      <fieldset disabled={!p.may}>
        <Field label="Name" error={err("name")}><input value={s.name} maxLength={80} onChange={(e) => patch((x) => ({ ...x, name: e.target.value }), "name")} /></Field>

        {s.kind === "trigger" && <>
          <Field label="Starts on"><select value={s.config.via} onChange={(e) => cfg({ via: e.target.value })}><option value="webhook">A webhook</option><option value="form">A form</option><option value="email">An email</option><option value="schedule">A schedule</option></select></Field>
          <JsonField label="Sample input" value={s.config.sample} onChange={(sample) => cfg({ sample }, "sample")} />
        </>}

        {s.kind === "condition" && <Field label="Go to “yes” when" error={err("expression")}><textarea className="mono" rows={3} value={s.config.expression} onChange={(e) => cfg({ expression: e.target.value }, "expr")} /></Field>}

        {s.kind === "transform" && <Rows label="Fields to make" value={s.config.fields} error={(k) => err(`fields.${k}`)} top={err("fields")} onChange={(fields) => cfg({ fields }, "fields")} />}

        {s.kind === "http" && <>
          <Field label="Call"><select value={s.config.target} onChange={(e) => cfg({ target: e.target.value })}><option value="sandbox">A practice service</option><option value="url">A web address (server version)</option></select></Field>
          {s.config.target === "sandbox" ? (
            <Field label="Action" error={err("action")}><select value={s.config.action} onChange={(e) => { const a = findAction(e.target.value)!; cfg({ action: a.id, body: a.body, undo: !!a.undo }); }}>
              {[...new Set(ACTIONS.map((a) => a.service))].map((g) => <optgroup key={g} label={g}>{ACTIONS.filter((a) => a.service === g).map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}</optgroup>)}
            </select></Field>
          ) : <>
            <Field label="Method"><select value={s.config.method} onChange={(e) => cfg({ method: e.target.value })}>{["GET", "POST", "PUT", "PATCH", "DELETE"].map((m) => <option key={m}>{m}</option>)}</select></Field>
            <Field label="Address" error={err("url")} hint="Runs in the server version only, and only for hosts on its allow list."><input className="mono" value={s.config.url} placeholder="https://" onChange={(e) => cfg({ url: e.target.value }, "url")} /></Field>
          </>}
          <Rows label="Data to send" value={s.config.body} error={(k) => err(`body.${k}`)} onChange={(body) => cfg({ body }, "body")} />
          {(s.config.target === "url" || findAction(s.config.action)?.undo) && <label className="check"><input type="checkbox" checked={s.config.undo} onChange={(e) => cfg({ undo: e.target.checked })} />If the run is undone: {s.config.target === "url" ? "call another address" : findAction(s.config.action)!.undo!.toLowerCase()}</label>}
          {s.config.target === "sandbox" && !findAction(s.config.action)?.undo && findAction(s.config.action)?.writes && <p className="quiet">This cannot be undone once it is sent.</p>}
          {s.config.target === "url" && s.config.undo && <Field label="Address that reverses it" error={err("undoUrl")}><input className="mono" value={s.config.undoUrl} onChange={(e) => cfg({ undoUrl: e.target.value }, "undoUrl")} /></Field>}
        </>}

        {s.kind === "ai" && <>
          <p className="tag-line">{ai.label}</p>
          <Field label="Job"><select value={s.config.task} onChange={(e) => cfg({ task: e.target.value })}><option value="classify">Pick a label</option><option value="extract">Pull out fields</option><option value="draft">Write a draft</option></select></Field>
          <Field label="Instructions"><textarea rows={2} value={s.config.instructions} onChange={(e) => cfg({ instructions: e.target.value }, "ins")} /></Field>
          <Field label="Text to read" error={err("input")}><textarea className="mono" rows={2} value={s.config.input} onChange={(e) => cfg({ input: e.target.value }, "input")} /></Field>
          {s.config.task === "classify" && <Rows label="Labels and their hint words" value={Object.fromEntries(s.config.labels.map((l) => [l.name, l.hints]))} top={err("labels")} onChange={(m) => cfg({ labels: Object.entries(m).map(([name, hints]) => ({ name, hints })) }, "labels")} />}
          {s.config.task === "extract" && <Rows label="Fields and their type" value={Object.fromEntries(s.config.fields.map((f) => [f.name, f.type]))} top={err("fields")} options={["text", "number", "date", "email"]} onChange={(m) => cfg({ fields: Object.entries(m).map(([name, type]) => ({ name, type: type || "text" })) }, "aifields")} />}
        </>}

        {s.kind === "approval" && <>
          <Field label="Question" error={err("question")}><input value={s.config.question} onChange={(e) => cfg({ question: e.target.value }, "q")} /></Field>
          <Rows label="What the Approver sees" value={s.config.details} error={(k) => err(`details.${k}`)} onChange={(details) => cfg({ details }, "details")} />
          <Num label="Decline after this many seconds" hint="0 waits for ever." value={s.config.expiresMs / 1000} min={0} max={2592000} onChange={(n) => cfg({ expiresMs: n * 1000 }, "exp")} />
        </>}

        {s.kind === "delay" && <Num label="Seconds to wait" value={s.config.ms / 1000} min={0} max={2592000} onChange={(n) => cfg({ ms: n * 1000 }, "ms")} />}

        {paths.length > 0 && s.kind !== "trigger" && s.kind !== "delay" && <details className="reads"><summary>Values you can use here</summary><p>{paths.map((x) => <button type="button" key={x} onClick={() => { void navigator.clipboard?.writeText(["condition", "transform"].includes(s.kind) ? x : `{{ ${x} }}`).then(() => say("Copied"), () => {}); }}>{x}</button>)}</p></details>}

        {PORTS[s.kind].map((port) => {
          const links = def.edges.filter((e) => e.from === s.id && e.port === port);
          const free = def.steps.filter((t) => t.kind !== "trigger" && !links.some((l) => l.to === t.id) && !wouldLoop(def, s.id, t.id));
          return (
            <div key={port} className="field"><span className="field-label">{port === "out" ? "Then go to" : `If ${portLabel(s.kind, port)}, go to`}</span>
              <ul className="links">{links.map((l) => <li key={l.id}>{def.steps.find((t) => t.id === l.to)?.name}<button type="button" className="icon-btn" aria-label="Remove this link" onClick={() => p.setDef({ ...def, edges: def.edges.filter((e) => e.id !== l.id) })}>{Icon.close}</button></li>)}</ul>
              {free.length > 0 && p.may && <select aria-label="Add a link" value="" onChange={(e) => p.connect(s.id, port, e.target.value)}><option value="">Link to a step</option>{free.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>}
            </div>
          );
        })}

        {!["trigger", "approval", "delay"].includes(s.kind) && <details className="reads"><summary>Time limit and retries</summary>
          <Num label="Give up on a try after, seconds" value={s.timeoutMs / 1000} min={0.5} max={600} onChange={(n) => patch((x) => ({ ...x, timeoutMs: n * 1000 }), "to")} />
          <Num label="Tries before stopping" value={s.retry.maxAttempts} min={1} max={20} onChange={(n) => patch((x) => ({ ...x, retry: { ...x.retry, maxAttempts: Math.round(n) } }), "ma")} />
          <Num label="First wait between tries, seconds" hint={`Then ${s.retry.factor} times longer each time, up to ${s.retry.maxMs / 1000} seconds.`} value={s.retry.baseMs / 1000} min={0} max={3600} onChange={(n) => patch((x) => ({ ...x, retry: { ...x.retry, baseMs: n * 1000 } }), "ba")} />
        </details>}
        {p.may && <button type="button" className="btn small" onClick={p.remove}>Remove step</button>}
      </fieldset>
    </div>
  );
}

function Num(p: { label: string; hint?: string; value: number; min: number; max: number; onChange: (n: number) => void }) {
  const [text, setText] = useState(String(p.value));
  const n = Number(text);
  const ok = text.trim() !== "" && n >= p.min && n <= p.max;
  return <Field label={p.label} {...(p.hint ? { hint: p.hint } : {})} error={ok ? undefined : `Use a number from ${p.min} to ${p.max}`}><input inputMode="decimal" value={text} onChange={(e) => { setText(e.target.value); const v = Number(e.target.value); if (e.target.value.trim() && v >= p.min && v <= p.max) p.onChange(v); }} /></Field>;
}

/** Name and value pairs. Rows are kept locally so a half-typed name never drops data. */
function Rows(p: { label: string; value: Record<string, string>; onChange: (v: Record<string, string>) => void; error?: (k: string) => string | undefined; top?: string | undefined; options?: string[] }) {
  const [rows, setRows] = useState(() => Object.entries(p.value));
  const sent = useRef(JSON.stringify(p.value));
  useEffect(() => { const v = JSON.stringify(p.value); if (v !== sent.current) { sent.current = v; setRows(Object.entries(p.value)); } }, [p.value]);
  const set = (r: [string, string][]) => {
    setRows(r);
    const v = Object.fromEntries(r.filter(([k]) => k.trim()));
    sent.current = JSON.stringify(v);
    p.onChange(v);
  };
  return (
    <div className="field"><span className="field-label">{p.label}</span>
      {p.top && <span className="field-error">{p.top}</span>}
      {rows.map(([k, v], i) => (
        <div className="pair" key={i}>
          <input className="mono" aria-label="Name" value={k} placeholder="name" onChange={(e) => set(rows.map((r, j) => (j === i ? [e.target.value, r[1]] : r)))} />
          {p.options ? <select aria-label="Type" value={v} onChange={(e) => set(rows.map((r, j) => (j === i ? [r[0], e.target.value] : r)))}>{p.options.map((o) => <option key={o}>{o}</option>)}</select>
            : <input className="mono" aria-label={`Value of ${k}`} value={v} onChange={(e) => set(rows.map((r, j) => (j === i ? [r[0], e.target.value] : r)))} />}
          <button type="button" className="icon-btn" aria-label={`Remove ${k}`} onClick={() => set(rows.filter((_, j) => j !== i))}>{Icon.close}</button>
          {p.error?.(k) && <span className="field-error">{p.error(k)}</span>}
        </div>
      ))}
      <button type="button" className="text-btn" onClick={() => setRows([...rows, ["", p.options?.[0] ?? ""]])}>Add a row</button>
    </div>
  );
}

function JsonField({ label, value, onChange }: { label: string; value: JsonObject; onChange: (v: JsonObject) => void }) {
  const [text, setText] = useState(() => JSON.stringify(value, null, 2));
  const [bad, setBad] = useState(false);
  return <Field label={label} error={bad ? "This is not a valid JSON object" : undefined}><textarea className="mono" rows={9} spellCheck={false} value={text} onChange={(e) => {
    setText(e.target.value);
    try { const v = JSON.parse(e.target.value) as JsonObject; if (typeof v !== "object" || v === null || Array.isArray(v)) throw 0; setBad(false); onChange(v); } catch { setBad(true); }
  }} /></Field>;
}

function InputDialog({ def, run, onClose }: { def: Definition; run: (i: JsonObject) => void; onClose: () => void }) {
  const t = def.steps.find((s) => s.kind === "trigger");
  const sample = t?.kind === "trigger" ? t.config.sample : {};
  const [v, setV] = useState<JsonObject>(sample);
  return (
    <Dialog title="Run with your own input" onClose={onClose}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); run(v); }}>
        {Object.entries(sample).filter(([, x]) => typeof x === "string" || typeof x === "number").map(([k, x]) => (
          <Field key={k} label={k}>{typeof x === "string" && x.length > 60
            ? <textarea rows={4} value={String(v[k] ?? "")} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
            : <input inputMode={typeof x === "number" ? "decimal" : "text"} value={String(v[k] ?? "")} onChange={(e) => setV({ ...v, [k]: typeof x === "number" && e.target.value.trim() && !e.target.value.endsWith(".") && !Number.isNaN(Number(e.target.value)) ? Number(e.target.value) : e.target.value })} />}</Field>
        ))}
        <button className="btn signal">Run</button>
      </form>
    </Dialog>
  );
}

function Versions({ w, may, restore, onClose }: { w: WorkflowRecord; may: boolean; restore: (d: Definition, n: number) => void; onClose: () => void }) {
  const [list, setList] = useState<(VersionRecord & { changes: string[] })[] | null>(null);
  useEffect(() => { void act<(VersionRecord & { changes: string[] })[]>("GET", `/api/workflows/${w.id}/versions`).then((l) => setList(l ?? [])); }, [w.id, w.version]);
  return (
    <Dialog title="Versions" onClose={onClose}>
      <p className="quiet">A run keeps the version it started with, even after you publish a new one.</p>
      {!list ? <p className="quiet">Loading…</p> : !list.length ? <p className="quiet">Nothing is published yet.</p> : (
        <ol className="versions">{list.map((v) => (
          <li key={v.version}><div><b>Version {v.version}</b> <span className="quiet">{when(v.publishedAt)} by {v.publishedBy}</span>
            {v.changes.length > 0 ? <ul className="plain">{v.changes.map((c) => <li key={c}>{c}</li>)}</ul> : <p className="quiet">{v.version === 1 ? "First version" : "No changes"}</p>}
            <p className="quiet">{v.definition.steps.length} steps, AI limit {money(v.definition.aiLimitMicros)}</p></div>
            {may && <button className="btn small" onClick={() => restore(v.definition, v.version)}>Use as draft</button>}</li>
        ))}</ol>
      )}
    </Dialog>
  );
}
