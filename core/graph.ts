import { checkExpression, checkTemplate, readsOf, readsOfTemplate } from "./expr.ts";
import { findAction } from "./sandbox.ts";
import type { Definition, EdgeDef, JsonObject, Port, StepConfigs, StepDef, StepKind } from "./types.ts";

export const PORTS: Record<StepKind, Port[]> = {
  trigger: ["out"], http: ["out"], transform: ["out"], ai: ["out"], delay: ["out"],
  condition: ["yes", "no"], approval: ["yes", "no"],
};
export const portLabel = (kind: StepKind, port: Port): string =>
  port === "out" ? "" : kind === "approval" ? (port === "yes" ? "approved" : "declined") : port;

export const KIND_LABEL: Record<StepKind, string> = {
  trigger: "Trigger", condition: "Condition", http: "Call", transform: "Transform", ai: "AI step", approval: "Approval", delay: "Wait",
};

export function defaultConfig<K extends StepKind>(kind: K): StepConfigs[K] {
  const all: StepConfigs = {
    trigger: { via: "webhook", sample: { name: "Sample", amount: 100 } },
    condition: { expression: "trigger.amount > 50" },
    http: { target: "sandbox", action: "email.send", method: "POST", url: "", body: { to: "team@example.com", subject: "Hello", text: "Hi {{ trigger.name }}" }, undo: false, undoUrl: "" },
    transform: { fields: { total: "round(trigger.amount * 1.2, 2)" } },
    ai: { task: "classify", instructions: "Pick the best label.", input: "{{ trigger.name }}", labels: [{ name: "question", hints: "how, what, when" }, { name: "other", hints: "" }], fields: [{ name: "email", type: "email" }] },
    approval: { question: "Is this OK to go ahead?", details: {}, expiresMs: 0 },
    delay: { ms: 5000 },
  };
  return all[kind];
}

export function makeStep(kind: StepKind, id: string, x: number, y: number): StepDef {
  return {
    id, kind, name: KIND_LABEL[kind], x, y,
    timeoutMs: 8000,
    retry: { maxAttempts: 3, baseMs: 1000, factor: 2, maxMs: 10000 },
    config: defaultConfig(kind),
  } as StepDef;
}

export function upstreamOf(def: Definition, id: string): Set<string> {
  const seen = new Set<string>();
  const queue = [id];
  while (queue.length) {
    const at = queue.pop()!;
    for (const e of def.edges) if (e.to === at && !seen.has(e.from)) { seen.add(e.from); queue.push(e.from); }
  }
  return seen;
}
export function wouldLoop(def: Definition, from: string, to: string): boolean {
  return from === to || upstreamOf(def, from).has(to);
}

export interface Problem {
  stepId: string | null;
  field: string;
  message: string;
  level: "error" | "warning";
}

