// Research design of an experiment: which plates are replicates and which groups are compared (pages/ComparePage.tsx).
// Pure functions, also run by node (scripts/test-design.mts).
//  * Group: genus, species, strain and condition. Antibiograms with the same values are the same group.
//  * Disk: antibiotic and content (and whether the lab prepared it on a blank disk).
//  * Biological replicate: ``bio_replicate`` of the plate (an independent culture). It is never assumed.
//  * Technical replicates have no field: they are the readings with the same group, disk and biological replicate,
//    and they are averaged. Counting them as independent data gives many false positives.
import type { Antibiogram, ExperimentDetail, Measurement } from "./api";

export const CONDITION_MAX = 100;
export const REPLICATE_MAX = 20;

/** Text of a design field as stored: without control characters nor spare spaces. */
export const cleanLabel = (v: unknown, max: number): string =>
  // eslint-disable-next-line no-control-regex
  (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim().slice(0, max).trim() : "");
/** ``rec`` with a field of the research design, or without it when empty: writing "" in the records made before these
 *  fields would change the hash of their experiments, and the Google Drive sync would take them as edited. */
export function withLabel<T extends object, K extends keyof T>(rec: T, key: K, value: string | undefined, max: number): T {
  const { [key]: _old, ...rest } = rec;
  const label = cleanLabel(value, max);
  return { ...rest, ...(label ? { [key]: label } : {}) } as T;
}
/** To compare labels: "2% NaCl" and "2%  nacl" are the same. */
const same = (v: string | undefined) => cleanLabel(v ?? "", 1000).normalize("NFC").toLowerCase();

type GroupFields = Pick<Antibiogram, "genus" | "species" | "strain" | "condition">;
export const groupKey = (a: GroupFields) => JSON.stringify([a.genus, a.species, a.strain, a.condition].map(same));
export const groupLabel = (a: GroupFields) =>
  [[a.genus, a.species].map((s) => s.trim()).filter(Boolean).join(" "), a.strain.trim(), (a.condition ?? "").trim()].filter(Boolean).join(" · ") || "Unnamed organism";

export const diskKey = (m: Pick<Measurement, "antibiotic" | "blank_disk">) =>
  JSON.stringify([m.antibiotic.name.toLowerCase(), m.antibiotic.disk_content, !!m.blank_disk]);
export const diskLabel = (m: Pick<Measurement, "antibiotic" | "blank_disk">) =>
  `${m.antibiotic.name} ${m.antibiotic.disk_content}`.trim() + (m.blank_disk ? " (blank disk)" : "");

/** One measured zone with its place in the design. */
export interface ZoneReading {
  antibiogram_id: number; plate_id: number;
  group: string; groupLabel: string; disk: string; diskLabel: string;
  /** Biological replicate as written ("" when not given) and to compare. */
  replicate: string; replicateKey: string;
  diameter_mm: number; disk_mm: number;
  /** No inhibition zone: the value is the diameter of the disk, a minimum and not a measurement. */
  no_zone: boolean;
  /** Content printed on the disk, when it was read. */
  printed: string | null;
  /** Quality-control strain of the antibiogram ("" for a clinical isolate). */
  qc: string;
}

export const noZone = (m: Pick<Measurement, "halo_r" | "disk_r" | "diameter_mm">, diskMm: number) =>
  m.halo_r <= m.disk_r || m.diameter_mm <= diskMm;

export function zoneReadings(e: Pick<ExperimentDetail, "antibiograms">): ZoneReading[] {
  // Every group and disk is named as in its first reading.
  const groups = new Map<string, string>(), disks = new Map<string, string>();
  const name = (names: Map<string, string>, key: string, label: string) => names.get(key) ?? (names.set(key, label), label);
  return e.antibiograms.flatMap((a) => a.plates.flatMap((p) => p.measurements.map((m) => {
    const group = groupKey(a), disk = diskKey(m);
    return {
      antibiogram_id: a.id, plate_id: p.id, group, groupLabel: name(groups, group, groupLabel(a)), disk, diskLabel: name(disks, disk, diskLabel(m)),
      replicate: cleanLabel(p.bio_replicate, REPLICATE_MAX), replicateKey: same(p.bio_replicate),
      diameter_mm: m.diameter_mm, disk_mm: p.disk_mm, no_zone: noZone(m, p.disk_mm), printed: m.printed_content ?? null, qc: a.qc_strain,
    };
  })));
}

/** What is compared: groups for one disk, or disks (compounds, concentrations) within one group. */
export type CompareBy = "group" | "disk";

/** A biological replicate: the mean of its ``n`` readings, ``no_zone`` of them without zone. */
export interface Replicate { key: string; label: string; value: number; n: number; no_zone: number }
/** One of the things compared, with a value per biological replicate. */
export interface Sample {
  key: string; label: string; replicates: Replicate[];
  /** Readings of plates without biological replicate: they are not in ``replicates``. */
  unassigned: number;
}

const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;

/** Samples of ``readings`` (already filtered to one disk, or to one group), in the order they first appear. */
export function samples(readings: ZoneReading[], by: CompareBy): Sample[] {
  const found = new Map<string, { label: string; readings: ZoneReading[] }>();
  for (const r of readings) {
    const key = by === "group" ? r.group : r.disk;
    if (!found.has(key)) found.set(key, { label: by === "group" ? r.groupLabel : r.diskLabel, readings: [] });
    found.get(key)!.readings.push(r);
  }
  return [...found].map(([key, { label, readings: all }]) => {
    const replicates = new Map<string, ZoneReading[]>();
    for (const r of all) if (r.replicateKey) replicates.set(r.replicateKey, [...(replicates.get(r.replicateKey) ?? []), r]);
    return {
      key, label, unassigned: all.filter((r) => !r.replicateKey).length,
      replicates: [...replicates].map(([k, rs]) => ({
        key: k, label: rs[0].replicate, value: mean(rs.map((r) => r.diameter_mm)), n: rs.length, no_zone: rs.filter((r) => r.no_zone).length,
      })),
    };
  });
}

/** Replicate labels "1", "2"... for the plates of every group, for "Each plate is a biological replicate". */
export function numberPlates(e: Pick<ExperimentDetail, "antibiograms">): Map<number, string> {
  const next = new Map<string, number>(), out = new Map<number, string>();
  for (const a of e.antibiograms) for (const p of a.plates) {
    const n = (next.get(groupKey(a)) ?? 0) + 1;
    next.set(groupKey(a), n);
    out.set(p.id, String(n));
  }
  return out;
}

export const usesDesign = (e: Pick<ExperimentDetail, "antibiograms">) =>
  e.antibiograms.some((a) => !!a.condition || a.plates.some((p) => !!p.bio_replicate));
