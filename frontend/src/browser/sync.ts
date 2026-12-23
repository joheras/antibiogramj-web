// Synchronisation of experiments through Google Drive (browser version). Each experiment is one file in
// AntibiogramJ/Sync, in a backup format (backupFile.ts), found by the experiment's uid (appProperties aj=sync, uid, hash).
// The same Google account sees the same files on every computer (scope drive.file: the files were created by the
// app); other people see them only when they are shared with them and opened with the Google Picker.
//
// Changes are detected with a hash of the experiment's content that does not depend on the local ids, so two
// browsers holding the same experiment agree without comparing images. Each browser remembers, per experiment,
// the hash both sides had at the last sync; then
//   * only one side changed           -> that side wins (upload, or replace the local experiment);
//   * both changed (or a read-only shared experiment was edited here) -> the Drive version wins in place and the
//     local version is kept as a separate "conflict copy" experiment (it syncs as a new experiment): nothing is lost;
//   * deleted here by the user and unchanged in Drive -> the file becomes a tombstone (small file, deleted=1) so that the other
//     computers delete it too; an experiment edited elsewhere is never deleted (the edit wins and it comes back);
//   * missing here but not deleted by the user (the browser lost its database) -> downloaded again.
// Drive has no conditional update, so two computers can upload at the same moment and the last one overwrites the
// other without knowing. Each file therefore carries the hashes of its previous versions (historyProps): when the
// version this browser synced is not among them, it was overwritten, and it is treated as a conflict (or, if the
// overwriting was a deletion, the experiment comes back).
// An experiment that is changed here while the sync runs is left alone until the next one (LocalChangedError).
// No imports of DOM or IndexedDB code: scripts/test-drive.mts runs it in Node with a fake Drive and a fake store.

import { backupExtension } from "./backupFile.ts";
import { DriveClient, DriveError, quote, type DriveFile } from "./drive.ts"; // with ".ts": also run by Node

// ------------------------------------------------------------------ content hash
type Rec = Record<string, unknown>;

/** The records of one experiment, as stored in the browser and in backup files. */
export interface ExperimentRecords { experiment: Rec; antibiograms: Rec[]; plates: Rec[] }

/** JSON with sorted keys and without undefined values (stable whatever the order of the fields). */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.entries(v as Rec).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, x]) => `${JSON.stringify(k)}:${stable(x)}`).join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

/** Fields that change when an experiment is copied to another browser (local ids and image keys). */
const LOCAL_FIELDS = new Set(["id", "experiment_id", "antibiogram_id", "image_key", "annotated_key"]);
const content = (r: Rec) => Object.fromEntries(Object.entries(r).filter(([k]) => !LOCAL_FIELDS.has(k)));
const byId = (a: Rec, b: Rec) => Number(a.id) - Number(b.id);

/**
 * SHA-256 of the content of an experiment, the same in every browser that holds it: records without local ids,
 * plates grouped under their antibiogram, in the order they were added. Images are not hashed: a plate's image
 * never changes without its record (a new plate gets new keys, date and measurements).
 */
