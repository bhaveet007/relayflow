import type { JsonObject, RunRecord } from "../../core/types.ts";
import { act, markGuide } from "./app-state.ts";
import { go } from "./router.ts";

export async function startRun(workflowId: string, o: { input?: JsonObject; version?: number; sourceRunId?: string } = {}) {
  const r = await act<RunRecord>("POST", "/api/runs", { workflowId, ...o });
  if (!r) return;
  markGuide("run");
  go(`/runs/${r.id}`);
}
