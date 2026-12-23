// Checks the choice of the breakpoint by species (src/breakpointSpecies.ts) with the catalogue, on the same cases as
// backend/tests/test_species.py.
//   node --experimental-strip-types --no-warnings scripts/test-breakpoint-species.mts
import assert from "node:assert/strict";
import fs from "node:fs";
import type { Breakpoint } from "../src/api.ts";
import { pickBreakpoint, ruleFor } from "../src/breakpointSpecies.ts";
import { cleanIndication, restrictions } from "../src/indication.ts";
import { organismOf } from "../src/expertRules.ts";

const read = (path: string) => fs.readFileSync(new URL(path, import.meta.url), "utf8");
const catalog = JSON.parse(read("../src/browser/catalog.json"));
assert.equal(read("../src/breakpointSpecies.json"), read("../../backend/seed/breakpoint_species.json"), "same table as the server");

// Every case of the standards is only an indication or a route, or its species are in the table.
for (const b of catalog.breakpoints as Breakpoint[]) {
  const rest = b.case.replace(/^\s*(iv|oral)?\s*(\([^)]*\)\s*)?$/, "");
  assert.ok(!rest || ruleFor(b.case), `species of the case "${b.case}" missing in breakpoint_species.json`);
}

const cases = JSON.parse(read("../../backend/tests/breakpoint_species_cases.json")) as [string, string, string, string, string, number | null][];
for (const [version, familyName, name, genus, species, expected] of cases) {
  const standard = catalog.standards.find((s: { name: string; version: string }) => s.name === "EUCAST" && s.version === version);
  const family = catalog.families.find((f: { name: string }) => f.name === familyName);
  const ids = new Set(catalog.antibiotics.filter((a: { name: string }) => a.name === name).map((a: { id: number }) => a.id));
  const candidates = (catalog.breakpoints as Breakpoint[]).filter((b) => b.standard_id === standard.id && b.family_id === family.id && ids.has(b.antibiotic_id));
  assert.ok(candidates.length, `${name} ${version}`);
  const chosen = pickBreakpoint(candidates, name, organismOf({ family, genus, species }));
  assert.equal(chosen?.susceptible ?? null, expected, `${genus} ${species}, ${name} (EUCAST ${version})`);
}
// The breakpoint of the indication, and what its category cannot be used for (EUCAST 16.1).
const indicationCases = JSON.parse(read("../../backend/tests/breakpoint_indication_cases.json")) as [string, string, string, string, string, string | null, string[]][];
const eucast = catalog.standards.find((s: { name: string; version: string }) => s.name === "EUCAST" && s.version === "16.1");
for (const [familyName, name, genus, species, indication, expected, limits] of indicationCases) {
  assert.equal(cleanIndication(indication), indication);
  const family = catalog.families.find((f: { name: string }) => f.name === familyName);
  const ids = new Set(catalog.antibiotics.filter((a: { name: string }) => a.name === name).map((a: { id: number }) => a.id));
  const candidates = (catalog.breakpoints as Breakpoint[]).filter((b) => b.standard_id === eucast.id && b.family_id === family.id && ids.has(b.antibiotic_id));
  const chosen = pickBreakpoint(candidates, name, organismOf({ family, genus, species, indication })), title = `${genus} ${species}, ${name}, ${indication}`;
  assert.equal(chosen ? chosen.case.split(/\s+/).join(" ").trim() : null, expected, title);
  assert.deepEqual(restrictions(chosen).map((r) => r.label), limits, title);
}
// Every breakpoint in brackets of the catalogue is recognised.
assert.equal((catalog.breakpoints as Breakpoint[]).filter((b) => restrictions(b).some((r) => r.label === "in brackets")).length,
  (catalog.breakpoints as Breakpoint[]).filter((b) => /in brackets/i.test(b.comments)).length);
// A reinterpretation keeps the case used before, unless it is of other species.
const uti = { id: 1, standard_id: 1, case: "(uncomplicated UTI only), E. coli" } as Breakpoint, general = { id: 2, standard_id: 1, case: "" } as Breakpoint;
const o = (species: string) => ({ family: "enterobacteriaceae", genus: "escherichia", species });
assert.equal(pickBreakpoint([general, uti], "X", o("coli"), "")!.id, 1);
assert.equal(pickBreakpoint([general, uti], "X", o(""), uti.case)!.id, 1);
assert.equal(pickBreakpoint([general, uti], "X", o("hermannii"), uti.case)!.id, 2);
console.log(`breakpoint species: ok (${cases.length} isolates, ${indicationCases.length} indications)`);
