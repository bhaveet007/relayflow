import { useSyncExternalStore } from "react";
import type { Snapshot } from "../../core/api.ts";
import type { EngineMessage } from "../../core/engine.ts";
import type { Definition, Effect, Fault, HistoryEvent, Role, RunRecord } from "../../core/types.ts";
import { ApiError, connect, type Link } from "./client.ts";

export interface RunDetail { run: RunRecord; definition: Definition; events: HistoryEvent[]; effects: Effect[]; faults: Fault[] }
export interface Toast { id: number; text: string; bad: boolean }
export const GUIDE = ["run", "kill", "recover", "approve", "rewind"] as const;
export type GuideStep = (typeof GUIDE)[number];

export interface AppState {
  link: Link;
  saved: boolean;
  role: Role | null;
  data: Snapshot | null;
  details: Record<string, RunDetail>;
  toasts: Toast[];
  guide: { open: boolean; done: GuideStep[] };
  theme: "light" | "dark";
}

const keep = {
  get: (s: Storage | null, k: string) => { try { return s?.getItem(k) ?? null; } catch { return null; } },
  set: (s: Storage | null, k: string, v: string | null) => { try { if (v === null) s?.removeItem(k); else s?.setItem(k, v); } catch { /* storage may be off */ } },
};
const local = (() => { try { return localStorage; } catch { return null; } })();
const session = (() => { try { return sessionStorage; } catch { return null; } })();

let state: AppState = {
  link: "starting", saved: true, role: null, data: null, details: {}, toasts: [],
  guide: { open: keep.get(local, "relayflow.guide") !== "closed", done: (keep.get(session, "relayflow.tour") ?? "").split(",").filter((s): s is GuideStep => (GUIDE as readonly string[]).includes(s)) },
  theme: document.documentElement.dataset.theme === "dark" ? "dark" : "light",
};
const subs = new Set<() => void>();
function set(p: Partial<AppState>) {
  state = { ...state, ...p };
  for (const s of subs) s();
}
export const getState = () => state;
export function useApp<T>(pick: (s: AppState) => T): T {
  return useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => pick(state));
}

const loading = new Map<string, Promise<void>>();
/** Updates can beat the first load of a run, so they are kept until it arrives. */
const early = new Map<string, HistoryEvent[]>();

function onEvent(m: EngineMessage) {
  const d = state.data;
  if (!d) return;
  switch (m.type) {
    case "history": {
      const runs = d.runs.some((r) => r.id === m.run.id) ? d.runs.map((r) => (r.id === m.run.id ? m.run : r)) : [m.run, ...d.runs];
      const details = { ...state.details };
      const have = details[m.runId];
      if (have) {
        const last = have.events.at(-1)?.seq ?? 0;
        const fresh = m.events.filter((e) => e.seq > last);
        if (fresh.length && fresh[0]!.seq !== last + 1) { delete details[m.runId]; void loadRun(m.runId); }
        else details[m.runId] = { ...have, run: m.run, events: [...have.events, ...fresh] };
      } else if (loading.has(m.runId)) early.set(m.runId, [...(early.get(m.runId) ?? []), ...m.events]);
      set({ data: { ...d, runs }, details });
      if (m.events.some((e) => e.type === "attempt.completed") && have?.events.some((e) => e.type === "attempt.lost" && m.events.some((x) => x.type === "attempt.completed" && x.key === e.key))) markGuide("recover");
      break;
    }
    case "effect": {
      const have = state.details[m.effect.runId];
      if (have) set({ details: { ...state.details, [m.effect.runId]: { ...have, effects: [...have.effects.filter((e) => e.key !== m.effect.key), m.effect].sort((a, b) => a.appliedAt - b.appliedAt) } } });
      break;
    }
    case "faults": {
      const have = state.details[m.runId];
      if (have) set({ details: { ...state.details, [m.runId]: { ...have, faults: m.faults } } });
      break;
    }
    case "workers": set({ data: { ...d, workers: m.workers } }); break;
    case "workflow": set({ data: { ...d, workflows: d.workflows.some((w) => w.id === m.workflow.id) ? d.workflows.map((w) => (w.id === m.workflow.id ? m.workflow : w)) : [...d.workflows, m.workflow] } }); break;
    case "workflow.deleted": set({ data: { ...d, workflows: d.workflows.filter((w) => w.id !== m.id) } }); break;
    case "schedules": set({ data: { ...d, schedules: m.schedules } }); break;
    case "settings": set({ data: { ...d, settings: m.settings } }); break;
    case "reset": set({ details: {} }); void refresh(); break;
  }
}

