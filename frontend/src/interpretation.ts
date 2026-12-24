// Interpretation of a zone diameter with a breakpoint. No imports of app code (only types): the scripts of
// frontend/scripts run it in Node.
import type { Breakpoint, Measurement, Standard } from "./api";

/** Whole millimetre used to interpret a zone: EUCAST reads zones to the nearest millimetre (half up, like
 *  round_mm in backend/app/standards.py). The measured tenths are kept and shown. */
export const roundMm = (diameter: number) => Math.floor(diameter + 0.5);

/** Same rules as backend/app/standards.py::categorise. ``wholeMm`` false: as in the versions that compared the
 *  tenths (see setByHand). */
export function categorise(diameter: number, bp: Breakpoint | null | undefined, std: Pick<Standard, "susceptible_op" | "resistant_op">,
  wholeMm = true): string {
  if (!bp || !bp.available || bp.susceptible === null || bp.resistant === null) return "Not available";
  const s = bp.susceptible, r = bp.resistant, d = wholeMm ? roundMm(diameter) : diameter;
  if ((std.susceptible_op === ">=" && d >= s) || (std.susceptible_op === ">" && d > s)) return "Susceptible";
  if ((std.resistant_op === "<" && d < r) || (std.resistant_op === "<=" && d <= r)) return "Resistant";
  return "Intermediate";
}

export const NEAR_BREAKPOINT_MM = 3;

/** Is it susceptible by less than NEAR_BREAKPOINT_MM? The error of the automatic measurement could hide a resistant
 *  isolate, so the zone must be checked (near_breakpoint in backend/app/standards.py). */
export function nearBreakpoint(diameter: number, bp: Breakpoint | null | undefined,
  std: Pick<Standard, "susceptible_op" | "resistant_op">): boolean {
  if (categorise(diameter, bp, std) !== "Susceptible") return false;
  const s = bp!.susceptible!, first = std.susceptible_op === ">=" ? Math.ceil(s) : Math.floor(s) + 1; // smallest susceptible zone
  return roundMm(diameter) < first + NEAR_BREAKPOINT_MM;
}

/** Was a stored category chosen by the user? Not if it is the automatic one, now or before the rounding. */
export function setByHand(m: Pick<Measurement, "category" | "diameter_mm">, bp: Breakpoint | null | undefined,
  std: Pick<Standard, "susceptible_op" | "resistant_op">): boolean {
  return m.category !== categorise(m.diameter_mm, bp, std) && m.category !== categorise(m.diameter_mm, bp, std, false);
}

/** The case of the previous breakpoint when a reinterpretation had to use one of another case, which must be
 *  checked (e.g. other species); null when they are equivalent (changed_case in the backend). */
export function changedCase(previous: Breakpoint | null, chosen: Breakpoint | null): string | null {
  if (!previous?.available || !chosen?.available) return null;
  const clean = (s: string) => s.split(/\s+/).filter(Boolean).join(" ");
  const before = clean(previous.case), now = clean(chosen.case);
  // A breakpoint without a case is for the whole group: it covers the previous case.
  return !now || before === now ? null : before || "General";
}
