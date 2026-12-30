// In-browser implementation of the API: data in IndexedDB, analysis in a Web
// Worker with OpenCV.js. Mirrors backend/app/routers/*.py; nothing leaves the browser.

import {
  ApiError, categorise, CATEGORIES, changedCase, CUSTOM_ID_BASE, nearBreakpoint, setByHand, standardLabel, type Antibiogram, type Antibiotic, type Api,
  type Breakpoint, type Circle, type CustomAntibiotic, type CustomAntibioticIn, type Download, type ExperimentDetail,
  type ExperimentSummary, type Family, type HaloResult, type Identification, type Plate, type Standard, type User,
} from "../api";
import { cleanIndication } from "../indication";
import { cleanLabel, CONDITION_MAX, REPLICATE_MAX, withLabel } from "../design";
import { cleanDate, cleanSpecimen } from "../specimens";
import { pickBreakpoint, type Isolate } from "../breakpointSpecies";
import { cleanCustomAntibiotic, customKey } from "../customAntibiotics";
import catalogJson from "./catalog.json";
import { backupExtension, openBackup, writeBackup, type OpenBackup } from "./backupFile";
import * as db from "./db";
import { rememberDeletion } from "./deletions";
import { LocalChangedError } from "./sync";
import type { LexiconEntry } from "./ocr";
import type { Annotation, Commands } from "./worker";
import { experimentWorkbook } from "../excel";
import { FREE_TEXT_TESTS, organismOf, SUPPLEMENTARY_TESTS } from "../expertRules";
import { qcStrain } from "../qc";
import { reportProgress } from "../progress";
import { engine } from "./engine";

// ------------------------------------------------------------------ catalogue
const catalog = catalogJson as unknown as {
  standards: Standard[]; families: Family[]; antibiotics: Antibiotic[]; breakpoints: Breakpoint[];
  templates: { antibiotic_id: number; path: string }[];
  disk_codes: { lexicon: LexiconEntry[]; printed: Record<string, string> };
};
const standardById = new Map(catalog.standards.map((s) => [s.id, s]));
const familyById = new Map(catalog.families.map((f) => [f.id, f]));
const antibioticById = new Map(catalog.antibiotics.map((a) => [a.id, a]));
const breakpointById = new Map(catalog.breakpoints.map((b) => [b.id, b]));

const WORKING_MAX_SIDE = 1600;
const TEMPLATES_PER_ANTIBIOTIC = 10;
const OCR_AUTO_ACCEPT = -2; // as settings.ocr_auto_accept in the backend

const LOCAL_USER: User = { id: 0, email: "", name: "Local workspace", lab: "", city: "", country: "" };

function breakpointsFor(standardId: number, familyId: number, antibioticId: number): Breakpoint[] {
  const custom = customById.get(antibioticId);
  if (custom) { // lab-defined, whatever the standard: the breakpoint of the family first, then the one for all families
    return custom.breakpoints.filter((b) => b.family_id === familyId || b.family_id === null)
      .sort((x, y) => Number(x.family_id === null) - Number(y.family_id === null) || x.id - y.id);
  }
  return catalog.breakpoints.filter((b) => b.standard_id === standardId && b.family_id === familyId && b.antibiotic_id === antibioticId);
}

// ---------------------------------------------------------- custom antibiotics
// Defined by the user, stored in IndexedDB with ids from CUSTOM_ID_BASE (antibiotics and their breakpoints), so
// they can never clash with the catalogue. They are added to antibioticById / breakpointById once loaded.
interface CustomAntibioticRec extends Antibiotic {
  custom: true; breakpoints: Breakpoint[];
  /** Stable identity across browsers (backups, Google Drive). */
  uid: string;
}
const customById = new Map<number, CustomAntibioticRec>();
let customReady: Promise<void> | null = null;

/** Loads the custom antibiotics into the lookup maps (again after ``forgetCustom``). */
function ensureCustom(): Promise<void> {
  customReady ??= db.getAll<CustomAntibioticRec>("custom_antibiotics").then((recs) => {
    for (const id of customById.keys()) antibioticById.delete(id);
    for (const c of customById.values()) for (const b of c.breakpoints) breakpointById.delete(b.id);
    customById.clear();
    for (const c of recs) {
      customById.set(c.id, c);
      antibioticById.set(c.id, toAntibiotic(c));
      for (const b of c.breakpoints) breakpointById.set(b.id, b);
    }
  }).catch((e) => { customReady = null; throw e; });
  return customReady;
}
const forgetCustom = () => { customReady = null; };

const toAntibiotic = ({ id, name, drug_class, disk_content, code }: CustomAntibioticRec): Antibiotic =>
  ({ id, name, drug_class, disk_content, code, custom: true });

/** An antibiotic that is no longer defined (only possible with damaged data). */
const unknownAntibiotic = (id: number): Antibiotic => ({ id, name: `Unknown antibiotic ${id}`, drug_class: "", disk_content: "", code: "?", custom: id >= CUSTOM_ID_BASE });

/** Next free custom id (antibiotics, or breakpoints) after the given records. */
function nextCustomIds(recs: CustomAntibioticRec[]) {
  let antibiotic = Math.max(CUSTOM_ID_BASE - 1, ...recs.map((c) => c.id));
  let breakpoint = Math.max(CUSTOM_ID_BASE - 1, ...recs.flatMap((c) => c.breakpoints.map((b) => b.id)));
  return { antibiotic: () => ++antibiotic, breakpoint: () => ++breakpoint };
}

/** The record of ``data`` (validated); the breakpoints of the families it already had keep their ids. */
function customRec(data: CustomAntibioticIn, id: number, uid: string, previous: Breakpoint[], nextBreakpoint: () => number): CustomAntibioticRec {
  const d = cleanCustomAntibiotic(data);
  if (d.breakpoints.some((b) => b.family_id !== null && !familyById.has(b.family_id))) throw invalid("Unknown bacteria family");
  return {
    id, uid, custom: true, name: d.name, code: d.code, disk_content: d.disk_content, drug_class: d.drug_class,
    breakpoints: d.breakpoints.map((b) => ({
      id: previous.find((p) => p.family_id === b.family_id)?.id ?? nextBreakpoint(), standard_id: null, family_id: b.family_id,
      antibiotic_id: id, case: "", available: b.susceptible !== null, susceptible: b.susceptible, resistant: b.resistant,
      comments: b.comments, custom: true,
    })),
  };
}

function checkClash(rec: CustomAntibioticRec, others: CustomAntibioticRec[]) {
  const same = (a: Antibiotic) => a.name.toLowerCase() === rec.name.toLowerCase() && a.drug_class.toLowerCase() === rec.drug_class.toLowerCase()
    && a.disk_content === rec.disk_content;
  if (others.some((o) => o.id !== rec.id && same(o))) throw new ApiError(409, `You already have an antibiotic ${rec.name} ${rec.disk_content} in ${rec.drug_class}`);
}

/** Puts the records and, for breakpoints that disappeared, leaves their measurements without breakpoint (category kept). */
async function saveCustom(recs: CustomAntibioticRec[], before: CustomAntibioticRec[]) {
  const kept = new Set(recs.flatMap((c) => c.breakpoints.map((b) => b.id)));
  const removed = new Set(before.flatMap((c) => c.breakpoints.map((b) => b.id)).filter((id) => !kept.has(id)));
  await db.write(["custom_antibiotics", "plates"], async (tx) => {
    for (const rec of recs) await db.put(tx, "custom_antibiotics", rec);
    if (!removed.size) return;
    for (const p of await new Promise<PlateRec[]>((resolve, reject) => {
      const req = tx.objectStore("plates").getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    })) {
      if (!p.measurements.some((m) => m.breakpoint_id !== null && removed.has(m.breakpoint_id))) continue;
      await db.put(tx, "plates", { ...p, measurements: p.measurements.map((m) =>
        (m.breakpoint_id !== null && removed.has(m.breakpoint_id) ? { ...m, breakpoint_id: null } : m)) });
    }
  });
  forgetCustom();
}

