// API used by the pages. Two implementations, chosen at build time:
//  * server  (default)        -> http.ts: FastAPI backend, httpOnly-cookie authentication
//  * browser (--mode browser) -> browser/localApi.ts: everything runs in the user's browser
//    (OpenCV.js in a Web Worker, data in IndexedDB)

export interface User { id: number; email: string; name: string; lab: string; city: string; country: string }
export interface Standard {
  id: number; name: string; version: string; valid_from: string | null;
  susceptible_op: ">=" | ">"; resistant_op: "<" | "<="; is_default: boolean;
}
export interface Family { id: number; name: string }
export interface Antibiotic {
  id: number; name: string; drug_class: string; disk_content: string; code: string;
  /** Defined by the user (custom antibiotic, ids from CUSTOM_ID_BASE) with breakpoints of the lab. */
  custom?: boolean;
}
export interface Breakpoint {
  /** standard_id null: breakpoint of a custom antibiotic, applied with the S/R operators of the experiment's
   *  standard; family_id null: custom breakpoint for all bacteria families. */
  id: number; standard_id: number | null; family_id: number | null; antibiotic_id: number; case: string;
  available: boolean; susceptible: number | null; resistant: number | null; comments: string;
  custom?: boolean;
}

/** First id of the antibiotics and breakpoints defined by users (catalogue ids are below; same as the backend). */
export const CUSTOM_ID_BASE = 1_000_000;

export interface CustomBreakpointIn { family_id: number | null; susceptible: number | null; resistant: number | null; comments: string }
export interface CustomAntibioticIn {
  name: string; code: string; disk_content: string; drug_class: string; breakpoints: CustomBreakpointIn[];
}
export interface CustomAntibiotic extends Antibiotic {
  breakpoints: Breakpoint[];
  /** Measurements that use it (it cannot be deleted while used). */
  measurements: number;
}
export interface Circle { cx: number; cy: number; r: number }

export interface Measurement {
  id: number; antibiotic: Antibiotic; breakpoint: Breakpoint | null; standard_id: number;
  disk_cx: number; disk_cy: number; disk_r: number; halo_r: number; diameter_mm: number;
  category: string; microcolonies: boolean; interpretation: string;
  /** Blank disk impregnated by the lab with the antibiotic (chosen by hand, not identified). */
  blank_disk?: boolean;
  /** Content printed on the disk ("30" on a CTX 30), when it was read; it may not be that of ``antibiotic``. */
  printed_content?: string | null;
  /** Set on the measurements of a reinterpretation: the first interpretation (standard, category, set by hand). */
  original_standard_id?: number | null; original_category?: string | null; original_overridden?: boolean | null;
  /** Reinterpretations: case of the breakpoint used before, when the new standard has no breakpoint for it (to check). */
  previous_case?: string | null;
}
export interface Plate {
  id: number; antibiogram_id: number; experiment_id: number; original_filename: string; disk_mm: number; px_per_mm: number;
  created_at: string; measurements: Measurement[];
  /** When it was last corrected (pages/EditPlatePage.tsx). */
  edited_at?: string | null;
  /** Biological replicate, an independent culture (design.ts); "" or absent when not given. */
  bio_replicate?: string;
}
export interface Antibiogram {
  id: number; experiment_id: number; family: Family; genus: string; species: string; strain: string;
  sample: string; comments: string; created_at: string; plates: Plate[];
  /** Results of supplementary tests used by the expert system (see expertRules.ts), e.g. {"d_test": "positive"}. */
  supplementary_tests: Record<string, string>;
  /** EUCAST QC strain (e.g. "ATCC 25922", see qc.ts) or "" for a clinical isolate. */
  qc_strain: string;
  /** What the isolate is from (indication.ts); "" when not given. */
  indication?: string;
  /** "2026-12-23" and id of specimens.ts; "" when not given. */
  specimen_date?: string; specimen_type?: string;
  /** Treatment, mutant... that makes a group with the strain (design.ts); "" or absent when not given. */
  condition?: string;
}
export interface ExperimentSummary {
  id: number; name: string; comments: string; standard_id: number; created_at: string;
  /** "<name> (<standard> <version>)" of the experiment this one reinterprets with another standard. */
  reinterpreted_from?: string | null;
  antibiogram_count: number; plate_count: number;
}
export interface ExperimentDetail extends Omit<ExperimentSummary, "antibiogram_count" | "plate_count"> {
  standard: Standard; antibiograms: Antibiogram[];
}