const backend = connect({
  link: (link) => {
    const was = state.link;
    set({ link });
    const role = keep.get(session, "relayflow.role") as Role | null;
    if (link === "ready" && was !== "offline" && role && !state.role) void signIn(role, true);
  },
  saved: (saved) => set({ saved }),
  event: onEvent,
});
export const takeOver = () => { set({ link: "starting" }); backend.takeOver(); };
export const savedRole = () => keep.get(session, "relayflow.role");

async function refresh() { set({ data: await backend.call<Snapshot>("GET", "/api/state") }); }

export async function signIn(role: Role, quiet = false) {
  try {
    await backend.signIn(role);
    const data = await backend.call<Snapshot>("GET", "/api/state");
    keep.set(session, "relayflow.role", role);
    set({ role, data });
  } catch (e) {
    keep.set(session, "relayflow.role", null);
    if (!quiet) say(e instanceof Error ? e.message : "Sign-in failed", true);
  }
}
export async function signOut() {
  keep.set(session, "relayflow.role", null);
  set({ role: null, data: null, details: {} });
  await backend.signOut().catch(() => {});
}

export function loadRun(id: string): Promise<void> {
  const busy = loading.get(id);
  if (busy) return busy;
  const p = backend.call<RunDetail>("GET", `/api/runs/${id}`).then((r) => {
    const last = r.events.at(-1)?.seq ?? 0;
    const extra = (early.get(id) ?? []).filter((e) => e.seq > last);
    // Only the few runs last opened are kept in memory.
    const others = Object.entries(state.details).filter(([k]) => k !== id).slice(-4);
    set({ details: { ...Object.fromEntries(others), [id]: { ...r, events: [...r.events, ...extra] } } });
    if (state.guide.done.includes("kill") && r.events.some((e) => e.type === "attempt.lost" && r.events.some((x) => x.type === "attempt.completed" && x.key === e.key))) markGuide("recover");
  }).finally(() => { loading.delete(id); early.delete(id); });
  loading.set(id, p);
  return p;
}

export const api = <T>(method: string, path: string, body?: unknown) => backend.call<T>(method, path, body);
/** Runs a request and shows the reason if it is refused. */
export async function act<T>(method: string, path: string, body?: unknown): Promise<T | null> {
  try { return await backend.call<T>(method, path, body); } catch (e) {
    say(e instanceof ApiError ? e.message : "Something went wrong", true);
    return null;
  }
}

let toastId = 0;
export function say(text: string, bad = false) {
  const id = ++toastId;
  set({ toasts: [...state.toasts.slice(-2), { id, text, bad }] });
  setTimeout(() => dismiss(id), bad ? 7000 : 4000);
}
export const dismiss = (id: number) => set({ toasts: state.toasts.filter((t) => t.id !== id) });

export function markGuide(s: GuideStep) {
  if (state.guide.done.includes(s)) return;
  const done = [...state.guide.done, s];
  keep.set(session, "relayflow.tour", done.join(","));
  set({ guide: { ...state.guide, done } });
}
export function openGuide(open: boolean) {
  keep.set(local, "relayflow.guide", open ? "open" : "closed");
  set({ guide: { ...state.guide, open } });
}
export function setTheme(theme: "light" | "dark") {
  document.documentElement.dataset.theme = theme;
  keep.set(local, "relayflow.theme", theme);
  set({ theme });
}
export async function killBusyWorker(runId?: string) {
  const w = state.data?.workers.find((x) => x.alive && x.busy.some((b) => !runId || b.runId === runId));
  if (!w) { say("No worker is holding a step right now"); return; }
  if (await act("POST", `/api/workers/${w.id}/kill`)) markGuide("kill");
}