async function customUses(): Promise<Map<number, number>> {
  const uses = new Map<number, number>();
  for (const p of await db.getAll<PlateRec>("plates")) {
    for (const m of p.measurements) if (customById.has(m.antibiotic_id)) uses.set(m.antibiotic_id, (uses.get(m.antibiotic_id) ?? 0) + 1);
  }
  return uses;
}

const customOut = (c: CustomAntibioticRec, uses: number): CustomAntibiotic => ({ ...toAntibiotic(c), breakpoints: c.breakpoints, measurements: uses });

const pxPerMm = (disks: Circle[], diskMm: number) => disks.reduce((s, d) => s + 2 * d.r, 0) / disks.length / diskMm;
const diameterMm = (haloR: number, scale: number) => Math.round((20 * haloR) / scale) / 10;
const notFound = () => new ApiError(404, "Not found");
const invalid = (msg: string) => new ApiError(422, msg);
const now = () => new Date().toISOString();
const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

// -------------------------------------------------------------------- records
interface ExperimentRec {
  id: number; name: string; comments: string; standard_id: number; created_at: string;
  reinterpreted_from?: string | null; // absent in records saved before reinterpretations existed
  /** Stable identity across browsers (Google Drive sync); older records get one when first synced. */
  uid?: string;
}
interface AntibiogramRec {
  id: number; experiment_id: number; family_id: number; genus: string; species: string; strain: string;
  sample: string; comments: string; created_at: string; supplementary_tests?: Record<string, string>;
  qc_strain?: string; // added after the first release
  indication?: string; // idem
  specimen_date?: string; specimen_type?: string; // idem
  condition?: string; // only when given (withLabel)
}

/** Only EUCAST QC strains of qc.ts ("" = clinical isolate). */
const cleanQc = (id: string | undefined) => (qcStrain(id) ? id! : "");

/** Only the known tests and options are stored. */
function cleanTests(tests: Record<string, string>): Record<string, string> {
  return Object.fromEntries([...SUPPLEMENTARY_TESTS.flatMap((t) => {
    const v = tests[t.key];
    return t.options.some((o) => o.value === v) ? [[t.key, v]] : [];
  }), ...Object.entries(FREE_TEXT_TESTS).flatMap(([key, { max }]) => {
    const v = typeof tests[key] === "string" ? tests[key].trim().slice(0, max) : "";
    return v ? [[key, v]] : [];
  })]);
}
interface MeasurementRec {
  antibiotic_id: number; breakpoint_id: number | null; standard_id: number; disk_cx: number; disk_cy: number;
  disk_r: number; halo_r: number; diameter_mm: number; category: string; microcolonies: boolean; interpretation: string;
  blank_disk?: boolean; // added with custom antibiotics
  printed_content?: string; // only when it was read
  // Only in reinterpretations: the first interpretation of the measurement (see Measurement in ../api.ts).
  original_standard_id?: number | null; original_category?: string | null; original_overridden?: boolean | null;
  previous_case?: string; // only when the breakpoint of the new standard is for another case
}
interface PlateRec {
  id: number; antibiogram_id: number; experiment_id: number; original_filename: string; disk_mm: number;
  px_per_mm: number; created_at: string; edited_at?: string; image_key: string; annotated_key: string; measurements: MeasurementRec[];
  bio_replicate?: string; // only when given (withLabel)
}
interface TemplateRec { id?: number; antibiotic_id: number; blob_key: string }

function toPlate(p: PlateRec): Plate {
  const { image_key: _i, annotated_key: _a, ...rest } = p;
  return {
    ...rest, bio_replicate: cleanLabel(p.bio_replicate, REPLICATE_MAX),
    measurements: p.measurements.map((m, i) => ({
      id: p.id * 1000 + i, antibiotic: antibioticById.get(m.antibiotic_id) ?? unknownAntibiotic(m.antibiotic_id),
      breakpoint: m.breakpoint_id !== null ? breakpointById.get(m.breakpoint_id) ?? null : null,
      standard_id: m.standard_id, disk_cx: m.disk_cx, disk_cy: m.disk_cy, disk_r: m.disk_r, halo_r: m.halo_r,
      diameter_mm: m.diameter_mm, category: m.category, microcolonies: m.microcolonies, interpretation: m.interpretation,
      blank_disk: !!m.blank_disk, printed_content: m.printed_content ?? null, original_standard_id: m.original_standard_id ?? null, original_category: m.original_category ?? null,
      original_overridden: m.original_overridden ?? null, previous_case: m.previous_case ?? null,
    })),
  };
}

async function experimentDetail(id: number): Promise<ExperimentDetail> {
  await ensureCustom();
  const e = await db.get<ExperimentRec>("experiments", id);
  if (!e) throw notFound();
  const antibiograms = await db.getAll<AntibiogramRec>("antibiograms", "experiment_id", id);
  const result: Antibiogram[] = [];
  for (const a of antibiograms.sort((x, y) => x.id - y.id)) {
    const plates = await db.getAll<PlateRec>("plates", "antibiogram_id", a.id);
    const { family_id, supplementary_tests, qc_strain, indication, specimen_date, specimen_type, ...rest } = a;
    result.push({ ...rest, condition: cleanLabel(a.condition, CONDITION_MAX), supplementary_tests: supplementary_tests ?? {}, qc_strain: qc_strain ?? "", indication: cleanIndication(indication),
      specimen_date: cleanDate(specimen_date), specimen_type: cleanSpecimen(specimen_type), family: familyById.get(family_id)!, plates: plates.sort((x, y) => x.id - y.id).map(toPlate) });
  }
  return { ...e, reinterpreted_from: e.reinterpreted_from ?? null, standard: standardById.get(e.standard_id)!, antibiograms: result };
}

// Antibiotics with the same name and disk may be listed under another drug class in each standard.
const sameDisk = new Map<string, number[]>();
for (const a of [...catalog.antibiotics].sort((x, y) => x.id - y.id)) {
  const key = `${a.name.toLowerCase()}|${a.disk_content}`;
  sameDisk.set(key, [...(sameDisk.get(key) ?? []), a.id]);
}

const isolateOf = (familyId: number, genus: string, species: string, indication?: string): Isolate =>
  organismOf({ family: familyById.get(familyId)!, genus, species, indication });

/** The measurements of a plate categorised with another standard (same as backend reinterpret_experiment). */
function reinterpretPlate(p: PlateRec, a: AntibiogramRec, standard: Standard): { measurements: MeasurementRec[]; annotations: Annotation[] } {
  const measurements: MeasurementRec[] = [], annotations: Annotation[] = [];
  const familyId = a.family_id, organism = isolateOf(familyId, a.genus, a.species, a.indication);
  for (const m of p.measurements) {
    const antibiotic = antibioticById.get(m.antibiotic_id) ?? unknownAntibiotic(m.antibiotic_id);
    let antibioticId = m.antibiotic_id, candidates = breakpointsFor(standard.id, familyId, antibioticId);
    if (!candidates.length && !antibiotic.custom) {
      for (const other of sameDisk.get(`${antibiotic.name.toLowerCase()}|${antibiotic.disk_content}`) ?? []) {
        const found = breakpointsFor(standard.id, familyId, other);
        if (found.length) {
          antibioticId = other;
          candidates = found;
          break;
        }
      }
    }
    const previous = m.breakpoint_id !== null ? breakpointById.get(m.breakpoint_id) ?? null : null;
    // A custom antibiotic keeps its breakpoint (lab-defined), applied with the operators of the new standard.
    const bp = (antibiotic.custom && candidates.find((b) => b.id === m.breakpoint_id)) || pickBreakpoint(candidates, antibiotic.name, organism, previous?.case);
    const category = categorise(m.diameter_mm, bp, standard);
    const firstStandard = standardById.get(m.standard_id);
    const original = m.original_standard_id != null
      ? { original_standard_id: m.original_standard_id, original_category: m.original_category ?? null, original_overridden: m.original_overridden ?? null }
      : { original_standard_id: m.standard_id, original_category: m.category,
          original_overridden: firstStandard ? setByHand(m, previous, firstStandard) : null };
    const { previous_case: _p, ...rest } = m;
    const changed = antibiotic.custom ? null : changedCase(previous, bp);
    measurements.push({ ...rest, ...(changed ? { previous_case: changed } : {}), antibiotic_id: antibioticId, breakpoint_id: bp?.id ?? null, standard_id: standard.id, category, ...original });
    annotations.push({ disk: { cx: m.disk_cx, cy: m.disk_cy, r: m.disk_r }, halo_r: m.halo_r, code: antibiotic.code, category,
      s_r: bp?.susceptible ? (bp.susceptible * p.px_per_mm) / 2 : null, r_r: bp?.resistant ? (bp.resistant * p.px_per_mm) / 2 : null });
  }
  return { measurements, annotations };
}

