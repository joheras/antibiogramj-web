// Checks the expert system (src/expertRules.ts) on synthetic isolates categorised with the EUCAST 16.1
// breakpoints of the browser catalogue.
//   node --experimental-strip-types --no-warnings scripts/test-expert-rules.mts
import fs from "node:fs";
import type { Antibiogram, Breakpoint, Measurement } from "../src/api.ts";
import { pickBreakpoint } from "../src/breakpointSpecies.ts";
import { evaluate, organismOf, type EsblStatus } from "../src/expertRules.ts";

const catalog = JSON.parse(fs.readFileSync(new URL("../src/browser/catalog.json", import.meta.url), "utf8"));
const eucast = catalog.standards.find((s: { name: string; version: string }) => s.name === "EUCAST" && s.version === "16.1");

// Same rules as api.ts::categorise (EUCAST operators: S >=, R <).
function categorise(d: number, bp: Breakpoint | undefined): string {
  if (!bp || !bp.available || bp.susceptible === null || bp.resistant === null) return "Not available";
  return d >= bp.susceptible ? "Susceptible" : d < bp.resistant ? "Resistant" : "Intermediate";
}

let nextId = 1;
/** results: [antibiotic name, diameter in mm, optional breakpoint case substring] */
function isolate(familyName: string, genus: string, species: string, results: [string, number, string?][],
  tests: Record<string, string> = {}): Antibiogram {
  const family = catalog.families.find((f: { name: string }) => f.name === familyName);
  if (!family) throw new Error(`family ${familyName}`);
  const measurements: Measurement[] = results.map(([name, d, kase]) => {
    const bps: Breakpoint[] = catalog.breakpoints.filter((b: Breakpoint) => b.standard_id === eucast.id && b.family_id === family.id
      && catalog.antibiotics.find((a: { id: number }) => a.id === b.antibiotic_id).name === name && b.available
      && (!kase || b.case.includes(kase)));
    // the breakpoint of the species, like the app; the first one when the case does not depend on it
    const bp = pickBreakpoint(bps, name, organismOf({ family, genus, species })) ?? undefined;
    const antibiotic = bp ? catalog.antibiotics.find((a: { id: number }) => a.id === bp.antibiotic_id)
      // no breakpoint: the disk listed for the family with a note, otherwise any disk of the antibiotic
      : catalog.antibiotics.find((a: { id: number; name: string }) => a.name === name && catalog.breakpoints.some((b: Breakpoint) =>
        b.antibiotic_id === a.id && b.family_id === family.id && b.standard_id === eucast.id))
        ?? catalog.antibiotics.find((a: { name: string }) => a.name === name);
    if (!antibiotic) throw new Error(`antibiotic ${name}`);
    return { id: nextId++, antibiotic, breakpoint: bp ?? null, standard_id: eucast.id, disk_cx: 0, disk_cy: 0, disk_r: 0,
      halo_r: 0, diameter_mm: d, category: categorise(d, bp), microcolonies: false, interpretation: "" };
  });
  return { id: 1, experiment_id: 1, family, genus, species, strain: "", sample: "", comments: "", created_at: "",
    supplementary_tests: tests,
    plates: [{ id: 1, antibiogram_id: 1, experiment_id: 1, original_filename: "", disk_mm: 6, px_per_mm: 1, created_at: "", measurements }] };
}

let failures = 0;
function check(title: string, a: Antibiogram, expectRules: string[], expectReported: Record<string, string> = {}, forbid: string[] = [],
  esbl?: EsblStatus) {
  const ev = evaluate(a, eucast, esbl);
  const ids = ev.rules.map((r) => r.id);
  const reported: Record<string, string> = {};
  for (const m of a.plates[0].measurements) {
    const r = ev.reported.get(m.id);
    if (r?.category) reported[m.antibiotic.name] = r.category;
  }
  const problems = [
    ...expectRules.filter((id) => !ids.some((x) => x === id || x.startsWith(`${id} `) || (id === "ATU" && x.startsWith("ATU")))).map((id) => `missing rule ${id}`),
    ...forbid.filter((id) => ids.includes(id)).map((id) => `unexpected rule ${id}`),
    ...Object.entries(expectReported).filter(([k, v]) => reported[k] !== v).map(([k, v]) => `${k} reported ${reported[k] ?? "as tested"}, expected ${v}`),
  ];
  console.log(`${problems.length ? "FAIL" : "ok  "} ${title}`);
  for (const r of ev.rules) console.log(`       [${r.kind}] ${r.id}: ${r.message}`);
  if (Object.keys(reported).length) console.log(`       reported: ${JSON.stringify(reported)}`);
  for (const p of problems) console.log(`    !! ${p}`);
  failures += problems.length ? 1 : 0;
}

