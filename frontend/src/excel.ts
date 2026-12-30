// Excel export of an experiment, built in the browser in both flavours (it includes the expert system,
// which runs in the browser). Same layout as the desktop application (workspace/utils/ExcelGeneration.java):
// a summary sheet with one row per measurement, then one sheet per antibiogram.
import {
  breakpointFamily, categoryLabel, CUSTOM_BREAKPOINTS_LABEL, familyLabel, standardLabel, type Antibiotic, type Download,
  type CustomAntibiotic, type ExperimentDetail, type Family, type Measurement, type Standard,
} from "./api";
import { CATEGORY_NAME, EXPERT_SYSTEM_SOURCES, FREE_TEXT_TESTS, SUPPLEMENTARY_TESTS } from "./expertRules";
import { analyse, PHENOTYPE_SOURCES, STAGE_LABEL, STATUS_LABEL as PHENOTYPE_STATUS, type PhenotypeStatus } from "./phenotypes";
import { antibioticClass } from "./results";
import { QC_SOURCE, qcResult, qcStrain, rangeLabel, STATUS_LABEL, type QcStrain } from "./qc";
import { indicationLabel, restrictions } from "./indication.ts";
import { specimenLabel } from "./specimens.ts";
import { workbook, type Cell, type Sheet } from "./xlsx";

/** QC strain, range, target and result of a measurement ("" when the antibiogram is not a QC strain). */
function qcCells(strain: QcStrain | undefined, m: Measurement): Cell[] {
  if (!strain) return ["", "", "", ""];
  const { range, status } = qcResult(strain, m);
  const result: Cell = status === "in" ? { v: STATUS_LABEL[status], s: "S" } : status === "no-range" ? STATUS_LABEL[status] : { v: STATUS_LABEL[status], s: "R" };
  return [strain.id, range ? rangeLabel(range) : "", range?.target ?? range?.expected_category ?? "", result];
}

/** Restrictions of the breakpoint, e.g. "in brackets; urinary tract origin only". */
const limits = (m: Measurement) => (m.breakpoint?.available ? restrictions(m.breakpoint).map((r) => r.label).join("; ") : "");

/** "Fosfomycin 200 [custom breakpoints, blank disk]" */
const diskName = (m: Measurement) => {
  const tags = [m.antibiotic.custom && "custom breakpoints", m.blank_disk && "blank disk"].filter(Boolean);
  return `${m.antibiotic.name} ${m.antibiotic.disk_content}${tags.length ? ` [${tags.join(", ")}]` : ""}`;
};

/** ``standards``: the catalogue, to name the standard of each result (a reinterpretation keeps the original one).
 *  ``custom``: definitions of the custom antibiotics (their breakpoints are listed in a sheet of their own);
 *  ``families``: to name the families of those breakpoints. */
