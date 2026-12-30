// Export of an experiment for WHONET (WHO surveillance software): one row per isolate, one column per disk, with the
// zone diameters. Tab-separated text with WHONET's own field names, to import with BacLink. Built in the browser in
// both flavours. The codes come from WHONET's public tables (whonetCodes.json). See docs/whonet.md.
import type { Antibiogram, ExperimentDetail, Measurement } from "./api.ts";
import { roundMm } from "./interpretation.ts";
import { specimen } from "./specimens.ts";
import { usesDesign } from "./design.ts";
import codes from "./whonetCodes.json" with { type: "json" };

const ANTIBIOTICS: Record<string, string> = codes.antibiotics;
const PRINTED: Record<string, Record<string, string>> = codes.printed;
const ORGANISMS: Record<string, string> = codes.organisms;

export interface WhonetExport {
  /** Header and rows of the file. */
  fields: string[]; rows: string[][];
  /** What is missing or left out, to show before downloading. */
  issues: string[];
}

const words = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/** WHONET organism code; ``exact`` is false when only the genus has one. */
export function organismCode(genus: string, species: string): { code: string; exact: boolean } {
  const g = words(genus), s = words(species).replace(/^spp?\.?$/, "");
  const full = s && ORGANISMS[`${g} ${s}`];
  return full ? { code: full, exact: true } : { code: ORGANISMS[g] ?? "", exact: !s && g in ORGANISMS };
}

/** WHONET column of a disk ("CTX_ED5": code, guideline, disk diffusion and content); null when WHONET has none. */
export function diskField(m: Pick<Measurement, "antibiotic" | "printed_content">, standard: string, enterococcus: boolean): string | null {
  let code = m.antibiotic.custom ? undefined : ANTIBIOTICS[m.antibiotic.name];
  if (!code) return null;
  const catalogue = m.antibiotic.disk_content, printed = m.printed_content;
  // Of a combination disk the total is printed ("AMC 30"), but WHONET names its first component (AMC_ED20).
  const combination = catalogue.includes("-");
  const content = !printed ? (code === "SXT" ? "1_2" : /^\d+/.exec(catalogue)?.[0]) : combination ? PRINTED[code]?.[printed] : printed;
  if (!content) return null;
  if (enterococcus && code === "GEN" && Number(content) >= 30) code = "GEH"; // high-level resistance tests
  if (enterococcus && code === "STR" && Number(content) >= 300) code = "STH";
  return `${code}_${/clsi/i.test(standard) ? "N" : "E"}D${content}`;
}

// Disks also sold with another content (the usual one with CLSI), so an unread content may not be that of the catalogue.
export const OTHER_CONTENTS = new Set(["Cefotaxime", "Ceftazidime", "Ceftazidime-avibactam", "Piperacillin", "Piperacillin-tazobactam",
  "Nitrofurantoin", "Linezolid", "Vancomycin", "Benzylpenicillin"]);

