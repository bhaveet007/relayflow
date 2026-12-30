import { chooseRegion, region, regions } from "../../../core/region.ts";

/** Prices and places start from the visitor"s time zone. This lets them pick another country. */
export function Where() {
  if (__SERVER__) return null;
  return (
    <label className="where">
      Prices and places for{" "}
      <select value={region.code} onChange={(e) => chooseRegion(e.target.value)}>
        {regions.map((r) => <option key={r.code} value={r.code}>{r.name} ({r.symbol.trim()})</option>)}
      </select>
    </label>
  );
}
