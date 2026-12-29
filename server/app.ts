import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { Api } from "../core/api.ts";
import { systemClock } from "../core/clock.ts";
import { Engine, Refusal, type EngineMessage } from "../core/engine.ts";
import { Sandbox } from "../core/sandbox.ts";
import { seedRuns, seedSamples } from "../core/samples.ts";
import type { JsonObject } from "../core/types.ts";
import { ProcessHost } from "./processes.ts";
import { aiFromEnv } from "./providers.ts";
import { SqliteStore } from "./sqlite.ts";

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".woff": "font/woff", ".json": "application/json" };
const SAFE = {
  "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin", "x-frame-options": "DENY",
  "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
};
const MAX_BODY = 512 * 1024;
const KEEP = 1000;

export interface App { server: Server; engine: Engine; host: ProcessHost; close(): Promise<void> }

export function createApp(o: { db: string; web: string; env: NodeJS.ProcessEnv }): App {
  const store = new SqliteStore(o.db);
  const clients = new Set<ServerResponse>();
  // Event ids restart with the process, so the boot id tells a client when to reload everything.
  const boot = randomBytes(4).toString("hex");
  const recent: { id: number; line: string }[] = [];
  let lastId = 0;
  let api: Api | null = null;
  const publish = (m: EngineMessage) => {
    const id = ++lastId;
    const line = `id: ${boot}-${id}\ndata: ${JSON.stringify(api ? api.outgoing(m) : m)}\n\n`;
    recent.push({ id, line });
    if (recent.length > KEEP) recent.shift();
    for (const c of clients) c.write(line);
  };
  const engine = new Engine({ store, clock: systemClock, ai: aiFromEnv(o.env), emit: publish });
  const sandbox = new Sandbox(store, Date.now, (effect) => publish({ type: "effect", effect }));
  const host = new ProcessHost(engine, sandbox);
  const workerIds = ["worker-1", "worker-2"];
  api = new Api({ engine, host, mode: "server", workerIds, newToken: () => randomBytes(24).toString("base64url") });
  const app = api;
  if (!engine.workflows().length) { seedSamples(engine); if (o.env.RELAYFLOW_SAMPLE_RUNS !== "0") seedRuns(engine); }
  engine.start();
  for (const id of workerIds) host.start(id);

  const json = (res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...SAFE, ...extra });
    res.end(JSON.stringify(body));
  };
  const tokenOf = (req: IncomingMessage) => /(?:^|;\s*)rf_session=([\w-]+)/.exec(req.headers.cookie ?? "")?.[1] ?? null;
  const readBody = async (req: IncomingMessage): Promise<Buffer> => {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const p of req as AsyncIterable<Buffer>) {
      size += p.length;
      if (size > MAX_BODY) throw new Refusal(413, "That is too large");
      parts.push(p);
    }
    return Buffer.concat(parts);
  };
  const parse = (raw: Buffer): unknown => {
    if (!raw.length) return {};
    try { return JSON.parse(raw.toString("utf8")); } catch { throw new Refusal(400, "The body is not valid JSON"); }
  };

  const hook = (req: IncomingMessage, res: ServerResponse, workflowId: string, raw: Buffer) => {
    const secret = o.env.RELAYFLOW_HOOK_SECRET;
    if (!secret) return json(res, 404, { error: "Webhooks are off. Set RELAYFLOW_HOOK_SECRET" });
    const want = createHmac("sha256", secret).update(raw).digest();
    const got = Buffer.from(/^sha256=([0-9a-f]{64})$/.exec(String(req.headers["x-relayflow-signature"]))?.[1] ?? "", "hex");
    if (got.length !== want.length || !timingSafeEqual(got, want)) return json(res, 401, { error: "The signature does not match" });
    const input = parse(raw);
    if (typeof input !== "object" || input === null || Array.isArray(input)) throw new Refusal(400, "Send a JSON object");
    const key = req.headers["idempotency-key"];
    const run = engine.startRun({ workflowId, trigger: "webhook", by: "Webhook", input: input as JsonObject, ...(typeof key === "string" && key ? { dedupeKey: `hook:${workflowId}:${key}` } : {}) });
    json(res, 202, { runId: run.id });
  };

  const events = (req: IncomingMessage, res: ServerResponse) => {
    if (!app.roleOf(tokenOf(req))) return json(res, 401, { error: "Sign in first" });
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive", ...SAFE });
    const [b, n] = String(req.headers["last-event-id"] ?? "").split("-");
    if (b) {
      const from = Number(n);
      if (b === boot && (recent[0]?.id ?? 1) <= from + 1) for (const r of recent) { if (r.id > from) res.write(r.line); }
      else res.write(`data: {"type":"reset"}\n\n`);
    } else res.write(": hello\n\n");
    clients.add(res);
    res.on("close", () => clients.delete(res));
  };
  const beat = setInterval(() => { for (const c of clients) c.write(": still here\n\n"); }, 15000);

  const page = async (res: ServerResponse, path: string) => {
    const root = normalize(o.web);
    let file = normalize(join(root, decodeURIComponent(path)));
    if (file !== root && !file.startsWith(root + sep)) return json(res, 404, { error: "Not found" });
    if (!extname(file)) file = join(root, "index.html");
    try {
      const data = await readFile(file);
      res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache", ...SAFE });
      res.end(data);
    } catch { json(res, 404, { error: file.endsWith("index.html") ? "Run npm run build:server first" : "Not found" }); }
  };

  const server = createServer((req, res) => {
    void (async () => {
      const method = req.method ?? "GET";
      const path = new URL(req.url ?? "/", "http://x").pathname;
      try {
        const hooked = /^\/hooks\/([\w-]+)$/.exec(path);
        if (hooked && method === "POST") return hook(req, res, hooked[1]!, await readBody(req));
        if (!path.startsWith("/api/")) return method === "GET" ? await page(res, path) : json(res, 405, { error: "Not allowed" });
        if (path === "/api/events") return events(req, res);
        let body: unknown;
        if (method !== "GET") {
          const origin = req.headers.origin;
          if (origin && new URL(origin).host !== req.headers.host) throw new Refusal(403, "Requests from other sites are not allowed");
          if (!/^application\/json\b/.test(req.headers["content-type"] ?? "")) throw new Refusal(415, "Send JSON");
          body = parse(await readBody(req));
        }
        if (path === "/api/session") {
          const cookie = (v: string, more = "") => ({ "set-cookie": `rf_session=${v}; HttpOnly; SameSite=Strict; Path=/${more}` });
          if (method === "POST") { const s = app.signIn((body as { role?: unknown } | null)?.role); return json(res, 200, { role: s.role }, cookie(s.token)); }
          if (method === "DELETE") { app.signOut(tokenOf(req)); return json(res, 200, {}, cookie("", "; Max-Age=0")); }
        }
        const r = app.handle({ method, path, body, token: tokenOf(req) });
        json(res, r.status, r.body);
      } catch (e) {
        if (res.headersSent) res.end();
        else if (e instanceof Refusal) json(res, e.status, { error: e.message });
        else json(res, 500, { error: "Something went wrong" });
      }
    })();
  });

  return {
    server, engine, host,
    close: async () => {
      clearInterval(beat);
      engine.stop();
      host.killAll();
      for (const c of clients) c.end();
      server.closeAllConnections();
      await new Promise((ok) => server.close(ok));
      store.close();
    },
  };
}