export interface QualityMetrics {
  plate_found: boolean; plate_diameter_px: number | null; plate_fraction: number | null;
  outside_fraction: number; sharpness: number; glare_fraction: number; width: number; height: number;
}
/** Photo quality checks of the upload: warning codes (texts in components/PhotoQuality.tsx). */
export interface PhotoQuality { warnings: string[]; metrics: QualityMetrics }
export interface UploadResult { upload_id: string; width: number; height: number; plate: Circle | null; quality: PhotoQuality }
export interface HaloResult {
  /** review: the edge of the zone is not clear; near_breakpoint: susceptible by less than 3 mm with breakpoint_id. In both
   *  cases the user must adjust or confirm the zone (the screens use zoneDoubt, as the breakpoint may change). */
  halo_r: number; diameter_mm: number; review: boolean; near_breakpoint: boolean; breakpoints: Breakpoint[]; breakpoint_id: number | null; category: string;
}
export interface BacteriaIn {
  family_id: number; genus: string; species: string; strain: string; sample: string; comments: string; qc_strain: string;
  indication?: string; specimen_date?: string; specimen_type?: string; condition?: string;
}
export interface AntibiogramUpdate {
  genus: string; species: string; strain: string; sample: string; comments: string;
  supplementary_tests: Record<string, string>; qc_strain: string; indication?: string;
  specimen_date?: string; specimen_type?: string; condition?: string;
}
/** Conditions and biological replicates of an experiment ("" removes them); those not listed do not change. */
export interface DesignUpdate {
  antibiograms: { id: number; condition: string }[]; plates: { id: number; bio_replicate: string }[];
}
export interface MeasurementIn {
  antibiotic_id: number; breakpoint_id: number | null; disk: Circle; halo_r: number;
  category: string | null; microcolonies: boolean; interpretation: string; blank_disk?: boolean;
  printed_content?: string | null;
}

/** ``id``: the measurement of the plate it corrects (absent: a disk that was missing). */
export interface MeasurementEdit extends MeasurementIn { id?: number }

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export interface Download { url: string; filename: string }

/** Antibiotic of one disk (backend/app/identify.py): OCR of the printed code, templates as fallback. */
export interface Identification {
  antibiotic_id: number | null;
  score: number;                          // template matches (0: no template recognised it)
  source?: "ocr" | "template" | null;
  review?: boolean;                       // not read with enough confidence: to be checked
  confidence?: number | null;             // OCR log-likelihood ratio, 0 = perfect
  code_read?: string | null;
  text_read?: string | null;
  no_reader?: boolean;                    // browser: the text reader could not be loaded, templates only
  /** ``other_content``: disk content of the catalogue antibiotic when it is not the printed one ("5" for a CTX 30 disk). */
  suggestions?: { antibiotic_id: number; code: string; confidence: number; other_content?: string | null }[];
}

export interface Api {
  me(): Promise<User>;
  login(email: string, password: string): Promise<User>;
  register(data: { email: string; password: string; name: string; lab: string; city: string; country: string }): Promise<User>;
  logout(): Promise<void>;

  standards(): Promise<Standard[]>;
  families(): Promise<Family[]>;
  antibiotics(): Promise<Antibiotic[]>;

