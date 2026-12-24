// Correcting a saved plate (pages/EditPlatePage.tsx): from its measurements to the state of the review screen and
// back. No imports of app code with side effects: frontend/scripts/test-wizard.mts runs it in Node.
import type { Breakpoint, Measurement, MeasurementEdit, Plate, Standard } from "./api";
import { categorise, setByHand } from "./interpretation.ts";
import type { Disk, Reading } from "./wizardState.ts";

/** A disk of the plate being corrected. ``id``: its saved measurement (undefined: added now). */
export interface EditRow { disk: Disk; id?: number; antibiotic_id: number; blank: boolean; reading: Reading }

const reading = (r: Partial<Reading> & Pick<Reading, "halo_r" | "breakpoints" | "breakpoint_id">, disk: Disk, antibiotic: number, pxPerMm: number): Reading =>
  ({ categoryOverride: null, microcolonies: false, interpretation: "", checked: true, review: false, confirmed: true, ...r,
    of: { disk, antibiotic_id: antibiotic, px_per_mm: pxPerMm, organism: "" } });

/** ``breakpoints``: those of the antibiotic of each measurement. A category set by hand stays by hand. */
export function editRows(plate: Plate, breakpoints: Breakpoint[][], standard: Pick<Standard, "susceptible_op" | "resistant_op">): EditRow[] {
  return plate.measurements.map((m, i) => {
    const disk = { id: `m${m.id}`, cx: m.disk_cx, cy: m.disk_cy, r: m.disk_r };
    const breakpoint_id = breakpoints[i].some((b) => b.id === m.breakpoint?.id) ? m.breakpoint!.id : null;
    return { disk, id: m.id, antibiotic_id: m.antibiotic.id, blank: !!m.blank_disk,
      reading: reading({ halo_r: m.halo_r, breakpoints: breakpoints[i], breakpoint_id, microcolonies: m.microcolonies,
        interpretation: m.interpretation, categoryOverride: setByHand(m, m.breakpoint, standard) ? m.category : null }, disk, m.antibiotic.id, plate.px_per_mm) };
  });
}

/** The scale for another disk diameter: the disks measure the same pixels. */
export const editScale = (plate: Pick<Plate, "px_per_mm" | "disk_mm">, diskMm: number) =>
  diskMm === plate.disk_mm ? plate.px_per_mm : (plate.px_per_mm * plate.disk_mm) / diskMm;

/** A disk with another antibiotic: the zone is the same, but nothing decided for the previous antibiotic is kept. */
export const withAntibiotic = (row: EditRow, antibiotic: number, breakpoints: Breakpoint[], breakpoint_id: number | null): EditRow =>
  ({ ...row, antibiotic_id: antibiotic, reading: { ...row.reading, breakpoints, breakpoint_id, categoryOverride: null,
    of: { ...row.reading.of, antibiotic_id: antibiotic } } });

export const editedMeasurements = (rows: EditRow[]): MeasurementEdit[] => rows.map(({ disk, id, antibiotic_id, blank, reading: r }) => ({
  ...(id !== undefined ? { id } : {}), antibiotic_id, breakpoint_id: r.breakpoint_id, disk: { cx: disk.cx, cy: disk.cy, r: disk.r },
  halo_r: r.halo_r, category: r.categoryOverride, microcolonies: r.microcolonies, interpretation: r.interpretation, blank_disk: blank }));

/** Results whose category changes by itself when an old plate is opened to correct it, given its ``editRows``: older
 *  versions did not round to the millimetre, and the breakpoints of the lab may have changed since then. */
export const recategorised = (plate: Plate, rows: EditRow[], standard: Pick<Standard, "susceptible_op" | "resistant_op">): Measurement[] =>
  plate.measurements.filter((m, i) => {
    const r = rows[i].reading;
    return (r.categoryOverride ?? categorise(m.diameter_mm, r.breakpoints.find((b) => b.id === r.breakpoint_id), standard)) !== m.category;
  });

export { reading as newReading };
