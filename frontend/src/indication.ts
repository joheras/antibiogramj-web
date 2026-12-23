// Indication of the breakpoints and restrictions of a result. Same as backend/app/indication.py.
// The case of a breakpoint says what it is for: "(uncomplicated UTI only)", "(meningitis)", "(screen only)"… The
// antibiogram may say what the isolate is from; then the breakpoint of that indication is chosen.
import type { Breakpoint } from "./api";

/** Indications of an antibiogram ("" = not given). */
export const INDICATIONS: [string, string][] = [
  ["", "Not given"], ["uti", "Uncomplicated UTI"], ["urinary", "Infection originating from the urinary tract"],
  ["systemic", "Systemic infection"], ["meningitis", "Meningitis"], ["endocarditis", "Endocarditis"], ["pneumonia", "Pneumonia"],
];
export const cleanIndication = (x: string | undefined) => (INDICATIONS.some(([id]) => id === x) ? x! : "");
export const indicationLabel = (id: string | undefined) => (id && INDICATIONS.find(([x]) => x === id)?.[1]) || "";

export type Fit = "named" | "general" | "other";

const NAMED: [string, string[]][] = [ // text of the case, indications it is for
  ["uncomplicated uti", ["uti"]],
  ["originating from the urinary tract", ["urinary", "uti"]],
  ["systemic infections", ["systemic", "meningitis", "endocarditis", "pneumonia"]],
  ["meningitis", ["meningitis"]], ["endocarditis", ["endocarditis"]], ["pneumonia", ["pneumonia"]],
  ["prophylaxis", ["prophylaxis"]],
];
const OTHER_THAN = /other than ((?:meningitis|endocarditis|pneumonia)(?: and (?:meningitis|endocarditis|pneumonia))*)/;
const text = (kase: string) => kase.toLowerCase().split(/\s+/).filter(Boolean).join(" ");
const named = (kase: string) => {
  const t = text(kase).replace(OTHER_THAN, "");
  return NAMED.find(([key]) => t.includes(key))?.[1];
};

/** Is the case for this indication? "general": it does not name it, but does not leave it out. */
export function indicationFit(kase: string, indication = ""): Fit {
  if (!indication) return "general";
  if (OTHER_THAN.exec(text(kase))?.[1].split(" and ").includes(indication)) return "other";
  const names = named(kase);
  return !names ? "general" : names.includes(indication) ? "named" : "other";
}

const isScreen = (kase: string) => text(kase).includes("(screen");

/** Order of the breakpoints that fit: the indication, then clinical breakpoints before screening tests. */
export function preference(kase: string, indication = ""): number {
  const names = named(kase);
  // The oral breakpoints of infections of urinary origin are not assumed: the route is not known.
  const score = !indication || !names?.includes(indication) || (indication === "urinary" && text(kase).startsWith("oral")) ? 0
    : names[0] === indication ? 2 : 1;
  return score * 2 + (isScreen(kase) ? 0 : 1);
}

export interface Restriction { label: string; title: string }
const ONLY: Record<string, string> = {
  uti: "uncomplicated UTI only", urinary: "urinary tract origin only", meningitis: "meningitis only",
  endocarditis: "endocarditis only", pneumonia: "pneumonia only", prophylaxis: "prophylaxis only",
};

/** What the category cannot be used for without more information. */
export function restrictions(b: Pick<Breakpoint, "case" | "comments"> | null | undefined): Restriction[] {
  if (!b) return [];
  const out: Restriction[] = [];
  if ((b.comments ?? "").toLowerCase().includes("breakpoints in brackets ("))
    out.push({ label: "in brackets", title: "EUCAST breakpoint in brackets, based on the ECOFF: it only tells isolates with and without detectable resistance apart. Read the EUCAST guidance before reporting the category" });
  if (isScreen(b.case))
    out.push({ label: "screening test", title: "The disk screens for a resistance mechanism: this is not a clinical category of the antibiotic. See the breakpoint notes" });
  const only = ONLY[named(b.case)?.[0] ?? ""];
  if (only) out.push({ label: only, title: `Breakpoint of the standard for: ${b.case}` });
  return out;
}