  /** Antibiotics defined by the user with their own breakpoints (see pages/AntibioticsPage.tsx). */
  customAntibiotics(): Promise<CustomAntibiotic[]>;
  createCustomAntibiotic(data: CustomAntibioticIn): Promise<CustomAntibiotic>;
  updateCustomAntibiotic(id: number, data: CustomAntibioticIn): Promise<CustomAntibiotic>;
  deleteCustomAntibiotic(id: number): Promise<void>;
  /** Creates them, or updates those with the same name and disk content. */
  importCustomAntibiotics(items: CustomAntibioticIn[]): Promise<{ created: number; updated: number }>;

  experiments(): Promise<ExperimentSummary[]>;
  experiment(id: number): Promise<ExperimentDetail>;
  createExperiment(data: { name: string; comments: string; standard_id: number | null }): Promise<ExperimentSummary>;
  deleteExperiment(id: number): Promise<void>;
  deleteAntibiogram(id: number): Promise<void>;
  updateAntibiogram(id: number, data: AntibiogramUpdate): Promise<void>;
  /** All or nothing: rejected if any of them is not of the experiment. */
  updateDesign(experimentId: number, data: DesignUpdate): Promise<void>;
  plate(id: number): Promise<Plate>;
  deletePlate(id: number): Promise<void>;
  /** ``version``: the plate's edited_at, so that the browser does not show the image it had before a correction. */
  plateImage(id: number, annotated: boolean, version?: string | null): Promise<string>;
  /** Zones and breakpoints for disks of a saved plate (nothing is stored). ``measure`` false: only the breakpoints,
   *  with the disk itself as the zone. */
  plateHalos(id: number, data: { disks: Circle[]; antibiotic_ids: number[]; measure?: boolean }): Promise<{ px_per_mm: number; results: HaloResult[] }>;
  /** Corrects a saved plate. A null breakpoint means none; a null category, the automatic one. */
  updatePlate(id: number, data: { disk_mm: number; measurements: MeasurementEdit[] }): Promise<Plate>;
  exportExperiment(id: number, name: string): Promise<Download>;
  /** Copy of the experiment with the measured diameters categorised with another standard (the original is kept). */
  reinterpretExperiment(id: number, data: { standard_id: number; name: string | null }): Promise<ExperimentSummary>;

  upload(file: File): Promise<UploadResult>;
  uploadImage(id: string, stage: "original" | "working", version?: number): Promise<string>;
  /** Rotate the uploaded image by quarter turns clockwise (negative: anticlockwise), before cropping. */
  rotate(id: string, turns: number): Promise<{ width: number; height: number }>;
  process(id: string, crop: Circle | null, autoContrast: boolean): Promise<{ width: number; height: number }>;
  detectDisks(id: string): Promise<{ disks: Circle[] }>;
  identify(id: string, disks: Circle[], context?: { family_id: number; standard_id: number }): Promise<{ results: Identification[] }>;
  halos(id: string, data: { disks: Circle[]; antibiotic_ids: number[]; family_id: number; standard_id: number; genus: string; species: string; indication?: string; disk_mm: number }):
    Promise<{ px_per_mm: number; results: HaloResult[] }>;
  savePlate(data: {
    upload_id: string; antibiogram_id: number | null; experiment_id: number | null;
    bacteria: BacteriaIn | null; disk_mm: number; measurements: MeasurementIn[]; bio_replicate?: string;
  }): Promise<Plate>;

  /** Browser mode only: all data as one file, and restoring it. */
  exportBackup?(): Promise<Download>;
  importBackup?(file: File): Promise<number>;
}

export const MODE: "server" | "browser" = import.meta.env.VITE_BACKEND === "browser" ? "browser" : "server";

// "virtual:api-impl" is resolved in vite.config.ts to http.ts or browser/localApi.ts,
// so each build contains only its own implementation.
const implementation: Promise<Api> = import("virtual:api-impl").then((m) => m.default);

