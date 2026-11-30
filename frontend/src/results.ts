// Order of the result tables (experiment and plate pages): sort by a column and optionally group by antibiotic
// class. Pure functions, also run by node (scripts/test-results.mts).

import type { Antibiotic, Measurement } from "./api";

/** Drug class of the catalogue without the footnote digits of some EUCAST tables ("Macrolides1"). */
export function antibioticClass(a: Pick<Antibiotic, "drug_class">): string {
  return (a.drug_class ?? "").replace(/\d+$/, "").trim() || "Other";
}

/** Usual order of the classes in an antibiogram report; the others follow alphabetically, the resistance
 *  mechanism tests (combination disks) last. */
export const CLASS_ORDER = ["Penicillins", "Cephalosporins", "Carbapenems", "Monobactams", "Aminoglycosides", "Fluoroquinolones",
  "Glycopeptides and lipoglycopeptides", "Glycopeptides", "Macrolides, lincosamides and streptogramins", "Macrolides", "Lincosamides",
  "Oxazolidinones", "Tetracyclines", "Miscellaneous agents"];
const LAST = "Resistance mechanism tests";

export function compareClasses(x: string, y: string): number {
  const rank = (c: string) => (c === LAST ? 2 : CLASS_ORDER.includes(c) ? 0 : 1);
  return rank(x) - rank(y) || (rank(x) === 0 ? CLASS_ORDER.indexOf(x) - CLASS_ORDER.indexOf(y) : x.localeCompare(y));
}

export type SortKey = "default" | "antibiotic" | "class" | "plate" | "diameter" | "category" | "reported";
export interface ResultsOrder { key: SortKey; desc: boolean; group: boolean }
export const DEFAULT_ORDER: ResultsOrder = { key: "default", desc: false, group: false };

/** A row of a results table: ``index`` is its place in the default order (plate, then disk). */
export interface ResultRow { m: Measurement; plate: number; index: number; reported?: string | null }

const CATEGORY_RANK: Record<string, number> = { Susceptible: 0, Intermediate: 1, Resistant: 2 };
const categoryRank = (c: string | null | undefined) => (c != null && c in CATEGORY_RANK ? CATEGORY_RANK[c] : 3);

function compareBy(key: SortKey, x: ResultRow, y: ResultRow): number {
  switch (key) {
    case "antibiotic": return x.m.antibiotic.name.localeCompare(y.m.antibiotic.name) || parseFloat(x.m.antibiotic.disk_content) - parseFloat(y.m.antibiotic.disk_content);
    case "class": return compareClasses(antibioticClass(x.m.antibiotic), antibioticClass(y.m.antibiotic)) || x.m.antibiotic.name.localeCompare(y.m.antibiotic.name);
    case "plate": return x.plate - y.plate;
    case "diameter": return x.m.diameter_mm - y.m.diameter_mm;
    case "category": return categoryRank(x.m.category) - categoryRank(y.m.category);
    // the category to report: changed by the expert rules, otherwise the measured one
    case "reported": return categoryRank(x.reported ?? x.m.category) - categoryRank(y.reported ?? y.m.category);
    default: return 0;
  }
}

/** Rows in the chosen order (stable: ties keep the default order). Not-categorised results stay last in both
 *  directions of the category columns. */
export function sortRows<T extends ResultRow>(rows: T[], order: ResultsOrder): T[] {
  const dir = order.desc ? -1 : 1;
  const categoryColumn = order.key === "category" || order.key === "reported";
  return [...rows].sort((x, y) => {
    if (order.group) {
      const g = compareClasses(antibioticClass(x.m.antibiotic), antibioticClass(y.m.antibiotic));
      if (g) return g;
    }
    if (categoryColumn) {
      const nx = categoryRank(order.key === "reported" ? x.reported ?? x.m.category : x.m.category) === 3;
      const ny = categoryRank(order.key === "reported" ? y.reported ?? y.m.category : y.m.category) === 3;
      if (nx !== ny) return nx ? 1 : -1;
    }
    return dir * compareBy(order.key, x, y) || x.index - y.index;
  });
}

/** Rows split into antibiotic-class groups (one group with an empty name when not grouping). */
export function groupRows<T extends ResultRow>(rows: T[], order: ResultsOrder): { name: string; rows: T[] }[] {
  const sorted = sortRows(rows, order);
  if (!order.group) return [{ name: "", rows: sorted }];
  const groups: { name: string; rows: T[] }[] = [];
  for (const r of sorted) {
    const name = antibioticClass(r.m.antibiotic);
    if (groups.at(-1)?.name !== name) groups.push({ name, rows: [] });
    groups.at(-1)!.rows.push(r);
  }
  return groups;
}

const KEYS: SortKey[] = ["default", "antibiotic", "class", "plate", "diameter", "category", "reported"];
export function parseOrder(json: string | null): ResultsOrder {
  try {
    const o = JSON.parse(json ?? "null");
    if (o && KEYS.includes(o.key)) return { key: o.key, desc: Boolean(o.desc), group: Boolean(o.group) };
  } catch { /* fall through */ }
  return DEFAULT_ORDER;
}
