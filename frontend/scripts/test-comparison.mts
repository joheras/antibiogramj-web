// Checks "Compare groups" (src/comparison.ts): choice, block without replicates, warnings and text for the methods section.
//   node --experimental-strip-types --no-warnings scripts/test-comparison.mts
import assert from "node:assert/strict";
import type { Antibiogram, Measurement, Plate } from "../src/api.ts";
import { analyse, CITATION, INITIAL_CHOICE, mm, pText, resolve, signedMm, type Choice, type WarningId } from "../src/comparison.ts";
import { zoneReadings } from "../src/design.ts";
import { compare } from "../src/stats.ts";

let id = 0;
type Extra = Partial<Measurement> & { content?: string };
const m = (name: string, mm: number, { content = "5", ...extra }: Extra = {}) => ({
  id: ++id, antibiotic: { id: 1, name, drug_class: "", disk_content: content, code: "X" }, disk_r: 30, halo_r: mm * 5, diameter_mm: mm, ...extra }) as Measurement;
const plate = (bio_replicate: string, measurements: Measurement[], disk_mm = 6) => ({ id: ++id, disk_mm, bio_replicate, measurements }) as Plate;
const ab = (strain: string, plates: Plate[], more: Partial<Antibiogram> = {}) =>
  ({ id: ++id, genus: "", species: "", strain, qc_strain: "", plates, ...more }) as Antibiogram;
/** A strain with one CTX disk per plate; its replicates are "<strain>1", "<strain>2"... unless ``label`` is given. */
const strain = (name: string, values: number[], extra: Extra = {}, label = name, disk_mm = 6) =>
  ab(name, values.map((v, i) => plate(`${label}${i + 1}`, [m("CTX", v, extra)], disk_mm)));

/** Analysis of some antibiograms; groups and disks are chosen by label. */
function run(antibiograms: Antibiogram[], c: Partial<Omit<Choice, "target">> & { target?: string; controlLabel?: string; untick?: string[] } = {}) {
  const readings = zoneReadings({ antibiograms }), { target, controlLabel, untick = [], ...choice } = c;
  const key = (label?: string) => { const r = readings.find((x) => x.groupLabel === label || x.diskLabel === label); return r ? (r.groupLabel === label ? r.group : r.disk) : null; };
  const chosen = resolve(readings, { ...INITIAL_CHOICE, ...choice, target: { group: key(target), disk: key(target) }, control: key(controlLabel),
    ticks: Object.fromEntries(untick.map((l) => [key(l)!, false])) });
  return { chosen, result: analyse(readings, chosen) };
}
function done(...args: Parameters<typeof run>) {
  const { result } = run(...args);
  assert.equal(result.state, "done");
  if (result.state !== "done") throw new Error();
  return { ...result, warning: (w: WarningId) => result.warnings.find((x) => x.id === w)?.text, ids: result.warnings.map((x) => x.id) };
}

const WT = [22.1, 23, 21.6, 22.7], MUT = [26.4, 27.9, 25.8, 27.2], COMP = [22.9, 23.8, 22, 23.1];
const three = [strain("WT", WT), strain("mut", MUT), strain("comp", COMP)];

// Numbers as text.
assert.deepEqual([mm(-0.04), mm(-1.25), signedMm(3), signedMm(-3), signedMm(0.01)], ["0.0", "−1.3", "+3.0", "−3.0", "0.0"]);
assert.deepEqual([pText(0.0123), pText(0.0009), pText(1)], ["0.012", "< 0.001", "1.000"]);

// All pairs, with the reference values of research/modulo-estadistica/referencia.json.
{
  const r = done(three);
  assert.deepEqual(r.ids, ["correction"]);
  assert.match(r.warning("correction")!, /covers the 3 comparisons of this disk only\.$/);
  assert.deepEqual(r.comparison!.pairs.map((p) => p.p_adj!.toFixed(4)), ["0.0011", "0.2633", "0.0014"]);
  assert.deepEqual(r.rows.map((x) => [x.label, x.readings, x.summary.n, x.summary.mean.toFixed(2)]), [["WT", 4, 4, "22.35"], ["mut", 4, 4, "26.82"], ["comp", 4, 4, "22.95"]]);
  assert.deepEqual([r.diskMm, r.tested, r.columns[0].points[0]], [6, 3, { label: "WT1", value: 22.1, no_zone: false }]);
  assert.equal(r.methods, "Inhibition zone diameters were measured on images of the plates with AntibiogramJ Web [1]. "
    + "Zones of CTX 5 disks were analysed for 3 groups: WT (n = 4); mut (n = 4); comp (n = 4), where n is the number of biological replicates. "
    + "Means are given with the standard deviation and the 95% confidence interval. 3 groups were compared with Welch's ANOVA. "
    + "Pairs of groups were compared with two-sided Welch's t-tests, and the p values were adjusted with Holm's method for 3 comparisons. "
    + `Differences between means are given with their 95% confidence intervals, not adjusted for multiple comparisons.\n\n[1] ${CITATION}`);
  assert.match(CITATION, /Alonso.*2017.*10\.1016\/j\.cmpb\.2017\.03\.010/);
}

