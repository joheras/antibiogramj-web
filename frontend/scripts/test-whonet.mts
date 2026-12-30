// Checks the export for WHONET (src/whonet.ts): column names, codes, one row per isolate and the warnings.
//   node --experimental-strip-types --no-warnings scripts/test-whonet.mts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ExperimentDetail, Measurement } from "../src/api.ts";
import { KNOWN_ORGANISMS } from "../src/expertRules.ts";
import { cleanDate, SPECIMENS } from "../src/specimens.ts";
import { diskField, organismCode, whonetExport, whonetFile } from "../src/whonet.ts";
import { printedContent } from "../src/wizardState.ts";

const catalog = JSON.parse(readFileSync(new URL("../src/browser/catalog.json", import.meta.url), "utf8"));
type Ab = Measurement["antibiotic"];
const antibiotic = (name: string, content: string): Ab => catalog.antibiotics.find((a: Ab) => a.name === name && a.disk_content === content)!;
const field = (name: string, content: string, printed: string | null = null, standard = "EUCAST", enterococcus = false) =>
  diskField({ antibiotic: antibiotic(name, content), printed_content: printed }, standard, enterococcus);

// Names of WHONET's own breakpoint table.
assert.equal(field("Cefotaxime", "5"), "CTX_ED5");
assert.equal(field("Cefotaxime", "5", "30"), "CTX_ED30", "a CTX 30 disk is not exported as CTX 5");
assert.equal(field("Ceftriaxone", "30", null, "CLSI"), "CRO_ND30");
assert.equal(field("Amoxicillin-clavulanic acid", "20-10"), "AMC_ED20");
assert.equal(field("Amoxicillin-clavulanic acid", "20-10", "30"), "AMC_ED20");
assert.equal(field("Amoxicillin-clavulanic acid", "2-1"), "AMC_ED2");
assert.equal(field("Piperacillin-tazobactam", "30-6", "110"), "TZP_ED100");
assert.equal(field("Piperacillin-tazobactam", "30-6", "77"), null, "unknown content");
assert.equal(field("Trimethoprim-sulfamethoxazole", "1.25-23.75"), "SXT_ED1_2");
assert.equal(field("Trimethoprim-sulfamethoxazole", "1.25-23.75", "25"), "SXT_ED1_2");
assert.equal(field("Benzylpenicillin", "1 unit"), "PEN_ED1");
assert.equal(field("Gentamicin", "30"), "GEN_ED30");
assert.equal(field("Gentamicin", "30", null, "EUCAST", true), "GEH_ED30");
assert.equal(field("Streptomycin", "300", null, "EUCAST", true), "STH_ED300");
assert.equal(field("Meropenem-EDTA", "10"), null);

// Every antibiotic has a valid name or is a disk of the phenotype tests, and every known organism has a code.
const without = catalog.antibiotics.filter((a: Ab) => {
  const f = diskField({ antibiotic: a, printed_content: null }, "EUCAST", false);
  assert.ok(f === null || /^[A-Z]{3}_ED\d+(_\d+)?$/.test(f), `${a.name}: ${f}`);
  return f === null;
}).map((a: Ab) => a.name);
assert.ok(without.every((n: string) => /clavulanic acid|EDTA|boronic|dipicolinic|cloxacillin/.test(n)), without.join());
for (const n of KNOWN_ORGANISMS) { const [g, ...s] = n.split(" "); assert.ok(organismCode(g, s.join(" ")).exact, n); }
assert.deepEqual(organismCode("Escherichia ", " Coli"), { code: "eco", exact: true });
assert.deepEqual(organismCode("Staphylococcus", "petrasii"), { code: "sta", exact: false });
assert.deepEqual(organismCode("Staphylococcus", "spp."), { code: "sta", exact: true });
assert.deepEqual(organismCode("", ""), { code: "", exact: false });

