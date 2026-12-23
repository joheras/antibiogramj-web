// The printable report of an antibiogram (pages/ReportPage.tsx): the category to report of every disk and, as numbered
// notes, everything that qualifies it. No imports of app code with side effects: scripts/test-report.mts runs it in Node.
import type { Antibiogram, Measurement, Standard } from "./api";
import { restrictions } from "./indication.ts";
import { setByHand } from "./interpretation.ts";
import { CATEGORY_NAME, SUPPLEMENTARY_TESTS, type FiredRule } from "./expertRules.ts";
import { analyse, type Phenotype } from "./phenotypes.ts";
import { groupRows } from "./results.ts";
import { OTHER_CONTENTS } from "./whonet.ts";

export interface ReportRow {
  m: Measurement; plate: number; disk: string; limits: string;
  /** Category to report, after the expert rules; null when there is none, or the disk is not that of the breakpoint. */
  category: string | null;
  /** Numbers of ``Report.notes``. */
  notes: number[];
}
export interface Report {
  groups: { name: string; rows: ReportRow[] }[];
  notes: string[];
  /** To solve before giving the report to anyone. */
  alerts: string[];
  tests: { label: string; result: string }[];
  phenotypes: Phenotype[];
  rules: FiredRule[];
}

const NAMES: Record<string, string> = { Susceptible: "S", Intermediate: "I", Resistant: "R" };

/** What is printed on the disk of a content of the catalogue: the total of a combination ("20-10" -> 30). */
const printedTotal = (content: string) => content.split("-").reduce((sum, x) => sum + (parseFloat(x) || 0), 0);

/** The content read on the disk, when the breakpoint is for another one ("30" for a CTX 30 taken as CTX 5). */
export function otherContent(m: Pick<Measurement, "antibiotic" | "printed_content" | "blank_disk">): string | null {
  const printed = m.printed_content;
  return printed && !m.blank_disk && !m.antibiotic.custom && Math.abs(parseFloat(printed) - printedTotal(m.antibiotic.disk_content)) > 0.01 ? printed : null;
}

export function reportOf(a: Antibiogram, standard: Standard): Report {
  // A disk that cannot be interpreted must not lead to a phenotype or a rule either.
  const { report, evaluation } = analyse({ ...a, plates: a.plates.map((p) => ({ ...p, measurements: p.measurements.filter((m) => !otherContent(m)) })) }, standard);
  const qc = !!a.qc_strain; // the zones of a QC strain are compared with their ranges, not reported
  const notes: string[] = [];
  const note = (text: string) => { const i = notes.indexOf(text); return i >= 0 ? i + 1 : notes.push(text); };
  const readings = new Map<string, number>();
  const all = a.plates.flatMap((p, i) => p.measurements.map((m) => ({ m, plate: i + 1 })));
  for (const { m } of all) readings.set(m.antibiotic.name, (readings.get(m.antibiotic.name) ?? 0) + 1);
  const wrongDisk = new Set<string>(), checkCase = new Set<string>(), notRead = new Set<string>();

  const order = { key: "antibiotic", desc: false, group: true } as const;
  const groups = groupRows(all.map((r, index) => ({ ...r, index })), order).map((g) => ({ name: g.name, rows: g.rows.map(({ m, plate }): ReportRow => {
    const printed = otherContent(m), disk = printed ?? m.antibiotic.disk_content;
    const b = !printed && m.breakpoint?.available && m.breakpoint.susceptible !== null ? m.breakpoint : null;
    const limits = b ? `S ${standard.susceptible_op.replace(">=", "≥")} ${b.susceptible} / R ${standard.resistant_op.replace("<=", "≤")} ${b.resistant}` : "–";
    if (qc) return { m, plate, disk, limits, category: null, notes: [] };
    const changed = evaluation.reported.get(m.id);
    let category: string | null = changed?.category ? CATEGORY_NAME[changed.category] : m.category in NAMES ? m.category : null;
    const mine: number[] = [];
    const add = (text: string) => { mine.push(note(text)); };
    if (printed) {
      category = null;
      wrongDisk.add(m.antibiotic.name);
      add(`The standard has breakpoints for a disk of ${m.antibiotic.disk_content}, not of ${printed}: the zone cannot be interpreted.`);
    } else {
      if (!m.printed_content && !m.blank_disk && !m.antibiotic.custom && OTHER_CONTENTS.has(m.antibiotic.name)) notRead.add(`${m.antibiotic.name} ${m.antibiotic.disk_content}`);
      if (changed?.category && CATEGORY_NAME[changed.category] !== m.category) add(`Changed by the expert rules (${changed.rules.join(", ")}); by its zone: ${NAMES[m.category] ?? m.category}.`);
      if (setByHand(m, m.breakpoint, standard)) add("Category set by hand, not by the zone diameter.");
      if (b) for (const r of restrictions(b)) add(`${r.label[0].toUpperCase()}${r.label.slice(1)}: ${r.title}.`);
      if (b?.case && b.case !== "(screen only)") add(`Breakpoint for: ${b.case}.`);
      if (m.previous_case) { checkCase.add(m.antibiotic.name); add(`Check the breakpoint: before reinterpreting it was for “${m.previous_case}”.`); }
    }
    if (m.antibiotic.custom) add("Breakpoint of the laboratory, not of EUCAST or CLSI.");
    if (m.blank_disk) add("Disk prepared in the laboratory.");
    if (m.microcolonies) add("Microcolonies inside the zone.");
    if ((readings.get(m.antibiotic.name) ?? 0) > 1) add("Read on several disks: every reading is shown.");
    if (m.interpretation.trim()) add(`${m.antibiotic.name}: ${m.interpretation.trim()}`);
    return { m, plate, disk, limits, category, notes: mine };
  }) }));

  const alerts: string[] = [];
  if (!qc) {
    if (!a.genus.trim() || !a.species.trim()) alerts.push("The genus and species are not complete: some breakpoints and expert rules depend on them.");
    if (wrongDisk.size) alerts.push(`Not interpreted, the breakpoint is for a disk of another content: ${[...wrongDisk].join(", ")}. The phenotypes and comments do not take these disks into account.`);
    if (notRead.size) alerts.push(`The content printed on these disks is not recorded. Check that they were: ${[...notRead].join(", ")}.`);
    if (checkCase.size) alerts.push(`Check the breakpoint used: ${[...checkCase].join(", ")}.`);
    if (evaluation.rules.some((r) => r.kind.startsWith("unexpected"))) alerts.push("There are unexpected results: check the identification and the test (see the comments).");
  }
  return {
    groups, notes, alerts,
    tests: SUPPLEMENTARY_TESTS.flatMap((t) => {
      const value = a.supplementary_tests[t.key];
      return value ? [{ label: t.label, result: t.options.find((o) => o.value === value)?.label ?? value }] : [];
    }),
    phenotypes: qc ? [] : report.phenotypes, rules: qc ? [] : evaluation.rules,
  };
}

