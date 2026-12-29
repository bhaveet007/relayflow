import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { ConflictError, MemoryStore, type Store } from "../core/store.ts";
import type { HistoryEvent } from "../core/types.ts";
import { createApp } from "../server/app.ts";
import { MessagesProvider, httpFromEnv } from "../server/providers.ts";
import { SqliteStore } from "../server/sqlite.ts";

const dir = mkdtempSync(join(tmpdir(), "relayflow-"));
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const small = { order: "SO-1", name: "Ada", email: "ada@example.com", amount: 20, message: "It arrived broken" };
const ev = (seq: number) => ({ type: "run.completed", seq, at: 1 }) as HistoryEvent;
const wait = async <T>(fn: () => Promise<T | false | undefined> | T | false | undefined, ms = 30000): Promise<T> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error("Timed out waiting");
};
function client(base: string) {
  let cookie = "";
  const go = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(base + path, { method, headers: { cookie, ...(method === "GET" ? {} : { "content-type": "application/json" }), ...headers }, ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }) });
    const set = r.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0]!;
    return { status: r.status, body: (await r.json()) as any };
  };
  return { go, cookie: () => cookie };
}
async function boot(name: string, env: Record<string, string> = {}) {
  env = { RELAYFLOW_SAMPLE_RUNS: "0", ...env };
  const app = createApp({ db: join(dir, name), web: dir, env });
  await new Promise<void>((ok) => app.server.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  await wait(() => app.engine.workers().filter((w) => w.alive).length === 2);
  return { app, base };
}

for (const [name, make] of [["memory", () => new MemoryStore()], ["sqlite", () => new SqliteStore(join(dir, "contract.db"))]] as [string, () => Store][]) {
  test(`store contract: ${name}`, () => {
    const s = make();
    s.appendEvents("a", 0, [ev(1), ev(2)]);
    assert.throws(() => s.appendEvents("a", 1, [ev(2)]), ConflictError);
    s.put("meta", "k", { v: 1 });
    assert.throws(() => s.transaction(() => { s.put("meta", "k", { v: 2 }); s.put("meta", "new", 1); s.delete("meta", "k"); s.appendEvents("a", 2, [ev(3)]); throw new Error("stop"); }), /stop/);
    assert.deepEqual(s.get("meta", "k"), { v: 1 });
    assert.equal(s.get("meta", "new"), undefined);
    assert.equal(s.readEvents("a").length, 2);
    s.transaction(() => s.transaction(() => s.appendEvents("a", 2, [ev(3)])));
    assert.deepEqual(s.readEvents("a").map((e) => e.seq), [1, 2, 3]);
    if (s instanceof SqliteStore) s.close();
  });
}

test("roles are enforced on every route", async () => {
  const { app, base } = await boot("roles.db");
  try {
    const none = client(base);
    assert.equal((await none.go("GET", "/api/state")).status, 401);
    const as = async (role: string) => { const c = client(base); assert.equal((await c.go("POST", "/api/session", { role })).status, 200); return c; };
    const [builder, approver, viewer] = [await as("builder"), await as("approver"), await as("viewer")];
    assert.equal((await builder.go("POST", "/api/session", { role: "admin" })).status, 400);
    const run = (await builder.go("POST", "/api/runs", { workflowId: "refund-triage" })).body.id as string;
    const matrix: [string, string, unknown, string][] = [
      ["POST", "/api/runs", { workflowId: "refund-triage" }, "b"], ["PUT", "/api/workflows/refund-triage/draft", { rev: 1, name: "x" }, "b"],
      ["POST", "/api/workflows/refund-triage/publish", {}, "b"], ["PUT", "/api/workflows/refund-triage/schedule", { cron: "0 9 * * *", enabled: false }, "b"],
      ["PUT", `/api/runs/${run}/faults/refund`, { kind: "fail" }, "b"], ["POST", "/api/workers/worker-2/start", {}, "b"], ["PUT", "/api/settings", { pace: 1 }, "b"],
      ["GET", `/api/runs/${run}`, undefined, "bav"], ["GET", `/api/runs/${run}/verify`, undefined, "bav"], ["GET", "/api/state", undefined, "bav"],
    ];
    for (const [m, p, b, who] of matrix) for (const [k, c] of [["b", builder], ["a", approver], ["v", viewer]] as const)
      assert.equal((await c.go(m, p, b)).status, who.includes(k) ? 200 : 403, `${m} ${p} as ${k}`);
    await wait(async () => (await viewer.go("GET", `/api/runs/${run}`)).body.run.waitingKey === "review");
    assert.equal((await builder.go("POST", `/api/runs/${run}/approvals/review`, { approved: true })).status, 403);
    assert.equal((await approver.go("POST", `/api/runs/${run}/approvals/review`, { approved: true })).status, 200);
    assert.equal((await approver.go("POST", `/api/runs/${run}/approvals/review`, { approved: true })).status, 409);
    assert.equal((await builder.go("POST", "/api/runs", { workflowId: "x" }, { origin: "https://evil.example" })).status, 403);
    assert.equal((await fetch(`${base}/api/runs`, { method: "POST", headers: { cookie: builder.cookie(), "content-type": "text/plain" }, body: "{}" })).status, 415);
    assert.equal((await fetch(`${base}/..%2f..%2fpackage.json`)).status, 404);
  } finally { await app.close(); }
});

test("a real worker process is killed mid-step and the run still finishes once", async () => {
  const { app, base } = await boot("kill.db");
  try {
    const c = client(base);
    await c.go("POST", "/api/session", { role: "builder" });
    const id = (await c.go("POST", "/api/runs", { workflowId: "refund-triage", input: small })).body.id as string;
    const worker = await wait(() => { const t = app.engine.state(id).tasks.refund!; return t.status === "running" && t.worker; });
    const pid = app.host.pid(worker)!;
    process.kill(pid, "SIGKILL");
    await wait(() => app.engine.run(id).run.status === "completed");
    assert.throws(() => process.kill(pid, 0));
    const t = app.engine.state(id).tasks.refund!;
    assert.deepEqual(t.attempts.map((a) => a.outcome), ["worker lost", "completed"]);
    assert.equal(app.engine.effectsOf(id).filter((e) => e.stepId === "refund").length, 1);
  } finally { await app.close(); }
});

test("live updates: ordered, and a reconnect misses nothing", async () => {
  const { app, base } = await boot("sse.db");
  try {
    const c = client(base);
    await c.go("POST", "/api/session", { role: "builder" });
    const listen = async (last?: string, stop: (ids: string[], data: any[]) => boolean = () => false) => {
      const ctl = new AbortController();
      const r = await fetch(`${base}/api/events`, { headers: { cookie: c.cookie(), ...(last ? { "last-event-id": last } : {}) }, signal: ctl.signal });
      const ids: string[] = []; const data: any[] = [];
      let buf = "";
      for await (const part of r.body!) {
        buf += Buffer.from(part).toString();
        for (let i = buf.indexOf("\n\n"); i >= 0; i = buf.indexOf("\n\n")) {
          const msg = buf.slice(0, i); buf = buf.slice(i + 2);
          const id = /^id: (.+)$/m.exec(msg)?.[1]; const d = /^data: (.+)$/m.exec(msg)?.[1];
          if (id) ids.push(id);
          if (d) data.push(JSON.parse(d));
        }
        if (stop(ids, data)) break;
      }
      ctl.abort();
      return { ids, data };
    };
    const first = listen(undefined, (ids) => ids.length >= 5);
    const id = (await c.go("POST", "/api/runs", { workflowId: "refund-triage", input: small })).body.id as string;
    const a = await first;
    await wait(() => app.engine.run(id).run.status === "completed");
    const b = await listen(a.ids.at(-1), (_i, d) => d.some((m) => m.type === "history" && m.run.status === "completed"));
    const seqs = [...a.data, ...b.data].filter((m) => m.type === "history" && m.runId === id).flatMap((m) => m.events.map((e: HistoryEvent) => e.seq));
    assert.deepEqual(seqs, app.engine.run(id).events.map((e) => e.seq));
    const old = await listen("deadbeef-3", (_i, d) => d.length > 0);
    assert.equal(old.data[0].type, "reset");
  } finally { await app.close(); }
});

test("the whole server is killed mid-step and the run finishes after a restart", async () => {
  const main = fileURLToPath(new URL("../server/main.ts", import.meta.url));
  const up = async (): Promise<{ p: ChildProcess; base: string }> => {
    const p = spawn(process.execPath, [main], { env: { ...process.env, PORT: "0", RELAYFLOW_DB: join(dir, "crash.db"), RELAYFLOW_SAMPLE_RUNS: "0" }, stdio: ["ignore", "pipe", "inherit"] });
    const base = await new Promise<string>((ok) => p.stdout!.on("data", (d: Buffer) => { const m = /http:\S+/.exec(d.toString()); if (m) ok(m[0]); }));
    return { p, base };
  };
  const a = await up();
  let c = client(a.base);
  await c.go("POST", "/api/session", { role: "builder" });
  const id = (await c.go("POST", "/api/runs", { workflowId: "refund-triage", input: small })).body.id as string;
  await wait(async () => /Send the refund/.test((await c.go("GET", `/api/runs/${id}`)).body.run.note));
  a.p.kill("SIGKILL");
  await new Promise((r) => a.p.once("exit", r));
  const b = await up();
  try {
    c = client(b.base);
    await c.go("POST", "/api/session", { role: "builder" });
    const r = await wait(async () => { const x = (await c.go("GET", `/api/runs/${id}`)).body; return x.run.status === "completed" && x; });
    assert.equal(r.events.filter((e: any) => e.type === "attempt.lost" && e.key === "refund").length, 1);
    assert.equal(r.events.filter((e: any) => e.type === "attempt.started" && e.key === "order").length, 1);
    assert.equal(r.effects.filter((e: any) => e.stepId === "refund").length, 1);
    assert.equal((await c.go("GET", `/api/runs/${id}/verify`)).body.ok, true);
  } finally { b.p.kill("SIGKILL"); await new Promise((r) => b.p.once("exit", r)); }
});

test("webhooks: signed, and a repeat delivery starts one run", async () => {
  const { app, base } = await boot("hook.db", { RELAYFLOW_HOOK_SECRET: "s3cret" });
  try {
    const raw = JSON.stringify(small);
    const sig = `sha256=${createHmac("sha256", "s3cret").update(raw).digest("hex")}`;
    const post = async (s: string) => { const r = await fetch(`${base}/hooks/refund-triage`, { method: "POST", headers: { "x-relayflow-signature": s, "idempotency-key": "d1" }, body: raw }); return { status: r.status, body: (await r.json()) as any }; };
    assert.equal((await post("sha256=" + "0".repeat(64))).status, 401);
    const [x, y] = [await post(sig), await post(sig)];
    assert.equal(x.status, 202);
    assert.equal(x.body.runId, y.body.runId);
  } finally { await app.close(); }
});

test("real web requests: allow list, idempotency header, redirects and failures", async () => {
  const seen: string[] = [];
  const s = createServer((q, r) => {
    seen.push(String(q.headers["idempotency-key"]));
    if (q.url === "/go") { r.writeHead(302, { location: "http://169.254.169.254/" }); return r.end(); }
    if (q.url === "/down") { r.writeHead(503); return r.end(); }
    r.writeHead(200, { "idempotent-replayed": "true" }); r.end('{"ok":true}');
  });
  await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
  const at = `127.0.0.1:${(s.address() as AddressInfo).port}`;
  const http = httpFromEnv({ RELAYFLOW_HTTP_ALLOW: at })!;
  const go = (url: string) => http({ method: "POST", url, body: {}, idempotencyKey: "r1/pay", signal: new AbortController().signal });
  assert.deepEqual(await go(`http://${at}/`), { output: { status: 200, body: { ok: true } }, reused: true });
  assert.equal(seen[0], "r1/pay");
  await assert.rejects(go("http://localhost:1/"), /allow list/);
  await assert.rejects(go("file:///etc/passwd"), /allow list/);
  await assert.rejects(go(`http://${at}/go`), (e: any) => e.retryable === false);
  await assert.rejects(go(`http://${at}/down`), (e: any) => e.retryable === true && e.code === "NO_REPLY");
  s.close();
});

test("AI provider: request shape, cost within its reserve, early stop refused (against a local stand-in server)", async () => {
  let sent: any; let stop = "end_turn"; let status = 200;
  const s = createServer((q, r) => { let b = ""; q.on("data", (d) => (b += d)); q.on("end", () => { sent = { headers: q.headers, body: JSON.parse(b) }; r.writeHead(status); r.end(JSON.stringify({ stop_reason: stop, content: [{ type: "text", text: '{"label":"damaged","confidence":0.9,"reason":"ok"}' }], usage: { input_tokens: 150, output_tokens: 40 } })); }); });
  await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
  const p = new MessagesProvider({ key: "k", model: "m", inPerM: 2, outPerM: 10, base: `http://127.0.0.1:${(s.address() as AddressInfo).port}` });
  const input = { task: "classify" as const, instructions: "Pick", text: "broken", labels: [{ name: "damaged", hints: "" }, { name: "late", hints: "" }], fields: [] };
  const r = await p.run(input);
  assert.equal(r.output.label, "damaged");
  assert.equal(r.costMicros, 700);
  assert.ok(r.costMicros <= p.maxCostMicros(input));
  assert.equal(sent.headers["x-api-key"], "k");
  assert.deepEqual(sent.body.output_config.format.schema.properties.label.enum, ["damaged", "late"]);
  stop = "max_tokens";
  await assert.rejects(p.run(input), /stopped early/);
  status = 429;
  await assert.rejects(p.run(input), (e: any) => e.retryable === true);
  s.close();
});
