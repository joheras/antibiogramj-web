// Checks custom antibiotics (src/customAntibiotics.ts, src/xlsxRead.ts) and how the same antibiotic on several disks
// and custom antibiotics are treated by the expert rules and the phenotypes (qc.ts, which imports JSON, is checked
// by the backend tests: custom antibiotics have no EUCAST QC range).
//   node --experimental-strip-types --no-warnings scripts/test-custom-antibiotics.mts
import assert from "node:assert/strict";
import fs from "node:fs";
import type { Antibiogram, Antibiotic, CustomAntibiotic, Family, Measurement } from "../src/api.ts";
import {
  antibioticGroups, cleanCustomAntibiotic, CUSTOM_GROUP, customAntibioticsWorkbook, parseCustomAntibiotics,
} from "../src/customAntibiotics.ts";
import { evaluate } from "../src/expertRules.ts";
import { combinationPairs, detectPhenotypes } from "../src/phenotypes.ts";
import { readSheet } from "../src/xlsxRead.ts";

const families: Family[] = [{ id: 1, name: "Enterobacteriaceae" }, { id: 2, name: "Staphylococcus spp." }];
const label = (f: Family) => f.name.replace("Enterobacteriaceae", "Enterobacterales");
let failures = 0;
function check(name: string, fn: () => void | Promise<void>) {
  return Promise.resolve().then(fn).then(() => console.log(`ok   ${name}`), (e) => { failures++; console.log(`FAIL ${name}\n     ${(e as Error).message}`); });
}
const buffer = (blob: Blob) => blob.arrayBuffer();

// ---------------------------------------------------------------- validation
await check("validation: defaults and normalisation", () => {
  const a = cleanCustomAntibiotic({ name: "  Lab   extract ", code: "", disk_content: " 5 ", drug_class: "", breakpoints: [] });
  assert.deepEqual(a, { name: "Lab extract", code: "Lab extract 5", disk_content: "5", drug_class: "Lab-defined", breakpoints: [] });
});
await check("validation: rejects S < R, half breakpoints and two per family", () => {
  const base = { name: "X", code: "", disk_content: "", drug_class: "" };
  assert.throws(() => cleanCustomAntibiotic({ ...base, breakpoints: [{ family_id: null, susceptible: 10, resistant: 15, comments: "" }] }), /smaller/);
  assert.throws(() => cleanCustomAntibiotic({ ...base, breakpoints: [{ family_id: null, susceptible: 10, resistant: null, comments: "" }] }), /both/);
  assert.throws(() => cleanCustomAntibiotic({ ...base, breakpoints: [{ family_id: 1, susceptible: 20, resistant: 15, comments: "" },
    { family_id: 1, susceptible: 22, resistant: 15, comments: "" }] }), /one breakpoint per/);
  assert.throws(() => cleanCustomAntibiotic({ ...base, name: " ", breakpoints: [] }), /name is required/);
});

// --------------------------------------------------------------------- Excel
const fos: CustomAntibiotic = {
  id: 1_000_000, name: "Fosfomycin", code: "FOS 200", disk_content: "200", drug_class: "Phosphonics", custom: true, measurements: 0,
  breakpoints: [
    { id: 1_000_000, standard_id: null, family_id: 1, antibiotic_id: 1_000_000, case: "", available: true, susceptible: 24, resistant: 24, comments: "UTI" },
    { id: 1_000_001, standard_id: null, family_id: null, antibiotic_id: 1_000_000, case: "", available: true, susceptible: 20, resistant: 15, comments: "" },
  ],
};
const bare: CustomAntibiotic = { id: 1_000_001, name: "Lab extract", code: "LE", disk_content: "5", drug_class: "Lab-defined", custom: true, measurements: 0, breakpoints: [] };

await check("template round trip (stored zip, inline strings)", async () => {
  const blob = customAntibioticsWorkbook([fos, bare], families, undefined, label);
  const parsed = await parseCustomAntibiotics(await buffer(blob), families, label);
  assert.deepEqual(parsed, [
    { name: "Fosfomycin", code: "FOS 200", disk_content: "200", drug_class: "Phosphonics", breakpoints: [
      { family_id: 1, susceptible: 24, resistant: 24, comments: "UTI" }, { family_id: null, susceptible: 20, resistant: 15, comments: "" }] },
    { name: "Lab extract", code: "LE", disk_content: "5", drug_class: "Lab-defined", breakpoints: [] },
  ]);
  // The empty template has only the header: nothing to import.
  await assert.rejects(parseCustomAntibiotics(await buffer(customAntibioticsWorkbook([], families, undefined)), families), /no antibiotics/);
});

await check("file saved by a spreadsheet (deflated zip, shared strings, numbers, other sheets)", async () => {
  const data = fs.readFileSync(new URL("./fixtures/custom-antibiotics.xlsx", import.meta.url));
  const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  const rows = await readSheet(ab, "Antibiotics");
  assert.equal(rows[1][6], 24);
  assert.equal(rows[1][7], "UTI & <E. coli>");
  assert.deepEqual(rows[3], []);
  const parsed = await parseCustomAntibiotics(ab, families, label);
  assert.deepEqual(parsed.map((a) => [a.name, a.code, a.disk_content, a.breakpoints.map((b) => [b.family_id, b.susceptible, b.resistant])]), [
    ["Fosfomycin", "FOS 200", "200", [[1, 24, 24], [null, 20.5, 15]]],
    ["Lab extract", "Lab extract 5", "5", []],
  ]);
});

