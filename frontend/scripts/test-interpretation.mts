// Checks the interpretation of a diameter (src/interpretation.ts) with the breakpoints of the browser catalogue.
//   node --experimental-strip-types --no-warnings scripts/test-interpretation.mts
import assert from "node:assert/strict";
import fs from "node:fs";
import type { Breakpoint, Standard } from "../src/api.ts";
import { categorise, changedCase, nearBreakpoint, roundMm, setByHand } from "../src/interpretation.ts";

const catalog = JSON.parse(fs.readFileSync(new URL("../src/browser/catalog.json", import.meta.url), "utf8"));
const standard = (version: string): Standard => catalog.standards.find((s: Standard) => s.name === "EUCAST" && s.version === version);
const find = (version: string, name: string): Breakpoint[] => {
  const ids = new Set(catalog.antibiotics.filter((a: { name: string }) => a.name === name).map((a: { id: number }) => a.id));
  const family = catalog.families.find((f: { name: string }) => f.name === "Staphylococcus spp.").id;
  return catalog.breakpoints.filter((b: Breakpoint) => b.standard_id === standard(version).id && b.family_id === family && ids.has(b.antibiotic_id) && b.available);
};
const eucast = standard("16.1");
const aureus = find("16.1", "Cefoxitin").find((b) => b.susceptible === 22)!;

assert.deepEqual([21.4, 21.5, 22.4].map(roundMm), [21, 22, 22]);
// Cefoxitin 21.6 mm is 22 mm: the same answer as the MRSA screen of phenotypes.ts.
assert.equal(categorise(21.6, aureus, eucast), "Susceptible");
assert.equal(categorise(21.4, aureus, eucast), "Resistant");
assert.equal(categorise(21.6, null, eucast), "Not available");
// CLSI operators (S >=, R <=): 13.4 mm is 13 mm.
assert.equal(categorise(13.4, { ...aureus, susceptible: 19, resistant: 13 }, { susceptible_op: ">=", resistant_op: "<=" }), "Resistant");
// Susceptible by less than 3 mm. The same cases as test_susceptible_close_to_the_breakpoint.
const s19 = { ...aureus, susceptible: 19, resistant: 16 }, ops = { susceptible_op: ">=", resistant_op: "<" };
assert.deepEqual([12, 18.4, 18.5, 21.4, 21.5, 30].map((d) => nearBreakpoint(d, s19, ops)), [false, false, true, true, false, false]);
assert.deepEqual([19, 20, 22, 23].map((d) => nearBreakpoint(d, s19, { ...ops, susceptible_op: ">" })), [false, true, true, false]);
assert.equal(nearBreakpoint(20, null, ops), false);
// Results stored before the rounding are not taken for manual categories.
assert.equal(setByHand({ category: "Resistant", diameter_mm: 21.6 }, aureus, eucast), false);
assert.equal(setByHand({ category: "Susceptible", diameter_mm: 21.6 }, aureus, eucast), false);
assert.equal(setByHand({ category: "Resistant", diameter_mm: 30 }, aureus, eucast), true);

// A case of EUCAST 6.0 that does not exist in 16.1 (coagulase-negative staphylococci, S >= 25) must be checked.
const cons = find("6.0", "Cefoxitin").find((b) => b.case.includes("Coagulase-negative"))!;
const chosen = aureus;
assert.match(changedCase(cons, chosen)!, /Coagulase-negative/);
assert.equal(changedCase(aureus, { ...aureus, case: ` ${aureus.case}  ` }), null);
assert.equal(changedCase(aureus, { ...aureus, case: "" }), null);
assert.equal(changedCase(null, chosen), null);
console.log("interpretation: ok");
