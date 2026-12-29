import type { Json, JsonObject } from "./types.ts";

/**
 * A small, total expression language for conditions and templates.
 * There is no eval, no property access beyond plain data, and no clock or
 * randomness, so an expression gives the same answer on every replay.
 * Bad data yields null, never an exception.
 */
type Node =
  | { t: "lit"; v: Json }
  | { t: "path"; parts: string[] }
  | { t: "un"; op: string; a: Node }
  | { t: "bin"; op: string; a: Node; b: Node }
  | { t: "call"; fn: string; args: Node[] };

export class ExprError extends Error {}

type Tok = { k: "num" | "str" | "id" | "op" | "end"; v: string };
const OPS = ["&&", "||", "==", "!=", ">=", "<=", ">", "<", "+", "-", "*", "/", "%", "!", "(", ")", ",", "."];

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9]/.test(c)) {
      const m = /^[0-9]+(\.[0-9]+)?/.exec(src.slice(i))!;
      out.push({ k: "num", v: m[0] });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
      out.push({ k: "id", v: m[0] });
      i += m[0].length;
      continue;
    }
    if (c === '"' || c === "'") {
      const end = src.indexOf(c, i + 1);
      if (end < 0) throw new ExprError("A quote is not closed");
      out.push({ k: "str", v: src.slice(i + 1, end) });
      i = end + 1;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new ExprError(`Unexpected character ${c}`);
    out.push({ k: "op", v: op });
    i += op.length;
  }
  out.push({ k: "end", v: "" });
  return out;
}

const num = (v: Json | undefined): number => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN);
const fin = (n: number): Json => (Number.isFinite(n) ? n : null);
export const truthy = (v: Json): boolean => v !== null && v !== false && v !== 0 && v !== "";
export const show = (v: Json | undefined): string => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));

const FUNCS: Record<string, { args: [number, number]; run: (a: Json[]) => Json }> = {
  lower: { args: [1, 1], run: ([a]) => show(a).toLowerCase() },
  upper: { args: [1, 1], run: ([a]) => show(a).toUpperCase() },
  trim: { args: [1, 1], run: ([a]) => show(a).trim() },
  number: { args: [1, 1], run: ([a]) => fin(num(typeof a === "string" ? a.replace(/[$,\s]/g, "") : a)) },
  round: { args: [1, 2], run: ([a, d]) => { const p = 10 ** Math.min(6, Math.max(0, num(d ?? 0) || 0)); return fin(Math.round(num(a) * p) / p); } },
  min: { args: [1, 8], run: (a) => fin(Math.min(...a.map(num))) },
  max: { args: [1, 8], run: (a) => fin(Math.max(...a.map(num))) },
  abs: { args: [1, 1], run: ([a]) => fin(Math.abs(num(a))) },
  len: { args: [1, 1], run: ([a]) => (Array.isArray(a) || typeof a === "string" ? a.length : 0) },
  contains: { args: [2, 2], run: ([a, b]) => (Array.isArray(a) ? a.some((x) => equal(x, b ?? null)) : show(a).toLowerCase().includes(show(b).toLowerCase())) },
  coalesce: { args: [1, 8], run: (a) => a.find((x) => x !== null && x !== "") ?? null },
  when: { args: [3, 3], run: ([c, a, b]) => (truthy(c ?? null) ? a : b) ?? null },
};
export const FUNCTION_NAMES = Object.keys(FUNCS);

function equal(a: Json, b: Json): boolean {
  if (typeof a === "number" || typeof b === "number") return num(a) === num(b);
  if (typeof a === "object" || typeof b === "object") return JSON.stringify(a) === JSON.stringify(b);
  return a === b;
}

