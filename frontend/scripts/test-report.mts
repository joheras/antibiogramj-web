// Checks the printable report (src/report.ts): the category reported and the notes and alerts that qualify it.
//   node --experimental-strip-types --no-warnings scripts/test-report.mts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Antibiogram, Antibiotic, Breakpoint, Measurement } from "../src/api.ts";
import { categorise } from "../src/interpretation.ts";
import { otherContent, reportOf } from "../src/report.ts";

const catalog = JSON.parse(readFileSync(new URL("../src/browser/catalog.json", import.meta.url), "utf8"));
const eucast = catalog.standards.find((s: { name: string; version: string }) => s.name === "EUCAST" && s.version === "16.1");
const family = catalog.families.find((f: { name: string }) => f.name === "Enterobacteriaceae");
let id = 1;
function disk(name: string, d: number, more: Partial<Measurement> = {}): Measurement {
  const breakpoint: Breakpoint = catalog.breakpoints.find((b: Breakpoint) => b.standard_id === eucast.id && b.family_id === family.id && b.available
    && b.susceptible !== null && catalog.antibiotics.some((a: Antibiotic) => a.id === b.antibiotic_id && a.name === name));
  assert.ok(breakpoint, name);
  return { id: id++, antibiotic: catalog.antibiotics.find((a: Antibiotic) => a.id === breakpoint.antibiotic_id), breakpoint, standard_id: eucast.id,
    disk_cx: 0, disk_cy: 0, disk_r: 0, halo_r: 0, diameter_mm: d, category: categorise(d, breakpoint, eucast), microcolonies: false, interpretation: "", ...more } as Measurement;
}
const isolate = (ms: Measurement[], more: Partial<Antibiogram> = {}) => ({ id: 1, experiment_id: 1, family, genus: "Escherichia", species: "coli", strain: "",
  sample: "", comments: "", created_at: "", supplementary_tests: {}, qc_strain: "", indication: "", specimen_date: "", specimen_type: "",
  plates: [{ id: 1, measurements: ms }], ...more }) as unknown as Antibiogram;
const run = (ms: Measurement[], more: Partial<Antibiogram> = {}) => {
  const r = reportOf(isolate(ms, more), eucast);
  const rows = r.groups.flatMap((g) => g.rows);
  return { ...r, rows, of: (name: string) => rows.find((x) => x.m.antibiotic.name === name)!,
    text: (name: string) => rows.find((x) => x.m.antibiotic.name === name)!.notes.map((n) => r.notes[n - 1]).join(" ") };
};

// A plain result: its category, without alerts.
let r = run([disk("Gentamicin", 25)]);
assert.equal(r.of("Gentamicin").category, "Susceptible");
assert.match(r.of("Gentamicin").limits, /^S ≥ \d+ \/ R < \d+$/);
assert.deepEqual(r.alerts, []);

// Another content than that of the breakpoint: never a category. The total of a combination is the same disk.
r = run([disk("Cefotaxime", 30, { printed_content: "30" }), disk("Amoxicillin-clavulanic acid", 25, { printed_content: "30" })]);
assert.equal(r.of("Cefotaxime").category, null);
assert.match(r.text("Cefotaxime"), /disk of 5, not of 30/);
assert.ok(r.alerts.some((x) => x.includes("Cefotaxime")));
assert.ok(r.of("Amoxicillin-clavulanic acid").category);
for (const a of catalog.antibiotics as Antibiotic[]) {
  const total = a.disk_content.split("-").reduce((s, x) => s + parseFloat(x), 0);
  if (total) assert.equal(otherContent({ antibiotic: a, printed_content: String(total) }), null, `${a.name} ${a.disk_content}`);
}
r = run([disk("Cefotaxime", 9.5, { printed_content: "30" }), disk("Ceftazidime", 18, { printed_content: "30" })]);
assert.ok(!r.phenotypes.some((p) => p.mechanism === "ESBL" && p.status !== "indeterminate"), "no phenotype from disks that cannot be interpreted");
assert.deepEqual([r.of("Cefotaxime").disk, r.of("Cefotaxime").limits], ["30", "–"]);
r = run([disk("Cefotaxime", 30)]);
assert.equal(r.of("Cefotaxime").category, "Susceptible");
assert.ok(r.alerts.some((x) => /not recorded.*Cefotaxime 5/.test(x)), "content not recorded in the old plates");

// Set by hand, microcolonies, own notes, repeated readings; equal notes share their number.
const g = (d: number, more: Partial<Measurement> = {}) => disk("Gentamicin", d, more);
r = run([g(25, { category: "Resistant" }), g(24, { microcolonies: true, interpretation: "Hazy edge" })]);
assert.match(r.notes.join(" "), /set by hand.*several disks.*Microcolonies.*Gentamicin: Hazy edge/s);
assert.equal(new Set(r.notes).size, r.notes.length);

// Changed by an expert rule: the reported category, with the measured one in the note.
r = run([disk("Ampicillin", 25)], { genus: "Klebsiella", species: "pneumoniae" });
assert.ok(r.rules.length > 0 && r.alerts.some((x) => x.includes("unexpected")), "intrinsic resistance is flagged");
for (const row of r.rows) if (row.category !== row.m.category) assert.match(row.notes.map((n) => r.notes[n - 1]).join(" "), /Changed by the expert rules/);

assert.ok(run([g(25)], { species: "" }).alerts.some((x) => x.includes("genus and species")));
// A quality-control strain is not reported as an isolate.
r = run([g(25)], { qc_strain: "ATCC 25922" });
assert.deepEqual([r.rows[0].category, r.rules.length, r.phenotypes.length, r.alerts.length], [null, 0, 0, 0]);
console.log("report: ok");