// ---------------------------------------------------------------- blob URLs
const urlCache = new Map<string, string>();

async function blobUrl(key: string): Promise<string> {
  const cached = urlCache.get(key);
  if (cached) return cached;
  const blob = await db.get<Blob>("blobs", key);
  if (!blob) throw notFound();
  const url = URL.createObjectURL(blob);
  urlCache.set(key, url);
  return url;
}

function forgetUrl(key: string) {
  const url = urlCache.get(key);
  if (url) URL.revokeObjectURL(url);
  urlCache.delete(key);
}

const sameBytes = async (a: Blob, b: Blob) => {
  if (a.size !== b.size) return false;
  const [x, y] = await Promise.all([a, b].map(async (v) => new Uint8Array(await v.arrayBuffer())));
  return x.every((v, i) => v === y[i]);
};

/** A saved plate with its antibiogram, standard and image. */
async function savedPlate(id: number): Promise<{ p: PlateRec; a: AntibiogramRec; standard: Standard; image: Blob }> {
  const p = await db.get<PlateRec>("plates", id);
  const a = p && await db.get<AntibiogramRec>("antibiograms", p.antibiogram_id);
  const e = a && await db.get<ExperimentRec>("experiments", a.experiment_id);
  const standard = e && standardById.get(e.standard_id);
  if (!p || !a || !standard) throw notFound();
  const image = await db.get<Blob>("blobs", p.image_key);
  if (!image) throw invalid("The image of this plate was lost: it cannot be corrected");
  return { p, a, standard, image };
}

/** A measured zone with the breakpoints of its antibiotic for the isolate. */
function zoneResult(zone: { r: number; review: boolean }, antibioticId: number, scale: number, standard: Standard,
  o: { family_id: number; genus: string; species: string; indication?: string }, measured = true): HaloResult {
  const candidates = breakpointsFor(standard.id, o.family_id, antibioticId);
  const chosen = pickBreakpoint(candidates, (antibioticById.get(antibioticId) ?? unknownAntibiotic(antibioticId)).name,
    isolateOf(o.family_id, o.genus, o.species, o.indication));
  const diameter = diameterMm(zone.r, scale);
  return { halo_r: zone.r, diameter_mm: diameter, review: zone.review,
    near_breakpoint: measured && nearBreakpoint(diameter, chosen, standard), breakpoints: candidates, breakpoint_id: chosen?.id ?? null,
    category: categorise(diameter, chosen, standard) };
}

async function deletePlates(tx: IDBTransaction, plates: PlateRec[]) {
  for (const p of plates) {
    await db.del(tx, "plates", p.id);
    await db.del(tx, "blobs", p.image_key);
    await db.del(tx, "blobs", p.annotated_key);
  }
}

// ------------------------------------------------------------------- worker
const request = engine(() => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }), reportProgress,
  (message) => new ApiError(422, message));

function call<K extends keyof Commands>(cmd: K, args: Parameters<Commands[K]>[0]): ReturnType<Commands[K]> {
  return request(cmd, args) as ReturnType<Commands[K]>;
}

/** Lexicon entry -> catalogue antibiotic: same printed content, then with breakpoints, then lowest id
 *  (resolve in backend/app/identify.py). */
function resolveEntry(entry: LexiconEntry, withBreakpoints: Set<number>): number | null {
  const rows = catalog.antibiotics.filter((a) => a.name === entry.name);
  const key = (a: Antibiotic) => [catalog.disk_codes.printed[a.id] !== entry.content ? 1 : 0, withBreakpoints.has(a.id) ? 0 : 1, a.id];
  rows.sort((a, b) => { const ka = key(a), kb = key(b); return ka[0] - kb[0] || ka[1] - kb[1] || ka[2] - kb[2]; });
  return rows[0]?.id ?? null;
}

/** OCR if confident, otherwise templates (to be reviewed, also when the reader could not be loaded); OCR candidates as suggestions (identify_disks). */
function decide(r: Awaited<ReturnType<Commands["identify"]>>[number], context?: { family_id: number; standard_id: number }): Identification {
  if (!r.ocr) return { antibiotic_id: r.antibioticId, score: r.score, source: r.antibioticId !== null ? "template" : null, review: true, suggestions: [] };
  const withBreakpoints = new Set(context ? catalog.breakpoints
    .filter((b) => b.standard_id === context.standard_id && b.family_id === context.family_id).map((b) => b.antibiotic_id) : []);
  const suggestions: NonNullable<Identification["suggestions"]> = [];
  for (const c of r.ocr.candidates) {
    const entry = catalog.disk_codes.lexicon[c.entry];
    const aid = resolveEntry(entry, withBreakpoints);
    if (aid !== null && !suggestions.some((s) => s.antibiotic_id === aid))
      suggestions.push({ antibiotic_id: aid, code: `${entry.letters} ${entry.content}`, confidence: c.confidence,
        other_content: catalog.disk_codes.printed[aid] !== entry.content ? antibioticById.get(aid)!.disk_content : null });
  }
  const best = r.ocr.candidates[0];
  const bestEntry = best ? catalog.disk_codes.lexicon[best.entry] : null;
  const out: Identification = {
    antibiotic_id: null, score: r.score, source: null, review: true, suggestions,
    code_read: bestEntry ? `${bestEntry.letters} ${bestEntry.content}` : null, text_read: r.ocr.freeText || null,
    confidence: best ? best.confidence : null,
  };
  // Read well, but if its breakpoints are for another disk content the user must check it.
  if (best && suggestions.length && r.ocr.sure && best.confidence >= OCR_AUTO_ACCEPT)
    Object.assign(out, { antibiotic_id: suggestions[0].antibiotic_id, source: "ocr", review: !!suggestions[0].other_content });
  else if (r.antibioticId !== null) Object.assign(out, { antibiotic_id: r.antibioticId, source: "template" });
  return out;
}

let templatesReady: Promise<number> | null = null;
function loadTemplates(): Promise<number> {
  templatesReady ??= (async () => {
    const base = new URL(import.meta.env.BASE_URL, document.baseURI);
    const learned: { antibioticId: number; blob: Blob }[] = [];
    for (const t of await db.getAll<TemplateRec>("templates")) {
      const blob = await db.get<Blob>("blobs", t.blob_key);
      if (blob) learned.push({ antibioticId: t.antibiotic_id, blob });
    }
    return call("loadTemplates", {
      shared: catalog.templates.map((t) => ({ antibioticId: t.antibiotic_id, url: new URL(t.path, base).href })),
      learned,
    });
  })().catch((e) => { templatesReady = null; throw e; });
  return templatesReady;
}

// Images of the plate being analysed (lost on reload, like an unsaved wizard).
const uploads = new Map<string, { filename: string; original: string; working?: string }>();

// ---------------------------------------------------------------- backup
/** The records of a backup file (backupFile.ts adds the images). */
export interface BackupRecords {
  exported_at: string;
  experiments: ExperimentRec[]; antibiograms: AntibiogramRec[]; plates: PlateRec[]; templates: TemplateRec[];
  /** Custom antibiotics used by the plates (all of them in a full backup). Absent in older backups. */
  custom_antibiotics?: CustomAntibioticRec[];
}