function parse(src: string): Node {
  if (src.length > 2000) throw new ExprError("The expression is too long");
  const toks = lex(src);
  let p = 0;
  let depth = 0;
  const peek = () => toks[p]!;
  const eat = (v: string) => (peek().k === "op" && peek().v === v ? (p++, true) : false);
  const levels = [["||"], ["&&"], ["==", "!="], [">=", "<=", ">", "<"], ["+", "-"], ["*", "/", "%"]];
  const bin = (l: number): Node => {
    const ops = levels[l];
    if (!ops) return unary();
    let a = bin(l + 1);
    while (peek().k === "op" && ops.includes(peek().v)) {
      const op = toks[p++]!.v;
      a = { t: "bin", op, a, b: bin(l + 1) };
    }
    return a;
  };
  const unary = (): Node => {
    if (++depth > 100) throw new ExprError("The expression is nested too deeply");
    try {
      if (eat("!")) return { t: "un", op: "!", a: unary() };
      if (eat("-")) return { t: "un", op: "-", a: unary() };
      return primary();
    } finally { depth--; }
  };
  const primary = (): Node => {
    const tok = toks[p++]!;
    if (tok.k === "num") return { t: "lit", v: Number(tok.v) };
    if (tok.k === "str") return { t: "lit", v: tok.v };
    if (tok.k === "op" && tok.v === "(") {
      const n = bin(0);
      if (!eat(")")) throw new ExprError("A bracket is not closed");
      return n;
    }
    if (tok.k === "id") {
      if (tok.v === "true" || tok.v === "false") return { t: "lit", v: tok.v === "true" };
      if (tok.v === "null") return { t: "lit", v: null };
      if (eat("(")) {
        const def = Object.hasOwn(FUNCS, tok.v) ? FUNCS[tok.v] : undefined;
        if (!def) throw new ExprError(`There is no function called ${tok.v}`);
        const args: Node[] = [];
        if (!eat(")")) {
          do args.push(bin(0)); while (eat(","));
          if (!eat(")")) throw new ExprError("A bracket is not closed");
        }
        if (args.length < def.args[0] || args.length > def.args[1]) throw new ExprError(`${tok.v} has the wrong number of values`);
        return { t: "call", fn: tok.v, args };
      }
      const parts = [tok.v];
      while (eat(".")) {
        const nx = toks[p++]!;
        if (nx.k !== "id" && nx.k !== "num") throw new ExprError("A name is missing after the dot");
        parts.push(nx.v);
      }
      return { t: "path", parts };
    }
    throw new ExprError(tok.k === "end" ? "The expression is not finished" : `Unexpected ${tok.v}`);
  };
  const n = bin(0);
  if (peek().k !== "end") throw new ExprError(`Unexpected ${peek().v}`);
  return n;
}

const cache = new Map<string, Node>();
function compiled(src: string): Node {
  let n = cache.get(src);
  if (!n) {
    n = parse(src);
    if (cache.size > 500) cache.clear();
    cache.set(src, n);
  }
  return n;
}

function run(n: Node, scope: JsonObject): Json {
  switch (n.t) {
    case "lit": return n.v;
    case "path": {
      let v: Json = scope;
      for (const part of n.parts) {
        if (v === null || typeof v !== "object" || !Object.hasOwn(v, part)) return null;
        v = (v as JsonObject)[part] ?? null;
      }
      return v;
    }
    case "un": {
      const a = run(n.a, scope);
      return n.op === "!" ? !truthy(a) : fin(-num(a));
    }
    case "call": return FUNCS[n.fn]!.run(n.args.map((a) => run(a, scope)));
    case "bin": {
      const a = run(n.a, scope);
      if (n.op === "&&") return truthy(a) && truthy(run(n.b, scope));
      if (n.op === "||") return truthy(a) || truthy(run(n.b, scope));
      const b = run(n.b, scope);
      switch (n.op) {
        case "==": return equal(a, b);
        case "!=": return !equal(a, b);
        case ">": return num(a) > num(b);
        case "<": return num(a) < num(b);
        case ">=": return num(a) >= num(b);
        case "<=": return num(a) <= num(b);
        case "+": return typeof a === "string" || typeof b === "string" ? show(a) + show(b) : fin(num(a) + num(b));
        case "-": return fin(num(a) - num(b));
        case "*": return fin(num(a) * num(b));
        case "/": return fin(num(a) / num(b));
        case "%": return fin(num(a) % num(b));
      }
    }
  }
  return null;
}

export function evaluate(src: string, scope: JsonObject): Json {
  try { return run(compiled(src), scope); } catch { return null; }
}

const HOLE = /\{\{([^{}]*)\}\}/g;

/** "{{ trigger.amount }}" alone keeps its type; mixed text becomes a string. */
export function render(tpl: string, scope: JsonObject): Json {
  const whole = /^\s*\{\{([^{}]*)\}\}\s*$/.exec(tpl);
  if (whole) return evaluate(whole[1]!, scope);
  return tpl.replace(HOLE, (_, e: string) => show(evaluate(e, scope)));
}
export function renderAll(map: Record<string, string>, scope: JsonObject): JsonObject {
  return Object.fromEntries(Object.entries(map).map(([k, v]) => [k, render(v, scope)]));
}

/** First problem in an expression, or null when it is fine. */
export function checkExpression(src: string): string | null {
  if (!src.trim()) return "Write an expression";
  try { parse(src); return null; } catch (e) { return e instanceof ExprError ? e.message : "This expression is not valid"; }
}
export function checkTemplate(tpl: string): string | null {
  for (const m of tpl.matchAll(HOLE)) {
    const p = checkExpression(m[1]!);
    if (p) return p;
  }
  return null;
}
/** Every `steps.<id>` and root name an expression reads. */
export function readsOf(src: string): string[][] {
  const out: string[][] = [];
  const walk = (n: Node): void => {
    if (n.t === "path") out.push(n.parts);
    else if (n.t === "un") walk(n.a);
    else if (n.t === "bin") { walk(n.a); walk(n.b); }
    else if (n.t === "call") n.args.forEach(walk);
  };
  try { walk(parse(src)); } catch { /* reported elsewhere */ }
  return out;
}
export function readsOfTemplate(tpl: string): string[][] {
  return [...tpl.matchAll(HOLE)].flatMap((m) => readsOf(m[1]!));
}