export function experimentSheets(e: ExperimentDetail, standards: Standard[] = [], custom: CustomAntibiotic[] = [], families: Family[] = []): Sheet[] {
  const style: Record<string, "S" | "I" | "R"> = { Susceptible: "S", Intermediate: "I", Resistant: "R" };
  const cat = (c: string, std: Standard | undefined = e.standard): Cell => (style[c] ? { v: categoryLabel(c, std), s: style[c] } : c);
  const standard = (id: number | null | undefined) => (id === e.standard.id ? e.standard : standards.find((s) => s.id === id));
  const original = (m: Measurement): Cell[] => {
    if (m.original_standard_id == null || !m.original_category) return ["", ""];
    const std = standard(m.original_standard_id);
    const c = cat(m.original_category, std);
    if (!m.original_overridden) return [standardLabel(std), c];
    return [standardLabel(std), typeof c === "object" && c !== null ? { ...c, v: `${c.v} (set manually)` } : `${c} (set manually)`];
  };
  const h = (...xs: string[]): Cell[] => xs.map((v) => ({ v, s: "header" as const }));
  /** The standard of a result, or the lab's breakpoints of a custom antibiotic. */
  const source = (m: Measurement) => (m.antibiotic.custom ? CUSTOM_BREAKPOINTS_LABEL : standardLabel(standard(m.standard_id)));
  const summary: Cell[][] = [
    ["Experiment", e.name], ["Standard", standardLabel(e.standard)], ["Comments", e.comments],
    ["QC ranges", e.antibiograms.some((a) => qcStrain(a.qc_strain)) ? QC_SOURCE : "No QC strains in this experiment"],
    ["Reinterpretation of", e.reinterpreted_from ?? ""],
    h("Antibiogram", "Family", "Genus", "Species", "Strain", "Sample", "Plate", "Antibiotic", "Antibiotic class", "Code", "Disk content",
      "Diameter (mm)", "Category", "Reported (expert rules)", "Microcolonies", "Interpretation", "Breakpoint case",
      "S limit (mm)", "R limit (mm)", "QC strain", "QC range (mm)", "QC target", "QC result", "Standard",
      "Original standard", "Original category", "Blank disk", "Indication", "Restrictions of the breakpoint", "Specimen date", "Specimen type",
      "Condition", "Biological replicate"),
  ];
  const sheets: Sheet[] = [{ name: "Summary", rows: summary }];
  const phenotypeStyle: Record<PhenotypeStatus, "S" | "I" | "R"> = { positive: "R", "screen-positive": "I", indeterminate: "I", negative: "S" };
  const phenotypeRows: Cell[][] = [
    ["Resistance phenotypes (presumptive, must be confirmed)"], ["Sources", PHENOTYPE_SOURCES],
    h("Antibiogram", "Genus", "Species", "Strain", "Sample", "Mechanism", "Status", "Stage", "Result", "Evidence", "Notes"),
  ];
  e.antibiograms.forEach((a, i) => {
    const qc = qcStrain(a.qc_strain);
    const { report, evaluation } = analyse(a, e.standard);
    const reported = (m: Measurement): Cell => {
      const r = evaluation.reported.get(m.id);
      return r?.category ? cat(CATEGORY_NAME[r.category]) : "as tested";
    };
    const rows: Cell[][] = [
      [...h("Bacteria information", "", ""), { v: "Date", s: "header" }],
      [{ v: "Family", s: "bold" }, familyLabel(a.family.name, e.standard), null, a.created_at.slice(0, 10)],
      [{ v: "Species", s: "bold" }, a.species], [{ v: "Genus", s: "bold" }, a.genus],
      [{ v: "Strain number", s: "bold" }, a.strain], [{ v: "Sample", s: "bold" }, a.sample],
      [{ v: "Comments", s: "bold" }, a.comments],
      ...(a.specimen_date || a.specimen_type ? [[{ v: "Specimen", s: "bold" }, [specimenLabel(a.specimen_type), a.specimen_date].filter(Boolean).join(", ")] as Cell[]] : []),
      ...(a.indication ? [[{ v: "Indication", s: "bold" }, indicationLabel(a.indication)] as Cell[]] : []),
      ...(qc ? [[{ v: "QC strain", s: "bold" }, `${qc.name} (${QC_SOURCE})`] as Cell[]] : []),
      [], [{ v: "Antibiotics", s: "bold" }],
      h("Antibiotic name", "Antibiotic class", "Category", "Reported (expert rules)", "Microcolonies", "Interpretation", "Diameter (mm)", "Plate",
        ...(qc ? ["QC range (mm)", "QC target", "QC result"] : []), "Standard", "Original standard", "Original category", "Restrictions of the breakpoint"),
    ];
    for (const p of a.plates) {
      for (const m of p.measurements) {
        summary.push([a.id, familyLabel(a.family.name, e.standard), a.genus, a.species, a.strain, a.sample, p.id, m.antibiotic.name, antibioticClass(m.antibiotic), m.antibiotic.code,
          m.antibiotic.disk_content, m.diameter_mm, cat(m.category), reported(m), m.microcolonies ? "Yes" : "No", m.interpretation,
          (m.breakpoint?.case ?? "") + (m.previous_case ? ` [CHECK: was "${m.previous_case}"]` : ""), m.breakpoint?.susceptible ?? null, m.breakpoint?.resistant ?? null, ...qcCells(qc, m),
          source(m), ...original(m), m.blank_disk ? "Yes" : "No", indicationLabel(a.indication), limits(m),
          a.specimen_date ?? "", specimenLabel(a.specimen_type), a.condition ?? "", p.bio_replicate ?? ""]);
        rows.push([diskName(m), antibioticClass(m.antibiotic), cat(m.category), reported(m), m.microcolonies ? "Yes" : "No",
          m.interpretation, m.diameter_mm, p.id, ...(qc ? qcCells(qc, m).slice(1) : []), source(m),
          ...original(m), limits(m)]);
      }
    }
    const tests = SUPPLEMENTARY_TESTS.filter((t) => a.supplementary_tests[t.key]);
    if (tests.length) {
      rows.push([], [{ v: "Supplementary tests", s: "bold" }]);
      for (const t of tests) rows.push([t.label, t.options.find((o) => o.value === a.supplementary_tests[t.key])?.label ?? a.supplementary_tests[t.key]]);
      for (const [key, { label }] of Object.entries(FREE_TEXT_TESTS)) if (a.supplementary_tests[key]) rows.push([label, a.supplementary_tests[key]]);
    }
    const phenotypes = qc ? null : report;
    if (phenotypes && (phenotypes.phenotypes.length || phenotypes.pairs.length)) {
      rows.push([], [{ v: "Resistance phenotypes", s: "bold" }], h("Mechanism", "Status", "Stage", "Result", "Evidence", "Notes", "Source"));
      for (const p of phenotypes.phenotypes) {
        const status: Cell = { v: PHENOTYPE_STATUS[p.status], s: phenotypeStyle[p.status] };
        rows.push([p.mechanism, status, STAGE_LABEL[p.stage], p.result, p.evidence.join(" | "), p.notes.join(" | "), p.source]);
        phenotypeRows.push([a.id, a.genus, a.species, a.strain, a.sample, p.mechanism, status, STAGE_LABEL[p.stage], p.result,
          p.evidence.join(" | "), p.notes.join(" | ")]);
      }
      if (phenotypes.pairs.length) {
        rows.push([], h("Combination disk", "Zone (mm)", "Plain disk", "Zone (mm)", "Increase (mm)", "Same plate"));
        for (const p of phenotypes.pairs) rows.push([`${p.combination.antibiotic.name} ${p.combination.antibiotic.disk_content}`,
          Math.round(p.combination.diameter_mm), `${p.base.antibiotic.name} ${p.base.antibiotic.disk_content}`, Math.round(p.base.diameter_mm),
          p.increase, p.samePlate ? "Yes" : "No"]);
      }
      for (const m of phenotypes.unpaired) rows.push([`${m.antibiotic.name} ${m.antibiotic.disk_content}`, "No plain disk to compare with"]);
    }
    rows.push([], [{ v: "Expert system", s: "bold" }], h("Type", "Message", "Source", "Grade"));
    if (!evaluation.rules.length) rows.push(["", "No expert rules apply to these results."]);
    for (const r of evaluation.rules) rows.push([r.kind, r.message, r.source, r.grade ?? ""]);
    rows.push(["", `Decision support only. Sources: ${EXPERT_SYSTEM_SOURCES}.`]);
    sheets.push({ name: `Antibiogram ${i + 1}`, rows });
  });
  if (phenotypeRows.length > 3) sheets.push({ name: "Phenotypes", rows: phenotypeRows });

  const used = new Map<number, Antibiotic>();
  for (const a of e.antibiograms) for (const p of a.plates) for (const m of p.measurements) if (m.antibiotic.custom) used.set(m.antibiotic.id, m.antibiotic);
  if (used.size) {
    const std = e.standard;
    const rows: Cell[][] = [
      [`Breakpoints defined by the laboratory, applied with the S/R rules of ${standardLabel(std)} (S ${std.susceptible_op} S breakpoint, ` +
        `R ${std.resistant_op} R breakpoint). They are not EUCAST or CLSI breakpoints.`],
      h("Antibiotic", "Code", "Disk content", "Drug class", "Family", "S breakpoint (mm)", "R breakpoint (mm)", "Comments"),
    ];
    for (const a of [...used.values()].sort((x, y) => x.name.localeCompare(y.name) || x.disk_content.localeCompare(y.disk_content))) {
      const def = custom.find((c) => c.id === a.id);
      const bps = def ? [...def.breakpoints].sort((x, y) => Number(x.family_id === null) - Number(y.family_id === null)) : [];
      if (!bps.length) rows.push([a.name, a.code, a.disk_content, a.drug_class, "", null, null, def ? "No breakpoints" : "Definition not available"]);
      for (const b of bps) rows.push([a.name, a.code, a.disk_content, a.drug_class, breakpointFamily(b, families, std), b.susceptible, b.resistant, b.comments]);
    }
    sheets.push({ name: "Custom antibiotics", rows });
  }
  return sheets;
}

export function experimentWorkbook(e: ExperimentDetail, name: string, standards: Standard[] = [], custom: CustomAntibiotic[] = [],
  families: Family[] = []): Download {
  const blob = workbook(experimentSheets(e, standards, custom, families));
  return { url: URL.createObjectURL(blob), filename: `${name.replace(/[^\w-]+/g, "_") || "experiment"}.xlsx` };
}
