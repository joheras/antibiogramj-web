// Checks the research design (src/design.ts): groups, technical replicates and biological replicates.
//   node --experimental-strip-types --no-warnings scripts/test-design.mts
import assert from "node:assert/strict";
import type { Antibiogram, ExperimentDetail, Measurement, Plate } from "../src/api.ts";
import { experimentHash } from "../src/browser/sync.ts";
import { CSV_FIELDS, experimentCsv } from "../src/csv.ts";
import { cleanLabel, groupLabel, numberPlates, samples, usesDesign, withLabel, zoneReadings } from "../src/design.ts";

let id = 0;
const m = (name: string, mm: number, extra: Partial<Measurement> = {}) => ({
  id: ++id, antibiotic: { id: 1, name, drug_class: "", disk_content: "5", code: "X" }, disk_r: 30, halo_r: mm * 5, diameter_mm: mm, ...extra }) as Measurement;
const plate = (bio_replicate: string | undefined, ...measurements: Measurement[]) => ({ id: ++id, disk_mm: 6, bio_replicate, measurements }) as Plate;
const ab = (strain: string, condition: string | undefined, ...plates: Plate[]) =>
  ({ id: ++id, genus: "Escherichia", species: "coli", strain, condition, qc_strain: "", plates }) as Antibiogram;

const e = { antibiograms: [
  ab("K12", undefined, plate("1", m("CTX", 20), m("CTX", 22)), plate("2", m("CTX", 24)), plate(" 2 ", m("CTX", 26))),
  ab("k12 ", "", plate("3", m("CTX", 6))), // the same group, in another antibiogram
  ab("K12", "2% NaCl", plate("1", m("CTX", 18), m("CIP", 30)), plate(undefined, m("CTX", 19))),
] };
const all = zoneReadings(e);
const ctx = samples(all.filter((r) => r.diskLabel === "CTX 5"), "group");
assert.deepEqual(ctx.map((s) => s.label), ["Escherichia coli · K12", "Escherichia coli · K12 · 2% NaCl"]);
assert.deepEqual(ctx[0].replicates.map(({ label, value, n, no_zone }) => [label, value, n, no_zone]), [["1", 21, 2, 0], ["2", 25, 2, 0], ["3", 6, 1, 1]],
  "technical replicates are averaged, also over plates; a zone as wide as the disk is no zone");
assert.deepEqual([ctx[1].replicates.length, ctx[1].unassigned], [1, 1], "a plate without replicate is not assumed to be one");

const disks = samples(all.filter((r) => r.groupLabel.endsWith("NaCl")), "disk");
assert.deepEqual(disks.map((s) => [s.label, s.replicates.length]), [["CTX 5", 1], ["CIP 5", 1]]);
assert.equal(new Set(zoneReadings({ antibiograms: [ab("A", "", plate("1", m("CTX", 20), m("CTX", 20, { blank_disk: true })))] }).map((r) => r.disk)).size, 2);

assert.deepEqual([...numberPlates(e).values()], ["1", "2", "3", "4", "1", "2"], "numbered within the group, not the antibiogram");
assert.ok(usesDesign(e) && !usesDesign({ antibiograms: [ab("K12", "", plate("", m("CTX", 20)))] }));
assert.equal(cleanLabel("  a\t\n b ", 20), "a b");
assert.equal(cleanLabel(7, 20), "");
assert.equal(groupLabel({ genus: "", species: "", strain: "", condition: undefined }), "Unnamed organism");
// Browser records: an empty field is not written, so the experiments saved before keep their hash (Google Drive sync).
const hash = (antibiogram: object, p: object) => experimentHash({ experiment: { id: 1 }, antibiograms: [{ id: 2, ...antibiogram }], plates: [{ id: 3, antibiogram_id: 2, ...p }] });
const old = { strain: "K12" } as { strain: string; condition?: string }, before = await hash(old, {});
assert.equal(await hash(withLabel(old, "condition", " ", 100), {}), before);
const given = withLabel(old, "condition", " 2%  NaCl", 100);
assert.deepEqual(given, { strain: "K12", condition: "2% NaCl" });
assert.notEqual(await hash(given, {}), before, "a condition is synced");
assert.notEqual(await hash(old, { bio_replicate: "1" }), before, "a replicate is synced");
assert.equal(await hash(withLabel(given, "condition", "", 100), {}), before, "and removing it leaves no trace");

// CSV: one row per zone, quoted when needed, and one spelling per group and replicate.
const lines = experimentCsv({ ...e, name: 'Salt, "2%"' } as ExperimentDetail, () => "EUCAST 16.1").trimEnd().split("\r\n");
assert.equal(lines.length, 1 + all.length);
assert.equal(lines[0], CSV_FIELDS.join(","));
assert.ok(lines[1].startsWith('"Salt, ""2%""",'), lines[1]);
assert.ok(lines[5].includes(",Escherichia coli · K12,Escherichia,coli,k12 ,,3,CTX,5,,FALSE,6,6,TRUE,"), lines[5]);
console.log("Research design: OK");