// ------------------------------------------------------------------- the API
export const localApi: Api = {
  me: async () => LOCAL_USER,
  login: async () => LOCAL_USER,
  register: async () => LOCAL_USER,
  logout: async () => undefined,

  standards: async () => [...catalog.standards].sort((a, b) => Number(b.is_default) - Number(a.is_default)),
  families: async () => [...catalog.families].sort((a, b) => a.name.localeCompare(b.name)),
  async antibiotics() {
    await ensureCustom();
    return [...catalog.antibiotics, ...[...customById.values()].map(toAntibiotic)]
      .sort((a, b) => a.name.localeCompare(b.name) || a.disk_content.localeCompare(b.disk_content));
  },

  async customAntibiotics() {
    await ensureCustom();
    const uses = await customUses();
    return [...customById.values()].sort((a, b) => a.name.localeCompare(b.name) || a.disk_content.localeCompare(b.disk_content))
      .map((c) => customOut(c, uses.get(c.id) ?? 0));
  },

  async createCustomAntibiotic(data) {
    await ensureCustom();
    const all = [...customById.values()];
    const next = nextCustomIds(all);
    const rec = customRec(data, next.antibiotic(), newKey(), [], next.breakpoint);
    checkClash(rec, all);
    await saveCustom([rec], []);
    return customOut(rec, 0);
  },

  async updateCustomAntibiotic(id, data) {
    await ensureCustom();
    const old = customById.get(id);
    if (!old) throw notFound();
    const all = [...customById.values()];
    const rec = customRec(data, id, old.uid, old.breakpoints, nextCustomIds(all).breakpoint);
    checkClash(rec, all);
    await saveCustom([rec], [old]);
    return customOut(rec, (await customUses()).get(id) ?? 0);
  },

  async deleteCustomAntibiotic(id) {
    await ensureCustom();
    const c = customById.get(id);
    if (!c) throw notFound();
    const used = (await customUses()).get(id) ?? 0;
    if (used) throw new ApiError(409, `${c.name} is used by ${used} measurement(s); delete those plates first`);
    const templates = await db.getAll<TemplateRec>("templates", "antibiotic_id", id);
    await db.write(["custom_antibiotics", "templates", "blobs"], async (tx) => {
      for (const t of templates) {
        await db.del(tx, "templates", t.id!);
        await db.del(tx, "blobs", t.blob_key);
      }
      await db.del(tx, "custom_antibiotics", id);
    });
    if (templates.length) templatesReady = null;
    forgetCustom();
  },

  async importCustomAntibiotics(items) {
    await ensureCustom();
    const before = [...customById.values()];
    const byKey = new Map(before.map((c) => [customKey(c), c]));
    const keys = items.map(customKey);
    if (new Set(keys).size !== keys.length) throw invalid("An antibiotic (name and disk content) is repeated");
    const next = nextCustomIds(before);
    const recs: CustomAntibioticRec[] = [];
    let created = 0, updated = 0;
    for (const item of items) {
      const old = byKey.get(customKey(item));
      const rec = old ? customRec(item, old.id, old.uid, old.breakpoints, next.breakpoint) : customRec(item, next.antibiotic(), newKey(), [], next.breakpoint);
      checkClash(rec, [...before.filter((c) => !recs.some((r) => r.id === c.id)), ...recs]);
      recs.push(rec);
      if (old) updated++; else created++;
    }
    await saveCustom(recs, before.filter((c) => recs.some((r) => r.id === c.id)));
    return { created, updated };
  },

  async experiments() {
    const [experiments, antibiograms, plates] = await Promise.all([
      db.getAll<ExperimentRec>("experiments"), db.getAll<AntibiogramRec>("antibiograms"), db.getAll<PlateRec>("plates")]);
    return experiments.map(({ uid: _uid, ...e }): ExperimentSummary => ({
      ...e,
      antibiogram_count: antibiograms.filter((a) => a.experiment_id === e.id).length,
      plate_count: plates.filter((p) => p.experiment_id === e.id).length,
    })).sort((a, b) => b.created_at.localeCompare(a.created_at));
  },

  experiment: experimentDetail,

  async createExperiment(data) {
    const standard = data.standard_id === null ? catalog.standards.find((s) => s.is_default) : standardById.get(data.standard_id);
    if (!standard) throw invalid("Unknown standard");
    if (!data.name.trim()) throw invalid("The name is required");
    const rec: Omit<ExperimentRec, "id"> = { name: data.name.slice(0, 100), comments: data.comments.slice(0, 1000), standard_id: standard.id, created_at: now(), uid: newKey() };
    const id = await db.write(["experiments"], (tx) => db.put(tx, "experiments", rec));
    const { uid: _uid, ...summary } = rec;
    return { ...summary, id, antibiogram_count: 0, plate_count: 0 };
  },

  async deleteExperiment(id) {
    const uid = (await db.get<ExperimentRec>("experiments", id))?.uid;
    await removeExperiment(id);
    if (uid) rememberDeletion(uid); // only what the user deletes is deleted in Google Drive
  },

  async updateAntibiogram(id, data) {
    await db.write(["antibiograms"], async (tx) => {
      const a = await db.txGet<AntibiogramRec>(tx, "antibiograms", id);
      if (!a) throw notFound();
      await db.put(tx, "antibiograms", {
        ...(data.condition === undefined ? a : withLabel(a, "condition", data.condition, CONDITION_MAX)), genus: data.genus.slice(0, 100), species: data.species.slice(0, 100), strain: data.strain.slice(0, 100),
        sample: data.sample.slice(0, 100), comments: data.comments.slice(0, 1000),
        supplementary_tests: cleanTests(data.supplementary_tests), qc_strain: cleanQc(data.qc_strain),
        indication: cleanIndication(data.indication),
        specimen_date: cleanDate(data.specimen_date), specimen_type: cleanSpecimen(data.specimen_type),
      });
    });
  },

  async updateDesign(experimentId, data) {
    await db.write(["antibiograms", "plates"], async (tx) => {
      const antibiograms = new Map((await db.txGetAll<AntibiogramRec>(tx, "antibiograms", "experiment_id", experimentId)).map((a) => [a.id, a]));
      const plates = new Map<number, PlateRec>();
      for (const id of antibiograms.keys()) for (const p of await db.txGetAll<PlateRec>(tx, "plates", "antibiogram_id", id)) plates.set(p.id, p);
      for (const { id, condition } of data.antibiograms) {
        const a = antibiograms.get(id);
        if (!a) throw notFound(); // the transaction is undone
        await db.put(tx, "antibiograms", withLabel(a, "condition", condition, CONDITION_MAX));
      }
      for (const { id, bio_replicate } of data.plates) {
        const p = plates.get(id);
        if (!p) throw notFound();
        await db.put(tx, "plates", withLabel(p, "bio_replicate", bio_replicate, REPLICATE_MAX));
      }
    });
  },

  async deleteAntibiogram(id) {
    await db.write(["antibiograms", "plates", "blobs"], async (tx) => {
      await deletePlates(tx, await db.txGetAll<PlateRec>(tx, "plates", "antibiogram_id", id));
      await db.del(tx, "antibiograms", id);
    });
  },

  async plate(id) {
    await ensureCustom();
    const p = await db.get<PlateRec>("plates", id);
    if (!p) throw notFound();
    return toPlate(p);
  },

  async deletePlate(id) {
    const p = await db.get<PlateRec>("plates", id);
    if (!p) throw notFound();
    await db.write(["antibiograms", "plates", "blobs"], async (tx) => {
      await deletePlates(tx, [p]);
      const remaining = await db.txGetAll<PlateRec>(tx, "plates", "antibiogram_id", p.antibiogram_id);
      if (!remaining.length) await db.del(tx, "antibiograms", p.antibiogram_id);
    });
    forgetUrl(p.image_key);
    forgetUrl(p.annotated_key);
  },

  async plateImage(id, annotated) {
    const p = await db.get<PlateRec>("plates", id);
    if (!p) throw notFound();
    return blobUrl(annotated ? p.annotated_key : p.image_key);
  },

  async plateHalos(id, data) {
    if (!data.disks.length || data.disks.length !== data.antibiotic_ids.length) throw invalid("One antibiotic is required for every disk");
    await ensureCustom();
    const { p, a, standard, image } = await savedPlate(id);
    const zones = data.measure === false ? data.disks.map((d) => ({ r: d.r, review: false })) : await call("plateHalos", { image, disks: data.disks });
    return { px_per_mm: p.px_per_mm, results: zones.map((z, i) => zoneResult(z, data.antibiotic_ids[i], p.px_per_mm, standard, a, data.measure !== false)) };
  },

  /** Same as update_plate in the backend. */
  async updatePlate(id, body) {
    await ensureCustom();
    const { p, a, standard, image } = await savedPlate(id);
    if (!body.measurements.length) throw invalid("The plate has no antibiotics");
    if (!(body.disk_mm > 0 && body.disk_mm <= 50)) throw invalid("The disk diameter is not valid");
    const before = new Map(p.measurements.map((m, i) => [p.id * 1000 + i, m]));
    const scale = body.disk_mm === p.disk_mm ? p.px_per_mm : p.px_per_mm * p.disk_mm / body.disk_mm;
    const measurements: MeasurementRec[] = [], annotations: Annotation[] = [];
    const learn: { antibioticId: number; disk: Circle }[] = [], forget: { antibioticId: number; disk: Circle }[] = [];
    for (const m of body.measurements) {
      const old = m.id !== undefined ? before.get(m.id) : undefined;
      if (m.id !== undefined && !before.delete(m.id)) throw invalid("Unknown measurement: the plate was changed elsewhere, reload the page");
      // A custom antibiotic deleted since then can stay as it was.
      const antibiotic = antibioticById.get(m.antibiotic_id) ?? (old?.antibiotic_id === m.antibiotic_id ? unknownAntibiotic(m.antibiotic_id) : null);
      if (!antibiotic || !(m.halo_r > 0)) throw invalid("Unknown antibiotic");
      const bp = breakpointsFor(standard.id, a.family_id, m.antibiotic_id).find((b) => b.id === m.breakpoint_id) ?? null;
      if (!bp && m.breakpoint_id !== null) throw invalid("Breakpoint does not apply");
      const diameter = diameterMm(m.halo_r, scale);
      const category = m.category && CATEGORIES.includes(m.category) ? m.category : categorise(diameter, bp, standard);
      const { original_standard_id, original_category, original_overridden, previous_case, printed_content, ...kept } = old ?? {};
      const sameAntibiotic = old?.antibiotic_id === m.antibiotic_id;
      measurements.push({ ...kept,
        ...(sameAntibiotic && old!.diameter_mm === diameter && original_standard_id != null ? { original_standard_id, original_category, original_overridden } : {}),
        ...(sameAntibiotic && old!.breakpoint_id === m.breakpoint_id && previous_case ? { previous_case } : {}),
        ...(sameAntibiotic && !m.blank_disk && printed_content ? { printed_content } : {}), // read for this antibiotic
        antibiotic_id: m.antibiotic_id, breakpoint_id: bp?.id ?? null, standard_id: standard.id,
        disk_cx: m.disk.cx, disk_cy: m.disk.cy, disk_r: m.disk.r, halo_r: m.halo_r, diameter_mm: diameter, category,
        microcolonies: m.microcolonies, interpretation: m.interpretation.slice(0, 1000), blank_disk: !!m.blank_disk });
      annotations.push({ disk: m.disk, halo_r: m.halo_r, code: antibiotic.code, category,
        s_r: bp?.susceptible ? (bp.susceptible * scale) / 2 : null, r_r: bp?.resistant ? (bp.resistant * scale) / 2 : null });
      if (!sameAntibiotic || !!old!.blank_disk !== !!m.blank_disk) {
        if (old && !old.blank_disk) forget.push({ antibioticId: old.antibiotic_id, disk: { cx: old.disk_cx, cy: old.disk_cy, r: old.disk_r } });
        if (!m.blank_disk) learn.push({ antibioticId: m.antibiotic_id, disk: m.disk });
      }
    }
    for (const old of before.values()) {
      if (!old.blank_disk) forget.push({ antibioticId: old.antibiotic_id, disk: { cx: old.disk_cx, cy: old.disk_cy, r: old.disk_r } });
    }
    const annotated = await call("annotate", { image, annotations });
    // The code learned with a wrong antibiotic, or from a disk removed, is forgotten, and learned with the right one.
    const templates = await db.getAll<TemplateRec>("templates");
    const wrong: TemplateRec[] = [], letters = await call("letters", { image, disks: [...forget, ...learn].map((x) => x.disk) });
    for (const [i, f] of forget.entries()) {
      for (const t of templates.filter((x) => x.antibiotic_id === f.antibioticId)) {
        const blob = await db.get<Blob>("blobs", t.blob_key);
        if (blob && letters[i] && await sameBytes(blob, letters[i]!)) wrong.push(t);
      }
    }
    await db.write(["plates", "blobs", "templates"], async (tx) => {
      const current = await db.txGet<PlateRec>(tx, "plates", id);
      if (!current || JSON.stringify(current) !== JSON.stringify(p)) throw invalid("The plate was changed elsewhere, reload the page");
      const annotatedKey = newKey();
      await db.put(tx, "blobs", annotated, annotatedKey);
      await db.del(tx, "blobs", p.annotated_key);
      await db.put(tx, "plates", { ...p, disk_mm: body.disk_mm, px_per_mm: scale, annotated_key: annotatedKey, measurements, edited_at: now() });
      for (const t of wrong) {
        await db.del(tx, "templates", t.id!);
        await db.del(tx, "blobs", t.blob_key);
      }
      for (const [i, l] of learn.entries()) {
        const blob = letters[forget.length + i];
        const n = templates.filter((t) => t.antibiotic_id === l.antibioticId && !wrong.includes(t)).length
          + learn.slice(0, i).filter((x) => x.antibioticId === l.antibioticId).length;
        if (!blob || n >= TEMPLATES_PER_ANTIBIOTIC) continue;
        const key = newKey();
        await db.put(tx, "blobs", blob, key);
        await db.put(tx, "templates", { antibiotic_id: l.antibioticId, blob_key: key } satisfies TemplateRec);
      }
    });
    forgetUrl(p.annotated_key);
    if (forget.length || learn.length) templatesReady = null;
    return localApi.plate(id);
  },

  async reinterpretExperiment(id, data) {
    const source = await db.get<ExperimentRec>("experiments", id);
    if (!source) throw notFound();
    const standard = standardById.get(data.standard_id);
    if (!standard) throw invalid("Unknown standard");
    if (standard.id === source.standard_id) throw invalid("The experiment already uses this standard");
    await ensureCustom();
    // Everything is prepared first: an IndexedDB transaction cannot wait for the worker.
    const copies: { a: AntibiogramRec; plates: { p: PlateRec; image: Blob; annotated: Blob; measurements: MeasurementRec[] }[] }[] = [];
    for (const a of (await db.getAll<AntibiogramRec>("antibiograms", "experiment_id", id)).sort((x, y) => x.id - y.id)) {
      const plates = [];
      for (const p of (await db.getAll<PlateRec>("plates", "antibiogram_id", a.id)).sort((x, y) => x.id - y.id)) {
        const image = await db.get<Blob>("blobs", p.image_key);
        if (!image) throw notFound();
        const { measurements, annotations } = reinterpretPlate(p, a, standard);
        plates.push({ p, image, measurements, annotated: await call("annotate", { image, annotations }) });
      }
      copies.push({ a, plates });
    }
    // "E. coli (EUCAST 6.0)" -> "E. coli (EUCAST 16.1)", not "E. coli (EUCAST 6.0) (EUCAST 16.1)"
    const sourceSuffix = ` (${standardLabel(standardById.get(source.standard_id))})`;
    const base = (source.name.endsWith(sourceSuffix) && source.name.slice(0, -sourceSuffix.length)) || source.name;
    const rec: Omit<ExperimentRec, "id"> = {
      name: (data.name?.trim() || `${base} (${standardLabel(standard)})`).slice(0, 100), comments: source.comments,
      standard_id: standard.id, created_at: now(), reinterpreted_from: `${base}${sourceSuffix}`.slice(0, 250),
    };
    const newId = await db.write(["experiments", "antibiograms", "plates", "blobs"], async (tx) => {
      const experimentId = await db.put<number>(tx, "experiments", rec);
      for (const { a: { id: _a, ...a }, plates } of copies) {
        const antibiogramId = await db.put<number>(tx, "antibiograms", { ...a, experiment_id: experimentId });
        for (const { p: { id: _p, ...p }, image, annotated, measurements } of plates) {
          const imageKey = newKey(), annotatedKey = newKey();
          await db.put(tx, "blobs", image, imageKey);
          await db.put(tx, "blobs", annotated, annotatedKey);
          await db.put(tx, "plates", { ...p, antibiogram_id: antibiogramId, experiment_id: experimentId, image_key: imageKey,
            annotated_key: annotatedKey, measurements } satisfies Omit<PlateRec, "id">);
        }
      }
      return experimentId;
    });
    return { ...rec, id: newId, antibiogram_count: copies.length, plate_count: copies.reduce((n, c) => n + c.plates.length, 0) };
  },

  async exportExperiment(id, name) {
    const detail = await experimentDetail(id);
    return experimentWorkbook(detail, name, catalog.standards, await localApi.customAntibiotics(), catalog.families);
  },

  // ------------------------------------------------------------- analysis
  async upload(file) {
    const uploadId = newKey();
    const res = await call("open", { uploadId, file });
    for (const u of uploads.values()) { URL.revokeObjectURL(u.original); if (u.working) URL.revokeObjectURL(u.working); }
    uploads.clear();
    uploads.set(uploadId, { filename: file.name.slice(0, 255), original: URL.createObjectURL(res.png) });
    loadTemplates().catch(() => undefined); // warm up while the user adjusts the crop
    return { upload_id: uploadId, width: res.width, height: res.height, plate: res.plate, quality: res.quality };
  },

  async uploadImage(id, stage) {
    const u = uploads.get(id);
    const url = stage === "working" ? u?.working : u?.original;
    if (!url) throw notFound();
    return url;
  },

  async rotate(id, turns) {
    const u = uploads.get(id);
    if (!u) throw notFound();
    const res = await call("rotate", { uploadId: id, turns });
    URL.revokeObjectURL(u.original);
    u.original = URL.createObjectURL(res.png);
    return { width: res.width, height: res.height };
  },

  async process(id, crop, autoContrast) {
    const u = uploads.get(id);
    if (!u) throw notFound();
    const res = await call("process", { uploadId: id, crop, autoContrast, maxSide: WORKING_MAX_SIDE });
    if (u.working) URL.revokeObjectURL(u.working);
    u.working = URL.createObjectURL(res.png);
    return { width: res.width, height: res.height };
  },

  detectDisks: async (id) => ({ disks: await call("disks", { uploadId: id }) }),

  async identify(id, disks, context) {
    await loadTemplates();
    const modelUrl = new URL("models/ppocr_rec.onnx", new URL(import.meta.env.BASE_URL, document.baseURI)).href;
    const res = await call("identify", { uploadId: id, disks, ocr: { modelUrl, lexicon: catalog.disk_codes.lexicon } });
    const ms = res.filter((r) => r.ocr).map((r) => r.ms);
    if (ms.length) console.info(`OCR: ${Math.round(ms.reduce((a, b) => a + b, 0) / ms.length)} ms per disk (${ms.length} disks)`);
    const no_reader = res.length > 0 && !ms.length;
    return { results: res.map((r) => ({ ...decide(r, context), no_reader })) };
  },

  async halos(id, data) {
    if (!data.disks.length || data.disks.length !== data.antibiotic_ids.length) throw invalid("One antibiotic is required for every disk");
    const standard = standardById.get(data.standard_id);
    if (!standard || !familyById.has(data.family_id)) throw notFound();
    await ensureCustom();
    // The same antibiotic may be on several disks.
    if (data.antibiotic_ids.some((a) => !antibioticById.has(a))) throw invalid("Unknown antibiotic");
    const scale = pxPerMm(data.disks, data.disk_mm);
    const zones = await call("halos", { uploadId: id, disks: data.disks });
    const results = zones.map((zone, i) => zoneResult(zone, data.antibiotic_ids[i], scale, standard, data));
    return { px_per_mm: scale, results };
  },

  async savePlate(body) {
    const upload = uploads.get(body.upload_id);
    if (!upload?.working) throw invalid("The image has not been pre-processed yet");

    let antibiogram: Omit<AntibiogramRec, "id"> & { id?: number };
    if (body.antibiogram_id !== null) {
      const a = await db.get<AntibiogramRec>("antibiograms", body.antibiogram_id);
      if (!a) throw notFound();
      antibiogram = a;
    } else if (body.experiment_id !== null && body.bacteria) {
      if (!(await db.get("experiments", body.experiment_id))) throw notFound();
      if (!familyById.has(body.bacteria.family_id)) throw invalid("Unknown bacteria family");
      antibiogram = { experiment_id: body.experiment_id, ...withLabel(body.bacteria, "condition", body.bacteria.condition, CONDITION_MAX), qc_strain: cleanQc(body.bacteria.qc_strain), indication: cleanIndication(body.bacteria.indication),
        specimen_date: cleanDate(body.bacteria.specimen_date), specimen_type: cleanSpecimen(body.bacteria.specimen_type), created_at: now() };
    } else {
      throw invalid("Give an antibiogram, or an experiment and the bacteria data");
    }
    const experiment = await db.get<ExperimentRec>("experiments", antibiogram.experiment_id);
    const standard = experiment && standardById.get(experiment.standard_id);
    if (!standard) throw notFound();

    const ids = body.measurements.map((m) => m.antibiotic_id);
    if (!ids.length) throw invalid("The plate has no antibiotics");
    // The same antibiotic may be on several disks of a plate (every reading is kept).
    await ensureCustom();
    if (ids.some((a) => !antibioticById.has(a))) throw invalid("Unknown antibiotic");

    const scale = pxPerMm(body.measurements.map((m) => m.disk), body.disk_mm);
    const measurements: MeasurementRec[] = [];
    const annotations: Annotation[] = [];
    for (const m of body.measurements) {
      const candidates = breakpointsFor(standard.id, antibiogram.family_id, m.antibiotic_id);
      const bp = m.breakpoint_id === null
        ? pickBreakpoint(candidates, antibioticById.get(m.antibiotic_id)!.name, isolateOf(antibiogram.family_id, antibiogram.genus, antibiogram.species, antibiogram.indication))
        : candidates.find((b) => b.id === m.breakpoint_id);
      if (bp === undefined) throw invalid("Breakpoint does not apply");
      const diameter = diameterMm(m.halo_r, scale);
      const category = m.category && CATEGORIES.includes(m.category) ? m.category : categorise(diameter, bp, standard);
      measurements.push({ antibiotic_id: m.antibiotic_id, breakpoint_id: bp?.id ?? null, standard_id: standard.id,
        disk_cx: m.disk.cx, disk_cy: m.disk.cy, disk_r: m.disk.r, halo_r: m.halo_r, diameter_mm: diameter, category,
        microcolonies: m.microcolonies, interpretation: m.interpretation.slice(0, 1000), blank_disk: !!m.blank_disk,
        ...(!m.blank_disk && /^[\d.-]{1,10}$/.test(m.printed_content ?? "") ? { printed_content: m.printed_content! } : {}) });
      annotations.push({ disk: m.disk, halo_r: m.halo_r, code: antibioticById.get(m.antibiotic_id)!.code, category,
        s_r: bp?.susceptible ? (bp.susceptible * scale) / 2 : null, r_r: bp?.resistant ? (bp.resistant * scale) / 2 : null });
    }

    // Learn the confirmed disk codes (at most N templates per antibiotic); a blank disk has no code to learn.
    const counts = new Map<number, number>();
    for (const t of await db.getAll<TemplateRec>("templates")) counts.set(t.antibiotic_id, (counts.get(t.antibiotic_id) ?? 0) + 1);
    const learn: { antibioticId: number; disk: Circle }[] = [];
    for (const m of body.measurements) {
      const n = counts.get(m.antibiotic_id) ?? 0;
      if (m.blank_disk || n >= TEMPLATES_PER_ANTIBIOTIC) continue;
      counts.set(m.antibiotic_id, n + 1);
      learn.push({ antibioticId: m.antibiotic_id, disk: m.disk });
    }

    const out = await call("finish", { uploadId: body.upload_id, annotations, learn });

    const plateId = await db.write(["antibiograms", "plates", "blobs", "templates"], async (tx) => {
      const antibiogramId: number = antibiogram.id ?? await db.put<number>(tx, "antibiograms", antibiogram);
      const imageKey = newKey(), annotatedKey = newKey();
      await db.put(tx, "blobs", out.image, imageKey);
      await db.put(tx, "blobs", out.annotated, annotatedKey);
      for (const l of out.letters) {
        const key = newKey();
        await db.put(tx, "blobs", l.blob, key);
        await db.put(tx, "templates", { antibiotic_id: l.antibioticId, blob_key: key } satisfies TemplateRec);
      }
      const plate: Omit<PlateRec, "id"> = {
        antibiogram_id: antibiogramId, experiment_id: antibiogram.experiment_id, original_filename: upload.filename,
        disk_mm: body.disk_mm, px_per_mm: scale, created_at: now(), image_key: imageKey, annotated_key: annotatedKey,
        measurements,
      };
      return db.put(tx, "plates", withLabel(plate, "bio_replicate", body.bio_replicate, REPLICATE_MAX));
    });
    URL.revokeObjectURL(upload.original);
    URL.revokeObjectURL(upload.working);
    uploads.delete(body.upload_id);
    return localApi.plate(plateId);
  },

  // ---------------------------------------------------------------- backup
  async exportBackup(): Promise<Download> {
    const blob = await backupBlob();
    return { url: URL.createObjectURL(blob), filename: `antibiogramj-backup-${now().slice(0, 10)}${backupExtension(blob)}` };
  },

  /** Adds the experiments of a backup to the current data (never overwrites). Returns how many were added. */
  importBackup: async (file) => (await importBackupFile(file)).count,
};

