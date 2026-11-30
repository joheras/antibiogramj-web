// Custom antibiotics (defined by the user, with zone-diameter breakpoints of the lab): validation shared by both
// builds, and the Excel template used to import them. See docs/custom-antibiotics.md.
// Only types from api.ts (explicit extensions: also run by node, scripts/test-custom-antibiotics.mts).
import type { Antibiotic, CustomAntibiotic, CustomAntibioticIn, CustomBreakpointIn, Family, Standard } from "./api";
import { workbook, type Cell } from "./xlsx.ts";
import { readSheet, type Value } from "./xlsxRead.ts";

/** Name of a family as the standard calls it (familyLabel of api.ts), e.g. Enterobacterales. */
export type FamilyLabel = (f: Family) => string;

export const DEFAULT_CLASS = "Lab-defined";
const squash = (s: string | null | undefined) => (s ?? "").split(/\s+/).filter(Boolean).join(" ");

/** Normalised copy of ``data``, or an Error with the first problem (same rules as backend/app/schemas.py). */
export function cleanCustomAntibiotic(data: CustomAntibioticIn): CustomAntibioticIn {
  const name = squash(data.name), disk = squash(data.disk_content), drugClass = squash(data.drug_class) || DEFAULT_CLASS;
  if (!name) throw new Error("The name is required");
  if (name.length > 200 || drugClass.length > 200) throw new Error("The name and the drug class have at most 200 characters");
  if (disk.length > 50 || squash(data.code).length > 50) throw new Error("The code and the disk content have at most 50 characters");
  const code = squash(data.code) || [name, disk].filter(Boolean).join(" ").slice(0, 50);
  const families = data.breakpoints.map((b) => b.family_id);
  if (new Set(families).size !== families.length) throw new Error(`${name}: only one breakpoint per bacteria family (and one for all families)`);
  if (data.breakpoints.length > 100) throw new Error(`${name}: too many breakpoints`);
  const breakpoints = data.breakpoints.map((b): CustomBreakpointIn => {
    const s = b.susceptible, r = b.resistant;
    if ((s === null) !== (r === null)) throw new Error(`${name}: give both the S and the R breakpoints, or neither`);
    for (const v of [s, r]) if (v !== null && !(Number.isFinite(v) && v > 0 && v <= 100)) throw new Error(`${name}: breakpoints are diameters between 0 and 100 mm`);
    if (s !== null && r !== null && s < r) throw new Error(`${name}: the S breakpoint cannot be smaller than the R breakpoint`);
    return { family_id: b.family_id, susceptible: s, resistant: r, comments: (b.comments ?? "").trim().slice(0, 1000) };
  });
  return { name, code, disk_content: disk, drug_class: drugClass, breakpoints };
}

/** Same antibiotic (name and disk content) for the import, which updates instead of duplicating. */
export const customKey = (a: Pick<CustomAntibioticIn, "name" | "disk_content">) => `${squash(a.name).toLowerCase()}|${squash(a.disk_content).toLowerCase()}`;

// ------------------------------------------------------------------ Excel

export const SHEET = "Antibiotics";
export const COLUMNS = ["Name", "Code", "Disk content", "Drug class", "Bacteria family", "S breakpoint (mm)", "R breakpoint (mm)", "Comments"];
const ALL_FAMILIES = "All families";

/** The Excel template: the antibiotics already defined (none in a new template), instructions and the family names. */
export function customAntibioticsWorkbook(antibiotics: CustomAntibiotic[], families: Family[], standard: Standard | undefined,
  label: FamilyLabel = (f) => f.name): Blob {
  const h = (...xs: string[]): Cell[] => xs.map((v) => ({ v, s: "header" as const }));
  const rows: Cell[][] = [h(...COLUMNS)];
  for (const a of antibiotics) {
    const bps = a.breakpoints.length ? a.breakpoints : [null];
    for (const b of bps) {
      const family = b === null ? "" : b.family_id === null ? ALL_FAMILIES : families.find((f) => f.id === b.family_id)?.name ?? "";
      rows.push([a.name, a.code, a.disk_content, a.drug_class, family, b?.susceptible ?? null, b?.resistant ?? null, b?.comments ?? ""]);
    }
  }
  const ops = standard ? `${standard.name} ${standard.version}: S ${standard.susceptible_op} S breakpoint, R ${standard.resistant_op} R breakpoint` : "";
  const help: Cell[][] = [
    [{ v: "Custom antibiotics with breakpoints of your laboratory", s: "bold" }],
    ["Fill in the “Antibiotics” sheet, one row per breakpoint, and import it in AntibiogramJ (Antibiotics page)."],
    ["Name is required. Code is the label drawn on the plate (by default name and disk content). Drug class is optional."],
    ["Bacteria family: one of the names below, or “All families” (or empty) for a breakpoint that applies to every organism."],
    ["Several rows with the same name and disk content are one antibiotic with a breakpoint for each family (at most one per family)."],
    ["A family-specific breakpoint is used before the one for all families. Leave S and R empty for an antibiotic without breakpoints."],
    ["Breakpoints are zone diameters in mm (S ≥ R). They are applied with the S/R operators of the experiment's standard,"],
    [`e.g. ${ops || "EUCAST: S ≥ S breakpoint, R < R breakpoint; CLSI: S ≥ S breakpoint, R ≤ R breakpoint"}.`],
    ["Importing again updates the antibiotics with the same name and disk content (their breakpoints are replaced)."],
    ["Results interpreted with these breakpoints are labelled “Custom breakpoints (lab-defined, not EUCAST/CLSI)”."],
    [],
    h("Example: Name", "Code", "Disk content", "Drug class", "Bacteria family", "S breakpoint (mm)", "R breakpoint (mm)"),
    ["Fosfomycin", "FOS 200", "200", "Phosphonics", "Enterobacteriaceae", 24, 24],
    ["Fosfomycin", "FOS 200", "200", "Phosphonics", ALL_FAMILIES, 20, 15],
    [],
    h("Bacteria families"),
    ...families.map((f) => [f.name, label(f) !== f.name ? `(also: ${label(f)})` : ""]),
  ];
  return workbook([{ name: SHEET, rows }, { name: "Instructions", rows: help }]);
}

