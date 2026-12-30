// "Compare groups": from the readings and what the user chose to everything that is shown (components/CompareAnalysis.tsx):
// samples, tests, figure, warnings and the text for the methods section. The tests themselves are in stats.ts.
// Pure functions, also run by node (scripts/test-comparison.mts).
//  * n is the number of biological replicates. If one of the readings compared has none, nothing is calculated: the
//    module exists to avoid that mistake, so it does not guess.
//  * The methods text says what was done with these data, not what is usually done: each sentence has its condition.
import type { Comparison, Method, PairTest, PlotColumn, Summary } from "./compareTypes";
import type { CompareBy, Sample, ZoneReading } from "./design";
import { samples } from "./design.ts";
import { compare, minRankP, summarise } from "./stats.ts";

export const DISCLAIMER = "For research use. Statistical differences in zone diameter are not clinical categories.";
export const CITATION = "Alonso CA, Domínguez C, Heras J, Mata E, Pascual V, Torres C, Zarazaga M. Antibiogramj: a tool for analysing "
  + "images from disk diffusion tests. Comput Methods Programs Biomed. 2017;143:159-169. doi:10.1016/j.cmpb.2017.03.010";

/* ------------------------------------------------------------------ choice */

/** What the user chose, as it was chosen: ``resolve`` corrects what the experiment no longer has. */
export interface Choice {
  by: CompareBy; method: Method;
  /** The disk (by group) or the group (by disk) analysed; null for the default. */
  target: Record<CompareBy, string | null>;
  /** Samples ticked or unticked by hand; the others are ticked, except those of QC strains. */
  ticks: Record<string, boolean>;
  control: string | null;
}
export const INITIAL_CHOICE: Choice = { by: "group", method: "welch", target: { group: null, disk: null }, ticks: {}, control: null };

export interface Option { key: string; label: string; qc: boolean }
export interface Resolved {
  by: CompareBy; method: Method;
  /** null when the experiment has no readings. */
  target: Option | null; targets: Option[];
  /** Samples that have readings for the target. */
  items: (Option & { ticked: boolean })[];
  control: string | null;
}

/** Groups in the order of the experiment; disks by name and content ("X 5" before "X 10"). */
function options(readings: ZoneReading[], what: CompareBy): Option[] {
  const found = new Map<string, Option>();
  for (const r of readings) {
    const [key, label] = what === "group" ? [r.group, r.groupLabel] : [r.disk, r.diskLabel];
    const o = found.get(key) ?? { key, label, qc: false };
    found.set(key, what === "group" && r.qc ? { ...o, qc: true } : o);
  }
  const all = [...found.values()];
  return what === "group" ? all : all.sort((a, b) => a.label.localeCompare(b.label, "en", { numeric: true }));
}

export function resolve(readings: ZoneReading[], choice: Choice): Resolved {
  const { by, method } = choice, other: CompareBy = by === "group" ? "disk" : "group";
  const targets = options(readings, other);
  const itemsOf = (t: Option) => options(readings.filter((r) => (by === "group" ? r.disk : r.group) === t.key), by)
    .map((o) => ({ ...o, ticked: choice.ticks[o.key] ?? !o.qc }));
  const comparable = (t: Option) => !t.qc && itemsOf(t).filter((o) => !o.qc).length > 1;
  const target = targets.find((t) => t.key === choice.target[by]) ?? targets.find(comparable) ?? targets[0] ?? null;
  const items = target ? itemsOf(target) : [];
  return { by, method, target, targets, items, control: items.some((o) => o.ticked && o.key === choice.control) ? choice.control : null };
}

/* -------------------------------------------------------------------- text */

