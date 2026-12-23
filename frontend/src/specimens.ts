// Specimen of an isolate. Same ids as SpecimenType in backend/app/schemas.py.

/** id, label and WHONET code. The code is only given when it is in a file of WHONET; the others are exported by name. */
export const SPECIMENS: [string, string, string][] = [
  ["urine", "Urine", "ur"], ["blood", "Blood", "bl"], ["csf", "Cerebrospinal fluid", ""], ["stool", "Stool", ""],
  ["sputum", "Sputum", "sp"], ["bronchial", "Bronchial sample", "br"], ["throat", "Throat", "th"], ["nose", "Nose", "no"],
  ["ear", "Ear", "ea"], ["eye", "Eye", "ey"], ["wound", "Wound", "wd"], ["abscess", "Abscess", "ab"], ["tissue", "Tissue", "ti"],
  ["fluid", "Other body fluid", ""], ["genital", "Genital", "ge"], ["catheter", "Catheter", ""], ["other", "Other", "ot"],
];
export const specimen = (id: string | undefined) => SPECIMENS.find(([x]) => x === id);
export const specimenLabel = (id: string | undefined) => specimen(id)?.[1] ?? "";
export const cleanSpecimen = (id: string | undefined) => (specimen(id) ? id! : "");

/** "2026-12-23", or "" when it is not a date. */
export function cleanDate(value: string | undefined): string {
  const d = /^\d{4}-\d\d-\d\d$/.test(value ?? "") ? new Date(`${value}T00:00:00Z`) : null;
  return d && !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value ? value! : "";
}
