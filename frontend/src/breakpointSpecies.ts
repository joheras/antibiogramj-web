// Which breakpoint is for the species of the isolate? Same as backend/app/species.py, with the same table
// (breakpointSpecies.json). When the species is not known, or the table does not cover it, no breakpoint is chosen:
// the user decides. No imports of app code (only types): the scripts of frontend/scripts run it in Node.
import type { Breakpoint } from "./api";
import { indicationFit, preference } from "./indication.ts";
import table from "./breakpointSpecies.json" with { type: "json" };

export type SpeciesStatus = "yes" | "no" | "unknown";
interface Rule { include?: string[]; exclude?: string[]; unsure?: string[] }
/** Genus and species in lower case (organismOf in expertRules.ts), the catalogue name of the family, and the
 *  indication (indication.ts). */
export interface Isolate { family: string; genus: string; species: string; indication?: string }

const CASES = table.cases as Record<string, Rule>;
const ANTIBIOTICS = table.antibiotics as (Rule & { antibiotic: string; family: string })[];

function member(names: string[], o: Isolate): SpeciesStatus {
  let out: SpeciesStatus = "no";
  for (const name of names) {
    const [g, ...rest] = name.split(" "), s = rest.join(" ");
    if (g !== o.genus) continue;
    if (!s || o.species === s || o.species.startsWith(`${s} `)) return "yes";
    if (!o.species) out = "unknown";
  }
  return out;
}

export function covers(rule: Rule, o: Isolate): SpeciesStatus {
  if (!o.genus || o.genus.endsWith(".")) return "unknown"; // not given, or abbreviated
  const excluded = member(rule.exclude ?? [], o);
  if (excluded === "yes") return "no";
  if (member(rule.unsure ?? [], o) === "yes") return "unknown";
  const included = rule.include ? member(rule.include, o) : "yes";
  return included === "yes" && excluded === "unknown" ? "unknown" : included;
}

export const ruleFor = (kase: string): Rule | undefined => CASES[kase.split(/\s+/).filter(Boolean).join(" ")];

/** Is the breakpoint for this organism? "unknown": it depends on data that is not given. */
export function speciesStatus(b: Pick<Breakpoint, "case" | "custom" | "standard_id">, antibiotic: string, o: Isolate): SpeciesStatus {
  if (b.custom || b.standard_id === null) return "yes"; // the lab defines what it is for
  const family = o.family.toLowerCase();
  if (ANTIBIOTICS.some((x) => x.antibiotic === antibiotic && x.family.toLowerCase() === family && covers(x, o) === "no")) return "no";
  const rule = ruleFor(b.case);
  return rule ? covers(rule, o) : "yes";
}

/** The breakpoint for the organism: the one of the same case as before (reinterpretations), then the one of the
 *  indication, then one that names its species, then a general one. Null when there is none for the species and
 *  indication, or when the species is needed to know it. */
export function pickBreakpoint(candidates: Breakpoint[], antibiotic: string, o: Isolate, previousCase?: string | null): Breakpoint | null {
  candidates = candidates.filter((b) => b.standard_id === null || indicationFit(b.case, o.indication) !== "other");
  const status = new Map(candidates.map((b) => [b, speciesStatus(b, antibiotic, o)]));
  const same = candidates.find((b) => previousCase && b.case === previousCase && status.get(b) !== "no");
  if (same) return same;
  const fit = candidates.filter((b) => status.get(b) === "yes");
  const rank = (b: Breakpoint) => preference(b.case, o.indication) * 2 + (ruleFor(b.case) ? 1 : 0);
  return fit.reduce<Breakpoint | null>((best, b) => (!best || rank(b) > rank(best) ? b : best), null);
}
