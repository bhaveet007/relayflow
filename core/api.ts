import { Refusal, type Engine, type EngineMessage } from "./engine.ts";
import { diff, parseDefinition, validate } from "./graph.ts";
import { parseCron } from "./cron.ts";
import { seedRuns, seedSamples } from "./samples.ts";
import type { WorkerHost } from "./pool.ts";
import type { FaultKind, JsonObject, RunRecord, Role, ScheduleRecord, Settings, WorkerView, WorkflowRecord } from "./types.ts";

/**
 * One request handler for both homes. The Node server calls it for HTTP
 * requests, the demo's Web Worker calls it for messages. Role checks live
 * here, so hiding a button is never what protects an action.
 */
export type Permission = "read" | "edit" | "run" | "operate" | "approve";
const GRANTS: Record<Role, Permission[]> = {
  builder: ["read", "edit", "run", "operate"],
  approver: ["read", "approve"],
  viewer: ["read"],
};
export const can = (role: Role, p: Permission) => GRANTS[role].includes(p);
export const ROLE_NAME: Record<Role, string> = { builder: "Builder", approver: "Approver", viewer: "Viewer" };
const REFUSED: Record<Permission, string> = {
  read: "Sign in first",
  edit: "Only a Builder can change workflows",
  run: "Only a Builder can start runs",
  operate: "Only a Builder can do this",
  approve: "Only an Approver can answer this",
};

export interface ApiRequest { method: string; path: string; body?: unknown; token: string | null }
export interface ApiReply { status: number; body: unknown }
export interface Snapshot {
  role: Role;
  mode: "demo" | "server";
  ai: { label: string; realModel: boolean };
  leaseMs: number;
  workflows: WorkflowRecord[];
  runs: RunRecord[];
  schedules: ScheduleRecord[];
  workers: WorkerView[];
  settings: Settings;
}
export interface ApiOptions {
  engine: Engine;
  host: WorkerHost;
  mode: "demo" | "server";
  workerIds: string[];
  newToken: () => string;
}

const obj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const text = (v: unknown, max: number, what: string): string => {
  if (typeof v !== "string" || v.length > max) throw new Refusal(400, `${what} is not valid`);
  return v.trim();
};

type Handler = (p: string[], body: Record<string, unknown>, role: Role) => unknown;

export class Api {
  private sessions = new Map<string, Role>();
  private routes: { method: string; match: RegExp; needs: Permission; run: Handler }[] = [];
  private o: ApiOptions;