check("E. coli ESBL + FQ resistance", isolate("Enterobacteriaceae", "Escherichia", "coli", [
  ["Ampicillin", 6], ["Amoxicillin-clavulanic acid", 22, "iv"], ["Piperacillin-tazobactam", 22], ["Piperacillin", 25],
  ["Cefotaxime", 12], ["Ceftazidime", 19], ["Cefepime", 26], ["Meropenem", 26], ["Ciprofloxacin", 12], ["Levofloxacin", 23],
]), ["ER Enterobacterales 1", "ER Enterobacterales 6", "ER Enterobacterales 7", "ER Enterobacterales 8"],
{ Piperacillin: "R", Levofloxacin: "R" });

check("E. coli in the ATU of amoxicillin-clavulanic acid", isolate("Enterobacteriaceae", "", "Escherichia coli", [
  ["Amoxicillin-clavulanic acid", 19.4, "iv"], ["Ampicillin", 20],
]), ["ATU", "ER Enterobacterales 1"]);

check("K. pneumoniae susceptible to ampicillin (unexpected)", isolate("Enterobacteriaceae", "Klebsiella", "pneumoniae", [
  ["Ampicillin", 20], ["Piperacillin", 25], ["Meropenem", 20], ["Temocillin", 9],
]), ["ERP 1.7", "ER Enterobacterales 2"], { Ampicillin: "R", Piperacillin: "R" });

check("Enterobacter cloacae: AmpC rules", isolate("Enterobacteriaceae", "Enterobacter", "cloacae", [
  ["Cefoxitin", 25], ["Cefotaxime", 25], ["Cefuroxime iv", 22],
]), ["ERP 1.3", "ER Enterobacterales 3", "ER Enterobacterales 5"], { Cefoxitin: "R", "Cefuroxime iv": "R" });

check("Family only (no species): group rules only", isolate("Enterobacteriaceae", "", "", [
  ["Ciprofloxacin", 10], ["Levofloxacin", 25], ["Ampicillin", 25],
]), ["ER Enterobacterales 8"], { Levofloxacin: "R" }, ["ER Enterobacterales 1"]);

check("Salmonella: pefloxacin screen and aminoglycosides", isolate("Enterobacteriaceae", "Salmonella", "enterica", [
  ["Pefloxacin", 18], ["Ciprofloxacin", 26], ["Gentamicin", 22],
]), ["ER Salmonella 3", "ER Salmonella 2"], { Ciprofloxacin: "R", Gentamicin: "R" }, ["ER Enterobacterales 8"]);

check("MRSA with inducible MLSB phenotype", isolate("Staphylococcus spp.", "Staphylococcus", "aureus", [
  ["Cefoxitin", 18, "S. aureus"], ["Benzylpenicillin", 12], ["Erythromycin", 10], ["Clindamycin", 25], ["Norfloxacin", 20],
  ["Tetracycline", 30], ["Linezolid", 26], ["Ceftaroline", 25], ["Amoxicillin-clavulanic acid", 25],
]), ["ER Staphylococcus 1", "ER Staphylococcus 2", "ER Staphylococcus 3", "ER Staphylococcus 5", "ER Staphylococcus 7", "ER Staphylococcus 8b"],
{ "Amoxicillin-clavulanic acid": "R" }, ["ESP 2.1"]);

check("S. aureus resistant to linezolid (unexpected)", isolate("Staphylococcus spp.", "Staphylococcus", "aureus", [
  ["Cefoxitin", 26, "S. aureus"], ["Linezolid", 15], ["Ceftazidime", 22],
]), ["ESP 2.1", "ER Staphylococcus 1", "ERP 4.5"], { Ceftazidime: "R" });

check("E. faecalis resistant to ampicillin", isolate("Enterococcus spp.", "Enterococcus", "faecalis", [
  ["Ampicillin", 6], ["Norfloxacin", 20], ["Vancomycin", 8], ["Teicoplanin", 20], ["Clindamycin", 20],
]), ["ESP 2.7", "ER Enterococcus 1", "ER Enterococcus 4", "ER Enterococcus 5b"]);

check("P. aeruginosa: expected resistances", isolate("Pseudomonas spp.", "Pseudomonas", "aeruginosa", [
  ["Cefotaxime", 25], ["Ertapenem", 30], ["Ceftazidime", 22], ["Ciprofloxacin", 30],
]), ["ERP 2.7"], { Cefotaxime: "R", Ertapenem: "R" });