const minus = (s: string) => s.replace("-", "−");
export const mm = (x: number) => minus((Math.abs(x) < 0.05 ? 0 : x).toFixed(1));
export const signedMm = (x: number) => (x >= 0.05 ? "+" : "") + mm(x);
export const range = ([a, b]: [number, number], text = mm) => `${text(a)} to ${text(b)}`;
export const pText = (p: number) => (p < 0.001 ? "< 0.001" : p.toFixed(3));
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (xs: string[], last = "and") => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} ${last} ${xs[xs.length - 1]}`);
const numeric = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

/* ---------------------------------------------------------------- analysis */

export type WarningId = "one-replicate" | "two-replicates" | "rank-limit" | "no-zone" | "no-variation" | "shared-replicates" | "correction"
  | "disk-diameter" | "printed-content" | "other-content" | "different-disks" | "no-global";
/** ``info``: to know; ``warn``: may change the conclusion. */
export interface Warning { id: WarningId; level: "warn" | "info"; text: string }
export interface SampleRow { key: string; label: string; qc: boolean; readings: number; summary: Summary }

export type Analysis =
  | { state: "empty"; text: string }
  /** Readings without biological replicate: no number is calculated. */
  | { state: "blocked"; text: string }
  | { state: "done"; rows: SampleRow[]; comparison: Comparison | null; columns: PlotColumn[]; diskMm: number | null; warnings: Warning[];
      /** Pairs with p: those of Holm's correction. */
      tested: number; methods: string };

/** Adjusted p of Holm. It grows with every p, so with the smallest possible p it gives the smallest possible adjusted p. */
function holm(ps: number[]): number[] {
  const out: number[] = [];
  let last = 0;
  ps.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p).forEach(({ p, i }, rank) => { out[i] = last = Math.max(last, Math.min(1, (ps.length - rank) * p)); });
  return out;
}

/** stats.ts lists the ways of sharing out the values up to this number; above it uses the normal approximation. */
const MAX_EXACT = 200_000;
const exact = (n1: number, n2: number) => 2 / minRankP(n1, n2) < MAX_EXACT + 0.5; // minRankP is 2 / ways

/** "30 (2 readings), not read (1 reading)" of some disks. */
const printedCounts = (rs: ZoneReading[]) => {
  const n = new Map<string, number>();
  for (const r of rs) n.set(r.printed ?? "not read", (n.get(r.printed ?? "not read") ?? 0) + 1);
  return [...n].sort(([a], [b]) => numeric(a, b)).map(([c, k]) => `${c} (${count(k, "reading")})`).join(", ");
};
const contents = (rs: ZoneReading[]) => [...new Set(rs.flatMap((r) => r.printed ?? []))].sort(numeric);
/** What a disk of the catalogue has printed: the total of a combination ("20-10" -> 30), as in report.ts. */
const nominal = (disk: string) => String((JSON.parse(disk) as string[])[1]).split("-").reduce((sum, x) => sum + (parseFloat(x) || 0), 0);

export function analyse(readings: ZoneReading[], chosen: Resolved): Analysis {
  const { by, method, target, items } = chosen;
  const noun = by === "group" ? "group" : "disk";
  if (!target) return { state: "empty", text: "This experiment has no zones measured yet." };
  const ticked = items.filter((o) => o.ticked);
  if (!ticked.length) return { state: "empty", text: `Tick the ${noun}s to compare.` };

  const used = readings.filter((r) => (by === "group" ? r.disk : r.group) === target.key && ticked.some((o) => o.key === (by === "group" ? r.group : r.disk)));
  const found = new Map(samples(used, by).map((s) => [s.key, s]));
  const all: Sample[] = ticked.map((o) => found.get(o.key)!);
  const readingsOf = (s: Sample) => used.filter((r) => (by === "group" ? r.group : r.disk) === s.key);

  const missing = all.filter((s) => s.unassigned);
  if (missing.length) return { state: "blocked", text: `${missing.length === 1 ? "Some plates" : `Some plates of ${missing.length} ${noun}s`} have no biological replicate (`
    + `${missing.map((s) => `${s.label}: ${count(s.unassigned, "reading")}`).join("; ")}), so nothing is calculated. `
    + "Without it, disks of the same culture could be counted as independent data, which gives false differences." };

  const name = new Map(all.map((s) => [s.key, s.label]));
  const values = (s: Sample) => s.replicates.map((r) => r.value);
  const rows = all.map((s, i): SampleRow => ({ key: s.key, label: s.label, qc: ticked[i].qc, readings: readingsOf(s).length, summary: summarise(values(s)) }));
  const comparison = all.length > 1 ? compare(all.map((s) => ({ key: s.key, label: s.label, values: values(s) })), { method, control: chosen.control }) : null;
  const pairs = comparison?.pairs ?? [], tested = pairs.filter((p) => p.p !== null);
  const size = (key: string) => found.get(key)!.replicates.length;
  const vs = (p: PairTest) => `${name.get(p.b)} vs ${name.get(p.a)}`;

  const warnings: Warning[] = [];
  const add = (id: WarningId, level: Warning["level"], text: string) => warnings.push({ id, level, text });

  const single = all.filter((s) => s.replicates.length < 2), two = all.filter((s) => s.replicates.length === 2);
  if (single.length) add("one-replicate", "warn", `Only 1 biological replicate: ${list(single.map((s) => s.label))}. The value is shown but not compared.`);
  if (two.length) add("two-replicates", "warn", `Only 2 biological replicates: ${list(two.map((s) => s.label))}. This is very few: only large differences can be detected, and the intervals are wide.`);

  // As in stats.ts, which leaves them out of the pairs and of the global test.
  const constant = method === "welch" && all.length > 1 ? all.filter((s) => s.replicates.length > 1 && values(s).every((v) => Math.abs(v - values(s)[0]) <= 1e-9)) : [];
  if (constant.length) add("no-variation", "warn", `All the biological replicates have the same value: ${list(constant.map((s) => s.label))}. Welch's test cannot be calculated with ${constant.length === 1 ? `this ${noun}` : `these ${noun}s`}.`);

  if (method === "rank" && tested.length) {
    const min = tested.map((p) => minRankP(size(p.a), size(p.b))), adjusted = holm(min);
    const never = tested.map((p, i) => ({ p, min: min[i], adj: adjusted[i] })).filter((x) => x.adj >= 0.05 - 1e-12);
    if (never.length) {
      const many = tested.length > 1;
      const sizes = new Set(never.map((x) => `with ${[size(x.p.a), size(x.p.b)].sort((a, b) => a - b).join(" and ")} replicates the smallest possible p is ${pText(x.min)}${many ? ` (${pText(x.adj)} after Holm)` : ""}`));
      const which = never.length < tested.length ? `${list(never.map((x) => vs(x.p)))} cannot` : many ? "none of these comparisons can" : "this comparison can never";
      add("rank-limit", "warn", `With ranks, ${which} give p < 0.05${many ? " after the correction" : ""}, whatever the data: ${[...sizes].join("; ")}. More biological replicates are needed.`);
    }
  }

  const flat = used.filter((r) => r.no_zone).length;
  if (flat) {
    const where = all.map((s) => ({ s, n: readingsOf(s).filter((r) => r.no_zone).length })).filter((x) => x.n);
    add("no-zone", "warn", `${count(flat, "reading")} without inhibition zone (${where.map((x) => `${x.s.label}: ${x.n}`).join("; ")}). The value used is the diameter of the disk: a minimum, not a measurement, `
      + `so means and differences in mm are only approximate.${method === "welch" ? " Consider the rank method." : ""}`);
  }

  const owners = new Map<string, { label: string; n: number }>();
  for (const s of all) for (const r of s.replicates) owners.set(r.key, { label: owners.get(r.key)?.label ?? r.label, n: (owners.get(r.key)?.n ?? 0) + 1 });
  const shared = [...owners.values()].filter((o) => o.n > 1).map((o) => o.label).sort(numeric);
  if (shared.length) add("shared-replicates", "warn", by === "group"
    ? `More than one group has ${shared.length === 1 ? "the biological replicate" : "the biological replicates"} ${list(shared)}. If the same label means the same day or culture, the data are paired; this analysis treats them as independent, and a paired analysis may suit them better.`
    : `The disks share ${shared.length === 1 ? "the biological replicate" : "the biological replicates"} ${list(shared)}: they were tested on the same cultures, so the data are paired. This analysis treats them as independent; a paired analysis may suit them better.`);

  const diameters = [...new Set(used.map((r) => r.disk_mm))].sort((a, b) => a - b);
  const sizesText = list(diameters.map(String));
  if (diameters.length > 1) add("disk-diameter", "warn", `These readings mix disks of ${sizesText} mm. Zones of disks with different diameters are not directly comparable.`);

  // Between disks the contents are what is compared, so only those of the same disk must agree.
  const lots = by === "group" ? [{ label: target.label, readings: used, parts: all }] : all.map((s) => ({ label: s.label, readings: readingsOf(s), parts: [s] }));
  const mixed = lots.filter((l) => contents(l.readings).length > 1);
  const mixedText = mixed.flatMap((l) => l.parts.map((s) => `${s.label}: ${printedCounts(readingsOf(s))}`)).join("; ");
  if (mixed.length) add("printed-content", "warn", `Disks with different contents printed on them are ${mixed.some((l) => l.parts.some((s) => contents(readingsOf(s)).length > 1)) ? "analysed as the same disk" : "compared"}. ${mixedText}. The content changes the zone, so a difference may come from the disks.`);
  // Homogeneous, but not the disk that its name says ("CTX 30" recorded with the CTX 5 of the catalogue).
  const renamed = lots.filter((l) => contents(l.readings).length === 1 && Math.abs(parseFloat(contents(l.readings)[0]) - nominal(l.readings[0].disk)) > 0.01);
  const renamedText = renamed.map((l) => `${l.label}: ${contents(l.readings)[0]}`).join("; ");
  if (renamed.length) add("other-content", "warn", `The content printed on the disks is not that of their name here (${renamedText}). Give the printed one in your paper.`);

  if (by === "disk" && all.length > 1) add("different-disks", "info", "Compare disks only when their zones mean the same, such as extracts or concentrations of a compound. Zones of different antibiotics differ by diffusion and content, not only by activity.");

  const targets = chosen.targets.length, place = by === "group" ? "disk" : "group";
  if (tested.length) {
    const scope = targets > 1 ? ` The experiment has ${targets} ${place}s: if you test several of them, the chance of a false positive grows and this correction does not cover it.` : "";
    add("correction", "info", (tested.length > 1 ? `Holm's correction covers the ${tested.length} comparisons of this ${place} only.` : `Only one comparison was made for this ${place}, so there is nothing to correct in it.`) + scope);
  }
  if (all.length > 2 && !comparison?.global) add("no-global", "info", `There is no global test: it needs at least three ${noun}s with two or more biological replicates${method === "welch" ? " that are not all equal" : ""}.`);

  const columns = all.map((s, i): PlotColumn => ({ key: s.key, label: s.label, mean: rows[i].summary.n ? rows[i].summary.mean : null, ci: rows[i].summary.ci,
    points: s.replicates.map((r) => ({ label: r.label, value: r.value, no_zone: r.no_zone > 0 })) }));

  /* Methods */
  const text = ["Inhibition zone diameters were measured on images of the plates with AntibiogramJ Web [1]."];
  const ns = all.map((s) => `${s.label} (n = ${s.replicates.length})`).join("; ");
  text.push(by === "group" ? `Zones of ${target.label} disks were analysed for ${count(all.length, "group")}: ${ns}, where n is the number of biological replicates.`
    : `For ${target.label}, ${count(all.length, "disk")} ${all.length === 1 ? "was" : "were"} analysed: ${ns}, where n is the number of biological replicates.`);
  if (diameters.length > 1) text.push(`Disks of ${sizesText} mm in diameter were used.`);
  if (mixed.length) text.push(`The disks had different contents printed on them (${mixedText}).`);
  if (renamed.length) text.push(`The content printed on the disks was ${by === "group" ? contents(used)[0] : `different from that of their name (${renamedText})`}.`);
  if (all.some((s) => s.replicates.some((r) => r.n > 1))) text.push(`Technical replicates (readings of the same group, disk and biological replicate) were averaged before the analysis.`);
  if (flat) text.push(`${count(flat, "reading")} without inhibition zone ${flat === 1 ? "was" : "were"} included with the diameter of the disk, which is a minimum value.`);
  if (rows.some((r) => r.summary.sd !== null)) text.push("Means are given with the standard deviation and the 95% confidence interval.");
  if (comparison?.global) text.push(`${comparison.global.df1 + 1} ${noun}s were compared with ${comparison.global.test === "welch-anova" ? "Welch's ANOVA" : "the Kruskal-Wallis test (chi-squared approximation)"}.`);
  const control = chosen.control === null ? null : name.get(chosen.control)!;
  const exacts = tested.filter((p) => exact(size(p.a), size(p.b))).length;
  const [test, how] = method === "welch" ? ["Welch's t-test", ""] : exacts === tested.length ? ["exact Mann-Whitney U test", ""]
    : ["Mann-Whitney U test", exacts ? " (exact for the smaller samples, normal approximation for the others)" : " (normal approximation)"];
  if (tested.length === 1) {
    const [{ a, b }] = tested;
    text.push(`${name.get(b)} was compared with ${control === null ? name.get(a) : `the control, ${control},`} with a two-sided ${test}${how}.`);
  } else if (tested.length) {
    text.push(`${control === null ? `Pairs of ${noun}s were compared` : `The ${noun}s were compared with the control, ${control},`} with two-sided ${test}s${how}, and the p values were adjusted with Holm's method for ${tested.length} comparisons.`);
  } else text.push(comparison?.global ? "No pairs were tested." : "No statistical test was applied.");
  if (tested.length) text.push(method === "welch" ? `Differences between means are given with their 95% confidence intervals${tested.length > 1 ? ", not adjusted for multiple comparisons" : ""}.` : "Differences are Hodges-Lehmann estimates.");
  if (tested.length || comparison?.global) {
    if (targets > 1) text.push(`The p values were not adjusted for the analysis of other ${place}s.`);
    if (shared.length) text.push(`The ${noun}s share labels of biological replicates and were analysed as independent samples.`);
    const why = [...single.map((s) => `${s.label} (one biological replicate)`), ...constant.map((s) => `${s.label} (no variation between replicates)`)];
    if (why.length) text.push(`Not included in the tests: ${why.join("; ")}.`);
  }
  return { state: "done", rows, comparison, columns, diskMm: diameters.length === 1 ? diameters[0] : null, warnings, tested: tested.length,
    methods: `${text.join(" ")}\n\n[1] ${CITATION}` };
}