// ------------------------------------------------- Google Drive sync (cloud.ts)

/** An experiment with its records, in the order of their ids. */
export interface StoredExperiment { experiment: ExperimentRec; antibiograms: AntibiogramRec[]; plates: PlateRec[] }

async function readExperiment(tx: IDBTransaction, id: number): Promise<StoredExperiment | null> {
  const experiment = await db.txGet<ExperimentRec>(tx, "experiments", id);
  if (!experiment) return null;
  const byId = (a: { id: number }, b: { id: number }) => a.id - b.id;
  const antibiograms = (await db.txGetAll<AntibiogramRec>(tx, "antibiograms", "experiment_id", id)).sort(byId);
  const plates: PlateRec[] = [];
  for (const a of antibiograms) plates.push(...await db.txGetAll<PlateRec>(tx, "plates", "antibiogram_id", a.id));
  return { experiment, antibiograms, plates: plates.sort(byId) };
}

/** Throws (which aborts the transaction) if the experiment is not exactly the expected one any more. */
async function assertUnchanged(tx: IDBTransaction, expected: StoredExperiment) {
  const byId = (a: { id: number }, b: { id: number }) => a.id - b.id;
  const text = (e: StoredExperiment | null) =>
    e && JSON.stringify([e.experiment, [...e.antibiograms].sort(byId), [...e.plates].sort(byId)]);
  if (text(await readExperiment(tx, expected.experiment.id)) !== text(expected)) throw new LocalChangedError();
}

