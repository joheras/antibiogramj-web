// What the wizard keeps of the user's work when going back and forward between its steps. Its imports need the
// extension .ts: scripts/test-wizard.mts runs it in Node.
import { pickBreakpoint, speciesStatus, type Isolate } from "./breakpointSpecies.ts";
import { nearBreakpoint } from "./interpretation.ts";
import type { Breakpoint, Circle, Identification, Standard } from "./api";

export interface Disk extends Circle { id: string }

/** The highest number among the disk ids ("d12"): new ones continue after it. */
export const lastDiskNumber = (disks: Disk[]) => Math.max(0, ...disks.map((d) => Number(/^d(\d+)$/.exec(d.id)?.[1] ?? 0)));

/** A draft of the wizard, adapted to what still exists: without its antibiogram it starts at the first step, and
 *  the disks of a deleted antibiotic must be given another one. */
export function usableDraft<T extends { step: number; target: "new" | number; antibioticIds: (number | null)[] }>(
  s: T, antibiogramIds: number[], knownAntibiotic: (id: number) => boolean): T {
  if (s.target !== "new" && !antibiogramIds.includes(s.target)) return { ...s, target: "new", step: 0 };
  const antibioticIds = s.antibioticIds.map((id) => (id !== null && knownAntibiotic(id) ? id : null));
  return { ...s, antibioticIds, step: antibioticIds.includes(null) ? Math.min(s.step, 3) : s.step };
}

/** The antibiotic of a disk, with the position where the disk was then. */
export interface Choice { antibiotic_id: number | null; cx: number; cy: number }
/** By disk id: disks can be deleted, added or detected again, so their place in the list identifies nothing. */
export type Choices = Record<string, Choice>;

export const choicesOf = (disks: Disk[], ids: (number | null)[]): Choices =>
  Object.fromEntries(disks.map((d, i) => [d.id, { antibiotic_id: ids[i], cx: d.cx, cy: d.cy }]));

/** The antibiotic of every disk: the one it already had, or the one just read if it is new or was moved elsewhere. */
export function keepChoices(disks: Disk[], read: (number | null)[], previous: Choices): (number | null)[] {
  return disks.map((d, i) => {
    const p = previous[d.id];
    return p && p.antibiotic_id !== null && Math.hypot(p.cx - d.cx, p.cy - d.cy) <= d.r ? p.antibiotic_id : read[i];
  });
}

export interface Reading {
  halo_r: number;
  breakpoints: Breakpoint[];
  breakpoint_id: number | null;
  categoryOverride: string | null;
  microcolonies: boolean;
  interpretation: string;
  checked: boolean;
  /** The zone could not be measured reliably: no category until the user adjusts or confirms it. */
  review: boolean;
  /** The user has adjusted or confirmed the zone (not in the drafts of older versions). */
  confirmed?: boolean;
  /** The disk, antibiotic, scale and organism (family, genus and species) it was measured with. */
  of: { disk: Disk; antibiotic_id: number; px_per_mm: number; organism: string };
}

/** Diameter in mm, to the tenth. */
export const readingMm = (r: Pick<Reading, "halo_r">, pxPerMm: number) => Math.round((20 * r.halo_r) / pxPerMm) / 10;

/** Why the user must adjust or confirm the zone before it has a category: its edge is not clear, or it is so little
 *  above the susceptible breakpoint chosen now that the error of the automatic measurement matters. */
export function zoneDoubt(r: Reading, pxPerMm: number, std: Pick<Standard, "susceptible_op" | "resistant_op">): "edge" | "breakpoint" | null {
  if (r.review) return "edge";
  if ((r.confirmed ?? r.checked) || r.categoryOverride) return null;
  return nearBreakpoint(readingMm(r, pxPerMm), r.breakpoints.find((b) => b.id === r.breakpoint_id), std) ? "breakpoint" : null;
}

/** The new readings, keeping the user's review of the disks that did not change. A disk with another antibiotic,
 *  or of another organism, keeps its zone but not its breakpoint or category; with another scale it must be checked again. */
export function keepReadings(fresh: Reading[], previous: Reading[]): Reading[] {
  const before = new Map(previous.map((r) => [r.of.disk.id, r]));
  return fresh.map((r) => {
    const p = before.get(r.of.disk.id), a = r.of.disk, b = p?.of.disk;
    if (!p || !b || a.cx !== b.cx || a.cy !== b.cy || a.r !== b.r) return r;
    if (p.of.antibiotic_id !== r.of.antibiotic_id || p.of.organism !== r.of.organism)
      return { ...r, halo_r: p.halo_r, review: p.review, confirmed: p.confirmed ?? p.checked, microcolonies: p.microcolonies, interpretation: p.interpretation };
    const sameScale = Math.abs(p.of.px_per_mm / r.of.px_per_mm - 1) < 0.001;
    return { ...r, halo_r: p.halo_r, review: p.review, confirmed: p.confirmed ?? p.checked, breakpoint_id: p.breakpoint_id, categoryOverride: sameScale ? p.categoryOverride : null,
      microcolonies: p.microcolonies, interpretation: p.interpretation, checked: p.checked && sameScale };
  });
}

/** Content printed on a disk ("30" on a CTX 30), if the chosen antibiotic is one of those read on it. */
export const printedContent = (r: Identification | undefined, antibiotic: number | null): string | null =>
  /^[\d.-]+$/.exec(r?.suggestions?.find((s) => s.antibiotic_id === antibiotic)?.code.split(" ").pop() ?? "")?.[0] ?? null;

export const organismKey = (o: Isolate) => [o.family, o.genus, o.species, o.indication ?? ""].join("|");

/** The readings after giving another species or indication: with the same indication, a breakpoint for the species is
 *  kept (the user may have chosen it); otherwise it is chosen again, and the antibiotic must be checked again. */
export function withOrganism(readings: Reading[], o: Isolate, nameOf: (antibioticId: number) => string): Reading[] {
  return readings.map((r) => {
    const name = nameOf(r.of.antibiotic_id), of = { ...r.of, organism: organismKey(o) };
    const current = r.breakpoints.find((b) => b.id === r.breakpoint_id);
    const sameIndication = (r.of.organism.split("|")[3] ?? "") === (o.indication ?? "");
    if (current && sameIndication && speciesStatus(current, name, o) === "yes") return { ...r, of };
    const breakpoint_id = pickBreakpoint(r.breakpoints, name, o)?.id ?? null;
    return breakpoint_id === r.breakpoint_id ? { ...r, of } : { ...r, of, breakpoint_id, categoryOverride: null, checked: false };
  });
}
