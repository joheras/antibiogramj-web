// Checks the order of the result tables (src/results.ts): sorting by column, grouping by antibiotic class and the
// stored order.
//   node --experimental-strip-types --no-warnings scripts/test-results.mts
import type { Measurement } from "../src/api.ts";
import { antibioticClass, groupRows, parseOrder, sortRows, type ResultRow, type ResultsOrder } from "../src/results.ts";

let id = 1;
function row(name: string, drug_class: string, d: number, category: string, plate: number, reported: string | null = null): ResultRow {
  const m = { id: id, antibiotic: { id, name, drug_class, disk_content: "10", code: "" }, diameter_mm: d, category } as unknown as Measurement;
  return { m, plate, index: id++ - 1, reported };
}
const rows = [
  row("Meropenem", "Carbapenems", 30, "Susceptible", 1),
  row("Ciprofloxacin", "Fluoroquinolones", 6, "Resistant", 1),
  row("Ampicillin", "Penicillins", 6, "Resistant", 1),
  row("Cefotaxime", "Cephalosporins", 25, "Susceptible", 2, "Resistant"),
  row("Cefotaxime-clavulanic acid", "Resistance mechanism tests", 30, "Not available", 2),
  row("Amikacin", "Aminoglycosides", 18, "Intermediate", 2),
  row("Erythromycin", "Macrolides1", 20, "Not available", 2),
];

let failures = 0;
function check(title: string, order: Partial<ResultsOrder>, want: string[]) {
  const got = sortRows(rows, { key: "default", desc: false, group: false, ...order }).map((r) => r.m.antibiotic.name);
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? "ok  " : "FAIL"} ${title}`);
  if (!ok) { console.log(`    !! got ${got.join(", ")}`); failures++; }
}
const NAMES = rows.map((r) => r.m.antibiotic.name);
check("default: plate and disk order", {}, NAMES);
check("antibiotic A-Z", { key: "antibiotic" }, [...NAMES].sort());
check("antibiotic Z-A", { key: "antibiotic", desc: true }, [...NAMES].sort().reverse());
check("diameter ascending, ties in plate order", { key: "diameter" }, ["Ciprofloxacin", "Ampicillin", "Amikacin", "Erythromycin", "Cefotaxime", "Meropenem", "Cefotaxime-clavulanic acid"]);
check("plate descending keeps the disk order within a plate", { key: "plate", desc: true },
  ["Cefotaxime", "Cefotaxime-clavulanic acid", "Amikacin", "Erythromycin", "Meropenem", "Ciprofloxacin", "Ampicillin"]);
check("category S-I-R, not categorised last", { key: "category" },
  ["Meropenem", "Cefotaxime", "Amikacin", "Ciprofloxacin", "Ampicillin", "Cefotaxime-clavulanic acid", "Erythromycin"]);
check("category R first, not categorised still last", { key: "category", desc: true },
  ["Ciprofloxacin", "Ampicillin", "Amikacin", "Meropenem", "Cefotaxime", "Cefotaxime-clavulanic acid", "Erythromycin"]);
check("reported category uses the expert-rule category", { key: "reported", desc: true },
  ["Ciprofloxacin", "Ampicillin", "Cefotaxime", "Amikacin", "Meropenem", "Cefotaxime-clavulanic acid", "Erythromycin"]);
check("class: usual report order, mechanism tests last", { key: "class" },
  ["Ampicillin", "Cefotaxime", "Meropenem", "Amikacin", "Ciprofloxacin", "Erythromycin", "Cefotaxime-clavulanic acid"]);
check("grouped by class, sorted by diameter inside", { key: "diameter", desc: true, group: true },
  ["Ampicillin", "Cefotaxime", "Meropenem", "Amikacin", "Ciprofloxacin", "Erythromycin", "Cefotaxime-clavulanic acid"]);

{
  const groups = groupRows(rows, { key: "default", desc: false, group: true }).map((g) => g.name);
  const ok = JSON.stringify(groups) === JSON.stringify(["Penicillins", "Cephalosporins", "Carbapenems", "Aminoglycosides", "Fluoroquinolones", "Macrolides", "Resistance mechanism tests"])
    && antibioticClass({ drug_class: "Macrolides1" }) === "Macrolides" && groupRows(rows, { key: "default", desc: false, group: false }).length === 1;
  console.log(`${ok ? "ok  " : "FAIL"} groups by class (footnote digits removed): ${groups.join(", ")}`);
  if (!ok) failures++;
}
{
  const ok = parseOrder('{"key":"diameter","desc":true,"group":true}').key === "diameter" && parseOrder("{bad").key === "default"
    && parseOrder('{"key":"nope"}').key === "default" && parseOrder(null).group === false;
  console.log(`${ok ? "ok  " : "FAIL"} stored order is validated`);
  if (!ok) failures++;
}

console.log(failures ? `\n${failures} case(s) failed` : "\nAll cases passed");
process.exit(failures ? 1 : 0);