/** Deletes an experiment with its plates, unless it is no longer as ``expected``. */
export async function removeExperiment(id: number, expected?: StoredExperiment): Promise<void> {
  await db.write(["experiments", "antibiograms", "plates", "blobs"], async (tx) => {
    if (expected) await assertUnchanged(tx, expected);
    for (const a of await db.txGetAll<AntibiogramRec>(tx, "antibiograms", "experiment_id", id)) {
      await deletePlates(tx, await db.txGetAll<PlateRec>(tx, "plates", "antibiogram_id", a.id));
      await db.del(tx, "antibiograms", a.id);
    }
    await db.del(tx, "experiments", id);
  });
}

/**
 * Adds the experiments of a backup to the current data (never overwrites). ``kept`` are the uids of the
 * experiments added with their own identity (not as copies of an experiment already in this browser).
 * With ``replace`` (Drive sync), the experiment with that local id is replaced by the one of a backup of one
 * experiment, keeping its id, unless it is no longer as ``expected`` (LocalChangedError, nothing is written).
 * ``stored`` are the added experiments as they were written.
 */
export async function importBackupFile(file: Blob, replace?: number, expected?: StoredExperiment):
  Promise<{ count: number; kept: string[]; stored: StoredExperiment[] }> {
  let opened: OpenBackup<BackupRecords>;
  const blobs = new Map<string, Blob>(); // handles: the images stay in the file until they are stored
  try {
    opened = await openBackup(file);
    // Every image is checked before anything is written.
    for (const key of opened.keys) blobs.set(key, await opened.image(key));
  } catch (e) {
    throw invalid((e as Error).message);
  }
  const backup = opened.records;

  // Custom antibiotics of the backup: the same one in this browser (same identity, otherwise same name, class and
  // disk content), or a new one with ids of this browser. Their ids and breakpoint ids are mapped.
  await ensureCustom();
  const localCustom = [...customById.values()];
  const next = nextCustomIds(localCustom);
  const newCustom: CustomAntibioticRec[] = [];
  const antibioticMap = new Map<number, number>(), breakpointMap = new Map<number, number | null>();
  for (const c of backup.custom_antibiotics ?? []) {
    if (!(c.id >= CUSTOM_ID_BASE) || !c.name || !Array.isArray(c.breakpoints)) throw invalid("The backup has an invalid custom antibiotic");
    const same = (l: CustomAntibioticRec) => l.name.toLowerCase() === c.name.toLowerCase()
      && l.drug_class.toLowerCase() === c.drug_class.toLowerCase() && l.disk_content === c.disk_content;
    let local = localCustom.find((l) => c.uid && l.uid === c.uid) ?? localCustom.find(same);
    if (!local) {
      try {
        local = customRec({ ...c, breakpoints: c.breakpoints }, next.antibiotic(), c.uid || newKey(), [], next.breakpoint);
      } catch (e) {
        throw invalid(`The backup has an invalid custom antibiotic: ${(e as Error).message}`);
      }
      localCustom.push(local);
      newCustom.push(local);
    }
    antibioticMap.set(c.id, local.id);
    for (const b of c.breakpoints) breakpointMap.set(b.id, local.breakpoints.find((x) => x.family_id === b.family_id)?.id ?? null);
  }
  const knownAntibiotic = (id: number) => (id >= CUSTOM_ID_BASE ? antibioticMap.has(id) : antibioticById.has(id) && !customById.has(id));
  for (const p of backup.plates) {
    for (const m of p.measurements) {
      if (!knownAntibiotic(m.antibiotic_id) || !standardById.has(m.standard_id)
        || (m.original_standard_id != null && !standardById.has(m.original_standard_id))) throw invalid("The backup uses an unknown catalogue");
    }
  }
  const mapMeasurement = (m: MeasurementRec): MeasurementRec => (m.antibiotic_id < CUSTOM_ID_BASE ? m : {
    ...m, antibiotic_id: antibioticMap.get(m.antibiotic_id)!,
    breakpoint_id: m.breakpoint_id === null ? null : breakpointMap.get(m.breakpoint_id) ?? null,
  });

  const existingTemplates = await db.getAll<TemplateRec>("templates");
  const kept: string[] = [];
  const uids = new Set((await db.getAll<ExperimentRec>("experiments")).filter((e) => e.id !== replace).map((e) => e.uid));
  if (replace !== undefined && backup.experiments.length !== 1) throw invalid("The file is not the backup of one experiment");
  const counts = new Map<number, number>();
  for (const t of existingTemplates) counts.set(t.antibiotic_id, (counts.get(t.antibiotic_id) ?? 0) + 1);

  const stored = await db.write(["experiments", "antibiograms", "plates", "blobs", "templates", "custom_antibiotics"], async (tx) => {
    if (replace !== undefined && expected) await assertUnchanged(tx, expected);
    for (const c of newCustom) await db.put(tx, "custom_antibiotics", c);
    const expIds = new Map<number, number>(), abgIds = new Map<number, number>();
    const putBlob = async (key: string) => {
      const blob = blobs.get(key), newBlobKey = newKey();
      // An image that was already lost when the backup was made: the plate keeps its measurements. It never
      // replaces an experiment of this browser, which may have the image.
      if (!blob && replace !== undefined) throw invalid("The backup is incomplete");
      if (blob) await db.put(tx, "blobs", blob, newBlobKey);
      return newBlobKey;
    };
    if (replace !== undefined) {
      for (const a of await db.txGetAll<AntibiogramRec>(tx, "antibiograms", "experiment_id", replace)) {
        await deletePlates(tx, await db.txGetAll<PlateRec>(tx, "plates", "antibiogram_id", a.id));
        await db.del(tx, "antibiograms", a.id);
      }
    }
    // An experiment already in this browser is added as a copy, with an identity of its own.
    for (const { id, ...e } of backup.experiments) {
      const uid = e.uid && !uids.has(e.uid) ? e.uid : newKey();
      if (uid === e.uid) kept.push(uid);
      uids.add(uid);
      expIds.set(id, await db.put(tx, "experiments", replace !== undefined ? { ...e, uid, id: replace } : { ...e, uid }));
    }
    for (const { id, ...a } of backup.antibiograms) {
      const experimentId = expIds.get(a.experiment_id);
      if (experimentId !== undefined) abgIds.set(id, await db.put(tx, "antibiograms", { ...a, experiment_id: experimentId }));
    }
    for (const { id: _id, ...p } of backup.plates) {
      const antibiogramId = abgIds.get(p.antibiogram_id);
      if (antibiogramId === undefined) continue;
      await db.put(tx, "plates", { ...p, measurements: p.measurements.map(mapMeasurement), antibiogram_id: antibiogramId, experiment_id: expIds.get(p.experiment_id)!,
        image_key: await putBlob(p.image_key), annotated_key: await putBlob(p.annotated_key) });
    }
    for (const t of backup.templates) {
      const antibioticId = t.antibiotic_id >= CUSTOM_ID_BASE ? antibioticMap.get(t.antibiotic_id) : t.antibiotic_id;
      if (!blobs.has(t.blob_key) || antibioticId === undefined || !knownAntibiotic(t.antibiotic_id) || (counts.get(antibioticId) ?? 0) >= TEMPLATES_PER_ANTIBIOTIC) continue;
      counts.set(antibioticId, (counts.get(antibioticId) ?? 0) + 1);
      await db.put(tx, "templates", { antibiotic_id: antibioticId, blob_key: await putBlob(t.blob_key) });
    }
    return Promise.all([...expIds.values()].map((id) => readExperiment(tx, id))) as Promise<StoredExperiment[]>;
  });
  templatesReady = null; // reload with the imported templates
  forgetCustom();
  return { count: backup.experiments.length, kept, stored };
}

