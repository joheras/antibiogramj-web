// The files of backups and of the Drive sync. Two formats with the same records:
//  * ZIP (version 2): backup.json with the records and one file per image. Written and read in parts, so its size is
//    not limited by the memory. Always used for the backup of everything.
//  * JSON (version 1): a single text with the images inside (base64). A browser cannot hold a text of more than about
//    512 MB (some 120 plates), so it is only used for files of few images: one experiment sent to Google Drive, which
//    computers with an older version of the app can still read.
// No DOM: scripts/test-backup.mts runs it in Node.
import { isZip, readZip, writeZip, ZipError, type ZipEntry } from "./zip.ts";

/** Total size of the images from which a file of one experiment is a ZIP. */
export const MAX_JSON_BYTES = 100e6;
export const ZIP_TYPE = "application/zip";
/** Extension of a backup file, by its content. */
export const backupExtension = (b: Blob) => (b.type === ZIP_TYPE ? ".antibiogramj.zip" : ".antibiogramj.json");

const NOT_A_BACKUP = "The file is not an AntibiogramJ backup";
const FORMAT = "antibiogramj-backup";

/** An opened backup: its records, and its images one by one. */
export interface OpenBackup<T> { records: T; keys: string[]; image(key: string): Promise<Blob> }

interface Head { format: string; version: number }

export async function toDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${blob.type || "image/png"};base64,${btoa(s)}`;
}

async function fromDataUrl(url: unknown): Promise<Blob> {
  if (typeof url !== "string" || !url.startsWith("data:image/")) throw new Error("Invalid image in the backup file");
  return (await fetch(url)).blob();
}

/** The file of a backup. ``image`` gives the images one at a time (undefined if one is missing). */
export async function writeBackup(records: object, keys: string[], image: (key: string) => Promise<Blob | undefined>,
  opts: { zip: boolean; maxJson?: number }): Promise<Blob> {
  const images = new Map<string, Blob>(); // handles: the browser keeps the content on disk
  let total = 0;
  for (const key of keys) {
    const b = await image(key);
    if (b) { images.set(key, b); total += b.size; }
  }
  if (!opts.zip && total <= (opts.maxJson ?? MAX_JSON_BYTES)) {
    const blobs: Record<string, string> = {};
    for (const [key, b] of images) blobs[key] = await toDataUrl(b);
    return new Blob([JSON.stringify({ format: FORMAT, version: 1, ...records, blobs })], { type: "application/json" });
  }
  const files: Record<string, { path: string; type: string }> = {};
  const entries: ZipEntry[] = [];
  for (const [key, data] of images) {
    const type = data.type || "image/png";
    const path = `images/${String(entries.length + 1).padStart(5, "0")}.${type === "image/jpeg" ? "jpg" : "png"}`;
    files[key] = { path, type };
    entries.push({ name: path, data });
  }
  const head = new Blob([JSON.stringify({ format: FORMAT, version: 2, ...records, files })], { type: "application/json" });
  return writeZip([{ name: "backup.json", data: head }, ...entries]);
}

/** Opens a backup file of either format. Throws if it is not one, or if it is damaged. */
export async function openBackup<T>(file: Blob): Promise<OpenBackup<T>> {
  const parse = async (b: Blob, version: number): Promise<Head & Record<string, unknown>> => {
    let r: Head & Record<string, unknown>;
    try { r = JSON.parse(await b.text()); } catch { throw new Error(NOT_A_BACKUP); }
    if (r?.format !== FORMAT) throw new Error(NOT_A_BACKUP);
    if (r.version > version) throw new Error("The backup was made with a newer version of AntibiogramJ: reload the page to update it");
    if (r.version !== version || !["experiments", "antibiograms", "plates", "templates"].every((k) => Array.isArray(r[k]))) throw new Error(NOT_A_BACKUP);
    return r;
  };
  if (!await isZip(file)) {
    const { blobs, ...records } = await parse(file, 1);
    const all = (blobs ?? {}) as Record<string, string>;
    return { records: records as T, keys: Object.keys(all), image: (key) => fromDataUrl(all[key]) };
  }
  try {
    const zip = await readZip(file);
    const head = zip.get("backup.json");
    if (!head) throw new Error(NOT_A_BACKUP);
    const { files, ...records } = await parse(await head.read(), 2);
    const all = (files ?? {}) as Record<string, { path: string; type: string }>;
    return {
      records: records as T, keys: Object.keys(all),
      async image(key) {
        const { path, type } = all[key];
        if (!String(type).startsWith("image/")) throw new Error("Invalid image in the backup file");
        const f = zip.get(path);
        if (!f) throw new Error("The backup is incomplete");
        return f.read(type);
      },
    };
  } catch (e) {
    throw e instanceof ZipError ? new Error(`The backup cannot be restored. ${e.message}: copy or download it again`) : e;
  }
}
