/** Five-field cron in UTC: minute hour day month weekday. Supports * , - and /. */
const FIELDS: [number, number][] = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];

function field(src: string, [lo, hi]: [number, number]): Set<number> | null {
  const out = new Set<number>();
  for (const part of src.split(",")) {
    const m = /^(?:(\*)|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const from = m[1] ? lo : Number(m[2]);
    const to = m[1] ? hi : m[3] ? Number(m[3]) : m[4] ? hi : from;
    const step = m[4] ? Number(m[4]) : 1;
    if (from < lo || to > hi || from > to || step < 1) return null;
    for (let i = from; i <= to; i += step) out.add(i);
  }
  return out;
}

export function parseCron(src: string): Set<number>[] | null {
  const parts = src.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const sets = parts.map((p, i) => field(p, FIELDS[i]!));
  return sets.every((s) => s !== null) ? (sets as Set<number>[]) : null;
}

/** First matching minute strictly after `after`, or null when there is none within four years. */
export function nextFire(src: string, after: number): number | null {
  const sets = parseCron(src);
  if (!sets) return null;
  const [mi, ho, da, mo, wd] = sets as [Set<number>, Set<number>, Set<number>, Set<number>, Set<number>];
  const parts = src.trim().split(/\s+/);
  const dayFree = parts[2]!.startsWith("*");
  const wdFree = parts[4]!.startsWith("*");
  const d = new Date(Math.floor(after / 60000) * 60000 + 60000);
  const end = after + 4 * 366 * 86400000;
  while (d.getTime() <= end) {
    if (!mo.has(d.getUTCMonth() + 1)) { d.setUTCMonth(d.getUTCMonth() + 1, 1); d.setUTCHours(0, 0, 0, 0); continue; }
    const dOk = da.has(d.getUTCDate());
    const wOk = wd.has(d.getUTCDay());
    // Standard cron: when both day fields are restricted, either may match.
    if (!(dayFree || wdFree ? dOk && wOk : dOk || wOk)) { d.setUTCDate(d.getUTCDate() + 1); d.setUTCHours(0, 0, 0, 0); continue; }
    if (!ho.has(d.getUTCHours())) { d.setUTCHours(d.getUTCHours() + 1, 0, 0, 0); continue; }
    if (!mi.has(d.getUTCMinutes())) { d.setUTCMinutes(d.getUTCMinutes() + 1); continue; }
    return d.getTime();
  }
  return null;
}