/** The backup file of the given experiments (all of them, with the learned templates, when omitted). */
export async function backupBlob(experimentIds?: number[]): Promise<Blob> {
  const only = experimentIds && new Set(experimentIds);
  // Give an identity to experiments created before uids existed, so that copies made from this file are related.
  await ensureUids();
  const [allExperiments, allAntibiograms, allPlates, allTemplates] = await Promise.all([
    db.getAll<ExperimentRec>("experiments"), db.getAll<AntibiogramRec>("antibiograms"),
    db.getAll<PlateRec>("plates"), db.getAll<TemplateRec>("templates")]);
  const experiments = only ? allExperiments.filter((e) => only.has(e.id)) : allExperiments;
  const antibiograms = only ? allAntibiograms.filter((a) => only.has(a.experiment_id)) : allAntibiograms;
  const plates = only ? allPlates.filter((p) => only.has(p.experiment_id)) : allPlates;
  const templates = only ? [] : allTemplates;
  await ensureCustom();
  const used = new Set(plates.flatMap((p) => p.measurements.map((m) => m.antibiotic_id)));
  const custom = [...customById.values()].filter((c) => !only || used.has(c.id));
  const keys = [...plates.flatMap((p) => [p.image_key, p.annotated_key]), ...templates.map((t) => t.blob_key)];
  const records: BackupRecords = { exported_at: now(), experiments, antibiograms, plates, templates, custom_antibiotics: custom };
  return writeBackup(records, keys, (key) => db.get<Blob>("blobs", key), { zip: !only });
}

