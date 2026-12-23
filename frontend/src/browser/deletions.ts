// The experiments the user deleted in this browser (uids). The Drive sync deletes in Drive, and so in the other
// computers, only these: an experiment that is missing for any other reason (the browser lost its database) is
// downloaded again.
const KEY = "aj.deletedExperiments";

export function deletedExperiments(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(KEY) ?? "[]") as string[]); } catch { return new Set(); }
}

function store(uids: Set<string>) {
  try { localStorage.setItem(KEY, JSON.stringify([...uids])); } catch { /* storage blocked: the experiment comes back */ }
}

export function rememberDeletion(uid: string) {
  store(deletedExperiments().add(uid));
}

/** Once the deletion reached Drive, or the experiment came back. */
export function forgetDeletions(uids: Iterable<string>) {
  const all = deletedExperiments();
  for (const uid of uids) all.delete(uid);
  store(all);
}
