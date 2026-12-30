import { workerName } from "../../core/region.ts";
import type { EngineMessage } from "../../core/engine.ts";
import type { Role } from "../../core/types.ts";
import type { FromDemo, ToDemo } from "./demo-backend.ts";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
export type Link = "starting" | "ready" | "locked" | "displaced" | "offline" | "failed";
export interface Backend {
  signIn(role: Role): Promise<void>;
  signOut(): Promise<void>;
  call<T>(method: string, path: string, body?: unknown): Promise<T>;
  /** Demo only: take the engine over from another tab. */
  takeOver(): void;
}
export interface Hooks { link(l: Link): void; event(m: EngineMessage): void; saved(ok: boolean): void }

function demo(h: Hooks): Backend {
  const w = new Worker(new URL("./demo-backend.ts", import.meta.url), { type: "module", name: workerName("relayflow") });
  const open = new Map<number, (r: { status: number; body: unknown }) => void>();
  let n = 0;
  let token: string | null = null;
  const send = (m: ToDemo) => w.postMessage(m);
  w.onerror = () => h.link("failed");
  w.onmessage = (e: MessageEvent<FromDemo>) => {
    const m = e.data;
    if (m.type === "reply") { open.get(m.id)?.(m.reply); open.delete(m.id); }
    else if (m.type === "event") h.event(m.event);
    else if (m.type === "ready") { h.saved(m.saved); h.link("ready"); }
    else h.link(m.type);
  };
  send({ type: "open", steal: false });
  const ask = <T>(make: (id: number) => ToDemo) => new Promise<T>((ok, no) => {
    const id = ++n;
    open.set(id, (r) => (r.status === 200 ? ok(r.body as T) : no(new ApiError(r.status, (r.body as { error?: string }).error ?? "Something went wrong"))));
    send(make(id));
  });
  return {
    signIn: async (role) => { token = (await ask<{ token: string }>((id) => ({ type: "signin", id, role }))).token; },
    signOut: async () => { token = null; },
    call: (method, path, body) => ask((id) => ({ type: "request", id, method, path, body, token })),
    takeOver: () => send({ type: "open", steal: true }),
  };
}

function server(h: Hooks): Backend {
  let es: EventSource | null = null;
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    let r: Response;
    try {
      r = await fetch(path, { method, ...(method === "GET" ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }) });
    } catch { h.link("offline"); throw new ApiError(0, "The server cannot be reached"); }
    const data = (await r.json().catch(() => ({}))) as { error?: string };
    if (!r.ok) throw new ApiError(r.status, data.error ?? "Something went wrong");
    return data as T;
  };
  queueMicrotask(() => { h.saved(true); h.link("ready"); });
  const again = async (role: Role) => {
    try { await self.signIn(role); h.event({ type: "reset" }); } catch { setTimeout(() => void again(role), 3000); }
  };
  const self: Backend = {
    call,
    takeOver: () => {},
    signIn: async (role) => {
      await call("POST", "/api/session", { role });
      es?.close();
      await new Promise<void>((ok) => {
        es = new EventSource("/api/events");
        es.onopen = () => { h.link("ready"); ok(); };
        es.onerror = () => {
          h.link("offline");
          // A restarted server forgets sessions, and the browser gives up on a refused stream.
          if (es?.readyState === EventSource.CLOSED) setTimeout(() => void again(role), 2000);
        };
        es.onmessage = (e: MessageEvent<string>) => h.event(JSON.parse(e.data) as EngineMessage);
      });
    },
    signOut: async () => { es?.close(); es = null; await call("DELETE", "/api/session"); },
  };
  return self;
}

export const connect = (h: Hooks): Backend => (__SERVER__ ? server(h) : demo(h));