export async function experimentHash(r: ExperimentRecords): Promise<string> {
  const canonical = {
    experiment: content(r.experiment),
    antibiograms: [...r.antibiograms].sort(byId).map((a) => ({
      ...content(a), plates: r.plates.filter((p) => p.antibiogram_id === a.id).sort(byId).map(content),
    })),
  };
  const bytes = new TextEncoder().encode(stable(canonical));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The hash of the (only) experiment of a backup file of one experiment. */
export function backupHash(backup: { experiments: Rec[]; antibiograms: Rec[]; plates: Rec[] }): Promise<string> {
  const experiment = backup.experiments[0];
  const antibiograms = backup.antibiograms.filter((a) => a.experiment_id === experiment.id);
  const ids = new Set(antibiograms.map((a) => a.id));
  return experimentHash({ experiment, antibiograms, plates: backup.plates.filter((p) => ids.has(p.antibiogram_id)) });
}

// ------------------------------------------------------------------ state and store
/** What both sides had at the last sync of an experiment (per browser and Google account). */
export interface SyncedRecord {
  /** The hash of the file in Drive at the last sync, and of the experiment here then (the same unless the file's
   * declared hash was not exact, e.g. written by another version of the app). */
  hash: string; fileId: string; local?: string;
  /** Kept in sync even when "sync all experiments" is off: shared by this user, or shared with them. */
  keep?: boolean;
}
export type SyncState = Record<string, SyncedRecord>;

export interface LocalExperiment { id: number; uid: string; name: string; hash: string }

/** The local experiment is not the one the sync decided about: it was changed or deleted meanwhile. */
export class LocalChangedError extends Error {
  constructor() { super("It was being changed here at the same time; it will be synced again."); }
}

/** The experiments of this browser (localApi.ts in the app, a fake in the tests). */
export interface LocalStore {
  list(): Promise<LocalExperiment[]>;
  /** The backup file of one experiment and the hash of what it contains. */
  export(id: number): Promise<{ blob: Blob; hash: string }>;
  /** Adds the experiment of a sync file, keeping its uid; resolves with its hash as stored here. */
  add(blob: Blob): Promise<string>;
  /** Replaces a local experiment by the version in a sync file (keeps the local id); resolves with its hash.
   *  Rejects with LocalChangedError, without writing, if the hash of the experiment is not ``expected`` any more. */
  replace(id: number, blob: Blob, expected: string): Promise<string>;
  /** Same check as ``replace``. */
  remove(id: number, expected: string): Promise<void>;
  /** Gives a local experiment a new uid and name: it becomes a different experiment (a copy). */
  detach(id: number, name: string): Promise<void>;
}

export type SyncEventKind =
  | "uploaded" | "downloaded" | "updated" | "deleted" | "deletedInDrive" | "restored" | "conflict" | "detached" | "unlinked";

export interface SyncEvent { kind: SyncEventKind; uid: string; name: string; copy?: string }

export interface SyncOptions {
  /** Readable name of this device, for the names of conflict copies. */
  device: string;
  /** Sync every experiment of this browser (otherwise only the ``keep`` ones and the ones shared with the user). */
  all: boolean;
  /** Sync only this experiment (and keep it in sync from now on). */
  only?: string;
  /** Files of other people that the user removed from this browser: they are not downloaded again. */
  ignored: Set<string>;
  /** Uids the user deleted in this browser (removed from the set once Drive knows, or when they come back). */
  deleted: Set<string>;
  now?: Date;
}

export interface SyncResult { events: SyncEvent[]; errors: { name: string; message: string }[] }

export interface SyncFileInfo { uid: string; name: string; hash: string; deleted: boolean }

export function syncInfo(f: DriveFile): SyncFileInfo | null {
  const p = f.appProperties;
  if (p?.aj !== "sync" || !p.uid) return null;
  return { uid: p.uid, name: p.name ?? f.name, hash: p.hash ?? "", deleted: p.deleted === "1" };
}

// ------------------------------------------------------------------ Drive side
/** appProperties allow 124 bytes per key and value. */
function short(s: string, bytes = 100): string {
  const enc = new TextEncoder();
  let out = s;
  while (enc.encode(out).length > bytes) out = out.slice(0, -1);
  return out;
}

const safeName = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "experiment";

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}h${p(d.getMinutes())}`;
}

/** Every sync file this app can see: the user's own and the ones shared with them and opened with the Picker. */
export function listSyncFiles(c: DriveClient, uid?: string): Promise<DriveFile[]> {
  return c.list(`appProperties has { key='aj' and value='sync' } and trashed = false${uid ? ` and appProperties has { key='uid' and value=${quote(uid)} }` : ""}`,
    "createdTime");
}

/** The versions a file went through, oldest first: the first 8 characters of their hashes, 15 in each property
 *  (Drive allows 124 bytes per property). The 150 latest are kept. */
const HISTORY_KEYS = ["v0", "v1", "v2", "v3", "v4", "v5", "v6", "v7", "v8", "v9"], PER_KEY = 15, CHARS = 8;

const historyProps = (versions: string[]) => {
  const text = versions.slice(-HISTORY_KEYS.length * PER_KEY).join("");
  return Object.fromEntries(HISTORY_KEYS.map((k, i) => [k, text.slice(i * PER_KEY * CHARS, (i + 1) * PER_KEY * CHARS)]));
};

/** The history of a file, or null if its current version was written by an app that does not keep it. */
function historyOf(f: DriveFile): string[] | null {
  const p = f.appProperties ?? {};
  if (p.vhash === undefined || p.vhash !== p.hash) return null;
  return HISTORY_KEYS.map((k) => p[k] ?? "").join("").match(new RegExp(`.{${CHARS}}`, "g")) ?? [];
}

/** Whether the file does not come from the version this browser synced: someone overwrote it without seeing it. */
function overwritten(f: DriveFile, synced: SyncedRecord): boolean {
  const h = historyOf(f);
  return h !== null && !h.includes(synced.hash.slice(0, CHARS));
}

/** The properties of a new version of a file; ``from``: the file it replaces, or the hash of a version before it. */
const props = (uid: string, name: string, hash: string, from?: DriveFile | string) => {
  const before = !from ? [] : typeof from === "string" ? [from.slice(0, CHARS)]
    : historyOf(from) ?? (from.appProperties?.hash ? [from.appProperties.hash.slice(0, CHARS)] : []);
  return { aj: "sync", uid, name: short(name), hash, deleted: "0", vhash: hash, ...historyProps(hash ? [...before, hash.slice(0, CHARS)] : before) };
};

const CHANGING = "It was being changed in Google Drive at the same time; it will be synced again.";

const fileName = (name: string, content: Blob) => `${safeName(name)}${backupExtension(content)}`;
const typeOf = (content: Blob) => content.type || "application/json";

/** Errors that stop the whole sync (the next attempt will retry everything). */
const fatal = (e: unknown) => e instanceof DriveError && ["auth", "offline", "rateLimit", "quota"].includes(e.kind);

/**
 * Brings this browser and Google Drive to the same experiments. ``state`` is updated in place (save it even
 * when this throws: it records what was already done).
 */
export async function syncExperiments(c: DriveClient, folder: string, store: LocalStore, state: SyncState,
  opts: SyncOptions): Promise<SyncResult> {
  const result: SyncResult = { events: [], errors: [] };
  // A conflict leaves a new local experiment (the copy): a second pass uploads it.
  for (let pass = 0; pass < 2; pass++) {
    const before = result.events.length;
    await syncPass(c, folder, store, state, opts, result);
    if (!opts.all || !result.events.slice(before).some((e) => e.kind === "conflict" || e.kind === "detached")) break;
  }
  return result;
}

async function syncPass(c: DriveClient, folder: string, store: LocalStore, state: SyncState, opts: SyncOptions,
  result: SyncResult) {
  const now = opts.now ?? new Date();
  const files = (await listSyncFiles(c, opts.only)).filter((f) => !opts.ignored.has(f.id));
  // One file per experiment; if two devices created one at the same time, the oldest is the experiment's file.
  const remote = new Map<string, DriveFile>();
  for (const f of files) {
    const info = syncInfo(f);
    if (info && !remote.has(info.uid)) remote.set(info.uid, f);
  }
  const local = new Map((await store.list()).map((e) => [e.uid, e]));
  const wanted = (uid: string) => opts.only ? uid === opts.only
    : opts.all || !!state[uid]?.keep || (remote.has(uid) && remote.get(uid)!.ownedByMe === false);
  const uids = [...new Set([...local.keys(), ...remote.keys(), ...Object.keys(state)])].filter(wanted);

  for (const uid of uids) {
    const L = local.get(uid), R = remote.get(uid), S = state[uid];
    const info = R ? syncInfo(R)! : null;
    const name = L?.name ?? info?.name ?? S?.fileId ?? uid;
    const keep = !!(S?.keep || opts.only === uid || (R && R.ownedByMe === false));
    const link = (hash: string, fileId: string, localHash = hash) => {
      state[uid] = { hash, fileId, ...(localHash !== hash ? { local: localHash } : {}), ...(keep ? { keep } : {}) };
    };
    const event = (kind: SyncEventKind, copy?: string) => result.events.push({ kind, uid, name, ...(copy ? { copy } : {}) });
    try {
      if (!L && !R) {
        delete state[uid];
      } else if (L && !R) {
        // New here, or its file was removed from Drive (or is no longer shared with us): (re)create it.
        const { blob, hash } = await store.export(L.id);
        const f = await c.upload({ name: fileName(L.name, blob), parents: [folder], mimeType: typeOf(blob), appProperties: props(uid, L.name, hash, S?.hash) }, blob);
        link(hash, f.id);
        event("uploaded");
      } else if (!L && R && !info!.deleted) {
        if (!S || info!.hash !== S.hash || !opts.deleted.has(uid)) {
          // New in Drive, changed elsewhere after it was deleted here (the edit wins), or lost by this browser.
          link(info!.hash, R.id, await store.add(await c.download(R.id)));
          opts.deleted.delete(uid);
          event("downloaded");
        } else if (R.ownedByMe === false) {
          // Someone else's experiment removed from this browser: forget it, do not delete it for its owner.
          opts.ignored.add(R.id);
          opts.deleted.delete(uid);
          delete state[uid];
          event("unlinked");
        } else {
          const latest = await c.get(R.id);
          if (syncInfo(latest)?.hash !== info!.hash) { result.errors.push({ name, message: CHANGING }); continue; }
          const tomb = { format: "antibiogramj-deleted", version: 1, uid, name: info!.name, deleted_at: now.toISOString(), device: opts.device };
          await c.update(R.id, new Blob([JSON.stringify(tomb)], { type: "application/json" }), "application/json", {
            name: `${safeName(info!.name)} (deleted).antibiogramj.json`, appProperties: { ...props(uid, info!.name, "", latest), deleted: "1" },
          });
          delete state[uid];
          opts.deleted.delete(uid);
          event("deletedInDrive");
        }
      } else if (!L && R) {
        delete state[uid]; // a tombstone: nothing here
      } else if (L && R && info!.deleted) {
        if (R.ownedByMe === false) {
          // Its owner deleted it: keep this copy as an experiment of this user.
          await store.detach(L.id, L.name);
          delete state[uid];
          event("detached");
        } else if (S && L.hash === (S.local ?? S.hash) && !overwritten(R, S)) {
          await store.remove(L.id, L.hash);
          delete state[uid];
          event("deleted");
        } else {
          // Deleted elsewhere but edited here (or never synced here, or deleted without seeing the edit sent from here): the edit wins, the experiment comes back.
          const { blob, hash } = await store.export(L.id);
          await c.update(R.id, blob, typeOf(blob), { name: fileName(L.name, blob), appProperties: props(uid, L.name, hash, R) });
          link(hash, R.id);
          event("restored");
        }
      } else if (L && R) {
        if (L.hash === info!.hash) { link(L.hash, R.id); continue; }
        const remoteChanged = !S || info!.hash !== S.hash;
        // The version sent from here counts as a local change if it was overwritten by someone who did not see it.
        const localChanged = !S || L.hash !== (S.local ?? S.hash) || (remoteChanged && overwritten(R, S));
        const canEdit = R.capabilities?.canEdit !== false;
        if (!localChanged && !remoteChanged) continue;
        if (localChanged && !remoteChanged && canEdit) {
          const { blob, hash } = await store.export(L.id);
          // Check just before writing that nobody wrote it since the listing.
          const latest = await c.get(R.id);
          if (syncInfo(latest)?.hash !== info!.hash) { result.errors.push({ name, message: CHANGING }); continue; }
          await c.update(R.id, blob, typeOf(blob), { name: fileName(L.name, blob), appProperties: props(uid, L.name, hash, latest) });
          link(hash, R.id);
          event("uploaded");
        } else if (!localChanged) {
          link(info!.hash, R.id, await store.replace(L.id, await c.download(R.id), L.hash));
          event("updated");
        } else {
          // Both changed, or a read-only shared experiment was edited here: keep both versions.
          const copy = `${L.name} (${canEdit ? "conflict copy" : "my copy"}, ${opts.device} ${stamp(now)})`.slice(0, 100);
          await store.detach(L.id, copy);
          link(info!.hash, R.id, await store.add(await c.download(R.id)));
          event("conflict", copy);
        }
      }
    } catch (e) {
      if (fatal(e)) throw e;
      result.errors.push({ name, message: e instanceof Error ? e.message : String(e) });
    }
  }
}

/** Short text for the user about what a sync did. */
export function summary(r: SyncResult): string {
  const n = (k: SyncEventKind[]) => r.events.filter((e) => k.includes(e.kind)).length;
  const parts = [
    [n(["uploaded", "restored"]), "sent to Drive"], [n(["downloaded"]), "new from Drive"], [n(["updated"]), "updated from Drive"],
    [n(["deleted"]), "deleted (deleted on another computer)"], [n(["deletedInDrive"]), "deletion sent to Drive"],
  ].filter(([k]) => k).map(([k, t]) => `${k} ${t}`);
  return parts.length ? parts.join(", ") : "everything was already up to date";
}
