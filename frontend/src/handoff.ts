// Hand-off of a photo to the "Add plate" wizard from the inbox (Google Drive or the local import queue), and a
// notification when a plate has been saved (used by the Google Drive auto-save). No browser-only dependencies.
import type { BacteriaIn } from "./api";

/** Where a photo came from, to mark it as processed when its plate is saved. Plain data: it is kept in the draft. */
export type PhotoSource = { kind: "drive"; item: unknown } | { kind: "local"; id: string };

export interface Handoff {
  file: File;
  bacteria: Partial<BacteriaIn>;
  /** Shown in the wizard, e.g. "Photo from the Google Drive inbox (taken 12/11/2026 on Android phone)". */
  label: string;
  source: PhotoSource;
}

let pending: Handoff | null = null;

export function setHandoff(h: Handoff) { pending = h; }

/** The photo waiting for the wizard (kept until the plate is saved or another photo is handed off). */
export const currentHandoff = (): Handoff | null => pending;
export function clearHandoff(h: Handoff) { if (pending === h) pending = null; }

let markDone: (s: PhotoSource) => Promise<void> = async () => undefined;
/** Set by cloud.ts (browser version); must not throw. */
export function onPhotoDone(fn: typeof markDone) { markDone = fn; }
/** The plate of the photo was saved. */
export const photoDone = (s: PhotoSource) => markDone(s);

const saved = new Set<(experimentId: number) => void>();
export function onPlateSaved(fn: (experimentId: number) => void) {
  saved.add(fn);
  return () => { saved.delete(fn); };
}
export function plateSaved(experimentId: number) { saved.forEach((fn) => fn(experimentId)); }