// Control, and control with a single comparison.
{
  const r = done(three, { controlLabel: "comp" });
  assert.deepEqual(r.comparison!.pairs.map((p) => p.a === r.rows[2].key), [true, true]);
  assert.match(r.methods, /The groups were compared with the control, comp, with two-sided Welch's t-tests, and .* for 2 comparisons\./);
  const one = done(three, { controlLabel: "WT", untick: ["comp"] });
  assert.match(one.methods, /mut was compared with the control, WT, with a two-sided Welch's t-test\. Differences between means are given with their 95% confidence intervals\./);
  assert.doesNotMatch(one.methods, /Holm|ANOVA|averaged|without inhibition|control, comp/);
  assert.match(one.warning("correction")!, /Only one comparison/);
  assert.match(done(three, { untick: ["comp"] }).methods, /mut was compared with WT with a two-sided/);
}

// Without biological replicates nothing is calculated, but only the readings compared count.
{
  const some = [...three, ab("new", [plate("", [m("CTX", 20)]), plate("1", [m("CTX", 21)])])];
  const { result } = run(some);
  assert.equal(result.state, "blocked");
  assert.deepEqual(Object.keys(result).sort(), ["state", "text"], "no number leaves the function");
  assert.match(result.state === "blocked" ? result.text : "", /new: 1 reading\)/);
  assert.equal(run(some, { untick: ["new"] }).result.state, "done");
  assert.equal(run([ab("a", [plate(" ", [m("CTX", 20)])])]).result.state, "blocked", "also a single group");
}

// Few replicates.
{
  const r = done([strain("A", [20, 21, 22]), strain("B", [25]), strain("C", [23, 24.5])]);
  assert.match(r.warning("one-replicate")!, /: B\. The value is shown but not compared/);
  assert.match(r.warning("two-replicates")!, /: C\./);
  assert.ok(r.warning("no-global"));
  assert.equal(r.tested, 1);
  assert.match(r.methods, /C was compared with A with a two-sided Welch's t-test.*Not included in the tests: B \(one biological replicate\)\./);
  const none = done([strain("A", [20]), strain("B", [25])]);
  assert.match(none.methods, /No statistical test was applied\./);
  assert.doesNotMatch(none.methods, /two-sided|Means|Holm|Differences|Not included/);
  assert.equal(none.warning("correction"), undefined);
  // The control cannot be compared, but there is a global test of the others: "no test was applied" would be false.
  const control = done([...three, strain("K", [20])], { controlLabel: "K" });
  assert.match(control.methods, /3 groups were compared with Welch's ANOVA\. No pairs were tested\. Not included in the tests: K/);
  const alone = done([strain("A", [20, 21])]);
  assert.equal(alone.comparison, null);
  assert.match(alone.methods, /for 1 group: A \(n = 2\).*No statistical test was applied\./);
}

// Ranks that cannot reach 0.05: by their size, or after Holm.
{
  const A = strain("A", [20, 21, 22]), B = strain("B", [25, 26, 27]);
  const r = done([A, B], { method: "rank" });
  assert.match(r.warning("rank-limit")!, /this comparison can never give p < 0\.05, whatever the data: with 3 and 3 replicates the smallest possible p is 0\.100\. /);
  assert.equal(r.comparison!.pairs[0].p!.toFixed(3), "0.100");
  assert.equal(done([A, B]).warning("rank-limit"), undefined, "Welch can");
  assert.equal(done(three, { method: "rank", untick: ["comp"] }).warning("rank-limit"), undefined, "4 vs 4: 0.029");
  const all = done(three, { method: "rank" });
  assert.match(all.warning("rank-limit")!, /none of these comparisons can give p < 0\.05 after the correction.*with 4 and 4 replicates the smallest possible p is 0\.029 \(0\.086 after Holm\)/);
  assert.match(all.methods, /3 groups were compared with the Kruskal-Wallis test.*two-sided exact Mann-Whitney U tests, and .*Holm.* for 3 comparisons\. Differences are Hodges-Lehmann estimates\./);
  assert.doesNotMatch(all.methods, /Welch|confidence intervals,/);
  const big = (n: string, from: number) => strain(n, Array.from({ length: 6 }, (_, i) => from + i / 2));
  const mixed = done([big("X", 10), big("Y", 20), strain("A", [20, 21])], { method: "rank", controlLabel: "X" });
  assert.match(mixed.warning("rank-limit")!, /^With ranks, A vs X cannot give .*: with 2 and 6 replicates the smallest possible p is 0\.071 \(0\.071 after Holm\)/, "Y vs X can");
}
{ // Large samples: stats.ts changes to the normal approximation, and the text with it.
  const n = (name: string, k: number, from: number) => strain(name, Array.from({ length: k }, (_, i) => from + i / 10));
  assert.match(done([n("A", 10, 10), n("B", 10, 20)], { method: "rank" }).methods, /two-sided exact Mann-Whitney/);
  assert.match(done([n("A", 10, 10), n("B", 11, 20)], { method: "rank" }).methods, /two-sided Mann-Whitney U test \(normal approximation\)/);
  assert.match(done([n("A", 10, 10), n("B", 11, 20), n("C", 5, 15)], { method: "rank" }).methods, /tests \(exact for the smaller samples, normal/);
  const p = (k: number) => compare([10, k].map((c, i) => ({ key: `${i}`, label: "", values: Array.from({ length: c }, (_, j) => i * 100 + j) })), { method: "rank" }).pairs[0].p!;
  assert.ok(Math.abs(p(10) / (2 / 184756) - 1) < 1e-9 && Math.abs(p(11) / (2 / 352716) - 1) > 0.1, "MAX_EXACT is that of stats.ts");
}

// No zone, and no variation.
{
  const flat = [strain("A", [20, 21, 22]), strain("R", [6, 6, 6])];
  const r = done(flat);
  assert.match(r.warning("no-zone")!, /^3 readings without inhibition zone \(R: 3\).*minimum, not a measurement.*rank method/);
  assert.match(r.warning("no-variation")!, /: R\. Welch's test cannot be calculated with this group/);
  assert.equal(r.comparison!.pairs[0].reason, "no-variation");
  assert.match(r.methods, /3 readings without inhibition zone were included with the diameter of the disk.*No statistical test was applied/);
  const rank = done(flat, { method: "rank" });
  assert.equal(rank.warning("no-variation"), undefined);
  assert.doesNotMatch(rank.warning("no-zone")!, /Consider/);
  assert.ok(rank.columns[1].points.every((p) => p.no_zone));
  assert.match(done([...three, strain("R", [6, 6, 6])]).methods, /3 groups were compared with Welch's ANOVA.*for 3 comparisons.*Not included in the tests: R \(no variation between replicates\)/);
}

// Replicates with the same label in several groups; technical replicates.
{
  const r = done([strain("A", [20, 21, 22], {}, "day "), strain("B", [25, 26, 28], {}, "day ")]);
  assert.match(r.warning("shared-replicates")!, /replicates day 1, day 2 and day 3\. If the same label.*treats them as independent/);
  assert.match(r.methods, /share labels of biological replicates and were analysed as independent samples/);
  const tech = done([ab("A", [plate("1", [m("CTX", 20), m("CTX", 22)]), plate("2", [m("CTX", 23)])]), strain("B", [25, 26])]);
  assert.deepEqual([tech.rows[0].summary.n, tech.rows[0].readings, tech.columns[0].points[0].value], [2, 3, 21]);
  assert.match(tech.methods, /Technical replicates .* were averaged/);
}

// Disks: diameter, content printed, number of them in the experiment.
{
  const r = done([strain("A", [20, 21, 22]), strain("B", [25, 26, 28], {}, "B", 9)]);
  assert.match(r.warning("disk-diameter")!, /disks of 6 and 9 mm/);
  assert.equal(r.diskMm, null);
  assert.match(r.methods, /Disks of 6 and 9 mm in diameter were used/);

  const between = done([strain("A", [20, 21, 22], { printed_content: "30" }), strain("B", [25, 26, 28], { printed_content: "5" })]);
  assert.match(between.warning("printed-content")!, /are compared\. A: 30 \(3 readings\); B: 5 \(3 readings\)\./);
  assert.match(between.methods, /different contents printed on them \(A: 30/);
  const within = done([ab("A", [plate("1", [m("CTX", 20, { printed_content: "30" })]), plate("2", [m("CTX", 25, { printed_content: "5" })]), plate("3", [m("CTX", 25)])]), strain("B", [25, 26])]);
  assert.match(within.warning("printed-content")!, /analysed as the same disk\. A: 5 \(1 reading\), 30 \(1 reading\), not read \(1 reading\); B: not read/);
  assert.equal(done([strain("A", [20, 21], { printed_content: "5" }), strain("B", [25, 26])]).warning("printed-content"), undefined, "not read is not different");
  const renamed = done([strain("A", [20, 21, 22], { printed_content: "30" }), strain("B", [25, 26, 28], { printed_content: "30" })]);
  assert.match(renamed.warning("other-content")!, /CTX 5: 30/);
  assert.match(renamed.methods, /The content printed on the disks was 30\./);
  const amc = { content: "20-10", printed_content: "30" };
  assert.equal(done([strain("A", [20, 21], amc), strain("B", [25, 26], amc)]).warning("other-content"), undefined, "a combination has its total printed");

  const both = (name: string, x: number) => ab(name, [1, 2, 3].map((i) => plate(`${name}${i}`, [m("CTX", x + i), m("CIP", x + 5 + i / 2)])));
  const two = done([both("A", 20), both("B", 24)], { target: "CTX 5" });
  assert.match(two.warning("correction")!, /The experiment has 2 disks: .*does not cover it/);
  assert.match(two.methods, /not adjusted for the analysis of other disks/);

  // Disks within a group: the contents are what is compared, and the cultures are the same.
  const doses = [ab("A", [1, 2, 3].map((i) => plate(`${i}`, ["10", "5", "20"].map((c) => m("Oil", 10 + Number(c) / 2 + i / 3, { content: c, printed_content: c })))))];
  const d = done(doses, { by: "disk" });
  assert.deepEqual(d.rows.map((x) => x.label), ["Oil 5", "Oil 10", "Oil 20"]);
  assert.deepEqual(d.ids, ["shared-replicates", "different-disks", "correction"]);
  assert.match(d.warning("shared-replicates")!, /same cultures/);
  assert.match(d.methods, /^[^.]*\. For A, 3 disks were analysed: Oil 5 \(n = 3\).*3 disks were compared with Welch's ANOVA\. Pairs of disks/);
}

// Choice: defaults, QC strains, and what is corrected when the experiment changes.
{
  const qc = [...three, strain("ATCC 25922", [30, 31, 32], {})];
  qc[3].qc_strain = "ATCC 25922";
  const { chosen } = run(qc);
  assert.deepEqual(chosen.items.map((o) => [o.label, o.qc, o.ticked]), [["WT", false, true], ["mut", false, true], ["comp", false, true], ["ATCC 25922", true, false]]);
  const readings = zoneReadings({ antibiograms: qc }), key = chosen.items[3].key;
  const withQc: Choice = { ...INITIAL_CHOICE, ticks: { [key]: true }, control: key };
  assert.equal(resolve(readings, withQc).control, key, "a QC strain can be the control");
  assert.equal(resolve(readings, { ...withQc, ticks: {} }).control, null, "a control that is not ticked is none");

  const wt = chosen.items[0].key, choice: Choice = { ...INITIAL_CHOICE, control: wt, ticks: { [chosen.items[1].key]: false }, target: { group: chosen.target!.key, disk: wt } };
  const edited = (conditions: Record<string, string>) => resolve(zoneReadings({ antibiograms: three.map((a) => ({ ...a, condition: conditions[a.strain] })) }), choice);
  assert.deepEqual([edited({ comp: "NaCl" }).control, edited({ comp: "NaCl" }).items.map((o) => o.ticked)], [wt, [true, false, true]], "the rest is kept");
  assert.equal(edited({ WT: "NaCl" }).control, null, "that group no longer exists");
  assert.equal(resolve(readings, { ...choice, by: "disk", target: { group: null, disk: "gone" } }).target!.label, "WT");

  assert.deepEqual([run([]).result.state, run([]).chosen.target], ["empty", null]);
  const none = run(three, { untick: ["WT", "mut", "comp"] }).result;
  assert.ok(none.state === "empty" && /Tick the groups/.test(none.text));
  // The first disk that has groups to compare, not simply the first one.
  assert.equal(run([ab("A", [plate("1", [m("AAA", 20), m("CTX", 20)])]), strain("B", [20])]).chosen.target!.label, "CTX 5");
}
console.log("Compare groups: OK");