  constructor(o: ApiOptions) {
    this.o = o;
    const { engine, host } = o;
    const on = (method: string, path: string, needs: Permission, run: Handler) =>
      this.routes.push({ method, needs, run, match: new RegExp(`^${path.replace(/:\w+/g, "([^/]+)")}$`) });
    const who = (r: Role) => ROLE_NAME[r];

    on("GET", "/api/state", "read", (_p, _b, role): Snapshot => ({
      role, mode: o.mode, ai: { label: engine.aiProvider.label, realModel: engine.aiProvider.realModel }, leaseMs: engine.leaseMs,
      workflows: engine.workflows(), runs: engine.runs(), schedules: engine.schedules(), workers: this.workers(), settings: engine.settings(),
    }));

    on("POST", "/api/workflows", "edit", (_p, b) => {
      const parsed = parseDefinition(b.draft);
      if (!parsed.ok) throw new Refusal(400, parsed.reason);
      return engine.createWorkflow({ name: text(b.name, 80, "The name") || "Untitled", summary: text(b.summary ?? "", 200, "The summary"), draft: parsed.def });
    });
    on("GET", "/api/workflows/:id/versions", "read", ([id]) => {
      const list = engine.versions(id!);
      return list.map((v, i) => ({ ...v, changes: list[i + 1] ? diff(list[i + 1]!.definition, v.definition) : [] }));
    });
    on("PUT", "/api/workflows/:id/draft", "edit", ([id], b) => {
      const change: Parameters<Engine["saveDraft"]>[2] = {};
      if (b.draft !== undefined) {
        const parsed = parseDefinition(b.draft);
        if (!parsed.ok) throw new Refusal(400, parsed.reason);
        change.draft = parsed.def;
      }
      if (b.name !== undefined) change.name = text(b.name, 80, "The name") || "Untitled";
      if (b.summary !== undefined) change.summary = text(b.summary, 200, "The summary");
      return engine.saveDraft(id!, Number(b.rev), change);
    });
    on("POST", "/api/workflows/:id/publish", "edit", ([id], b, role) => {
      const errors = validate(engine.workflow(id!).draft).filter((p) => p.level === "error");
      if (errors.length) throw new Refusal(422, `Fix ${errors.length} problem${errors.length > 1 ? "s" : ""} before publishing`);
      return engine.publish(id!, who(role), text(b.note ?? "", 200, "The note"));
    });
    on("DELETE", "/api/workflows/:id", "edit", ([id]) => { engine.deleteWorkflow(id!); return {}; });
    on("PUT", "/api/workflows/:id/schedule", "edit", ([id], b) => {
      const cron = text(b.cron, 60, "The schedule");
      if (!parseCron(cron)) throw new Refusal(400, "That schedule is not valid");
      engine.setSchedule(id!, cron, b.enabled === true);
      return {};
    });

    on("POST", "/api/runs", "run", (_p, b, role) => {
      if (b.input !== undefined && (typeof b.input !== "object" || b.input === null || Array.isArray(b.input) || JSON.stringify(b.input).length > 20000)) throw new Refusal(400, "The input must be a JSON object under 20 KB");
      return engine.startRun({
        workflowId: text(b.workflowId, 80, "The workflow"), trigger: b.sourceRunId ? "replay" : "manual", by: who(role),
        ...(b.version !== undefined ? { version: Number(b.version) } : {}),
        ...(b.input !== undefined ? { input: b.input as JsonObject } : {}),
        ...(typeof b.sourceRunId === "string" ? { sourceRunId: b.sourceRunId } : {}),
      });
    });
    on("GET", "/api/runs/:id", "read", ([id]) => engine.run(id!));
    on("GET", "/api/runs/:id/verify", "read", ([id]) => engine.verify(id!));
    on("POST", "/api/runs/:id/approvals/:key", "approve", ([id, key], b, role) => {
      if (typeof b.approved !== "boolean") throw new Refusal(400, "Say yes or no");
      engine.decide(id!, key!, b.approved, who(role), text(b.comment ?? "", 500, "The comment"));
      return {};
    });
    on("POST", "/api/runs/:id/cancel", "operate", ([id], _b, role) => { engine.cancel(id!, who(role)); return {}; });
    on("POST", "/api/runs/:id/undo", "operate", ([id], b, role) => { engine.undo(id!, who(role), text(b.reason ?? "", 200, "The reason")); return {}; });
    on("POST", "/api/runs/:id/redrive", "operate", ([id], b, role) => {
      const limit = b.aiLimitMicros === undefined ? undefined : Number(b.aiLimitMicros);
      if (limit !== undefined && !(limit >= 0 && limit <= 1e9)) throw new Refusal(400, "The AI limit is not valid");
      engine.redrive(id!, who(role), { clearFaults: b.clearFaults !== false, ...(limit !== undefined ? { aiLimitMicros: Math.round(limit) } : {}) });
      return {};
    });
    on("PUT", "/api/runs/:id/faults/:key", "operate", ([id, key], b) => {
      const kind = b.kind === null ? null : (["fail", "hang", "crash"].includes(b.kind as string) ? (b.kind as FaultKind) : undefined);
      if (kind === undefined) throw new Refusal(400, "Unknown fault");
      engine.setFault(id!, decodeURIComponent(key!), kind, b.sticky === true);
      return {};
    });

    on("POST", "/api/workers/:id/:verb", "operate", ([id, verb]) => {
      if (!o.workerIds.includes(id!)) throw new Refusal(404, "That worker does not exist");
      if (verb === "kill") host.kill(id!); else if (verb === "start") host.start(id!); else throw new Refusal(404, "Not found");
      return {};
    });
    on("PUT", "/api/settings", "operate", (_p, b) => { engine.setSettings({ pace: b.pace === 3 ? 3 : 1 }); return {}; });
    on("POST", "/api/reset", "operate", () => { engine.reset(seedSamples); seedRuns(engine); for (const id of o.workerIds) host.start(id); return {}; });
  }

  /** Every configured worker, dead ones included. */
  workers(live: WorkerView[] = this.o.engine.workers()): WorkerView[] {
    return this.o.workerIds.map((id) => live.find((w) => w.id === id) ?? { id, incarnation: 0, alive: false, busy: [] });
  }
  outgoing(m: EngineMessage): EngineMessage { return m.type === "workers" ? { type: "workers", workers: this.workers(m.workers) } : m; }

  signIn(role: unknown): { token: string; role: Role } {
    if (role !== "builder" && role !== "approver" && role !== "viewer") throw new Refusal(400, "Choose a role");
    const token = this.o.newToken();
    this.sessions.set(token, role);
    if (this.sessions.size > 1000) this.sessions.delete(this.sessions.keys().next().value!);
    return { token, role };
  }
  signOut(token: string | null) { if (token) this.sessions.delete(token); }
  roleOf(token: string | null): Role | null { return (token && this.sessions.get(token)) || null; }

  handle(r: ApiRequest): ApiReply {
    try {
      const role = this.roleOf(r.token);
      for (const route of this.routes) {
        const m = route.method === r.method ? route.match.exec(r.path) : null;
        if (!m) continue;
        if (!role) throw new Refusal(401, "Sign in first");
        if (!can(role, route.needs)) throw new Refusal(403, REFUSED[route.needs]);
        return { status: 200, body: route.run(m.slice(1), obj(r.body), role) };
      }
      throw new Refusal(404, "Not found");
    } catch (e) {
      if (e instanceof Refusal) return { status: e.status, body: { error: e.message } };
      return { status: 500, body: { error: "Something went wrong" } };
    }
  }
}