await check("import errors name the row", async () => {
  const wrong: CustomAntibiotic = { ...fos, breakpoints: [{ ...fos.breakpoints[0], susceptible: 10 }] };
  const blob = customAntibioticsWorkbook([wrong], families, undefined, label);
  await assert.rejects(parseCustomAntibiotics(await buffer(blob), families, label), /S breakpoint cannot be smaller/);
  const unknown = customAntibioticsWorkbook([fos], [{ id: 1, name: "Pseudomonas" }], undefined);
  await assert.rejects(parseCustomAntibiotics(await buffer(unknown), families, label), /Row 3: unknown bacteria family "All families"|Row 2: unknown bacteria family "Pseudomonas"/);
});

await check("antibiotic choices: custom antibiotics first", () => {
  const ab = (id: number, name: string, cls: string, custom = false): Antibiotic => ({ id, name, drug_class: cls, disk_content: "", code: name, custom });
  const groups = antibioticGroups([ab(1, "Cefotaxime", "Cephalosporins"), ab(2, "Amikacin", "Aminoglycosides"), ab(1_000_000, "Fosfomycin", "Phosphonics", true)]);
  assert.deepEqual(groups.map(([g, xs]) => [g, xs.map((x) => x.id)]), [[CUSTOM_GROUP, [1_000_000]], ["Aminoglycosides", [2]], ["Cephalosporins", [1]]]);
  assert.deepEqual(antibioticGroups([ab(2, "Amikacin", "Aminoglycosides")]).map(([g]) => g), ["Aminoglycosides"]);
});

// ------------------------------------------- consumers keyed by antibiotic
const catalog = JSON.parse(fs.readFileSync(new URL("../src/browser/catalog.json", import.meta.url), "utf8"));
const byName = (name: string, content?: string): Antibiotic =>
  catalog.antibiotics.find((a: Antibiotic) => a.name === name && (content === undefined || a.disk_content === content));
let nextId = 1;
const m = (antibiotic: Antibiotic, d: number, category: string, plate = 1): Measurement & { plate: number } => ({
  id: nextId++, antibiotic, breakpoint: null, standard_id: 1, disk_cx: 0, disk_cy: 0, disk_r: 0, halo_r: 0, diameter_mm: d, category,
  microcolonies: false, interpretation: "", plate,
});
function isolate(genus: string, species: string, family: string, ms: (Measurement & { plate: number })[]): Antibiogram {
  const plates = [...new Set(ms.map((x) => x.plate))].map((id) => ({ id, antibiogram_id: 1, experiment_id: 1, original_filename: "", disk_mm: 6,
    px_per_mm: 1, created_at: "", measurements: ms.filter((x) => x.plate === id) }));
  return { id: 1, experiment_id: 1, family: catalog.families.find((f: Family) => f.name === family), genus, species, strain: "", sample: "",
    comments: "", created_at: "", supplementary_tests: {}, qc_strain: "", plates };
}
const asCustom = (a: Antibiotic): Antibiotic => ({ ...a, id: a.id + 1_000_000, custom: true });

await check("expert rules: discordant readings of the same antibiotic are flagged, the most resistant is used", () => {
  const ctx = byName("Cefotaxime", "5");
  const concordant = evaluate(isolate("Escherichia", "coli", "Enterobacteriaceae", [m(ctx, 25, "Susceptible"), m(ctx, 24, "Susceptible", 2)]));
  assert.ok(!concordant.rules.some((r) => r.id.startsWith("Duplicate")));
  const e = evaluate(isolate("Escherichia", "coli", "Enterobacteriaceae", [m(ctx, 25, "Susceptible"), m(ctx, 12, "Resistant")]));
  const dup = e.rules.find((r) => r.id === `Duplicate ${ctx.id}`);
  assert.ok(dup && dup.kind === "warning" && /2 disks/.test(dup.message) && /most resistant/.test(dup.message), JSON.stringify(e.rules));
});

await check("expert rules: custom antibiotics are not used (their categories are not EUCAST's)", () => {
  const amp = byName("Ampicillin");
  const plain = evaluate(isolate("Klebsiella", "pneumoniae", "Enterobacteriaceae", [m(amp, 25, "Susceptible")]));
  assert.ok(plain.rules.some((r) => r.agents.includes("Ampicillin")), "intrinsic resistance of K. pneumoniae to ampicillin");
  const custom = evaluate(isolate("Klebsiella", "pneumoniae", "Enterobacteriaceae", [m(asCustom(amp), 25, "Susceptible")]));
  assert.ok(!custom.rules.some((r) => r.agents.includes("Ampicillin")), JSON.stringify(custom.rules));
  assert.equal(custom.reported.size, 0);
});

await check("phenotypes: custom disks are not paired; duplicates count by the smallest zone", () => {
  const combo = byName("Cefotaxime-clavulanic acid"), ctx = byName("Cefotaxime", "5");
  assert.equal(combinationPairs(isolate("Escherichia", "coli", "Enterobacteriaceae", [m(asCustom(combo), 25, "Not available"), m(ctx, 18, "Resistant")])).pairs.length, 0);
  const pairs = combinationPairs(isolate("Escherichia", "coli", "Enterobacteriaceae", [m(combo, 25, "Not available"), m(ctx, 18, "Resistant"), m(ctx, 19, "Resistant", 2)])).pairs;
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].base.diameter_mm, 18); // the one on the same plate
  const report = detectPhenotypes(isolate("Escherichia", "coli", "Enterobacteriaceae", [m(asCustom(ctx), 10, "Resistant")]));
  assert.equal(report.phenotypes.find((p) => p.mechanism === "ESBL")?.status ?? "none", detectPhenotypes(isolate("Escherichia", "coli", "Enterobacteriaceae", [])).phenotypes.find((p) => p.mechanism === "ESBL")?.status ?? "none");
});

if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nAll checks passed");
