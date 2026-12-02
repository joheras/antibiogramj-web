// Notices of experiments shared with the user. With the scope drive.file the recipient's app cannot see a file
// shared with them until they choose it in the Google Picker, so it cannot find new shares by itself. It can see
// the files of the same person that it already opened, though: when an experiment is shared, the sharer's app
// writes an invitation (appProperties inv0…inv4: "<recipient tag>|<file id>|<name>") on the sync files it owns
// that the recipient can already open, and the recipient's app finds it at the next sync. The recipient tag is a
// short hash of the recipient's e-mail address, so other people with access to those files do not see the
// invitation and the address is not written. A first share from someone is only announced by Google's e-mail.
import { DriveClient, quote, type DriveFile } from "./drive.ts"; // with ".ts": also run by Node
import { syncInfo } from "./sync.ts";

export const MAX_INVITES = 5;
const KEY = /^inv(\d+)$/;

export interface Invite { tag: string; fileId: string; name: string }
export interface Invitation { fileId: string; name: string; from: string }

/** A short hash of an e-mail address (case and spaces ignored). */
export async function recipientTag(email: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(email.trim().toLowerCase()));
  return [...new Uint8Array(digest).slice(0, 6)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** appProperties allow 124 bytes for key and value together. */
function encode(i: Invite, key: string): string {
  const enc = new TextEncoder();
  let v = `${i.tag}|${i.fileId}|${i.name}`;
  while (enc.encode(key + v).length > 124) v = v.slice(0, -1);
  return v;
}

/** The invitations written on a file, oldest first. */
export function readInvites(f: DriveFile): Invite[] {
  return Object.entries(f.appProperties ?? {})
    .map(([k, v]) => ({ n: KEY.exec(k)?.[1], v }))
    .filter((x) => x.n !== undefined)
    .sort((a, b) => Number(a.n) - Number(b.n))
    .map(({ v }) => { const [tag, fileId, ...name] = v.split("|"); return { tag, fileId, name: name.join("|") }; })
    .filter((i) => i.tag && i.fileId);
}

/** The appProperties that add ``invite`` to a file (keeping the last MAX_INVITES). */
export function withInvite(f: DriveFile, invite: Invite): Record<string, string | null> {
  const list = [...readInvites(f).filter((i) => !(i.tag === invite.tag && i.fileId === invite.fileId)), invite].slice(-MAX_INVITES);
  const out: Record<string, string | null> = {};
  for (const k of Object.keys(f.appProperties ?? {})) if (KEY.test(k)) out[k] = null;
  list.forEach((i, n) => { out[`inv${n}`] = encode(i, `inv${n}`); });
  return out;
}

/**
 * Announces that ``fileId`` (named ``name``) was shared with ``email``: writes the invitation on the other sync
 * files of this user that this person can already open. Returns how many files carry it.
 */
export async function announceShare(c: DriveClient, email: string, fileId: string, name: string): Promise<number> {
  const address = email.trim().toLowerCase();
  const files = await c.list(`appProperties has { key='aj' and value='sync' } and 'me' in owners and trashed = false and (${quote(address)} in readers or ${quote(address)} in writers)`, "createdTime");
  const invite = { tag: await recipientTag(address), fileId, name };
  let n = 0;
  for (const f of files) {
    if (f.id === fileId || syncInfo(f)?.deleted) continue;
    await c.setAppProperties(f.id, withInvite(f, invite));
    n++;
  }
  return n;
}

/**
 * The invitations for ``email`` on the files shared with this user (``files``: the sync files the app sees),
 * leaving out the experiments in ``known`` (already here, ignored or dismissed).
 */
export async function invitationsFor(files: DriveFile[], email: string, known: Set<string>): Promise<Invitation[]> {
  const tag = await recipientTag(email);
  const out = new Map<string, Invitation>();
  for (const f of files) {
    if (f.ownedByMe !== false) continue;
    for (const i of readInvites(f)) {
      if (i.tag !== tag || known.has(i.fileId) || out.has(i.fileId)) continue;
      out.set(i.fileId, { fileId: i.fileId, name: i.name || "An experiment", from: f.sharingUser?.displayName || f.sharingUser?.emailAddress || "Someone" });
    }
  }
  return [...out.values()];
}
