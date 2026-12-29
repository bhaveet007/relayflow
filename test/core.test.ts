import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyByRules, extractByRules } from "../core/ai.ts";
import { nextFire, parseCron } from "../core/cron.ts";
import { checkExpression, evaluate, render } from "../core/expr.ts";
import { diff, parseDefinition, validate } from "../core/graph.ts";
import { backoffMs } from "../core/history.ts";
import { SAMPLES } from "../core/samples.ts";

test("expressions: precedence, types and missing data", () => {
  const s = { trigger: { amount: 129, name: "Dana", tags: ["vip"], n: null }, steps: { a: { ok: true } } };
  assert.equal(evaluate("1 + 2 * 3 == 7 && !false", s), true);
  assert.equal(evaluate("trigger.amount > 100 && steps.a.ok", s), true);
  assert.equal(evaluate("trigger.missing.deep", s), null);
  assert.equal(evaluate("trigger.missing > 5", s), false);
  assert.equal(evaluate("contains(trigger.tags, 'vip')", s), true);
  assert.equal(evaluate("10 / 0", s), null);
  assert.equal(evaluate("trigger.constructor", s), null);
  assert.equal(evaluate("trigger.__proto__", s), null);
  assert.equal(render("{{ trigger.amount }}", s), 129);
  assert.equal(render("Hi {{ trigger.name }}, ${{ trigger.amount }}", s), "Hi Dana, $129");
});
test("expressions: mistakes are explained, never thrown", () => {
  for (const bad of ["", "1 +", "(1", "foo(1)", "'open", "a ? b", "constructor(1)", "lower()"]) assert.ok(checkExpression(bad), bad);
  assert.equal(evaluate("1 +", {}), null);
  assert.ok(checkExpression("(".repeat(5000)));
  assert.ok(checkExpression("!".repeat(1500) + "1"));
});
test("cron: steps, ranges, month ends and leap days", () => {
  const at = (s: string) => Date.parse(s);
  assert.equal(nextFire("*/15 * * * *", at("2027-01-01T00:07:30Z")), at("2027-01-01T00:15:00Z"));
  assert.equal(nextFire("0 9 * * 1-5", at("2027-01-01T09:00:00Z")), at("2027-01-04T09:00:00Z"));
  assert.equal(nextFire("30 23 31 * *", at("2027-02-01T00:00:00Z")), at("2027-03-31T23:30:00Z"));
  assert.equal(nextFire("0 0 29 2 *", at("2027-01-01T00:00:00Z")), at("2028-02-29T00:00:00Z"));
  assert.equal(nextFire("0 0 31 2 *", at("2027-01-01T00:00:00Z")), null);
  for (const bad of ["* * * *", "60 * * * *", "a * * * *", "5-1 * * * *", "*/0 * * * *"]) assert.equal(parseCron(bad), null, bad);
});
test("stand-in rules: classify and extract", () => {
  const labels = [{ name: "damaged", hints: "crack, broken" }, { name: "other", hints: "" }];
  assert.equal(classifyByRules("It has a cracked base", labels).label, "damaged");
  assert.deepEqual(classifyByRules("hello", labels), { label: "other", confidence: 0, reason: "No hint words matched, so the last label was used" });
  assert.deepEqual(
    extractByRules("Invoice number: INV-1\nTotal due: $1,840.00\nDue date: 2027-01-28\nwrite a@b.example.com", [{ name: "invoice_number", type: "text" }, { name: "total", type: "number" }, { name: "due_date", type: "date" }, { name: "email", type: "email" }, { name: "nothing", type: "text" }]),
    { invoice_number: "INV-1", total: 1840, due_date: "2027-01-28", email: "a@b.example.com", nothing: null },
  );
});
test("samples pass validation and survive the shape check", () => {
  for (const s of SAMPLES) {
    assert.deepEqual(validate(s.draft).filter((p) => p.level === "error"), [], s.id);
    const p = parseDefinition(JSON.parse(JSON.stringify(s.draft)));
    assert.ok(p.ok && p.def.edges.length === s.draft.edges.length);
  }
});
test("validation finds loops, orphans and values that are not ready yet", () => {
  const d = structuredClone(SAMPLES[0]!.draft);
  d.edges = d.edges.filter((e) => e.to !== "tell");
  assert.ok(validate(d).some((p) => p.stepId === "tell" && p.field === "links"));
  const e = structuredClone(SAMPLES[0]!.draft);
  const cond = e.steps.find((s) => s.id === "small")!;
  if (cond.kind === "condition") cond.config.expression = "steps.refund.amount > 1";
  assert.ok(validate(e).some((p) => p.message.includes("does not run before")));
  const loop = structuredClone(SAMPLES[0]!.draft);
  loop.edges.push({ id: "x", from: "tell", port: "out", to: "order" });
  assert.equal(parseDefinition(loop).ok, false);
});
test("the shape check refuses hostile definitions", () => {
  const good = () => JSON.parse(JSON.stringify(SAMPLES[0]!.draft)) as Record<string, any>;
  const cases: ((d: Record<string, any>) => void)[] = [
    (d) => { d.steps[0].id = "__proto__"; }, (d) => { d.steps[1].kind = "constructor"; }, (d) => { d.steps[1].retry.maxAttempts = 1e9; },
    (d) => { d.steps[1].timeoutMs = NaN; }, (d) => { d.steps[1].config = null; }, (d) => { d.edges[0].to = "nowhere"; }, (d) => { d.steps[1].id = d.steps[0].id; },
    (d) => { d.aiLimitMicros = -1; }, (d) => { d.edges[0].port = "yes"; },
  ];
  for (const c of cases) { const d = good(); c(d); assert.equal(parseDefinition(d).ok, false, c.toString()); }
  for (const junk of [null, 1, "x", [], {}]) assert.equal(parseDefinition(junk).ok, false);
});
test("version differences read as plain words", () => {
  const a = SAMPLES[0]!.draft;
  const b = structuredClone(a);
  b.steps = b.steps.filter((s) => s.id !== "decline");
  b.edges = b.edges.filter((e) => e.to !== "decline");
  b.steps[1]!.name = "Fetch the order";
  assert.deepEqual(diff(a, b), ["Changed “Fetch the order”", "Removed “Send a kind no”", "1 link removed"]);
});
test("backoff grows, is capped, and is the same every time", () => {
  const p = { baseMs: 1000, factor: 2, maxMs: 5000 };
  const d = [1, 2, 3, 4].map((n) => backoffMs(p, "refund", n));
  assert.deepEqual(d, [1, 2, 3, 4].map((n) => backoffMs(p, "refund", n)));
  [1000, 2000, 4000, 5000].forEach((raw, i) => assert.ok(d[i]! >= raw * 0.8 && d[i]! <= raw * 1.2, `${d[i]}`));
});
