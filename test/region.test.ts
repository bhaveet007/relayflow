import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { regions } from "../core/region.ts";

const table = readFileSync(new URL("../core/region.ts", import.meta.url), "utf8");
/** Places where nobody lives permanently; visitors there get the fallback. */
const EMPTY = /^(Antarctica\/|Atlantic\/South_Georgia|Indian\/Kerguelen|Pacific\/(Midway|Wake)$|Etc\/|UTC$)/;

test("every inhabited time zone the runtime knows belongs to a country", () => {
  const known = new Set(table.match(/[A-Z][A-Za-z]+\/[A-Za-z_/-]+/g));
  assert.deepEqual(Intl.supportedValuesOf("timeZone").filter((z) => !known.has(z) && !EMPTY.test(z)), []);
});

test("all 244 countries are listed once, each with a currency and a whole-number scale", () => {
  assert.equal(regions.length, 244);
  assert.equal(new Set(regions.map((r) => r.code)).size, 244);
  for (const r of regions) {
    assert.match(r.currency, /^[A-Z]{3}$/);
    assert.ok(r.symbol.trim() && Number.isInteger(r.scale) && r.scale >= 1, r.code);
    if (r.digits === 0) assert.equal(r.scale % 100, 0, `${r.code}: a sample price would need decimals it does not have`);
  }
});
