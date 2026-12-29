import assert from "node:assert/strict";
import { test } from "node:test";
import { PORTS, makeStep } from "../core/graph.ts";
import { isOver, isSettling, verifyReplay } from "../core/history.ts";
import type { Definition, FaultKind, Json, RunState, StepKind } from "../core/types.ts";
import { rng, setup, type Rig } from "./harness.ts";

/** Set CHAOS_RUNS for a longer soak. */
const RUNS = Number(process.env.CHAOS_RUNS ?? 400);

function randomDefinition(seed: number): Definition {
  const r = rng(seed);
  const n = 4 + r.int(9);
  const def: Definition = { steps: [makeStep("trigger", "t", 0, 0)], edges: [], onFailure: r.chance(0.5) ? "undo" : "park", aiLimitMicros: 1e6 };
  for (let i = 1; i <= n; i++) {
    const kind = r.pick<StepKind>(["http", "http", "http", "transform", "ai", "condition", "approval", "delay"]);
    const s = makeStep(kind, `s${i}`, i, 0);
    s.timeoutMs = 4000;
    const prev = def.steps[r.int(def.steps.length)]!;
    if (s.kind === "http") s.config = { ...s.config, action: r.pick(["payments.refund", "crm.deal", "ledger.post", "orders.get"]), undo: r.chance(0.7), body: { amount: `{{ trigger.amount }}`, from: `{{ steps.${prev.id} }}` } };
    if (s.kind === "condition") s.config = { expression: `trigger.amount > ${r.int(200)}` };
    if (s.kind === "delay") s.config = { ms: r.int(4000) };
    def.steps.push(s);
    for (let k = 0; k < 1 + r.int(3); k++) {
      const from = k ? def.steps[r.int(i)]! : prev;
      const port = r.pick(PORTS[from.kind]);
      const id = `${from.id}.${port}-${s.id}`;
      if (!def.edges.some((e) => e.id === id)) def.edges.push({ id, from: from.id, port, to: s.id });
    }
  }
  return def;
}

async function drive(seed: number, chaos: boolean) {
  const def = randomDefinition(seed);
  const rig: Rig = setup({ seed: false });
  let { engine, host } = rig;
  const r = rng(seed ^ 0x5bd1e995);
  engine.createWorkflow({ id: "w", name: "Random", summary: "", draft: def });
  engine.publish("w", "Test", "");
  const id = engine.startRun({ workflowId: "w", trigger: "manual", by: "Test", input: { name: "x", amount: rng(seed).int(200) } }).id;
  const keys = def.steps.slice(1).flatMap((s) => [s.id, `${s.id}~undo`]);
  let parked = 0;
  let chaosLeft = chaos ? 40 : 0;
  for (let i = 0; i < 4000; i++) {
    const s = engine.state(id);
    if (isOver(s)) break;
    if (s.status === "parked") { parked++; engine.redrive(id, "Test"); }
    const waiting = engine.run(id).run.waitingKey;
    // The answer depends only on the step, so both runs of a seed get the same one.
    if (waiting && s.status === "running" && !isSettling(s)) engine.decide(id, waiting, rng(seed + waiting.length * 7 + Number(waiting.slice(1))).chance(0.7), "Approver", "");
    if (chaosLeft && r.chance(0.35)) {
      chaosLeft--;
      const act = r.int(5);
      if (act <= 1 && !isOver(engine.state(id))) engine.setFault(id, r.pick(open(engine.state(id), keys)), r.pick<FaultKind>(["fail", "hang", "crash"]), r.chance(0.35));
      else if (act === 2) host.kill(r.pick(["worker-1", "worker-2"]));
      else if (act === 3) {
        engine.stop(); host.kill("worker-1"); host.kill("worker-2");
        await rig.clock.advance(r.int(5000));
        ({ engine, host } = rig.boot());
      } else { host.start("worker-1"); host.start("worker-2"); }
    }
    if (!chaosLeft) { host.start("worker-1"); host.start("worker-2"); }
    await rig.clock.advance(50 + r.int(700));
  }
  return { ...engine.run(id), state: engine.state(id), parked };
}

test(`${RUNS} random workflows under kills, restarts, timeouts and failures`, async () => {
  let faults = 0;
  let undone = 0;
  let parked = 0;
  for (let seed = 1; seed <= RUNS; seed++) {
    const calm = await drive(seed, false);
    const wild = await drive(seed, true);
    const at = `seed ${seed}`;
    assert.equal(calm.run.status, "completed", at);
    assert.ok(isOver(wild.state), `${at} never ended: ${wild.run.note}`);
    parked += wild.parked;

    // One effect per step, however many times it was asked for.
    const per = new Map<string, number>();
    for (const e of wild.effects) per.set(e.stepId, (per.get(e.stepId) ?? 0) + 1);
    assert.ok([...per.values()].every((n) => n === 1), at);

    // Never two owners of one step, and no result accepted from an old owner.
    const owner = new Map<string, number>();
    for (const e of wild.events) {
      if (e.type === "attempt.started") { assert.ok(!owner.has(e.key), `${at} two owners`); owner.set(e.key, e.token); }
      if (e.type === "attempt.completed" || e.type === "attempt.failed" || e.type === "attempt.timed_out" || e.type === "attempt.lost") {
        assert.equal(owner.get(e.key), e.token, at);
        owner.delete(e.key);
        if (e.type !== "attempt.completed") faults++;
      }
    }
    for (const k of Object.keys(wild.state.tasks)) assert.ok(wild.events.filter((e) => e.type === "attempt.completed" && e.key === k).length <= 1, at);

    const report = verifyReplay(wild.definition, wild.events);
    assert.ok(report.ok, `${at} ${JSON.stringify(report.mismatch)}`);
    assert.ok(wild.state.aiSpentMicros <= wild.state.aiLimitMicros && wild.state.aiReservedMicros === 0, at);

    if (wild.run.status === "completed") {
      const outputs = (x: typeof calm): Record<string, Json> => Object.fromEntries(Object.values(x.state.tasks).map((t) => [t.key, t.output]));
      assert.deepEqual(outputs(wild), outputs(calm), `${at} chaos changed the result`);
      assert.deepEqual(wild.effects.map((e) => e.stepId).sort(), calm.effects.map((e) => e.stepId).sort(), at);
    } else {
      undone++;
      const undoSteps = new Set(wild.definition.steps.filter((s) => s.kind === "http" && s.config.undo).map((s) => s.id));
      for (const e of wild.effects) if (undoSteps.has(e.stepId)) assert.notEqual(e.state, "applied", `${at} ${e.stepId} was left behind`);
    }
  }
  console.log(`  ${faults} attempts failed, timed out or lost; ${undone} runs undone; ${parked} re-drives`);
  assert.ok(faults > RUNS && undone > 0 && parked > 0, "the chaos did something");
});

/** Aim at steps that have not finished, so most planted faults go off. */
function open(s: RunState, keys: string[]): string[] {
  const l = keys.filter((k) => { const t = s.tasks[k]; return t ? t.status !== "done" && t.status !== "skipped" : k.endsWith("~undo"); });
  return l.length ? l : keys;
}
