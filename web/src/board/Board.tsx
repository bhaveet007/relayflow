import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as RPointer, type ReactNode } from "react";
import { undoKey } from "../../../core/history.ts";
import { KIND_LABEL, PORTS, portLabel } from "../../../core/graph.ts";
import type { Definition, Fault, Port, RunState, StepDef, StepKind, TaskState, WorkerView } from "../../../core/types.ts";
import { KIND_ICON, Icon } from "../parts/icons.tsx";
import { H, W, GRID, clampZoom, edgePath, fit, inPoint, outPoint, outY, outline, route, snap, type View } from "./geometry.ts";

export interface BoardProps {
  def: Definition;
  label: string;
  state?: RunState | null;
  workers?: WorkerView[];
  runId?: string;
  faults?: Fault[];
  problems?: Set<string>;
  selected?: string | null;
  onSelect?: (id: string | null) => void;
  edit?: {
    move(id: string, x: number, y: number, done: boolean): void;
    connect(from: string, port: Port, to: string): void;
    remove(id: string): void;
    removeEdge(id: string): void;
    drop(kind: StepKind, x: number, y: number): void;
  };
  title?: ReactNode;
  /** Keep the working step in view when the drawing is larger than the window. */
  follow?: boolean;
  summary?: (s: StepDef) => string;
  frame?: boolean;
  viewRef?: { current: { centre(): [number, number]; refit(): void } | null };
}

const useClock = (on: boolean) => {
  const [now, set] = useState(Date.now);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => set(Date.now()), 100);
    return () => clearInterval(t);
  }, [on]);
  return now;
};
export const useMedia = (q: string) => {
  const [on, set] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const m = matchMedia(q);
    const f = () => set(m.matches);
    m.addEventListener("change", f);
    return () => m.removeEventListener("change", f);
  }, [q]);
  return on;
};

export interface Look { cls: string; text: string }
export function lookOf(state: RunState, step: StepDef, silent: number | null, now: number): Look {
  const t: TaskState = state.tasks[step.id]!;
  const u = state.tasks[undoKey(step.id)];
  if (u) {
    if (u.status === "done") return { cls: "undone", text: "Undone" };
    if (u.status === "dead") return { cls: "dead", text: "Could not undo" };
    if (u.status === "backoff") return { cls: "late", text: `Undo again in ${secs(u.dueAt - now)}` };
    return { cls: "running", text: "Undoing" };
  }
  switch (t.status) {
    case "pending": return { cls: "pending", text: "" };
    case "skipped": return { cls: "skipped", text: "Not needed" };
    case "scheduled": return { cls: "late", text: "Waiting for a worker" };
    case "running": return silent !== null ? { cls: "silent", text: silent > 0 ? `Silent, lease ${secs(silent)}` : "Lease ended" } : { cls: "running", text: `${t.worker}${t.attempt > 1 ? `, try ${t.attempt}` : ""}` };
    case "backoff": return { cls: "late", text: t.dueAt > now ? `Try ${t.attempt + 1} in ${secs(t.dueAt - now)}` : `Try ${t.attempt + 1} next` };
    case "failed": return { cls: "dead", text: "Failed" };
    case "dead": return { cls: "dead", text: t.error?.code === "CANCELLED" ? "Cancelled" : "Stopped" };
    case "waiting": return t.waitFor === "person" ? { cls: "person", text: "Needs an Approver" } : { cls: "late", text: `${secs(t.dueAt - now)} left` };
    case "done": return { cls: "done", text: t.reused ? "Done, repeat ignored" : t.port === "out" ? (t.attempt > 1 ? `Done on try ${t.attempt}` : "Done") : step.kind === "approval" ? (t.port === "yes" ? "Approved" : "Declined") : t.port === "yes" ? "Yes" : "No" };
  }
}
const secs = (ms: number) => `${(Math.max(0, ms) / 1000).toFixed(1)} s`;