const sign = (result: string | undefined) => (result === "positive" ? "+" : result === "negative" ? "-" : "");
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function whonetExport(e: ExperimentDetail): WhonetExport {
  const isolates: { a: Antibiogram; zones: Map<string, number> }[] = [];
  const noCode = new Set<string>(), notRead = new Set<string>(), repeated = new Set<string>();
  let qc = 0, empty = 0, blank = 0;
  for (const a of e.antibiograms) {
    if (a.qc_strain) { qc++; continue; }
    const enterococcus = /^enterococcus/i.test(a.genus.trim() || a.family.name);
    const zones = new Map<string, number>();
    for (const p of a.plates) {
      const plate = new Map<string, number>();
      for (const m of p.measurements) {
        if (m.blank_disk) { blank++; continue; }
        const field = diskField(m, e.standard.name, enterococcus);
        if (!field) { noCode.add(m.antibiotic.name); continue; }
        if (!m.printed_content && OTHER_CONTENTS.has(m.antibiotic.name)) notRead.add(`${m.antibiotic.name} ${m.antibiotic.disk_content}`);
        if (plate.has(field) || zones.has(field)) repeated.add(m.antibiotic.name);
        const mm = Math.max(6, roundMm(m.diameter_mm)); // WHONET: 6 mm is no zone
        plate.set(field, Math.min(mm, plate.get(field) ?? Infinity));
      }
      for (const [field, mm] of plate) zones.set(field, mm); // the last plate replaces the previous ones
    }
    if (zones.size) isolates.push({ a, zones });
    else empty++;
  }

  const disks = [...new Set(isolates.flatMap(({ zones }) => [...zones.keys()]))].sort();
  const organisms = isolates.map(({ a }) => organismCode(a.genus, a.species));
  const name = (a: Antibiogram) => [a.genus, a.species].map((s) => s.trim()).filter(Boolean).join(" ");
  const rows = isolates.map(({ a, zones }, i) => [
    a.strain, a.sample, a.specimen_date ?? "", specimen(a.specimen_type)?.[2] ?? "", specimen(a.specimen_type)?.[1] ?? "",
    organisms[i].code, name(a), a.created_at.slice(0, 10),
    sign(a.supplementary_tests.beta_lactamase), sign(a.supplementary_tests.esbl), sign(a.supplementary_tests.inducible_clindamycin),
    ...disks.map((d) => String(zones.get(d) ?? "")),
  ].map((v) => v.replace(/[\t\r\n"]+/g, " ").trim()));

  const is = (test: (a: Antibiogram, i: number) => boolean) => isolates.filter(({ a }, i) => test(a, i)).length;
  const issues: string[] = [];
  const add = (n: number, text: string) => { if (n) issues.push(text); };
  const noDate = is((a) => !a.specimen_date), noType = is((a) => !a.specimen_type), noSample = is((a) => !a.sample.trim());
  const typeByName = [...new Set(isolates.flatMap(({ a }) => { const s = specimen(a.specimen_type); return s && !s[2] ? [s[1]] : []; }))];
  const noOrganism = is((_, i) => !organisms[i].code);
  const genusOnly = [...new Set(isolates.filter((_, i) => organisms[i].code && !organisms[i].exact).map(({ a }) => name(a)))];
  add(usesDesign(e) ? 1 : 0, "This experiment has conditions or biological replicates. WHONET is for surveillance: only one reading of each disk is exported per antibiogram, and the conditions are not. Use the CSV of Compare groups for research data.");
  add(noDate, `${count(noDate, "isolate")} without specimen date.`);
  add(noType, `${count(noType, "isolate")} without specimen type.`);
  add(noSample, `${count(noSample, "isolate")} without sample (the specimen number of WHONET).`);
  add(typeByName.length, `Specimen types without code in the file, to choose in BacLink: ${typeByName.join(", ")}.`);
  add(noOrganism, `${count(noOrganism, "isolate")} without organism code: give the genus and species, or choose it in BacLink.`);
  add(genusOnly.length, `Exported with the code of the genus: ${genusOnly.join(", ")}.`);
  add(notRead.size, `The content printed on some disks is not recorded, so that of the catalogue is used. Check that they were: ${[...notRead].sort().join(", ")}.`);
  add(repeated.size, `Several readings in the same isolate: the last plate is used, and the smallest zone within it (${[...repeated].sort().join(", ")}).`);
  add(noCode.size, `Left out, WHONET has no code for the disk: ${[...noCode].sort().join(", ")}.`);
  add(blank, `Left out: ${count(blank, "blank disk")} prepared in the laboratory.`);
  add(qc, `Left out: ${count(qc, "antibiogram")} of quality-control strains.`);
  add(empty, `Left out: ${count(empty, "antibiogram")} without results to export.`);
  return { rows, issues, fields: ["STRAIN", "SPEC_NUM", "SPEC_DATE", "SPEC_TYPE", "SPEC_NAME", "ORGANISM", "ORG_NAME", "DATE_DATA",
    "BETA_LACT", "ESBL", "INDUC_CLI", ...disks] };
}

/** The file: tab-separated, in the Windows encoding that BacLink expects (other characters become "?"). */
export function whonetFile({ fields, rows }: Pick<WhonetExport, "fields" | "rows">): Uint8Array {
  const text = [fields, ...rows].map((r) => r.join("\t") + "\r\n").join("").normalize("NFC");
  return Uint8Array.from(text, (c) => { const n = c.codePointAt(0)!; return n < 0x80 || (n >= 0xa0 && n < 0x100) ? n : 63; });
}
