// Checks what the wizard keeps when going back and forward (src/wizardState.ts).
//   node --experimental-strip-types --no-warnings scripts/test-wizard.mts
import assert from "node:assert/strict";
import { choicesOf, keepChoices, keepReadings, lastDiskNumber, usableDraft, withOrganism, type Disk, type Reading } from "../src/wizardState.ts";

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
// A draft recovered after reloading the page.
assert.equal(lastDiskNumber([disk("d3", 0), disk("d12", 0), disk("x", 0)]), 12);
assert.equal(lastDiskNumber([]), 0);
const draft = { step: 4, target: 5 as "new" | number, antibioticIds: [1, 2] as (number | null)[] };
assert.deepEqual(usableDraft(draft, [5], () => true), draft);
assert.deepEqual(usableDraft(draft, [6], () => true), { ...draft, target: "new", step: 0 }, "its antibiogram was deleted");
assert.deepEqual(usableDraft({ ...draft, target: "new" }, [], (id) => id !== 2), { step: 3, target: "new", antibioticIds: [1, null] }, "its antibiotic was deleted");
console.log("wizard state: ok");