const Node = memo(function Node(p: { s: StepDef; n: number; look: Look | null; hint: string; selected: boolean; problem: boolean; fault: boolean; editable: boolean; target: boolean }) {
  const { s, look } = p;
  const ports = PORTS[s.kind];
  return (
    <div
      className={`node k-${s.kind} ${look ? `st-${look.cls}` : "st-plan"}${p.selected ? " is-selected" : ""}${p.target ? " is-target" : ""}`}
      style={{ left: s.x, top: s.y, width: W, height: H }} data-node={s.id} role="button" tabIndex={0} aria-pressed={p.selected}
      aria-label={`${KIND_LABEL[s.kind]}: ${s.name}${look?.text ? `. ${look.text}` : ""}${p.problem ? ". Has a problem" : ""}`}
    >
      <svg className="node-shape" width={W} height={H} aria-hidden="true"><path d={outline(s.kind)} /></svg>
      <div className="node-top"><span className="node-kind">{KIND_ICON[s.kind]}{KIND_LABEL[s.kind]}</span><span className="node-ref">{String(p.n).padStart(2, "0")}</span></div>
      <div className="node-name">{s.name}</div>
      <div className="node-foot">{look?.cls === "done" && Icon.tick}<span>{look ? look.text : p.hint}</span></div>
      {p.problem && <span className="node-flag">Fix</span>}
      {p.fault && <span className="node-flag">Rigged</span>}
      {s.kind !== "trigger" && <i className="port in" style={{ top: H / 2 }} />}
      {ports.map((port) => (
        <span key={port}>
          {port !== "out" && <em className="port-label" style={{ top: outY(s.kind, port) }}>{portLabel(s.kind, port)}</em>}
          <i className={`port out${p.editable ? " live" : ""}`} style={{ top: outY(s.kind, port) }} data-port={port} title={p.editable ? "Drag to another step to link them" : undefined} />
        </span>
      ))}
    </div>
  );
});

type Drag =
  | { t: "pan"; px: number; py: number; v: View; moved: boolean }
  | { t: "node"; id: string; px: number; py: number; x: number; y: number; moved: boolean }
  | { t: "link"; from: string; port: Port }
  | { t: "pinch"; d: number; mx: number; my: number; v: View };

