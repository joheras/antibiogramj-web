// Checks what the wizard keeps when going back and forward (src/wizardState.ts).
//   node --experimental-strip-types --no-warnings scripts/test-wizard.mts
import assert from "node:assert/strict";
import type { Breakpoint, Plate } from "../src/api.ts";
import { editedMeasurements, editRows, editScale, recategorised, withAntibiotic } from "../src/plateEdit.ts";
import { choicesOf, keepChoices, keepReadings, lastDiskNumber, usableDraft, withOrganism, zoneDoubt, type Disk, type Reading } from "../src/wizardState.ts";

const disk = (id: string, cx: number, r = 10): Disk => ({ id, cx, cy: 50, r });
const disks = [disk("a", 0), disk("b", 100), disk("c", 200)];
const choices = choicesOf(disks, [1, 2, 3]);

// Nothing changed: the user's choices win over what is read again.
assert.deepEqual(keepChoices(disks, [9, 9, 9], choices), [1, 2, 3]);
// A disk deleted and added again at the same place goes to the end of the list: the others keep their antibiotic.
assert.deepEqual(keepChoices([disks[0], disks[2], disk("d", 100)], [9, 9, 2], choices), [1, 3, 2]);
// Detected again, or moved to another disk: what is read there.
assert.deepEqual(keepChoices([disk("x", 0), disk("y", 100), disk("z", 200)], [7, 8, 9], choices), [7, 8, 9]);
assert.deepEqual(keepChoices([disk("a", 100)], [2], choices), [2]);
assert.deepEqual(keepChoices([disk("a", 3)], [9], choices), [1], "a small adjustment keeps the choice");

const reading = (d: Disk, antibiotic_id: number, o: Partial<Reading> = {}, px_per_mm = 5): Reading => ({
  halo_r: 40, review: true, breakpoints: [], breakpoint_id: antibiotic_id * 10, categoryOverride: null, microcolonies: false, interpretation: "",
  checked: false, of: { disk: d, antibiotic_id, px_per_mm, organism: "x|y|z" }, ...o });
const reviewed = disks.map((d, i) => reading(d, i + 1, { halo_r: 55, breakpoint_id: 99, categoryOverride: "Resistant", checked: true, review: false, interpretation: "ok" }));
const again = (ds: Disk[], ids: number[], scale = 5) => keepReadings(ds.map((d, i) => reading(d, ids[i], {}, scale)), reviewed);

for (const r of again(disks, [1, 2, 3])) assert.deepEqual([r.halo_r, r.breakpoint_id, r.categoryOverride, r.checked], [55, 99, "Resistant", true]);
const [same, other] = again(disks, [1, 7, 3]);
assert.equal(same.checked, true);
assert.deepEqual([other.halo_r, other.breakpoint_id, other.categoryOverride, other.checked], [55, 70, null, false], "another antibiotic: only the zone is kept");
assert.deepEqual(again(disks, [1, 7, 3]).map((r) => r.review), [false, false, false], "a confirmed zone needs no other review");
assert.equal(again([disk("a", 1), disks[1], disks[2]], [1, 2, 3])[0].review, true, "a moved disk is reviewed again");
assert.equal(again([disk("a", 1), disks[1], disks[2]], [1, 2, 3])[0].halo_r, 40, "a moved disk is measured again");
assert.deepEqual(again(disks, [1, 2, 3], 6).map((r) => [r.halo_r, r.checked, r.categoryOverride]), Array(3).fill([55, false, null]), "another scale: check again");
const epidermidis = keepReadings([reading(disks[0], 1, { of: { disk: disks[0], antibiotic_id: 1, px_per_mm: 5, organism: "x|y|epidermidis" } })], reviewed)[0];
assert.deepEqual([epidermidis.halo_r, epidermidis.breakpoint_id, epidermidis.categoryOverride, epidermidis.checked], [55, 10, null, false],
  "another species: the breakpoint is chosen again");

// The species given in the last step.
const bp = (id: number, kase: string) => ({ id, standard_id: 1, case: kase }) as Reading["breakpoints"][number];
const staph = (species: string) => ({ family: "staphylococcus spp.", genus: "staphylococcus", species });
const aureusOrCons = [bp(1, "S. aureus"), bp(2, "Coagulase-negative staphylococci")];
const [open, kept, wrong] = withOrganism([
  reading(disks[0], 1, { breakpoints: aureusOrCons, breakpoint_id: null, halo_r: 55 }),
  reading(disks[1], 2, { breakpoints: [bp(3, "iv"), bp(4, "oral (uncomplicated UTI only)")], breakpoint_id: 4, checked: true }),
  reading(disks[2], 3, { breakpoints: aureusOrCons, breakpoint_id: 1, checked: true, categoryOverride: "Resistant" }),
], staph("epidermidis"), () => "X");
assert.deepEqual([open.breakpoint_id, open.halo_r], [2, 55]);
assert.deepEqual([kept.breakpoint_id, kept.checked], [4, true], "the indication chosen by the user is kept");
assert.deepEqual([wrong.breakpoint_id, wrong.checked, wrong.categoryOverride], [2, false, null], "breakpoint of another species");
assert.equal(open.of.organism, "staphylococcus spp.|staphylococcus|epidermidis|");
const [uti] = withOrganism([reading(disks[0], 1, { breakpoints: [bp(3, "iv"), bp(4, "oral (uncomplicated UTI only)")], breakpoint_id: 3, checked: true, halo_r: 55 })],
  { ...staph("aureus"), indication: "uti" }, () => "X");