const text = (v: Value | undefined) => (v === null || v === undefined ? "" : String(v).trim());
function number(v: Value | undefined): number | null {
  if (typeof v === "number") return v;
  const s = text(v).replace(",", ".");
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) throw new Error(`"${s}" is not a number`);
  return n;
}

/** The antibiotics of an Excel file made from the template (errors name the row). */
export async function parseCustomAntibiotics(buffer: ArrayBuffer, families: Family[], label: FamilyLabel = (f) => f.name): Promise<CustomAntibioticIn[]> {
  const rows = await readSheet(buffer, SHEET);
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
  const headerRow = rows.findIndex((r) => r.some((v) => norm(text(v)) === "name"));
  if (headerRow < 0) throw new Error(`No “Name” column: use the template (sheet “${SHEET}”)`);
  const header = rows[headerRow].map((v) => norm(text(v)));
  const col = (...names: string[]) => header.findIndex((h) => names.some((n) => h.startsWith(n)));
  const c = {
    name: col("name"), code: col("code"), disk: col("diskcontent", "content", "disk"), cls: col("drugclass", "class"),
    family: col("bacteriafamily", "family"), s: col("sbreakpoint", "s"), r: col("rbreakpoint", "r"), comments: col("comment"),
  };
  const familyByName = new Map<string, number | null>();
  for (const f of families) {
    familyByName.set(f.name.toLowerCase(), f.id);
    familyByName.set(label(f).toLowerCase(), f.id);
  }
  const errors: string[] = [];
  const out = new Map<string, CustomAntibioticIn>();
  rows.slice(headerRow + 1).forEach((r, i) => {
    const at = `Row ${headerRow + i + 2}`;
    const get = (k: number) => (k >= 0 ? r[k] : null);
    if (r.every((v) => text(v) === "")) return;
    try {
      const name = text(get(c.name));
      if (!name) throw new Error("the name is missing");
      const familyText = text(get(c.family));
      let familyId: number | null = null;
      if (familyText && !/^all( families)?$/i.test(familyText)) {
        const id = familyByName.get(familyText.toLowerCase());
        if (id === undefined) throw new Error(`unknown bacteria family "${familyText}"`);
        familyId = id;
      }
      const s = number(get(c.s)), rr = number(get(c.r));
      const item: CustomAntibioticIn = { name, code: text(get(c.code)), disk_content: text(get(c.disk)), drug_class: text(get(c.cls)), breakpoints: [] };
      const key = customKey(item);
      const antibiotic = out.get(key) ?? item;
      out.set(key, antibiotic);
      if (s !== null || rr !== null || familyText) {
        antibiotic.breakpoints.push({ family_id: familyId, susceptible: s, resistant: rr, comments: text(get(c.comments)) });
      }
    } catch (e) {
      errors.push(`${at}: ${(e as Error).message}`);
    }
  });
  const result: CustomAntibioticIn[] = [];
  for (const a of out.values()) {
    try { result.push(cleanCustomAntibiotic(a)); } catch (e) { errors.push((e as Error).message); }
  }
  if (errors.length) throw new Error(errors.slice(0, 10).join("\n") + (errors.length > 10 ? `\n… and ${errors.length - 10} more` : ""));
  if (!result.length) throw new Error("The file has no antibiotics");
  return result;
}

// ------------------------------------------------------- antibiotic choices

export const CUSTOM_GROUP = "Your antibiotics (custom breakpoints)";

/** Options of an antibiotic selector grouped by drug class, the user's custom antibiotics first (blank disks use them). */
export function antibioticGroups(antibiotics: Antibiotic[]): [string, Antibiotic[]][] {
  const custom = antibiotics.filter((a) => a.custom);
  const byClass = new Map<string, Antibiotic[]>();
  for (const a of antibiotics) if (!a.custom) byClass.set(a.drug_class, [...(byClass.get(a.drug_class) ?? []), a]);
  const groups = [...byClass.entries()].sort(([a], [b]) => a.localeCompare(b));
  return custom.length ? [[CUSTOM_GROUP, custom], ...groups] : groups;
}