export function Board(p: BoardProps) {
  const { def, state, edit } = p;
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  const [glide, setGlide] = useState(false);
  const [link, setLink] = useState<{ from: string; port: Port; x: number; y: number; over: string | null } | null>(null);
  const [edgeSel, setEdgeSel] = useState<string | null>(null);
  const drag = useRef<Drag | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const touched = useRef(false);
  const defRef = useRef(def);
  defRef.current = def;
  const still = useMedia("(prefers-reduced-motion: reduce)");

  const silentBy = useMemo(() => {
    const m = new Map<string, number>();
    for (const w of p.workers ?? []) if (!w.alive) for (const b of w.busy) if (b.runId === p.runId) m.set(b.key, b.expiresAt);
    return m;
  }, [p.workers, p.runId]);
  const ticking = !!state && Object.values(state.tasks).some((t) => t.status === "backoff" || (t.status === "waiting" && t.waitFor === "timer") || (t.status === "running" && silentBy.has(t.key)));
  const now = useClock(ticking);

  const refit = useCallback((smooth = false) => {
    const el = box.current;
    if (!el || !el.clientWidth) return;
    setGlide(smooth);
    setView(fit(defRef.current, el.clientWidth, el.clientHeight, el.clientWidth < 600 ? 0.72 : 0.45));
  }, []);
  useLayoutEffect(() => {
    const el = box.current!;
    const ro = new ResizeObserver(() => { setSize({ w: el.clientWidth, h: el.clientHeight }); if (!touched.current) refit(); });
    ro.observe(el);
    return () => ro.disconnect();
  }, [refit]);
  const centre = useCallback((): [number, number] => [(size.w / 2 - view.x) / view.k, (size.h / 2 - view.y) / view.k], [size, view]);
  if (p.viewRef) p.viewRef.current = { centre, refit: () => { touched.current = false; refit(true); } };

  const active = state && p.follow ? def.steps.find((s) => ["running", "waiting", "dead", "backoff"].includes(state.tasks[undoKey(s.id)]?.status ?? state.tasks[s.id]!.status))?.id : undefined;
  const reveal = useCallback((id: string | null | undefined) => {
    const s = defRef.current.steps.find((x) => x.id === id);
    const el = box.current;
    if (!s || !el || !el.clientWidth) return;
    setView((v) => {
      const l = s.x * v.k + v.x; const t = s.y * v.k + v.y;
      if (l > 24 && t > 24 && l + W * v.k < el.clientWidth - 24 && t + H * v.k < el.clientHeight - 24) return v;
      setGlide(true);
      return { ...v, x: el.clientWidth / 2 - (s.x + W / 2) * v.k, y: el.clientHeight / 2 - (s.y + H / 2) * v.k };
    });
  }, []);
  useEffect(() => { if (!touched.current) reveal(active); }, [active, size, reveal]);
  // A step added or picked from a list may be off the edge.
  useEffect(() => { if (edit) reveal(p.selected); }, [p.selected, !!edit, reveal]);

  const zoomAt = (mx: number, my: number, f: number) => setView((v) => {
    const k = clampZoom(v.k * f);
    return { k, x: mx - ((mx - v.x) / v.k) * k, y: my - ((my - v.y) / v.k) * k };
  });
  useEffect(() => {
    const el = box.current!;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey && !e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX) && document.documentElement.scrollHeight > innerHeight + 4) return;
      e.preventDefault();
      touched.current = true;
      setGlide(false);
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.006));
      else setView((v) => ({ ...v, x: v.x - (e.shiftKey ? e.deltaY : e.deltaX), y: v.y - (e.shiftKey ? 0 : e.deltaY) }));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  const at = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = box.current!.getBoundingClientRect();
    return [(e.clientX - r.left - view.x) / view.k, (e.clientY - r.top - view.y) / view.k];
  };
  const under = (e: { clientX: number; clientY: number }) => document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-node]")?.dataset.node ?? null;

  const down = (e: RPointer) => {
    if (e.button || (e.target as Element).closest(".board-ui")) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    setGlide(false);
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()] as [{ x: number; y: number }, { x: number; y: number }];
      const r = box.current!.getBoundingClientRect();
      drag.current = { t: "pinch", d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2 - r.left, my: (a.y + b.y) / 2 - r.top, v: view };
      return;
    }
    const el = e.target as Element;
    const id = el.closest<HTMLElement>("[data-node]")?.dataset.node;
    const port = (el as HTMLElement).dataset.port as Port | undefined;
    const edge = (el as SVGElement).dataset.edge;
    if (id && port && edit) {
      const [x, y] = at(e);
      drag.current = { t: "link", from: id, port };
      setLink({ from: id, port, x, y, over: null });
    } else if (id) {
      const s = def.steps.find((x) => x.id === id)!;
      drag.current = { t: "node", id, px: e.clientX, py: e.clientY, x: s.x, y: s.y, moved: false };
    } else {
      setEdgeSel(edge ?? null);
      if (edge) box.current!.focus();
      drag.current = { t: "pan", px: e.clientX, py: e.clientY, v: view, moved: !!edge };
    }
    box.current!.setPointerCapture(e.pointerId);
  };
  const move = (e: RPointer) => {
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const d = drag.current;
    if (!d) return;
    if (d.t === "pinch") {
      const [a, b] = [...pointers.current.values()];
      if (!a || !b) return;
      touched.current = true;
      const k = clampZoom((d.v.k * Math.hypot(a.x - b.x, a.y - b.y)) / d.d);
      const r = box.current!.getBoundingClientRect();
      const mx = (a.x + b.x) / 2 - r.left; const my = (a.y + b.y) / 2 - r.top;
      setView({ k, x: mx - ((d.mx - d.v.x) / d.v.k) * k, y: my - ((d.my - d.v.y) / d.v.k) * k });
    } else if (d.t === "pan") {
      const dx = e.clientX - d.px; const dy = e.clientY - d.py;
      if (Math.abs(dx) + Math.abs(dy) > 4) { d.moved = true; touched.current = true; }
      if (d.moved) setView({ ...d.v, x: d.v.x + dx, y: d.v.y + dy });
    } else if (d.t === "node") {
      const dx = (e.clientX - d.px) / view.k; const dy = (e.clientY - d.py) / view.k;
      if (!d.moved && Math.abs(dx) + Math.abs(dy) < 5) return;
      if (!edit) { drag.current = { t: "pan", px: d.px, py: d.py, v: view, moved: true }; return; }
      d.moved = true;
      edit.move(d.id, snap(d.x + dx), snap(d.y + dy), false);
    } else {
      const [x, y] = at(e);
      const over = under(e);
      setLink({ from: d.from, port: d.port, x, y, over: over && over !== d.from ? over : null });
    }
  };
  const up = (e: RPointer) => {
    pointers.current.delete(e.pointerId);
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.t === "node") {
      const s = def.steps.find((x) => x.id === d.id);
      if (d.moved && s) edit?.move(d.id, s.x, s.y, true);
      else { p.onSelect?.(d.id); setEdgeSel(null); }
    } else if (d.t === "link") {
      const to = under(e);
      setLink(null);
      if (to && to !== d.from) edit?.connect(d.from, d.port, to);
    } else if (d.t === "pan" && !d.moved) p.onSelect?.(null);
  };
  const keys = (e: KeyboardEvent) => {
    const id = (e.target as HTMLElement).dataset.node;
    if (id && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); p.onSelect?.(id); return; }
    if (e.key === "Escape") { p.onSelect?.(null); setEdgeSel(null); return; }
    if (e.key === "+" || e.key === "=" || e.key === "-") { touched.current = true; setGlide(true); zoomAt(size.w / 2, size.h / 2, e.key === "-" ? 0.8 : 1.25); return; }
    if (e.key === "0") { touched.current = false; refit(true); return; }
    if (!edit) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      if (id) edit.remove(id); else if (edgeSel) { edit.removeEdge(edgeSel); setEdgeSel(null); }
      return;
    }
    const step = { ArrowLeft: [-GRID, 0], ArrowRight: [GRID, 0], ArrowUp: [0, -GRID], ArrowDown: [0, GRID] }[e.key];
    const s = def.steps.find((x) => x.id === id);
    if (step && s) { e.preventDefault(); edit.move(s.id, s.x + step[0]!, s.y + step[1]!, true); }
  };

  const paths = useMemo(() => def.edges.map((e) => ({ e, d: edgePath(def, e) })), [def]);
  const grid: CSSProperties = { "--gx": `${view.x}px`, "--gy": `${view.y}px`, "--gs": `${GRID * view.k}px`, "--gl": `${GRID * 5 * view.k}px` } as CSSProperties;

  return (
    <div className={`board${p.frame === false ? "" : " framed"}`}>
      {p.frame !== false && <>
        <div className="zone zone-x" aria-hidden="true">{[1, 2, 3, 4, 5, 6, 7, 8].map((n) => <span key={n}>{n}</span>)}</div>
        <div className="zone zone-y" aria-hidden="true">{["A", "B", "C", "D"].map((n) => <span key={n}>{n}</span>)}</div>
      </>}
      <div
        ref={box} className="board-window" style={grid} tabIndex={0} role="group" aria-label={p.label}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={keys}
        onDragOver={(e) => { if (edit) e.preventDefault(); }}
        onDrop={(e) => { const k = e.dataTransfer.getData("text/x-step") as StepKind; if (!k || !edit) return; e.preventDefault(); const [x, y] = at(e); edit.drop(k, snap(x - W / 2), snap(y - H / 2)); }}
      >
        <div className={`world${glide && !still ? " glide" : ""}`} style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
          <svg className="edges" width="1" height="1" aria-hidden="true">
            {paths.map(({ e, d }) => {
              const from = state?.tasks[e.from]; const to = state?.tasks[e.to];
              const taken = !!from && from.status === "done" && from.port === e.port;
              const toStatus = to ? (state!.tasks[undoKey(e.to)]?.status ?? to.status) : "";
              const flowing = taken && ["scheduled", "running", "backoff", "waiting"].includes(toStatus) && !state!.tasks[undoKey(e.from)];
              const cls = !state ? "plan" : flowing ? "flow" : taken ? "taken" : from && (from.status === "done" || from.status === "skipped") ? "closed" : "idle";
              return (
                <g key={e.id} className={`edge e-${cls}${edgeSel === e.id ? " is-selected" : ""}`}>
                  <path className="edge-hit" d={d} data-edge={edit ? e.id : undefined} />
                  <path className="edge-line" d={d} />
                  {flowing && (still
                    ? <path className="token-still" d={d} pathLength={100} />
                    : toStatus === "waiting" || toStatus === "backoff" || silentBy.has(e.to)
                      ? <Token key="park" d={d} once />
                      : <><Token d={d} delay={0} /><Token d={d} delay={0.45} /></>)}
                </g>
              );
            })}
            {link && (() => {
              const s = def.steps.find((x) => x.id === link.from)!;
              const t = link.over ? def.steps.find((x) => x.id === link.over) : undefined;
              return <path className="edge-new" d={route(outPoint(s, link.port), t ? inPoint(t) : [link.x, link.y], link.port)} />;
            })()}
          </svg>
          {def.steps.map((s, i) => {
            const lease = silentBy.get(s.id) ?? silentBy.get(undoKey(s.id));
            return <Node key={s.id} s={s} n={i + 1} look={state ? lookOf(state, s, lease === undefined ? null : lease - now, now) : null} hint={p.summary?.(s) ?? ""} selected={p.selected === s.id}
              problem={p.problems?.has(s.id) ?? false} fault={p.faults?.some((f) => f.key.replace("~undo", "") === s.id) ?? false} editable={!!edit} target={link?.over === s.id} />;
          })}
        </div>
        {edgeSel && edit && <div className="board-ui edge-tools"><button className="btn small" onClick={() => { edit.removeEdge(edgeSel); setEdgeSel(null); }}>Remove link</button></div>}
        <div className="board-ui zoom" role="group" aria-label="Zoom">
          <button onClick={() => { touched.current = true; setGlide(true); zoomAt(size.w / 2, size.h / 2, 0.8); }} aria-label="Zoom out">−</button>
          <button onClick={() => { touched.current = true; setGlide(true); zoomAt(size.w / 2, size.h / 2, 1.25); }} aria-label="Zoom in">+</button>
          <button onClick={() => { touched.current = false; refit(true); }} aria-label="Fit the drawing">{Icon.fit}</button>
        </div>
        {p.title && <div className="board-ui title-block">{p.title}<div className="tb-scale"><b>Scale</b>{Math.round(view.k * 100)}%</div></div>}
      </div>
    </div>
  );
}

/** A dot that travels the line. Not shown to people who ask for less motion. */
function Token({ d, delay = 0, once = false }: { d: string; delay?: number; once?: boolean }) {
  return (
    <circle r="5" className="token">
      <animateMotion dur={once ? "0.6s" : "0.9s"} begin={`${delay}s`} repeatCount={once ? 1 : "indefinite"} fill="freeze" path={d} />
    </circle>
  );
}
