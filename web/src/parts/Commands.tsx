import { useMemo, useState } from "react";
import { act, getState, killBusyWorker, openGuide, setTheme, useApp } from "../app-state.ts";
import { go } from "../router.ts";
import { startRun } from "../run-actions.ts";
import { become } from "./Shell.tsx";
import { Dialog } from "./ui.tsx";

export function Commands({ onClose }: { onClose: () => void }) {
  const data = useApp((s) => s.data)!;
  const role = useApp((s) => s.role);
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const list = useMemo(() => {
    const l: { name: string; run: () => unknown }[] = [];
    if (role === "builder") for (const w of data.workflows) if (w.version) l.push({ name: `Run ${w.name}`, run: () => startRun(w.id) });
    for (const w of data.workflows) l.push({ name: `Open ${w.name}`, run: () => go(`/workflows/${w.id}`) });
    if (role === "builder") {
      l.push({ name: "Kill the busy worker", run: () => killBusyWorker() });
      l.push({ name: "Start all workers", run: () => Promise.all([1, 2].map((n) => act("POST", `/api/workers/worker-${n}/start`))) });
    }
    for (const [name, to] of [["Workflows", "/workflows"], ["Runs", "/runs"], ["Approvals", "/approvals"], ["Stopped runs", "/stopped"], ["Schedules", "/schedules"]] as const) l.push({ name: `Go to ${name}`, run: () => go(to) });
    for (const r of data.runs.slice(0, 12)) l.push({ name: `Open run ${r.number}, ${r.workflowName}`, run: () => go(`/runs/${r.id}`) });
    for (const r of ["builder", "approver", "viewer"] as const) if (r !== role) l.push({ name: `Continue as ${r[0]!.toUpperCase()}${r.slice(1)}`, run: () => become(r) });
    l.push({ name: "Switch between light and dark", run: () => setTheme(getState().theme === "dark" ? "light" : "dark") }, { name: "Open the guided tour", run: () => openGuide(true) });
    return l;
  }, [data, role]);
  const found = list.filter((c) => q.toLowerCase().split(/\s+/).every((w) => c.name.toLowerCase().includes(w))).slice(0, 9);
  const pick = (i: number) => { const c = found[i]; if (c) { onClose(); void c.run(); } };
  return (
    <Dialog title="Search and commands" onClose={onClose}>
      <input autoFocus className="cmd-input" value={q} placeholder="Type to search" aria-label="Search" role="combobox" aria-expanded="true" aria-controls="cmd-list" aria-activedescendant={`cmd-${at}`}
        onChange={(e) => { setQ(e.target.value); setAt(0); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setAt((i) => (i + (e.key === "ArrowDown" ? 1 : found.length - 1)) % Math.max(1, found.length)); }
          if (e.key === "Enter") { e.preventDefault(); pick(at); }
        }} />
      <ul id="cmd-list" role="listbox" className="cmd-list">
        {found.map((c, i) => <li key={c.name} id={`cmd-${i}`} role="option" aria-selected={i === at} onMouseEnter={() => setAt(i)} onClick={() => pick(i)}>{c.name}</li>)}
        {!found.length && <li className="quiet">Nothing matches “{q}”</li>}
      </ul>
    </Dialog>
  );
}
