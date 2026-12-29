import type { Definition, EdgeDef, Port, StepDef, StepKind } from "../../../core/types.ts";

export const W = 216;
export const H = 88;
export const GRID = 24;
export const snap = (n: number) => Math.round(n / GRID) * GRID;

export const outY = (kind: StepKind, port: Port) => (kind === "condition" || kind === "approval" ? (port === "yes" ? 32 : 66) : H / 2);
export const outPoint = (s: StepDef, port: Port): [number, number] => [s.x + W, s.y + outY(s.kind, port)];
export const inPoint = (s: StepDef): [number, number] => [s.x, s.y + H / 2];

/** Right-angled route with rounded corners, like a line drawn with a set square. */
export function route([x1, y1]: [number, number], [x2, y2]: [number, number], port: Port = "out"): string {
  const side = port === "yes" ? 1 : port === "no" ? -1 : 0;
  const pts: [number, number][] = x2 - x1 >= 40
    ? (() => { const mx = x1 + Math.min(36, (x2 - x1) / 2) + side * 8; return [[x1, y1], [mx, y1], [mx, y2], [x2, y2]] as [number, number][]; })()
    : (() => { // Back to the left: run in the gap above the target, with a lane for each outlet so the two never cross.
      const by = y2 - y1 > H ? y2 - H / 2 - 28 + side * 8 : y1 - y2 > H ? y2 + H / 2 + 28 + side * 8 : Math.max(y1, y2) + H + side * 8;
      const rx = x1 + 24 + side * 8;
      return [[x1, y1], [rx, y1], [rx, by], [x2 - 24, by], [x2 - 24, y2], [x2, y2]] as [number, number][];
    })();
  let d = `M${x1} ${y1}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, py] = pts[i - 1]!; const [cx, cy] = pts[i]!; const [nx, ny] = pts[i + 1]!;
    const a = Math.hypot(cx - px, cy - py); const b = Math.hypot(nx - cx, ny - cy);
    const r = Math.min(8, a / 2, b / 2);
    if (!a || !b) continue;
    d += ` L${cx - ((cx - px) / a) * r} ${cy - ((cy - py) / a) * r} Q${cx} ${cy} ${cx + ((nx - cx) / b) * r} ${cy + ((ny - cy) / b) * r}`;
  }
  return `${d} L${x2} ${y2}`;
}
export function edgePath(def: Definition, e: EdgeDef): string {
  const a = def.steps.find((s) => s.id === e.from);
  const b = def.steps.find((s) => s.id === e.to);
  if (!a || !b) return "";
  return route(outPoint(a, e.port), inPoint(b), e.port);
}

/** Outline per kind, so a step can be told apart by shape as well as by its label. */
export function outline(kind: StepKind): string {
  switch (kind) {
    case "trigger": return `M0 0H${W}V${H}H0L16 ${H / 2}Z`;
    case "condition": return `M16 0H${W - 16}L${W} 16V${H - 16}L${W - 16} ${H}H16L0 ${H - 16}V16Z`;
    case "ai": return `M0 0H${W - 20}L${W} 20V${H}H0Z M${W - 20} 0V20H${W}`;
    case "delay": return `M24 0H${W - 24}Q${W} 0 ${W} 24V${H - 24}Q${W} ${H} ${W - 24} ${H}H24Q0 ${H} 0 ${H - 24}V24Q0 0 24 0Z`;
    case "approval": return `M0 0H${W}V${H}H0Z M4 4H${W - 4}V${H - 4}H4Z`;
    case "transform": return `M0 0H${W}V${H}H0Z M6 0V${H} M${W - 6} 0V${H}`;
    case "http": return `M0 0H${W}V${H}H0Z`;
  }
}

export interface View { x: number; y: number; k: number }
export function bounds(def: Definition) {
  if (!def.steps.length) return { x: 0, y: 0, w: W, h: H };
  const x = Math.min(...def.steps.map((s) => s.x));
  const y = Math.min(...def.steps.map((s) => s.y));
  return { x, y, w: Math.max(...def.steps.map((s) => s.x)) + W - x, h: Math.max(...def.steps.map((s) => s.y)) + H - y };
}
export function fit(def: Definition, w: number, h: number, min: number): View {
  const b = bounds(def);
  const pad = w < 900 ? 28 : 56;
  const k = Math.max(min, Math.min(1.1, (w - pad * 2) / b.w, (h - pad * 2) / b.h));
  // Too wide to show in full: start at the left, where the workflow starts.
  const x = b.w * k > w - pad ? pad - b.x * k : (w - b.w * k) / 2 - b.x * k;
  return { k, x, y: (h - b.h * k) / 2 - b.y * k };
}
export const clampZoom = (k: number) => Math.min(1.8, Math.max(0.25, k));
