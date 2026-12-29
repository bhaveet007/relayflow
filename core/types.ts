/** Shared vocabulary for the whole product. No DOM, no Node. */

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

// ---------------------------------------------------------------- definition

export type StepKind = "trigger" | "condition" | "http" | "transform" | "ai" | "approval" | "delay";
export type Port = "out" | "yes" | "no";

export interface RetryPolicy {
  maxAttempts: number;
  baseMs: number;
  factor: number;
  maxMs: number;
}

export interface TriggerConfig {
  via: "webhook" | "form" | "email" | "schedule";
  sample: JsonObject;
}
export interface ConditionConfig {
  expression: string;
}
export interface HttpConfig {
  /** `sandbox` calls a built-in practice service. `url` makes a real request (server version only). */
  target: "sandbox" | "url";
  action: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  body: Record<string, string>;
  /** When true the step's effect is reversed if the run is undone. */
  undo: boolean;
  undoUrl: string;
}
export interface TransformConfig {
  fields: Record<string, string>;
}
export interface AiConfig {
  task: "classify" | "extract" | "draft";
  instructions: string;
  input: string;
  labels: { name: string; hints: string }[];
  fields: { name: string; type: "text" | "number" | "date" | "email" }[];
}
export interface ApprovalConfig {
  question: string;
  details: Record<string, string>;
  /** 0 means wait for ever. */
  expiresMs: number;
}
export interface DelayConfig {
  ms: number;
}

export interface StepConfigs {
  trigger: TriggerConfig;
  condition: ConditionConfig;
  http: HttpConfig;
  transform: TransformConfig;
  ai: AiConfig;
  approval: ApprovalConfig;
  delay: DelayConfig;
}

export type StepDef = {
  [K in StepKind]: {
    id: string;
    kind: K;
    name: string;
    x: number;
    y: number;
    timeoutMs: number;
    retry: RetryPolicy;
    config: StepConfigs[K];
  };
}[StepKind];

export interface EdgeDef {
  id: string;
  from: string;
  port: Port;
  to: string;
}

export interface Definition {
  steps: StepDef[];
  edges: EdgeDef[];
  /** What to do when a step runs out of attempts. */
  onFailure: "park" | "undo";
  /** Most the AI steps of one run may cost, in millionths of a dollar. */
  aiLimitMicros: number;
}

export interface WorkflowRecord {
  id: string;
  name: string;
  summary: string;
  draft: Definition;
  draftRev: number;
  /** Highest published version, 0 when never published. */
  version: number;
  sample: boolean;
  createdAt: number;
  updatedAt: number;
}
export interface VersionRecord {
  workflowId: string;
  version: number;
  definition: Definition;
  note: string;
  publishedBy: string;
  publishedAt: number;
}

// ------------------------------------------------------------------- history

export interface StepError {
  code: string;
  message: string;
  retryable: boolean;
}

/** Who has to act before a scheduled step can finish. */
export type WaitFor = "worker" | "person" | "timer";

/** Facts come from outside (people, workers, the clock). */
export type Fact =
  | { type: "run.started"; key: string; input: JsonObject; trigger: string; by: string }
  | { type: "attempt.started"; key: string; attempt: number; worker: string; token: number; reservedMicros: number }
  | { type: "attempt.completed"; key: string; token: number; output: Json; port: Port; costMicros: number; reused: boolean }
  | { type: "attempt.failed"; key: string; token: number; error: StepError }
  | { type: "attempt.timed_out"; key: string; token: number }
  | { type: "attempt.lost"; key: string; token: number; worker: string }
  | { type: "budget.blocked"; key: string; neededMicros: number; limitMicros: number }
  | { type: "approval.decided"; key: string; approved: boolean; by: string; comment: string }
  | { type: "approval.expired"; key: string }
  | { type: "timer.fired"; key: string }
  | { type: "run.redriven"; by: string; aiLimitMicros: number }
  | { type: "run.undo_requested"; by: string; reason: string }
  | { type: "run.cancelled"; by: string };