assert.deepEqual([uti.breakpoint_id, uti.checked, uti.halo_r], [4, false, 55], "another indication: its breakpoint, to be checked");
// Zones that the user must adjust or confirm. 5 px/mm: 50 px of radius are 20 mm.
const ops = { susceptible_op: ">=", resistant_op: "<" };
const limits = (id: number, kase: string, s: number) => ({ ...bp(id, kase), available: true, susceptible: s, resistant: s });
const near = reading(disks[0], 1, { halo_r: 50, review: false, confirmed: false, breakpoints: [limits(1, "S. aureus", 19), limits(2, "Coagulase-negative staphylococci", 14)], breakpoint_id: 1 });
const doubt = (o: Partial<Reading>, scale = 5) => zoneDoubt({ ...near, ...o }, scale, ops);
assert.equal(doubt({}), "breakpoint", "susceptible by 1 mm");
assert.equal(doubt({ review: true }), "edge");
assert.equal(doubt({ breakpoint_id: 2 }), null, "far from the other breakpoint");
assert.equal(doubt({ breakpoint_id: null }), null);
assert.equal(doubt({}, 4), null, "25 mm with another scale");
assert.equal(doubt({ confirmed: true }), null);
assert.equal(doubt({ categoryOverride: "Resistant" }), null);
assert.equal(doubt({ confirmed: undefined, checked: true }), null, "checked in a draft of an older version");
// The breakpoint is known only after giving the species: the zone is marked then.
const late = { ...near, breakpoint_id: null };
assert.equal(zoneDoubt(withOrganism([late], staph("aureus"), () => "X")[0], 5, ops), "breakpoint");
assert.equal(zoneDoubt(keepReadings([near], [{ ...near, confirmed: true }])[0], 5, ops), null, "a confirmation is kept");
// A draft recovered after reloading the page.
assert.equal(lastDiskNumber([disk("d3", 0), disk("d12", 0), disk("x", 0)]), 12);
assert.equal(lastDiskNumber([]), 0);
const draft = { step: 4, target: 5 as "new" | number, antibioticIds: [1, 2] as (number | null)[] };
assert.deepEqual(usableDraft(draft, [5], () => true), draft);
assert.deepEqual(usableDraft(draft, [6], () => true), { ...draft, target: "new", step: 0 }, "its antibiogram was deleted");
assert.deepEqual(usableDraft({ ...draft, target: "new" }, [], (id) => id !== 2), { step: 3, target: "new", antibioticIds: [1, null] }, "its antibiotic was deleted");

// Correcting a saved plate (src/plateEdit.ts).
{
  const std = { susceptible_op: ">=", resistant_op: "<" };
  const b = (id: number, s: number, r: number) => ({ id, case: "", susceptible: s, resistant: r, available: true, custom: false, standard_id: 1, comments: "" }) as unknown as Breakpoint;
  const m = (id: number, diameter_mm: number, category: string, breakpoint: Breakpoint | null) => ({ id, antibiotic: { id: id * 10 }, breakpoint, standard_id: 1,
    disk_cx: id, disk_cy: 2, disk_r: 30, halo_r: diameter_mm * 5, diameter_mm, category, microcolonies: id === 1, interpretation: `n${id}`, blank_disk: id === 2 });
  const plate = { px_per_mm: 10, disk_mm: 6, measurements: [m(1, 20, "Susceptible", b(1, 18, 15)), m(2, 20, "Resistant", b(2, 18, 15)),
    m(3, 17.6, "Intermediate", b(3, 18, 15)), m(4, 20, "Susceptible", b(4, 18, 15)), m(5, 20, "Not available", null)] } as unknown as Plate;
  const rows = editRows(plate, plate.measurements.map((x) => (x.breakpoint && x.id !== 4 ? [x.breakpoint] : [])), std);
  assert.deepEqual(rows.map((r) => r.reading.categoryOverride), [null, "Resistant", null, null, null], "only what was set by hand stays by hand");
  assert.deepEqual(recategorised(plate, rows, std).map((x) => x.id), [3, 4], "saved without rounding; its breakpoint no longer exists");
  assert.deepEqual(editedMeasurements(rows)[1], { id: 2, antibiotic_id: 20, breakpoint_id: 2, disk: { cx: 2, cy: 2, r: 30 }, halo_r: 100,
    category: "Resistant", microcolonies: false, interpretation: "n2", blank_disk: true });
  const other = withAntibiotic(rows[1], 77, [b(9, 25, 22)], 9);
  assert.deepEqual([other.antibiotic_id, other.reading.halo_r, other.reading.breakpoint_id, other.reading.categoryOverride], [77, 100, 9, null]);
  assert.equal(editScale(plate, 6), 10);
  assert.ok(Math.abs(editScale(plate, 6.4) - 9.375) < 1e-9);
}
console.log("wizard state: ok");