/** Every method waits for the implementation module (loaded lazily, so only one is bundled). */
export const api = new Proxy({} as Required<Api>, {
  get: (_, key: string) => async (...args: unknown[]) => {
    const impl = (await implementation) as unknown as Record<string, (...a: unknown[]) => unknown>;
    if (!impl[key]) throw new Error(`${key} is not available in ${MODE} mode`);
    return impl[key](...args);
  },
});

/** Trigger the download of a URL (object URL or same-origin link). */
export function download({ url, filename }: Download): void {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export { categorise, changedCase, nearBreakpoint, NEAR_BREAKPOINT_MM, roundMm, setByHand } from "./interpretation";

export const CATEGORIES = ["Susceptible", "Intermediate", "Resistant", "Not available"];

/**
 * Since 2019 (v 9.0) EUCAST defines I as "Susceptible, increased exposure". The category is stored as
 * "Intermediate" (the value of the desktop application and of CLSI) and shown with the meaning of the standard.
 */
export function increasedExposure(standard: Pick<Standard, "name" | "valid_from"> | null | undefined): boolean {
  return !!standard && standard.name.toUpperCase() === "EUCAST" && (standard.valid_from ?? "") >= "2019-01-01";
}

export function categoryLabel(category: string, standard: Pick<Standard, "name" | "valid_from"> | null | undefined): string {
  return category === "Intermediate" && increasedExposure(standard) ? "Susceptible, increased exposure" : category;
}

// Names the standards adopted later (EUCAST and CLSI since 2019) for groups stored with their original names,
// which every standard shares. Same as backend/app/standards.py::family_label.
const RENAMED_FAMILIES: [string, string][] = [["Enterobacteriaceae", "Enterobacterales"], ["Clostridium difficile", "Clostridioides difficile"]];

export function familyLabel(name: string, standard: Pick<Standard, "valid_from"> | null | undefined): string {
  if ((standard?.valid_from ?? "") < "2019-01-01") return name;
  return RENAMED_FAMILIES.reduce((n, [old, renamed]) => n.replace(old, renamed), name);
}

export function standardLabel(standard: Pick<Standard, "name" | "version"> | null | undefined): string {
  return standard ? `${standard.name} ${standard.version}` : "unknown standard";
}

export const CUSTOM_BREAKPOINTS_LABEL = "Custom breakpoints (lab-defined, not EUCAST/CLSI)";

/** Where the interpretation of a result comes from: the standard, or the lab's breakpoints of a custom antibiotic. */
export function interpretationSource(m: Pick<Measurement, "antibiotic">, standard: Pick<Standard, "name" | "version"> | null | undefined): string {
  return m.antibiotic.custom ? CUSTOM_BREAKPOINTS_LABEL : standardLabel(standard);
}

/** "Enterobacterales" or "All families" for the breakpoints of custom antibiotics. */
export function breakpointFamily(b: Pick<Breakpoint, "family_id">, families: Family[], standard: Pick<Standard, "valid_from"> | null | undefined): string {
  if (b.family_id === null) return "All families";
  const f = families.find((x) => x.id === b.family_id);
  return f ? familyLabel(f.name, standard) : `Family ${b.family_id}`;
}

/** How many measurements of each antibiotic there are (the same antibiotic may be on several disks). */
export function antibioticCounts(measurements: Pick<Measurement, "antibiotic">[]): Map<number, number> {
  const counts = new Map<number, number>();
  for (const m of measurements) counts.set(m.antibiotic.id, (counts.get(m.antibiotic.id) ?? 0) + 1);
  return counts;
}

export function bacteriaLabel(a: Pick<Antibiogram, "genus" | "species" | "strain" | "sample">): string {
  const name = [a.genus, a.species].filter(Boolean).join(" ") || "Unnamed organism";
  const extra = [a.strain && `strain ${a.strain}`, a.sample && `sample ${a.sample}`].filter(Boolean).join(", ");
  return extra ? `${name} (${extra})` : name;
}