check("S. pneumoniae: oxacillin and norfloxacin screens", isolate("Streptococcus pneumoniae", "Streptococcus", "pneumoniae", [
  ["Oxacillin", 25], ["Norfloxacin", 15], ["Erythromycin", 30], ["Clindamycin", 25], ["Tetracycline", 30],
]), ["ER Pneumococcus 1", "ER Pneumococcus 2", "ER Pneumococcus 3", "ER Pneumococcus 5"]);

check("H. influenzae: positive benzylpenicillin screen, nalidixic acid negative", isolate("Haemophilus influenzae", "Haemophilus", "influenzae", [
  ["Benzylpenicillin", 8], ["Nalidixic acid", 26], ["Cefotaxime", 15],
]), ["ER Haemophilus 1", "ER Haemophilus 2"]);

check("Group A streptococcus resistant to penicillin (unexpected)", isolate("Streptococcus groups A, B, C and G", "Streptococcus", "pyogenes", [
  ["Benzylpenicillin", 12], ["Erythromycin", 10], ["Clindamycin", 22],
]), ["ESP 2.5", "ER Streptococcus 1", "ER Streptococcus 3"]);

check("No rules for an unremarkable isolate", isolate("Enterobacteriaceae", "Escherichia", "coli", [
  ["Ampicillin", 20], ["Cefotaxime", 28], ["Ciprofloxacin", 30], ["Meropenem", 30],
]), ["ER Enterobacterales 1"], {}, ["ER Enterobacterales 8"]);

check("Positive D-test makes clindamycin resistant", isolate("Staphylococcus spp.", "Staphylococcus", "aureus", [
  ["Erythromycin", 10], ["Clindamycin", 25], ["Cefoxitin", 26, "S. aureus"],
], { inducible_clindamycin: "positive", mec: "positive" }), ["ER Staphylococcus 3", "ER Staphylococcus 1", "ER Staphylococcus 1 (mec)"],
{ Clindamycin: "R" });

check("vanA enterococcus", isolate("Enterococcus spp.", "Enterococcus", "faecium", [
  ["Vancomycin", 20], ["Teicoplanin", 20],
], { van: "vanA" }), ["ER Enterococcus 5 (vanA)"], { Vancomycin: "R", Teicoplanin: "R" });

check("H. influenzae beta-lactamase positive", isolate("Haemophilus influenzae", "Haemophilus", "influenzae", [
  ["Ampicillin", 20],
], { beta_lactamase: "positive" }), ["BP Haemophilus beta-lactamase"], { Ampicillin: "R" });

// Resistance mechanisms (ESBL, AmpC, carbapenemases) are in phenotypes.ts: scripts/test-phenotypes.mts
check("Mechanisms are not expert rules", isolate("Enterobacteriaceae", "Klebsiella", "pneumoniae", [
  ["Cefotaxime", 12], ["Meropenem", 24],
], { esbl: "positive", carbapenemase: "OXA-48" }), [], {}, ["MECH ESBL", "MECH CPE"]);

check("Tests that do not apply to the organism are ignored", isolate("Enterobacteriaceae", "Escherichia", "coli", [
  ["Ampicillin", 20],
], { van: "vanA", mec: "positive" }), ["ER Enterobacterales 1"], {}, ["ER Enterococcus 5 (vanA)"]);

// ESBL reporting policy: only with esbl_report and an ESBL producer (the status comes from phenotypes.ts)
const esblIsolate = (tests: Record<string, string>) => isolate("Enterobacteriaceae", "Klebsiella", "pneumoniae", [
  ["Cefotaxime", 25], ["Ceftriaxone", 30], ["Cefoxitin", 25], ["Ceftazidime-avibactam", 25], ["Amoxicillin-clavulanic acid", 22], ["Aztreonam", 30],
], tests);
check("ESBL producer, policy 'report resistant'", esblIsolate({ esbl_report: "resistant" }), ["ESBL reporting"],
  { Cefotaxime: "R", Ceftriaxone: "R", Aztreonam: "R" }, [], { status: "positive", manual: false });
check("ESBL producer, policy not chosen: as tested", esblIsolate({}), [], {}, ["ESBL reporting"], { status: "positive", manual: false });
check("ESBL excluded manually: as tested, with the reason", esblIsolate({ esbl_report: "resistant" }), ["ESBL reporting"], {}, [],
  { status: "negative", manual: true, reason: "chromosomal enzyme" });