async function ensureUids() {
  const missing = (await db.getAll<ExperimentRec>("experiments")).filter((e) => !e.uid);
  if (missing.length) {
    await db.write(["experiments"], async (tx) => {
      for (const e of missing) await db.put(tx, "experiments", { ...e, uid: newKey() });
    });
  }
}

/** Every experiment with its records (for the content hashes of the Drive sync, see sync.ts). */
export async function experimentRecords(): Promise<{ experiment: ExperimentRec & { uid: string }; antibiograms: AntibiogramRec[]; plates: PlateRec[] }[]> {
  await ensureUids();
  const [experiments, antibiograms, plates] = await Promise.all([
    db.getAll<ExperimentRec>("experiments"), db.getAll<AntibiogramRec>("antibiograms"), db.getAll<PlateRec>("plates")]);
  return experiments.map((e) => ({
    experiment: e as ExperimentRec & { uid: string },
    antibiograms: antibiograms.filter((a) => a.experiment_id === e.id), plates: plates.filter((p) => p.experiment_id === e.id),
  }));
}

/** Makes an experiment a different one (new uid, and name): the Drive sync keeps conflicting versions this way. */
export async function renewExperimentUid(id: number, name: string): Promise<void> {
  await db.write(["experiments"], async (tx) => {
    const e = await db.txGet<ExperimentRec>(tx, "experiments", id);
    if (!e) throw notFound();
    await db.put(tx, "experiments", { ...e, uid: newKey(), name: name.slice(0, 100) });
  });
}

/** The stable identity of an experiment (assigned now to experiments created before it existed). */
export async function experimentUid(id: number): Promise<{ uid: string; name: string }> {
  return db.write(["experiments"], async (tx) => {
    const e = await db.txGet<ExperimentRec>(tx, "experiments", id);
    if (!e) throw notFound();
    if (!e.uid) await db.put(tx, "experiments", { ...e, uid: newKey() });
    const saved = (await db.txGet<ExperimentRec>(tx, "experiments", id))!;
    return { uid: saved.uid!, name: saved.name };
  });
}

/** Experiments in this browser by uid (to tell which experiments of a backup are already here). */
export async function experimentUids(): Promise<Map<string, number>> {
  const all = await db.getAll<ExperimentRec>("experiments");
  return new Map(all.filter((e) => e.uid).map((e) => [e.uid!, e.id]));
}

export default localApi;
