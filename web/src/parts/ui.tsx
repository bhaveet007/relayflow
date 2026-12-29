import { useEffect, useRef, type ReactNode } from "react";
import type { Json, RunStatus } from "../../../core/types.ts";
import { STATUS } from "./describe.ts";
import { Icon } from "./icons.tsx";

export function Dialog(p: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => d.close(); }, []);
  return (
    <dialog ref={ref} className={p.wide ? "wide" : ""} aria-label={p.title} onCancel={(e) => { e.preventDefault(); p.onClose(); }} onClick={(e) => { if (e.target === ref.current) p.onClose(); }}>
      <div className="dialog-in">
        <header><h2>{p.title}</h2><button className="icon-btn" onClick={p.onClose} aria-label="Close">{Icon.close}</button></header>
        {p.children}
      </div>
    </dialog>
  );
}

export const Status = ({ s }: { s: RunStatus }) => <span className={`status s-${s}`}>{STATUS[s]}</span>;

export function JsonView({ value }: { value: Json | undefined }) {
  if (value === undefined || value === null) return <p className="quiet">Nothing yet</p>;
  const lines = JSON.stringify(value, null, 2).split("\n");
  return (
    <pre className="json" tabIndex={0}>
      {lines.map((l, i) => {
        const m = /^(\s*)"([^"]+)": (.*)$/.exec(l);
        return <span key={i}>{m ? <>{m[1]}<b>{m[2]}</b>: {m[3]}</> : l}{"\n"}</span>;
      })}
    </pre>
  );
}

export function Empty(p: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <svg width="120" height="56" viewBox="0 0 120 56" fill="none" stroke="currentColor" aria-hidden="true"><path d="M1 12h34v32H1zM85 12h34v32H85z" /><path d="M35 28h50" strokeDasharray="4 4" /></svg>
      <h2>{p.title}</h2>
      {p.children && <p>{p.children}</p>}
      {p.action}
    </div>
  );
}

export function Field(p: { label: string; hint?: string; error?: string | undefined; children: ReactNode }) {
  return (
    <label className={`field${p.error ? " has-error" : ""}`}>
      <span className="field-label">{p.label}</span>
      {p.children}
      {p.error ? <span className="field-error">{p.error}</span> : p.hint && <span className="field-hint">{p.hint}</span>}
    </label>
  );
}