check("ESBL policy without ESBL status (no phenotype): as tested", esblIsolate({ esbl_report: "resistant" }), [], {}, ["ESBL reporting"]);

check("E. faecium with high-level aminoglycoside resistance (diameter in a note)", isolate("Enterococcus spp.", "Enterococcus", "faecium", [
  ["Gentamicin", 6], ["Streptomycin", 6]]), ["ER Enterococcus 2", "ER Enterococcus 3"]);
{
  const kinds = (d1: number, d2: number) => evaluate(isolate("Enterococcus spp.", "Enterococcus", "faecalis", [["Gentamicin", d1], ["Streptomycin", d2]]), eucast)
    .rules.filter((r) => /Enterococcus [23]$/.test(r.id)).map((r) => r.kind);
  const ok = kinds(7, 13).every((k) => k === "warning") && kinds(8, 14).every((k) => k === "inference") && kinds(8, 14).length === 2;
  console.log(`${ok ? "ok  " : "FAIL"} limits of the high-level aminoglycoside screens`);
  failures += ok ? 0 : 1;
}
{
  // Saved by an earlier version with the breakpoint of S. aureus.
  const old = isolate("Staphylococcus spp.", "Staphylococcus", "aureus", [["Gentamicin", 20]]);
  check("S. epidermidis with the gentamicin breakpoint of S. aureus", { ...old, species: "epidermidis" }, ["Breakpoint of other species"]);
  check("Staphylococcus of unknown species with the breakpoint of S. aureus", { ...old, species: "" }, ["Breakpoint depends on species"]);
  check("S. aureus with its breakpoint", old, [], {}, ["Breakpoint of other species", "Breakpoint depends on species"]);
}
{
  const a = isolate("Enterobacteriaceae", "Escherichia", "coli", [["Nitrofurantoin", 20]]);
  check("Nitrofurantoin in a systemic infection", { ...a, indication: "systemic" }, ["Breakpoint of other indication"]);
  check("Nitrofurantoin in an uncomplicated UTI", { ...a, indication: "uti" }, [], {}, ["Breakpoint of other indication"]);
}
{
  const a = isolate("Enterobacteriaceae", "Escherichia", "coli", [["Ceftazidime", 26]]);
  check("Ceftazidime in meningitis", { ...a, indication: "meningitis" }, ["Breakpoint not for meningitis"]);
  check("Ceftazidime without indication", a, [], {}, ["Breakpoint not for meningitis"]);
}
check("Salmonella: pefloxacin gives the ciprofloxacin result", isolate("Enterobacteriaceae", "Salmonella", "enterica", [["Ciprofloxacin", 20], ["Pefloxacin", 28]]),
  ["ER Salmonella 3"], { Ciprofloxacin: "S" });
const NO_DISK = "No disk breakpoint (ciprofloxacin)";
check("Salmonella: ciprofloxacin disk without pefloxacin", isolate("Enterobacteriaceae", "Salmonella", "enterica", [["Ciprofloxacin", 26]]), [NO_DISK]);
check("Salmonella: ciprofloxacin with pefloxacin", isolate("Enterobacteriaceae", "Salmonella", "enterica", [["Ciprofloxacin", 26], ["Pefloxacin", 28]]), [], {}, [NO_DISK]);
check("E. coli: ciprofloxacin", isolate("Enterobacteriaceae", "Escherichia", "coli", [["Ciprofloxacin", 26]]), [], {}, [NO_DISK]);
check("S. haemolyticus: benzylpenicillin", isolate("Staphylococcus spp.", "Staphylococcus", "haemolyticus", [["Benzylpenicillin", 28]]), ["No disk breakpoint (benzylpenicillin)"]);
const EDGE = "Penicillin zone edge";
check("S. aureus: benzylpenicillin, edge not examined", isolate("Staphylococcus spp.", "Staphylococcus", "aureus", [["Benzylpenicillin", 28]]), [EDGE]);
check("S. aureus: benzylpenicillin, sharp edge", isolate("Staphylococcus spp.", "Staphylococcus", "aureus", [["Benzylpenicillin", 28]],
  { penicillin_zone_edge: "sharp" }), [EDGE], { Benzylpenicillin: "R" });
check("S. aureus: benzylpenicillin, fuzzy edge", isolate("Staphylococcus spp.", "Staphylococcus", "aureus", [["Benzylpenicillin", 28]],
  { penicillin_zone_edge: "fuzzy" }), [], {}, [EDGE]);

console.log(failures ? `\n${failures} case(s) failed` : "\nAll cases passed");
process.exit(failures ? 1 : 0);
