// CSV of an experiment for R, Python and other statistics programs: a header and one row per zone, UTF-8 without byte
// order mark (with it, read.csv() of R misreads the name of the first column). The summary sheet of the Excel file has
// the same readings below five rows of general data.
import type { ExperimentDetail, Measurement } from "./api";
import { zoneReadings } from "./design.ts";

export const CSV_FIELDS = ["experiment", "antibiogram", "plate", "group", "genus", "species", "strain", "condition", "bio_replicate",
  "antibiotic", "disk_content", "printed_content", "blank_disk", "disk_mm", "diameter_mm", "no_zone", "category", "standard", "qc_strain"];

const cell = (v: string | number | boolean) => {
  const s = typeof v === "boolean" ? (v ? "TRUE" : "FALSE") : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** ``source``: standard of a result, or that it has breakpoints of the lab. */
export function experimentCsv(e: ExperimentDetail, source: (m: Measurement) => string): string {
  const readings = zoneReadings(e); // one per measurement, in the same order
  // Statistics programs tell "K12" from "k12": every group and replicate is written as in its first reading.
  const replicates = new Map<string, string>();
  let i = 0;
  const rows = e.antibiograms.flatMap((a) => a.plates.flatMap((p) => p.measurements.map((m) => {
    const r = readings[i++];
    if (!replicates.has(r.replicateKey)) replicates.set(r.replicateKey, r.replicate);
    return [
      e.name, a.id, p.id, r.groupLabel, a.genus, a.species, a.strain, a.condition ?? "", replicates.get(r.replicateKey)!,
      m.antibiotic.name, m.antibiotic.disk_content, m.printed_content ?? "", !!m.blank_disk, p.disk_mm, m.diameter_mm, r.no_zone,
      m.category, source(m), a.qc_strain,
    ];
  })));
  return [CSV_FIELDS, ...rows].map((r) => r.map(cell).join(",") + "\r\n").join("");
}