// The ids of the specimens are those of the server.
const schema = /SpecimenType = Literal\[([^\]]+)\]/.exec(readFileSync(new URL("../../backend/app/schemas.py", import.meta.url), "utf8"))![1];
assert.deepEqual([...schema.matchAll(/"(\w*)"/g)].map((m) => m[1]), ["", ...SPECIMENS.map(([id]) => id)]);
assert.equal(cleanDate("2026-02-30"), "");
assert.equal(cleanDate("2026-02-28"), "2026-02-28");

const read = { suggestions: [{ antibiotic_id: 13, code: "CTX 30", confidence: 0 }] } as Parameters<typeof printedContent>[0];
assert.equal(printedContent(read, 13), "30");
assert.equal(printedContent(read, 14), null, "read for another antibiotic");

const m = (name: string, content: string, diameter_mm: number, more: Partial<Measurement> = {}) => ({ antibiotic: antibiotic(name, content), diameter_mm, ...more });
const isolate = (more: object, ...plates: object[][]) => ({ family: { id: 1, name: "Enterobacteriaceae" }, genus: "Escherichia", species: "coli",
  strain: "", sample: "", created_at: "2026-12-23T10:00:00Z", supplementary_tests: {}, qc_strain: "", plates: plates.map((measurements) => ({ measurements })), ...more });
const experiment = { standard: { name: "EUCAST", version: "16.1" }, antibiograms: [
  isolate({ strain: "C\t7825", sample: "Müller Ω", specimen_date: "2026-12-20", specimen_type: "urine", supplementary_tests: { esbl: "positive" } },
    [m("Ampicillin", "10", 5.9), m("Cefoxitin", "30", 18.5), m("Cefoxitin", "30", 17)],
    [m("Cefoxitin", "30", 20.4), m("Cefotaxime", "5", 9.4, { printed_content: "30" }), m("Meropenem-EDTA", "10", 20), m("Ampicillin", "10", 30, { blank_disk: true })]),
  isolate({ species: "", genus: "", specimen_type: "csf" }, [m("Ceftazidime", "10", 22)]),
  isolate({ qc_strain: "ATCC 25922" }, [m("Ampicillin", "10", 18)]),
] } as unknown as ExperimentDetail;
const out = whonetExport(experiment);
const row = (i: number) => Object.fromEntries(out.fields.map((f, j) => [f, out.rows[i][j]]));
assert.equal(out.rows.length, 2);
assert.deepEqual(row(0), { STRAIN: "C 7825", SPEC_NUM: "Müller Ω", SPEC_DATE: "2026-12-20", SPEC_TYPE: "ur", SPEC_NAME: "Urine", ORGANISM: "eco",
  ORG_NAME: "Escherichia coli", DATE_DATA: "2026-12-23", BETA_LACT: "", ESBL: "+", INDUC_CLI: "", AMP_ED10: "6", CAZ_ED10: "", CTX_ED30: "9", FOX_ED30: "20" });
assert.equal(row(1).SPEC_TYPE, "");
assert.equal(row(1).SPEC_NAME, "Cerebrospinal fluid");
for (const text of ["1 isolate without specimen date", "Cerebrospinal fluid", "without organism code", "Ceftazidime 10", "(Cefoxitin)", "Meropenem-EDTA", "1 blank disk", "quality-control"])
  assert.ok(out.issues.some((i) => i.includes(text)), `${text}\n${out.issues.join("\n")}`);
assert.ok(!out.issues.some((i) => i.includes("Cefotaxime")), "its content was read");
const conditions = (e: ExperimentDetail) => whonetExport(e).issues.some((i) => i.includes("conditions or biological replicates"));
assert.ok(!conditions(experiment) && conditions({ ...experiment, antibiograms: [{ ...experiment.antibiograms[0], condition: "2% NaCl" }] }));
const lines = new TextDecoder("windows-1252").decode(whonetFile(out)).split("\r\n");
assert.equal(lines.length, 4);
assert.ok(lines[1].startsWith("C 7825\tMüller ?\t2026-12-20\tur\t"));
assert.ok(lines.slice(0, 3).every((l) => l.split("\t").length === out.fields.length));
console.log(`whonet: ok (${catalog.antibiotics.length - without.length} disks, ${KNOWN_ORGANISMS.length} organisms)`);