/** Everything that would stop a definition from running properly. */
export function validate(def: Definition): Problem[] {
  const out: Problem[] = [];
  const add = (stepId: string | null, field: string, message: string, level: Problem["level"] = "error") => out.push({ stepId, field, message, level });
  const ids = new Set(def.steps.map((s) => s.id));
  const triggers = def.steps.filter((s) => s.kind === "trigger");
  if (triggers.length !== 1) add(null, "steps", triggers.length ? "Keep only one trigger" : "Add a trigger to start the workflow");
  if (def.steps.length < 2) add(null, "steps", "Add at least one step after the trigger");

  for (const s of def.steps) {
    const up = upstreamOf(def, s.id);
    if (up.has(s.id)) add(s.id, "links", "This step is part of a loop");
    if (s.kind !== "trigger" && !def.edges.some((e) => e.to === s.id)) add(s.id, "links", "Nothing leads to this step");
    if (!s.name.trim()) add(s.id, "name", "Give this step a name");

    const reads = (paths: string[][], field: string) => {
      for (const [root, id] of paths) {
        if (root === "trigger") continue;
        if (root !== "steps") add(s.id, field, `${root} is not known. Start with trigger or steps`);
        else if (!id || !ids.has(id)) add(s.id, field, `There is no step called ${id ?? "(blank)"}`);
        else if (!up.has(id)) add(s.id, field, `${id} does not run before this step`);
      }
    };
    const expr = (src: string, field: string) => {
      const p = checkExpression(src);
      if (p) add(s.id, field, p); else reads(readsOf(src), field);
    };
    const tpl = (src: string, field: string) => {
      const p = checkTemplate(src);
      if (p) add(s.id, field, p); else reads(readsOfTemplate(src), field);
    };

    switch (s.kind) {
      case "condition": expr(s.config.expression, "expression"); break;
      case "transform":
        if (!Object.keys(s.config.fields).length) add(s.id, "fields", "Add at least one field");
        for (const [k, v] of Object.entries(s.config.fields)) expr(v, `fields.${k}`);
        break;
      case "http":
        if (s.config.target === "sandbox") {
          if (!findAction(s.config.action)) add(s.id, "action", "Choose an action");
        } else {
          if (!/^https?:\/\/[^\s/]+/.test(s.config.url)) add(s.id, "url", "Enter a full web address");
          if (/\{\{/.test(s.config.url.replace(/^(https?:\/\/[^/]+)/, "$1").split("/").slice(0, 3).join("/"))) add(s.id, "url", "The host name cannot come from data");
          tpl(s.config.url, "url");
          if (s.config.undo && !s.config.undoUrl) add(s.id, "undoUrl", "Enter the address that reverses this call");
          add(s.id, "url", "Real web requests run in the server version only", "warning");
        }
        for (const [k, v] of Object.entries(s.config.body)) tpl(v, `body.${k}`);
        break;
      case "ai":
        tpl(s.config.input, "input");
        if (!s.config.input.trim()) add(s.id, "input", "Say what text the step should read");
        if (s.config.task === "classify" && s.config.labels.filter((l) => l.name.trim()).length < 2) add(s.id, "labels", "Add at least two labels");
        if (s.config.task === "extract" && !s.config.fields.some((f) => f.name.trim())) add(s.id, "fields", "Add at least one field");
        break;
      case "approval":
        if (!s.config.question.trim()) add(s.id, "question", "Write the question to approve");
        for (const [k, v] of Object.entries(s.config.details)) tpl(v, `details.${k}`);
        break;
      case "trigger": case "delay": break;
    }
    if ((s.kind === "condition" || s.kind === "approval")) {
      for (const port of PORTS[s.kind]) if (!def.edges.some((e) => e.from === s.id && e.port === port)) add(s.id, "links", `The “${portLabel(s.kind, port)}” path stops here`, "warning");
    }
  }
  return out;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const int = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
const strMap = (v: unknown): v is Record<string, string> => isObj(v) && Object.keys(v).length <= 30 && Object.entries(v).every(([k, x]) => k.length <= 60 && str(x, 4000));

function configOk(kind: StepKind, c: unknown): boolean {
  if (!isObj(c)) return false;
  switch (kind) {
    case "trigger": return ["webhook", "form", "email", "schedule"].includes(c.via as string) && isObj(c.sample) && JSON.stringify(c.sample).length <= 20000;
    case "condition": return str(c.expression, 2000);
    case "http": return ["sandbox", "url"].includes(c.target as string) && str(c.action, 80) && ["GET", "POST", "PUT", "PATCH", "DELETE"].includes(c.method as string) && str(c.url, 2000) && strMap(c.body) && typeof c.undo === "boolean" && str(c.undoUrl, 2000);
    case "transform": return strMap(c.fields);
    case "ai": return ["classify", "extract", "draft"].includes(c.task as string) && str(c.instructions, 4000) && str(c.input, 8000)
      && Array.isArray(c.labels) && c.labels.length <= 20 && c.labels.every((l) => isObj(l) && str(l.name, 60) && str(l.hints, 500))
      && Array.isArray(c.fields) && c.fields.length <= 20 && c.fields.every((f) => isObj(f) && str(f.name, 60) && ["text", "number", "date", "email"].includes(f.type as string));
    case "approval": return str(c.question, 500) && strMap(c.details) && int(c.expiresMs, 0, 30 * 86400000);
    case "delay": return int(c.ms, 0, 30 * 86400000);
  }
}

/** Shape check for definitions that arrive over the API. Returns a clean copy or a reason. */
export function parseDefinition(raw: unknown): { ok: true; def: Definition } | { ok: false; reason: string } {
  const no = (reason: string) => ({ ok: false as const, reason });
  if (!isObj(raw) || !Array.isArray(raw.steps) || !Array.isArray(raw.edges)) return no("The workflow needs steps and edges");
  if (raw.steps.length > 60 || raw.edges.length > 200) return no("The workflow is too large");
  if (raw.onFailure !== "park" && raw.onFailure !== "undo") return no("Choose what happens on failure");
  if (!int(raw.aiLimitMicros, 0, 1e9)) return no("The AI limit is not valid");
  const ids = new Set<string>();
  const steps: StepDef[] = [];
  for (const s of raw.steps as unknown[]) {
    if (!isObj(s) || !str(s.id, 40) || !/^[a-z][a-z0-9_]*$/.test(s.id) || ids.has(s.id)) return no("Step ids must be unique, lower-case words");
    if (!Object.hasOwn(PORTS, String(s.kind))) return no("Unknown step type");
    const r = s.retry;
    if (!str(s.name, 80) || !int(s.x, -1e5, 1e5) || !int(s.y, -1e5, 1e5) || !int(s.timeoutMs, 500, 600000)) return no(`${s.id} is not valid`);
    if (!isObj(r) || !int(r.maxAttempts, 1, 20) || !int(r.baseMs, 0, 3600000) || !int(r.factor, 1, 10) || !int(r.maxMs, 0, 86400000)) return no(`${s.id} has a retry rule that is not valid`);
    if (!configOk(s.kind as StepKind, s.config)) return no(`${s.id} has settings that are not valid`);
    ids.add(s.id);
    steps.push({ id: s.id, kind: s.kind, name: s.name, x: s.x, y: s.y, timeoutMs: s.timeoutMs, retry: { maxAttempts: Math.round(r.maxAttempts), baseMs: r.baseMs, factor: r.factor, maxMs: r.maxMs }, config: structuredClone(s.config) } as unknown as StepDef);
  }
  const edges: EdgeDef[] = [];
  const seen = new Set<string>();
  for (const e of raw.edges as unknown[]) {
    if (!isObj(e) || !str(e.from, 40) || !str(e.to, 40)) return no("A link is not valid");
    const from = steps.find((s) => s.id === e.from);
    const to = steps.find((s) => s.id === e.to);
    if (!from || !to || to.kind === "trigger") return no("A link points to a step that is missing");
    if (!PORTS[from.kind].includes(e.port as Port)) return no("A link leaves from an outlet that is missing");
    const id = `${from.id}.${e.port as string}-${to.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    edges.push({ id, from: from.id, port: e.port as Port, to: to.id });
  }
  const def: Definition = { steps, edges, onFailure: raw.onFailure, aiLimitMicros: Math.round(raw.aiLimitMicros) };
  if (steps.some((s) => upstreamOf(def, s.id).has(s.id))) return no("The links form a loop");
  return { ok: true, def };
}

/** What changed between two versions, in plain words. */
export function diff(a: Definition, b: Definition): string[] {
  const out: string[] = [];
  const pick = ({ x: _x, y: _y, ...rest }: StepDef) => JSON.stringify(rest);
  for (const s of b.steps) {
    const was = a.steps.find((o) => o.id === s.id);
    if (!was) out.push(`Added “${s.name}”`);
    else if (pick(was) !== pick(s)) out.push(`Changed “${s.name}”`);
  }
  for (const s of a.steps) if (!b.steps.some((o) => o.id === s.id)) out.push(`Removed “${s.name}”`);
  const ea = new Set(a.edges.map((e) => e.id));
  const eb = new Set(b.edges.map((e) => e.id));
  const added = [...eb].filter((e) => !ea.has(e)).length;
  const gone = [...ea].filter((e) => !eb.has(e)).length;
  if (added) out.push(`${added} link${added > 1 ? "s" : ""} added`);
  if (gone) out.push(`${gone} link${gone > 1 ? "s" : ""} removed`);
  if (a.onFailure !== b.onFailure) out.push(b.onFailure === "undo" ? "Failures now undo finished steps" : "Failures now wait for a person");
  if (a.aiLimitMicros !== b.aiLimitMicros) out.push("AI spend limit changed");
  return out;
}

/** Example data a step can read, taken from the trigger sample and step shapes. */
export function readablePaths(def: Definition, id: string): string[] {
  const out: string[] = [];
  const up = upstreamOf(def, id);
  const trig = def.steps.find((s) => s.kind === "trigger");
  if (trig?.kind === "trigger") for (const k of Object.keys(trig.config.sample as JsonObject)) out.push(`trigger.${k}`);
  for (const s of def.steps) {
    if (!up.has(s.id) || s.kind === "trigger") continue;
    const keys = s.kind === "transform" ? Object.keys(s.config.fields)
      : s.kind === "ai" ? (s.config.task === "classify" ? ["label", "confidence"] : s.config.task === "extract" ? s.config.fields.map((f) => f.name) : ["text"])
      : s.kind === "http" ? (s.config.target === "sandbox" ? findAction(s.config.action)?.returns ?? [] : ["status", "body"])
      : s.kind === "approval" ? ["approved", "by", "comment"] : s.kind === "condition" ? ["result"] : [];
    for (const k of keys) out.push(`steps.${s.id}.${k}`);
  }
  return out;
}