/** Decisions are computed. The same facts always produce the same decisions. */
export type Decision =
  | { type: "step.scheduled"; key: string; waitFor: WaitFor; input: Json; dueAt: number }
  | { type: "step.skipped"; key: string }
  | { type: "retry.scheduled"; key: string; nextAttempt: number; dueAt: number; reason: string }
  | { type: "step.dead"; key: string; error: StepError }
  | { type: "undo.scheduled"; key: string; of: string; input: Json; dueAt: number }
  | { type: "run.completed" }
  | { type: "run.parked"; key: string; phase: "forward" | "undo"; error: StepError }
  | { type: "run.undone" };

export type HistoryBody = Fact | Decision;
export type HistoryEvent = HistoryBody & { seq: number; at: number };

const DECISIONS = new Set<string>([
  "step.scheduled", "step.skipped", "retry.scheduled", "step.dead", "undo.scheduled", "run.completed", "run.parked", "run.undone",
]);
export const isDecision = (e: HistoryBody): e is Decision => DECISIONS.has(e.type);

// --------------------------------------------------------------------- state

export type TaskStatus = "pending" | "skipped" | "scheduled" | "running" | "waiting" | "backoff" | "failed" | "dead" | "done";
export type RunStatus = "running" | "parked" | "undoing" | "completed" | "undone" | "cancelled";

export interface AttemptRecord {
  attempt: number;
  worker: string;
  startedAt: number;
  endedAt: number | null;
  outcome: "running" | "completed" | "failed" | "timed out" | "worker lost";
  message: string;
}

export interface TaskState {
  key: string;
  stepId: string;
  undo: boolean;
  status: TaskStatus;
  waitFor: WaitFor;
  /** Never resets, so attempt numbers stay unique across re-drives. */
  attempt: number;
  /** Attempts that count against the retry policy since the last re-drive. */
  used: number;
  lost: number;
  token: number;
  worker: string;
  startedAt: number;
  dueAt: number;
  input: Json;
  output: Json;
  port: Port;
  error: StepError | null;
  reservedMicros: number;
  costMicros: number;
  /** An attempt ended without a known result, so its effect may exist. */
  uncertain: boolean;
  reused: boolean;
  endSeq: number;
  attempts: AttemptRecord[];
}

export interface RunState {
  status: RunStatus;
  input: JsonObject;
  trigger: string;
  by: string;
  tasks: Record<string, TaskState>;
  undoRequested: boolean;
  parked: { key: string; phase: "forward" | "undo"; error: StepError } | null;
  aiLimitMicros: number;
  aiSpentMicros: number;
  aiReservedMicros: number;
  seq: number;
  startedAt: number;
  updatedAt: number;
  endedAt: number | null;
}

export interface RunRecord {
  id: string;
  number: number;
  workflowId: string;
  workflowName: string;
  version: number;
  status: RunStatus;
  trigger: string;
  startedBy: string;
  startedAt: number;
  updatedAt: number;
  endedAt: number | null;
  events: number;
  /** Short line describing where the run is now. */
  note: string;
  waitingKey: string | null;
  sourceRunId: string | null;
}

export interface Lease {
  runId: string;
  key: string;
  token: number;
  worker: string;
  expiresAt: number;
  timeoutAt: number;
}

export type FaultKind = "fail" | "hang" | "crash";
export interface Fault {
  runId: string;
  key: string;
  kind: FaultKind;
  /** When false the fault clears after one attempt. */
  sticky: boolean;
}

export interface ScheduleRecord {
  workflowId: string;
  cron: string;
  enabled: boolean;
  nextAt: number;
  lastAt: number | null;
  lastRunId: string | null;
  lastProblem: string | null;
}

export interface Effect {
  key: string;
  runId: string;
  stepId: string;
  service: string;
  action: string;
  body: JsonObject;
  response: JsonObject;
  /** Requests received carrying this key, repeats included. */
  calls: number;
  writes: boolean;
  appliedAt: number;
  /** `never` is a tombstone: an undo arrived for a call that never landed. */
  state: "applied" | "undone" | "never";
}

export type Role = "builder" | "approver" | "viewer";
export type WorkerView = { id: string; incarnation: number; alive: boolean; busy: { runId: string; key: string; expiresAt: number }[] };
export interface Settings {
  pace: 1 | 3;
}
