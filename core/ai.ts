import { region } from "./region.ts";
import type { AiConfig, JsonObject } from "./types.ts";

export interface AiInput {
  task: AiConfig["task"];
  instructions: string;
  text: string;
  labels: AiConfig["labels"];
  fields: AiConfig["fields"];
}
export interface AiProvider {
  id: string;
  label: string;
  /** False for the built-in stand-in. The interface shows this next to every AI step. */
  realModel: boolean;
  /** The most one call can cost. Reserved against the run's limit before the call starts. */
  maxCostMicros(input: AiInput): number;
  run(input: AiInput, signal?: AbortSignal): Promise<{ output: JsonObject; costMicros: number }>;
}

const words = (s: string) => s.split(",").map((w) => w.trim().toLowerCase()).filter(Boolean);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function classifyByRules(text: string, labels: AiConfig["labels"]): JsonObject {
  const t = text.toLowerCase();
  const scored = labels.filter((l) => l.name.trim()).map((l) => ({ name: l.name, hits: words(l.hints).filter((h) => new RegExp(`(^|[^a-z0-9])${esc(h)}`).test(t)) }));
  const total = scored.reduce((n, s) => n + s.hits.length, 0);
  const best = scored.reduce<(typeof scored)[number] | null>((a, b) => (!a || b.hits.length > a.hits.length ? b : a), null);
  if (!best || !best.hits.length) return { label: scored.at(-1)?.name ?? "", confidence: 0, reason: "No hint words matched, so the last label was used" };
  return { label: best.name, confidence: Math.round((best.hits.length / total) * 100) / 100, reason: `Matched ${best.hits.map((h) => `“${h}”`).join(", ")}` };
}

/** The visitor's own symbol, or any common sign, then a number. */
const PRICE = new RegExp(`(?:${esc(region.symbol.trim())}|[$£€₹¥]) ?(\\d[\\d,]*(?:\\.\\d+)?)`);

export function extractByRules(text: string, fields: AiConfig["fields"]): JsonObject {
  const out: JsonObject = {};
  for (const f of fields) {
    if (!f.name.trim()) continue;
    const label = f.name.split("_").map(esc).join("[ _-]*");
    const line = new RegExp(`(?:^|[\\n.;])[ \\t]*${label}[^:\\n]{0,20}:[ \\t]*([^\\n;]+)`, "i").exec(text)?.[1]?.trim();
    const hay = line ?? text;
    if (f.type === "email") out[f.name] = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/.exec(hay)?.[0] ?? null;
    else if (f.type === "date") out[f.name] = /\d{4}-\d{2}-\d{2}|\d{1,2} [A-Z][a-z]+ \d{4}/.exec(hay)?.[0] ?? null;
    else if (f.type === "number") {
      const m = (line ? /-?[\d,]+(?:\.\d+)?/ : PRICE).exec(hay);
      out[f.name] = m ? Number((m[1] ?? m[0]).replace(/,/g, "")) : null;
    } else out[f.name] = line ?? null;
  }
  return out;
}

export function draftByRules(text: string): JsonObject {
  const points = text.split(/\n|(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean).slice(0, 4);
  return { text: points.join(" ") };
}

/** Word matching and patterns. It is not a model, and is labelled that way everywhere. */
export class RuleProvider implements AiProvider {
  id = "rules";
  label = "Built-in rules (not a model)";
  realModel = false;
  maxCostMicros(i: AiInput) {
    return (i.text.length + i.instructions.length) * 2 + 3000;
  }
  async run(i: AiInput) {
    const output = i.task === "classify" ? classifyByRules(i.text, i.labels) : i.task === "extract" ? extractByRules(i.text, i.fields) : draftByRules(i.text);
    // A practice price, so the spend limit has something to count.
    const costMicros = Math.ceil((i.text.length + i.instructions.length) / 4) * 2 + Math.ceil(JSON.stringify(output).length / 4) * 10;
    return { output, costMicros: Math.min(costMicros, this.maxCostMicros(i)) };
  }
}
