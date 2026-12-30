// The analysis in progress in the "Add plate" wizard, kept in this browser (both builds) so that reloading or leaving
// the page does not lose it: the photo and the user's work, one per user and experiment. The images computed from the
// photo are not kept; the wizard computes them again. In its own IndexedDB database, apart from the experiments.
import type { BacteriaIn, Circle, Identification } from "./api";
import type { PhotoSource } from "./handoff";
import type { Choices, Disk, Reading } from "./wizardState";

/** The state of the wizard (see WizardPage.tsx for each field). */
export interface WizardState {
  step: number; target: "new" | number; bacteria: BacteriaIn; crop: Circle | null; autoContrast: boolean;
  turns: number; donePlates: Circle[]; disks: Disk[]; diskMm: number; antibioticIds: (number | null)[]; choices: Choices;
  idents: Identification[]; blankDisks: string[]; lastBlank: number | null; readings: Reading[]; pxPerMm: number;
  source: PhotoSource | null;
  bioReplicate?: string; // absent in drafts saved before it existed
}

export interface Draft {
  key: string;
  /** Creation date of the experiment: its number may be used again if the browser loses its database. */
  experiment: string;
  saved_at: number; state: WizardState;
}

const DB_NAME = "antibiogramj-draft";
const KEEP_MS = 30 * 24 * 3600_000;

export const draftKey = (userId: number, experimentId: number) => `${userId}/${experimentId}`;

let dbPromise: Promise<IDBDatabase> | null = null;
function open(): Promise<IDBDatabase> {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("drafts", { keyPath: "key" });
      req.result.createObjectStore("photos"); // by the key of the draft
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Cannot open the browser database"));
  }).catch((e) => { dbPromise = null; throw e; });
  return dbPromise;
}

let queue: Promise<unknown> = Promise.resolve();
/** One operation at a time, in the order they were asked for. */
function run<T>(fn: (drafts: IDBObjectStore, photos: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const p = queue.then(open).then((db) => new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction(["drafts", "photos"], "readwrite");
    const req = fn(tx.objectStore("drafts"), tx.objectStore("photos"));
    tx.oncomplete = () => resolve(req ? req.result : undefined);
    tx.onerror = tx.onabort = () => reject(tx.error ?? new Error("The draft could not be stored"));
  }));
  queue = p.catch(() => undefined);
  return p;
}

let storedPhoto: { key: string; file: File } | null = null; // the photo is written once, not at every change

export async function saveDraft(draft: Draft, file: File): Promise<void> {
  const known = storedPhoto?.key === draft.key && storedPhoto.file === file;
  await run((drafts, photos) => {
    drafts.put(draft);
    if (!known) photos.put(file, draft.key);
  });
  storedPhoto = { key: draft.key, file };
}

export async function dropDraft(key: string): Promise<void> {
  if (storedPhoto?.key === key) storedPhoto = null;
  await run((drafts, photos) => { drafts.delete(key); photos.delete(key); });
}

/** The draft of an experiment, or null. Drafts not touched for 30 days are deleted. */
export async function loadDraft(key: string, experiment: string): Promise<{ draft: Draft; file: File } | null> {
  const all = await run<Draft[]>((drafts) => drafts.getAll() as IDBRequest<Draft[]>) ?? [];
  for (const d of all) if (Date.now() - d.saved_at > KEEP_MS) await dropDraft(d.key);
  const draft = all.find((d) => d.key === key && d.experiment === experiment && Date.now() - d.saved_at <= KEEP_MS);
  if (!draft) return null;
  const file = await run<File>((_, photos) => photos.get(key) as IDBRequest<File>);
  return file ? { draft, file } : null;
}
