// Checks the Google Drive client and sync steps (src/browser/drive.ts) against an in-memory fake of the
// Drive REST API v3 behind a mocked fetch: queries, multipart uploads, retries, error mapping, folders,
// per-experiment backups with conflict detection, idempotent phone captures and the inbox; and the sync of
// experiments between computers and with other people (src/browser/sync.ts) against an in-memory store.
//   node --experimental-strip-types --no-warnings scripts/test-drive.mts
import assert from "node:assert/strict";
process.env.TZ = "UTC"; // file names use the local time
import {
  DriveClient, DriveError, ensureFolders, listBackups, listInbox, markProcessed, quote, saveExperiment, saveFullBackup,
  uploadCapture, type CaptureUpload, type DriveFile,
} from "../src/browser/drive.ts";
import { announceShare, invitationsFor, MAX_INVITES, readInvites } from "../src/browser/invites.ts";
import {
  backupHash, experimentHash, summary, syncExperiments, LocalChangedError, type LocalExperiment, type LocalStore, type SyncOptions, type SyncState,
} from "../src/browser/sync.ts";

// ------------------------------------------------------------------ fake Drive
interface FakeFile extends DriveFile {
  content: string; trashed: boolean;
  /** Token of the account that created it, and the other accounts' roles (opened with the Picker when ``picked``). */
  owner: string; roles: Map<string, { role: string; picked: boolean; email: string; pid: string }>;
}

class FakeDrive {
  files = new Map<string, FakeFile>();
  requests: { method: string; url: string }[] = [];
  /** Responses to return before handling normally (status, body), consumed in order. */
  failures: { status: number; body?: unknown; network?: boolean }[] = [];
  sessions = new Map<string, { id?: string; meta: { name?: string; mimeType: string; appProperties?: Record<string, string> }; who: string }>();
  seq = 0;
  token = "tok";
  /** Account (token) of each e-mail address, for sharing. */
  accounts = new Map<string, string>([["lab@example.org", "tok"]]);

  add(f: Partial<FakeFile> & { name: string }): FakeFile {
    const file: FakeFile = { id: `f${++this.seq}`, mimeType: "application/json", parents: [], appProperties: {}, content: "",
      trashed: false, version: "1", owner: this.token, roles: new Map(), createdTime: new Date(Date.UTC(2026, 0, 1, 0, 0, this.seq)).toISOString(), ...f } as FakeFile;
    file.modifiedTime = file.createdTime;
    this.files.set(file.id, file);
    return file;
  }

  matches(f: FakeFile, q: string, who = this.token): boolean {
    if (/'me' in owners/.test(q) && f.owner !== who) return false;
    const people = [...q.matchAll(/'([^']+)' in (readers|writers)/g)];
    if (people.length && !people.some(([, email, kind]) => [...f.roles.values()].some((r) =>
      r.email === email && (kind === "writers" ? r.role === "writer" : r.role === "reader" || r.role === "writer")))) return false;
    const unq = (s: string) => s.slice(1, -1).replace(/\\'/g, "'").replace(/\\\\/g, "\\");
    const lit = "('(?:[^'\\\\]|\\\\.)*')";
    for (const m of q.matchAll(new RegExp(`name = ${lit}`, "g"))) if (f.name !== unq(m[1])) return false;
    for (const m of q.matchAll(new RegExp(`mimeType = ${lit}`, "g"))) if (f.mimeType !== unq(m[1])) return false;
    for (const m of q.matchAll(new RegExp(`${lit} in parents`, "g"))) if (!f.parents!.includes(unq(m[1]))) return false;
    for (const m of q.matchAll(new RegExp(`appProperties has \\{ key=${lit} and value=${lit} \\}`, "g"))) {
      if (f.appProperties?.[unq(m[1])] !== unq(m[2])) return false;
    }
    if (/trashed = false/.test(q) && f.trashed) return false;
    return true;
  }

  public(f: FakeFile, who = this.token): DriveFile {
    const { content: _c, trashed: _t, owner: _o, roles: _r, ...rest } = f;
    const role = f.owner === who ? "owner" : f.roles.get(who)?.role;
    const sharer = f.owner === who ? undefined : [...this.accounts].find(([, t]) => t === f.owner)?.[0];
    return { ...rest, size: String(f.content.length), ownedByMe: f.owner === who,
      ...(sharer ? { sharingUser: { displayName: sharer.split("@")[0], emailAddress: sharer } } : {}),
      capabilities: { canEdit: role === "owner" || role === "writer", canShare: role === "owner" || role === "writer" } };
  }

  /** drive.file: an account sees the files it created and the ones it opened with the Picker. */
  visible(f: FakeFile, who: string) {
    return f.owner === who || !!f.roles.get(who)?.picked;
  }

  /** The recipient chooses the file in the Google Picker. */
  pick(id: string, who: string) {
    const r = this.files.get(id)!.roles.get(who);
    assert.ok(r, "the file was shared with this account");
    r.picked = true;
  }

  fetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    this.requests.push({ method, url: url.toString() });
    const failure = this.failures.shift();
    if (failure?.network) throw new TypeError("Failed to fetch");
    if (failure) return Response.json(failure.body ?? {}, { status: failure.status });
    const auth = (init.headers as Record<string, string>).Authorization;
    assert.ok([...this.accounts.values()].some((t) => auth === `Bearer ${t}`), "a known token");
    const who = auth.slice(7);
    const json = (b: unknown, status = 200) => Response.json(b, { status });
    const path = url.pathname;
    const pub = (f: FakeFile) => this.public(f, who);
    const denied = () => json({ error: { code: 403, message: "The user does not have sufficient permissions for this file.", errors: [{ reason: "insufficientFilePermissions" }] } }, 403);
    const perm = /^\/drive\/v3\/files\/([^/]+)\/permissions(?:\/([^/]+))?$/.exec(path);
    if (perm) {
      const f = this.files.get(perm[1]);
      if (!f || !this.visible(f, who)) return json({ error: { code: 404, message: "File not found" } }, 404);
      if (method === "GET") {
        return json({ permissions: [{ id: "owner", type: "user", role: "owner", emailAddress: "owner@example.org" },
          ...[...f.roles.values()].map((r) => ({ id: r.pid, type: "user", role: r.role, emailAddress: r.email }))] });
      }
      if (f.owner !== who) return denied();
      if (method === "POST") {
        const body = JSON.parse(String(init.body));
        const token = this.accounts.get(body.emailAddress);
        if (!token) return json({ error: { code: 400, message: "Bad Request. User message: \"not a Google account\"", errors: [{ reason: "invalidSharingRequest" }] } }, 400);
        const r = { role: body.role, picked: f.roles.get(token)?.picked ?? false, email: body.emailAddress, pid: `p-${token}` };
        f.roles.set(token, r);
        return json({ id: r.pid, type: "user", role: r.role, emailAddress: r.email });
      }
      if (method === "DELETE") {
        for (const [t, r] of f.roles) if (r.pid === perm[2]) f.roles.delete(t);
        return new Response(null, { status: 204 });
      }
    }

    if (path === "/drive/v3/about") return json({ user: { emailAddress: "lab@example.org", displayName: "Lab" } });
    if (path === "/drive/v3/files" && method === "GET") {
      const q = url.searchParams.get("q") ?? "";
      const all = [...this.files.values()].filter((f) => this.visible(f, who) && this.matches(f, q, who));
      let found = all;
      const order = url.searchParams.get("orderBy") ?? "";
      found.sort((a, b) => a.createdTime!.localeCompare(b.createdTime!));
      if (/desc/.test(order)) found.reverse();
      // Pages of 2 to exercise nextPageToken.
      const start = Number(url.searchParams.get("pageToken") ?? 0);
      const page = found.slice(start, start + 2);
      found = page;
      return json({ files: page.map(pub), nextPageToken: start + 2 < all.length ? String(start + 2) : undefined });
    }
    if (path === "/drive/v3/files" && method === "POST") {
      const meta = JSON.parse(String(init.body));
      return json(pub(this.add({ ...meta, owner: who })));
    }
    // Resumable uploads: the metadata first, then the content to the address given.
    if (url.searchParams.get("uploadType") === "resumable") {
      const session = `s${++this.seq}`;
      this.sessions.set(session, { id: /files\/([^/]+)$/.exec(path)?.[1], meta: JSON.parse(String(init.body)), who });
      return new Response(null, { headers: { Location: `https://www.googleapis.com/upload/session?upload_id=${session}` } });
    }
    if (path === "/upload/session") {
      assert.equal(method, "PUT");
      const { id, meta, who: owner } = this.sessions.get(url.searchParams.get("upload_id")!)!;
      const content = await (init.body as Blob).text();
      const f = id ? this.files.get(id)! : this.add({ ...meta, owner });
      Object.assign(f, { content, version: String(Number(f.version) + 1), mimeType: meta.mimeType, name: meta.name ?? f.name, appProperties: { ...f.appProperties, ...meta.appProperties } });
      return json(pub(f));
    }
    const upload = /^\/upload\/drive\/v3\/files(?:\/([^/]+))?$/.exec(path);
    if (upload) {
      assert.equal(url.searchParams.get("uploadType"), "multipart");
      const ct = (init.headers as Record<string, string>)["Content-Type"];
      const boundary = /boundary=(.+)$/.exec(ct)![1];
      const text = await (init.body as Blob).text();
      const parts = text.split(`--${boundary}`).slice(1, -1).map((p) => p.replace(/^\r\n/, "").replace(/\r\n$/, ""));
      assert.equal(parts.length, 2, "multipart has metadata and media");
      const [metaPart, mediaPart] = parts.map((p) => p.slice(p.indexOf("\r\n\r\n") + 4));
      const meta = JSON.parse(metaPart);
      const mediaType = /Content-Type: ([^\r\n]+)/.exec(parts[1])![1];
      if (upload[1]) {
        const f = this.files.get(upload[1]);
        if (!f || !this.visible(f, who)) return json({ error: { code: 404, message: "File not found" } }, 404);
        if (!pub(f).capabilities!.canEdit) return denied();
        Object.assign(f, { content: mediaPart, version: String(Number(f.version) + 1), name: meta.name ?? f.name,
          appProperties: { ...f.appProperties, ...meta.appProperties }, mimeType: mediaType });
        return json(pub(f));
      }
      return json(pub(this.add({ ...meta, mimeType: mediaType, content: mediaPart, owner: who })));
    }
    const one = /^\/drive\/v3\/files\/([^/]+)$/.exec(path);
    if (one) {
      const f = this.files.get(decodeURIComponent(one[1]));
      if (!f || f.trashed || !this.visible(f, who)) return json({ error: { code: 404, message: "File not found", errors: [{ reason: "notFound" }] } }, 404);
      if (method === "GET") return url.searchParams.get("alt") === "media" ? new Response(f.content) : json(pub(f));
      if (method === "PATCH" && init.body && init.body !== "{}") {
        if (f.owner !== who && !pub(f).capabilities!.canEdit) return denied();
        const body = JSON.parse(String(init.body)) as { appProperties?: Record<string, string | null> };
        const props = { ...f.appProperties };
        for (const [k, v] of Object.entries(body.appProperties ?? {})) {
          if (v === null) delete props[k]; else { assert.ok(new TextEncoder().encode(k + v).length <= 124, "appProperty within 124 bytes"); props[k] = v; }
        }
        f.appProperties = props;
        return json(pub(f));
      }
      if (method === "PATCH") {
        const add = url.searchParams.get("addParents"), remove = url.searchParams.get("removeParents");
        if (remove && !f.parents!.includes(remove)) return json({ error: { code: 400, message: "not in parent" } }, 400);
        f.parents = [...f.parents!.filter((p) => p !== remove), ...(add ? [add] : [])];
        f.version = String(Number(f.version) + 1);
        return json(pub(f));
      }
    }
    return json({ error: { code: 400, message: `unexpected ${method} ${path}` } }, 400);
  };
}

function setup(attempts = 3, drive = new FakeDrive()) {
  let authErrors = 0;
  const sleeps: number[] = [];
  const client = new DriveClient({
    getToken: async () => drive.token, fetch: drive.fetch as typeof fetch, onAuthError: () => { authErrors++; },
    sleep: async (ms) => { sleeps.push(ms); }, attempts, isOnline: () => true,
  });
  return { drive, client, authErrors: () => authErrors, sleeps };
}

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`ok   ${name}`);
  } catch (e) {
    console.error(`FAIL ${name}`);
    throw e;
  }
}

const blob = (s: string, type = "application/json") => new Blob([s], { type });

// ------------------------------------------------------------------ tests
await test("quote escapes quotes and backslashes", async () => {
  assert.equal(quote("O'Brien\\x"), "'O\\'Brien\\\\x'");
});

await test("about and paginated list", async () => {
  const { drive, client } = setup();
  assert.deepEqual(await client.about(), { email: "lab@example.org", name: "Lab" });
  for (let i = 0; i < 5; i++) drive.add({ name: `n${i}`, parents: ["P"] });
  drive.add({ name: "other", parents: ["Q"] });
  const files = await client.list(`${quote("P")} in parents and trashed = false`);
  assert.equal(files.length, 5);
  assert.equal(drive.requests.filter((r) => r.url.includes("/files?")).length, 3, "three pages of two");
});

await test("folders are found or created once, with names that need quoting", async () => {
  const { drive, client } = setup();
  const f = await ensureFolders(client);
  assert.equal(drive.files.size, 4);
  assert.deepEqual(drive.files.get(f.processed)!.parents, [f.inbox]);
  assert.deepEqual(drive.files.get(f.inbox)!.parents, [f.root]);
  const again = await ensureFolders(client);
  assert.deepEqual(again, f);
  assert.equal(drive.files.size, 4, "no duplicates");
  const odd = await client.folder("Lab's 'plates'", f.root);
  assert.equal(await client.folder("Lab's 'plates'", f.root), odd);
});

await test("multipart upload and update keep metadata and content", async () => {
  const { drive, client } = setup();
  const f = await client.upload({ name: "a.json", parents: ["P"], mimeType: "application/json", appProperties: { k: "v" } }, blob('{"x":1}'));
  assert.equal(drive.files.get(f.id)!.content, '{"x":1}');
  assert.deepEqual(f.appProperties, { k: "v" });
  const u = await client.update(f.id, blob('{"x":2}'), "application/json");
  assert.equal(await (await client.download(f.id)).text(), '{"x":2}');
  assert.equal(u.version, "2");
});

await test("large files are sent on their own, not with the metadata", async () => {
  const drive = new FakeDrive();
  const c = new DriveClient({ getToken: async () => "tok", fetch: drive.fetch as typeof fetch, sleep: async () => undefined, attempts: 3, isOnline: () => true, largeUpload: 10 });
  const f = await c.upload({ name: "big.zip", parents: ["p"], mimeType: "application/zip", appProperties: { aj: "full" } }, blob("0123456789a", "application/zip"));
  assert.equal(drive.files.get(f.id)!.content, "0123456789a");
  assert.equal(drive.files.get(f.id)!.appProperties!.aj, "full");
  const u = await c.update(f.id, blob("abcdefghijklm"), "application/json", { name: "big.json", appProperties: { count: "2" } });
  assert.deepEqual([u.id, u.name, u.mimeType, u.appProperties], [f.id, "big.json", "application/json", { aj: "full", count: "2" }]);
  assert.equal(await (await c.download(f.id)).text(), "abcdefghijklm");
  assert.ok(!drive.requests.some((r) => r.url.includes("multipart")));
  // A failure of the content is not repeated against the same address.
  const before = drive.requests.length;
  const real = drive.fetch;
  drive.fetch = async (i, init) => { if (init?.method === "PUT") drive.failures = [{ status: 503 }]; return real(i, init); };
  const c2 = new DriveClient({ getToken: async () => "tok", fetch: ((i: string, x: RequestInit) => drive.fetch(i, x)) as typeof fetch, sleep: async () => undefined, attempts: 3, isOnline: () => true, largeUpload: 10 });
  await assert.rejects(c2.update(f.id, blob("0123456789abc"), "application/json"), DriveError);
  assert.equal(drive.requests.length - before, 2);
  assert.equal(drive.files.get(f.id)!.content, "abcdefghijklm");
});

await test("rate limits and server errors are retried with backoff", async () => {
  const { drive, client, sleeps } = setup(4);
  drive.failures.push({ status: 429 }, { status: 503 }, { status: 403, body: { error: { code: 403, message: "x", errors: [{ reason: "userRateLimitExceeded" }] } } });
  assert.equal((await client.about()).email, "lab@example.org");
  assert.equal(sleeps.length, 3);
  assert.ok(sleeps[1] > sleeps[0] && sleeps[2] > sleeps[1], "exponential backoff");
});

await test("errors are mapped to clear kinds", async () => {
  const cases: [number, unknown, string][] = [
    [401, { error: { code: 401, message: "Invalid Credentials" } }, "auth"],
    [403, { error: { code: 403, message: "full", errors: [{ reason: "storageQuotaExceeded" }] } }, "quota"],
    [404, { error: { code: 404, message: "nope" } }, "notFound"],
    [403, { error: { code: 403, message: "no", errors: [{ reason: "insufficientFilePermissions" }] } }, "permission"],
    [400, { error: { code: 400, message: "bad" } }, "other"],
  ];
  for (const [status, body, kind] of cases) {
    const { drive, client, authErrors } = setup(1);
    drive.failures.push({ status, body });
    await assert.rejects(client.about(), (e: unknown) => e instanceof DriveError && e.kind === kind && e.message.length > 10);
    assert.equal(authErrors(), kind === "auth" ? 1 : 0);
  }
  const { drive, client } = setup(2);
  drive.failures.push({ status: 0, network: true }, { status: 0, network: true });
  await assert.rejects(client.about(), (e: unknown) => e instanceof DriveError && e.kind === "offline");
  const offline = new DriveClient({ getToken: async () => "t", fetch: drive.fetch as typeof fetch, isOnline: () => false });
  await assert.rejects(offline.about(), (e: unknown) => e instanceof DriveError && e.kind === "offline");
  const expired = new DriveClient({ getToken: async () => { throw new DriveError("auth", "expired"); }, fetch: drive.fetch as typeof fetch, isOnline: () => true });
  await assert.rejects(expired.about(), (e: unknown) => e instanceof DriveError && e.kind === "auth");
});

await test("experiment backups update in place and never overwrite edits made elsewhere", async () => {
  const { drive, client } = setup();
  const f = await ensureFolders(client);
  const exp = { uid: "u-1", name: "Hospital A / 2026" };
  // First save creates the file.
  const r1 = await saveExperiment(client, f.backups, exp, blob('{"v":1}'), undefined, "Linux computer");
  assert.equal(r1.conflict, false);
  assert.equal(r1.file.name, "Hospital A 2026.antibiogramj.json");
  let known = { fileId: r1.file.id, version: r1.file.version! };
  // Second save from the same device updates it.
  const r2 = await saveExperiment(client, f.backups, exp, blob('{"v":2}'), known, "Linux computer");
  assert.equal(r2.file.id, r1.file.id);
  assert.equal(r2.conflict, false);
  known = { fileId: r2.file.id, version: r2.file.version! };
  // Another device saves it meanwhile: this device's version is stored as a separate copy.
  drive.files.get(r1.file.id)!.version = String(Number(known.version) + 1);
  const r3 = await saveExperiment(client, f.backups, exp, blob('{"v":3}'), known, "Mac", new Date("2026-11-17T10:30:00Z"));
  assert.equal(r3.conflict, true);
  assert.notEqual(r3.file.id, r1.file.id);
  assert.equal(drive.files.get(r1.file.id)!.content, '{"v":2}', "the other device's version is untouched");
  assert.match(r3.file.name, /conflict, Mac 2026-11-17 10h30/);
  // Later saves update the conflict copy instead of creating more copies.
  const r4 = await saveExperiment(client, f.backups, exp, blob('{"v":4}'), { fileId: r3.file.id, version: r3.file.version! }, "Mac");
  assert.equal(r4.file.id, r3.file.id);
  assert.equal(r4.conflict, false);
  assert.equal(r4.file.appProperties!.conflict, "1");
  // A device that never synced this experiment does not overwrite the existing file either.
  const r5 = await saveExperiment(client, f.backups, exp, blob('{"v":5}'), undefined, "iPad");
  assert.equal(r5.conflict, true);
  // If the file was deleted in Drive, a new one is created.
  for (const file of drive.files.values()) if (file.appProperties?.uid === "u-1") file.trashed = true;
  const r6 = await saveExperiment(client, f.backups, exp, blob('{"v":6}'), known, "Linux computer");
  assert.equal(r6.conflict, false);
  assert.ok(!drive.files.get(r6.file.id)!.trashed);
  // Full backups are new files; both kinds are listed.
  await saveFullBackup(client, f.backups, blob("{}"), 3, new Date("2026-11-17T08:00:00Z"));
  const listed = await listBackups(client, f.backups);
  assert.ok(listed.some((b) => b.appProperties?.aj === "full" && b.appProperties.count === "3" && b.name.startsWith("All experiments 2026-11-17 08h00")));
});

const capture = (id: string, original = false): CaptureUpload => ({
  meta: {
    format: "antibiogramj-capture", version: 1, id, captured_at: "2026-11-17T09:15:30.000Z", device: "Android phone",
    family_id: 3, genus: "Escherichia", species: "coli", strain: "ATCC 25922", sample: "S-12", notes: "QC plate",
    width: 3000, height: 2250, thumbnail: "data:image/jpeg;base64,AAAA",
  },
  image: blob("JPEGDATA", "image/jpeg"),
  original: original ? { blob: blob("RAW", "image/jpeg"), name: "IMG_0001.JPG" } : null,
});

await test("captures upload photo, original and sidecar; retries reuse the parts already sent", async () => {
  const { drive, client } = setup(1);
  const f = await ensureFolders(client);
  // The connection drops after the photo is uploaded.
  const parts = () => [...drive.files.values()].filter((x) => x.appProperties?.capture === "cap-1");
  drive.failures.push(...Array(0));
  const realFetch = drive.fetch;
  let uploads = 0;
  (client as unknown as { opts: { fetch: typeof fetch } }).opts.fetch = (async (u: string, init?: RequestInit) => {
    if (String(u).includes("/upload/") && ++uploads === 2) throw new TypeError("network down");
    return realFetch(u, init);
  }) as typeof fetch;
  await assert.rejects(uploadCapture(client, f.inbox, capture("cap-1", true)), (e: unknown) => e instanceof DriveError && e.kind === "offline");
  assert.equal(parts().length, 1, "only the photo was uploaded");
  const sidecarId = await uploadCapture(client, f.inbox, capture("cap-1", true));
  assert.equal(parts().length, 3, "photo reused, original and sidecar added");
  assert.equal(parts().filter((p) => p.appProperties!.role === "image").length, 1);
  // Uploading again (e.g. the app was closed before recording success) does nothing.
  assert.equal(await uploadCapture(client, f.inbox, capture("cap-1", true)), sidecarId);
  assert.equal(parts().length, 3);
  const meta = JSON.parse(drive.files.get(sidecarId)!.content);
  assert.equal(meta.image, parts().find((p) => p.appProperties!.role === "image")!.id);
  assert.equal(meta.original, parts().find((p) => p.appProperties!.role === "original")!.id);
  assert.equal(meta.strain, "ATCC 25922");
  assert.match(drive.files.get(meta.image)!.name, /^2026-11-17 091530 Escherichia coli ATCC 25922 S-12 cap-1\.jpg$/);
  assert.match(drive.files.get(meta.original)!.name, / original\.jpg$/);
});

await test("the inbox lists complete captures and processed ones move to Processed", async () => {
  const { drive, client } = setup();
  const f = await ensureFolders(client);
  await uploadCapture(client, f.inbox, capture("cap-a"));
  await uploadCapture(client, f.inbox, capture("cap-b", true));
  await uploadCapture(client, f.inbox, capture("cap-c"));
  // An interrupted capture (photo without sidecar) is not listed.
  drive.add({ name: "half.jpg", parents: [f.inbox], mimeType: "image/jpeg", appProperties: { capture: "cap-x", role: "image" } });
  const items = await listInbox(client, f.inbox);
  assert.deepEqual(items.map((i) => i.meta.id).sort(), ["cap-a", "cap-b", "cap-c"]);
  const b = items.find((i) => i.meta.id === "cap-b")!;
  await markProcessed(client, f, { sidecarId: b.sidecar.id, image: b.meta.image, original: b.meta.original });
  for (const id of [b.sidecar.id, b.meta.image, b.meta.original!]) assert.deepEqual(drive.files.get(id)!.parents, [f.processed]);
  // Repeating it (a retry after a partial failure) is harmless.
  await markProcessed(client, f, { sidecarId: b.sidecar.id, image: b.meta.image, original: b.meta.original });
  assert.deepEqual((await listInbox(client, f.inbox)).map((i) => i.meta.id).sort(), ["cap-a", "cap-c"]);
  // A part deleted by the user is ignored.
  const a = items.find((i) => i.meta.id === "cap-a")!;
  drive.files.get(a.meta.image)!.trashed = true;
  await markProcessed(client, f, { sidecarId: a.sidecar.id, image: a.meta.image, original: null });
  assert.deepEqual(drive.files.get(a.sidecar.id)!.parents, [f.processed]);
});

// ------------------------------------------------------------------ sync of experiments
type Rec = Record<string, unknown>;
interface Backup { format: string; version: number; experiments: Rec[]; antibiograms: Rec[]; plates: Rec[]; templates: Rec[]; blobs: Record<string, string> }

/** One browser's experiments, kept as backups of one experiment with local ids (like IndexedDB). */
class FakeStore implements LocalStore {
  exps = new Map<number, Backup>();
  /** Uids deleted by the user (``remove`` without a hash; the sync always gives the hash it expects). */
  deleted = new Set<string>();
  seq = 100;
  constructor(seqStart: number) { this.seq = seqStart; }

  /** Stores a backup giving it this browser's own ids and image keys (as importBackupFile does). */
  private put(b: Backup, id = ++this.seq): number {
    const a = new Map<unknown, number>();
    const copy: Backup = { ...b, experiments: [{ ...b.experiments[0], id }], templates: [], blobs: {},
      antibiograms: b.antibiograms.map((x) => { const nid = ++this.seq; a.set(x.id, nid); return { ...x, id: nid, experiment_id: id }; }),
      plates: b.plates.map((p) => {
        const k = `k${++this.seq}`;
        return { ...p, id: ++this.seq, experiment_id: id, antibiogram_id: a.get(p.antibiogram_id), image_key: k, annotated_key: `${k}a` };
      }) };
    for (const p of copy.plates) {
      const old = b.plates.find((x) => x.created_at === p.created_at)!;
      copy.blobs[p.image_key as string] = b.blobs[old.image_key as string];
    }
    this.exps.set(id, copy);
    return id;
  }

  create(name: string, uid: string): number {
    return this.put({ format: "antibiogramj-backup", version: 1, templates: [], blobs: {}, antibiograms: [], plates: [],
      experiments: [{ id: 1, uid, name, comments: "", standard_id: 1, created_at: "2026-11-01T10:00:00Z" }] });
  }

  addPlate(id: number, label: string) {
    const b = this.exps.get(id)!;
    const ab = b.antibiograms[0] ?? (() => { const x = { id: ++this.seq, experiment_id: id, genus: "Escherichia", species: "coli", family_id: 3 }; b.antibiograms.push(x); return x; })();
    const key = `k${++this.seq}`;
    b.plates.push({ id: ++this.seq, experiment_id: id, antibiogram_id: ab.id, created_at: `2026-11-02T${label}`, image_key: key, annotated_key: `${key}a`,
      measurements: [{ antibiotic_id: 7, diameter_mm: 21.5, category: "S" }] });
    b.blobs[key] = `data:image/png;base64,${label}`;
  }

  byUid(uid: string) { return [...this.exps.entries()].find(([, b]) => b.experiments[0].uid === uid)?.[0]; }
  names() { return [...this.exps.values()].map((b) => b.experiments[0].name as string).sort(); }
  plates(uid: string) { return this.exps.get(this.byUid(uid)!)!.plates.length; }

  async list(): Promise<LocalExperiment[]> {
    return Promise.all([...this.exps.entries()].map(async ([id, b]) => ({
      id, uid: b.experiments[0].uid as string, name: b.experiments[0].name as string,
      hash: await experimentHash({ experiment: b.experiments[0], antibiograms: b.antibiograms, plates: b.plates }),
    })));
  }
  async export(id: number) {
    const b = this.exps.get(id)!;
    return { blob: blob(JSON.stringify(b)), hash: await backupHash(b) };
  }
  private async hashOf(id: number) { return (await this.list()).find((e) => e.id === id)!.hash; }
  async add(file: Blob) {
    const b = JSON.parse(await file.text()) as Backup;
    assert.equal(b.format, "antibiogramj-backup");
    assert.ok(!this.byUid(b.experiments[0].uid as string), "sync never adds a second experiment with the same uid");
    return this.hashOf(this.put(b));
  }
  private async check(id: number, expected: string) {
    if (!this.exps.has(id) || await this.hashOf(id) !== expected) throw new LocalChangedError();
  }
  async replace(id: number, file: Blob, expected: string) {
    await this.check(id, expected);
    return this.hashOf(this.put(JSON.parse(await file.text()), id));
  }
  async remove(id: number, expected?: string) {
    if (expected === undefined) this.deleted.add(this.exps.get(id)!.experiments[0].uid as string);
    else await this.check(id, expected);
    this.exps.delete(id);
  }
  async detach(id: number, name: string) {
    const e = this.exps.get(id)!.experiments[0];
    e.uid = `${e.uid}-copy${++this.seq}`;
    e.name = name;
  }
}

/** A browser with a Google account: its experiments, its sync state and its Drive client. */
function computer(drive: FakeDrive, token: string, seq: number, device: string) {
  const client = new DriveClient({ getToken: async () => token, fetch: drive.fetch as typeof fetch, sleep: async () => undefined, attempts: 1, isOnline: () => true });
  const store = new FakeStore(seq);
  const state: SyncState = {};
  const ignored = new Set<string>();
  let folder = "";
  const sync = async (o: Partial<SyncOptions> = {}) => {
    folder ||= await client.folder("Sync", await client.folder("AntibiogramJ", "root"));
    return syncExperiments(client, folder, store, state, { device, all: true, ignored, deleted: store.deleted, now: new Date("2026-11-30T12:00:00Z"), ...o });
  };
  return { client, store, state, ignored, sync };
}

const kinds = (r: { events: { kind: string }[] }) => r.events.map((e) => e.kind).sort();
const syncFiles = (drive: FakeDrive) => [...drive.files.values()].filter((f) => f.appProperties?.aj === "sync");

await test("the content hash ignores local ids, image keys and field order, and changes with the content", async () => {
  const a = new FakeStore(0), b = new FakeStore(500);
  const id = a.create("Run 1", "u-1");
  a.addPlate(id, "10:00");
  const exported = JSON.parse(await (await a.export(id)).blob.text());
  await b.add(blob(JSON.stringify({ ...exported, experiments: [Object.fromEntries(Object.entries(exported.experiments[0]).reverse())] })));
  const [la] = await a.list(), [lb] = await b.list();
  assert.notEqual(la.id, lb.id);
  assert.equal(la.hash, lb.hash);
  assert.equal(la.hash, (await a.export(id)).hash, "the hash of the exported file is the hash of the local records");
  a.addPlate(id, "11:00");
  assert.notEqual((await a.list())[0].hash, la.hash);
});

await test("sync: two computers of the same account see and continue the same experiments", async () => {
  const drive = new FakeDrive();
  const A = computer(drive, "tok", 0, "Linux computer"), B = computer(drive, "tok", 1000, "Mac");
  const id = A.store.create("Hospital A / 2026", "u-1");
  A.store.addPlate(id, "10:00");
  assert.deepEqual(kinds(await A.sync()), ["uploaded"]);
  const [file] = syncFiles(drive);
  assert.equal(file.name, "Hospital A 2026.antibiogramj.json");
  assert.equal(file.appProperties!.uid, "u-1");
  assert.equal(file.appProperties!.hash, (await A.store.list())[0].hash);
  assert.deepEqual(kinds(await A.sync()), [], "nothing to do");
  // The other computer downloads it, adds a plate and sends it back.
  assert.deepEqual(kinds(await B.sync()), ["downloaded"]);
  const bid = B.store.byUid("u-1")!;
  B.store.addPlate(bid, "11:00");
  const up = await B.sync();
  assert.deepEqual(kinds(up), ["uploaded"]);
  assert.equal(summary(up), "1 sent to Drive");
  assert.equal(syncFiles(drive).length, 1, "the same file is updated");
  // The first computer gets the change in place (same local id).
  const r = await A.sync();
  assert.deepEqual(kinds(r), ["updated"]);
  assert.equal(A.store.byUid("u-1"), id);
  assert.equal(A.store.plates("u-1"), 2);
  // Deleting it on one computer deletes it on the other: the file becomes a tombstone.
  await A.store.remove(id);
  assert.deepEqual(kinds(await A.sync()), ["deletedInDrive"]);
  assert.equal(file.appProperties!.deleted, "1");
  assert.match(file.name, /\(deleted\)/);
  assert.equal(JSON.parse(file.content).format, "antibiogramj-deleted");
  assert.deepEqual(kinds(await B.sync()), ["deleted"]);
  assert.equal(B.store.exps.size, 0);
  assert.deepEqual(Object.keys(B.state), []);
  assert.deepEqual(kinds(await A.sync()), [], "the tombstone is not downloaded");
});

await test("sync: an experiment changed on two computers keeps both versions", async () => {
  const drive = new FakeDrive();
  const A = computer(drive, "tok", 0, "Linux computer"), B = computer(drive, "tok", 1000, "Mac");
  const id = A.store.create("Run 7", "u-7");
  await A.sync();
  await B.sync();
  A.store.addPlate(id, "10:00");
  B.store.addPlate(B.store.byUid("u-7")!, "12:00");
  await B.sync();
  const r = await A.sync();
  assert.deepEqual(kinds(r), ["conflict", "uploaded"], "the conflict copy is uploaded as a new experiment");
  assert.equal(r.events.find((e) => e.kind === "conflict")!.copy, "Run 7 (conflict copy, Linux computer 2026-11-30 12h00)");
  assert.deepEqual(A.store.names(), ["Run 7", "Run 7 (conflict copy, Linux computer 2026-11-30 12h00)"]);
  // The Drive (Mac) version is now "Run 7" here; this computer's plate is in the copy.
  const kept = JSON.parse(await (await A.store.export(A.store.byUid("u-7")!)).blob.text());
  assert.deepEqual(kept.plates.map((p: Rec) => p.created_at), ["2026-11-02T12:00"]);
  assert.equal(A.store.byUid("u-7") === id, false, "the edited experiment (open page) became the copy");
  assert.deepEqual(kinds(await B.sync()), ["downloaded"]);
  assert.deepEqual(B.store.names(), A.store.names());
  assert.deepEqual(kinds(await A.sync()), []);
  assert.deepEqual(kinds(await B.sync()), []);
});

await test("sync: an edit wins over a deletion made elsewhere", async () => {
  const drive = new FakeDrive();
  const A = computer(drive, "tok", 0, "Linux computer"), B = computer(drive, "tok", 1000, "Mac");
  const id = A.store.create("Run 9", "u-9");
  await A.sync();
  await B.sync();
  // B edits while A deletes, B syncs first: A gets it back.
  B.store.addPlate(B.store.byUid("u-9")!, "10:00");
  await A.store.remove(id);
  await B.sync();
  assert.deepEqual(kinds(await A.sync()), ["downloaded"]);
  // A deletes and syncs first; B had edited meanwhile: the experiment comes back for everybody.
  await A.store.remove(A.store.byUid("u-9")!);
  assert.deepEqual(kinds(await A.sync()), ["deletedInDrive"]);
  B.store.addPlate(B.store.byUid("u-9")!, "11:00");
  assert.deepEqual(kinds(await B.sync()), ["restored"]);
  assert.equal(syncFiles(drive)[0].appProperties!.deleted, "0");
  assert.deepEqual(kinds(await A.sync()), ["downloaded"]);
  assert.equal(A.store.plates("u-9"), 2);
});

await test("sync: a computer that already has the same experiments links them without transfers", async () => {
  const drive = new FakeDrive();
  const A = computer(drive, "tok", 0, "Linux computer"), B = computer(drive, "tok", 1000, "Mac");
  const id = A.store.create("Run 3", "u-3");
  A.store.addPlate(id, "10:00");
  // B got it earlier from a backup file.
  await B.store.add((await A.store.export(id)).blob);
  await A.sync();
  const before = drive.requests.length;
  assert.deepEqual(kinds(await B.sync()), []);
  assert.ok(!drive.requests.slice(before).some((q) => q.url.includes("alt=media") || q.url.includes("/upload/")), "no download or upload");
  assert.ok(B.state["u-3"]);
  // A file removed from Drive by hand is created again (nothing is lost).
  syncFiles(drive)[0].trashed = true;
  assert.deepEqual(kinds(await B.sync()), ["uploaded"]);
});

await test("sync: a browser that lost its database gets the experiments back instead of deleting them everywhere", async () => {
  const drive = new FakeDrive();
  const A = computer(drive, "tok", 0, "Linux computer"), B = computer(drive, "tok", 1000, "Mac");
  for (let i = 0; i < 5; i++) A.store.addPlate(A.store.create(`Run ${i}`, `u-l${i}`), `10:0${i}`);
  await A.sync();
  await B.sync();
  A.store.exps.clear(); // not deleted by the user; the sync state is kept
  assert.deepEqual(kinds(await A.sync()), Array(5).fill("downloaded"));
  assert.deepEqual(kinds(await B.sync()), []);
  assert.equal(A.store.exps.size, 5);
  assert.equal(B.store.exps.size, 5);
});

await test("sync: a plate saved while the remote version is downloaded is kept", async () => {
  const drive = new FakeDrive();
  const A = computer(drive, "tok", 0, "Linux computer"), B = computer(drive, "tok", 1000, "Mac");
  const id = A.store.create("Run", "u-w");
  await A.sync();
  await B.sync();
  B.store.addPlate(B.store.byUid("u-w")!, "11:00");
  await B.sync();
  const download = A.client.download.bind(A.client);
  let once = true;
  A.client.download = async (fileId: string) => {
    if (once) { once = false; A.store.addPlate(id, "12:00"); }
    return download(fileId);
  };
  const r = await A.sync();
  assert.deepEqual(kinds(r), []);
  assert.match(r.errors[0].message, /changed here at the same time/);
  assert.equal(A.store.plates("u-w"), 1, "the new plate is still here");
  assert.deepEqual(kinds(await A.sync()), ["conflict", "uploaded"], "then both versions are kept");
});

await test("sync: a plate saved while a deletion made elsewhere arrives is kept", async () => {
  const drive = new FakeDrive();
  const A = computer(drive, "tok", 0, "Linux computer"), B = computer(drive, "tok", 1000, "Mac");
  const id = A.store.create("Run", "u-x");
  await A.sync();
  await B.sync();
  await B.store.remove(B.store.byUid("u-x")!);
  await B.sync();
  const list = A.store.list.bind(A.store);
  let once = true;
  A.store.list = async () => {
    const l = await list();
    if (once) { once = false; A.store.addPlate(id, "12:00"); }
    return l;
  };
  assert.deepEqual(kinds(await A.sync()), []);
  assert.equal(A.store.plates("u-x"), 1);
  assert.deepEqual(kinds(await A.sync()), ["restored"]);
});

await test("sync: with 'sync all' off only the linked experiments are synced", async () => {
  const drive = new FakeDrive();
  const A = computer(drive, "tok", 0, "Linux computer");
  const one = A.store.create("Shared run", "u-s"), other = A.store.create("Private run", "u-p");
  assert.deepEqual(kinds(await A.sync({ all: false })), []);
  assert.deepEqual(kinds(await A.sync({ all: false, only: "u-s" })), ["uploaded"]);
  assert.equal(A.state["u-s"].keep, true);
  A.store.addPlate(one, "10:00");
  A.store.addPlate(other, "10:00");
  assert.deepEqual(kinds(await A.sync({ all: false })), ["uploaded"]);
  assert.deepEqual(syncFiles(drive).map((f) => f.appProperties!.uid), ["u-s"]);
});

await test("sharing: the recipient opens the experiment with the Picker and follows the owner's changes", async () => {
  const drive = new FakeDrive();
  drive.accounts.set("colleague@example.org", "tok2");
  const A = computer(drive, "tok", 0, "Linux computer"), C = computer(drive, "tok2", 1000, "Windows computer");
  const id = A.store.create("Outbreak ward 3", "u-o");
  A.store.addPlate(id, "10:00");
  await A.sync({ all: false, only: "u-o" });
  const fileId = A.state["u-o"].fileId;
  // A non-Google address is refused with a clear message.
  await assert.rejects(A.client.share(fileId, "someone@nowhere.test", "reader"), (e: unknown) => e instanceof DriveError && /cannot share with this address/.test(e.message));
  const p = await A.client.share(fileId, "colleague@example.org", "reader", "Please check plate 2", true);
  assert.equal(p.role, "reader");
  const shareReq = drive.requests.findLast((q) => q.method === "POST" && q.url.includes("/permissions"))!;
  assert.equal(new URL(shareReq.url).searchParams.get("emailMessage"), "Please check plate 2");
  assert.deepEqual((await A.client.permissions(fileId)).map((x) => x.role), ["owner", "reader"]);
  // drive.file: until it is chosen in the Picker, the colleague's app cannot see it.
  assert.deepEqual(kinds(await C.sync()), []);
  drive.pick(fileId, "tok2");
  assert.deepEqual(kinds(await C.sync({ all: false, only: "u-o" })), ["downloaded"]);
  assert.equal(C.state["u-o"].keep, true);
  // The owner's changes reach the colleague even with 'sync all' off.
  A.store.addPlate(id, "11:00");
  await A.sync({ all: false });
  assert.deepEqual(kinds(await C.sync({ all: false })), ["updated"]);
  assert.equal(C.store.plates("u-o"), 2);
  // Read-only: the colleague's own edit stays in a copy of theirs; the shared file is untouched.
  C.store.addPlate(C.store.byUid("u-o")!, "12:00");
  const r = await C.sync({ all: false });
  assert.deepEqual(kinds(r), ["conflict"]);
  assert.match(r.events[0].copy!, /^Outbreak ward 3 \(my copy, Windows computer/);
  assert.equal(JSON.parse(drive.files.get(fileId)!.content).plates.length, 2);
  // Removing it from the colleague's browser does not delete it for the owner, and it is not downloaded again.
  await C.store.remove(C.store.byUid("u-o")!);
  assert.deepEqual(kinds(await C.sync()), ["unlinked", "uploaded"], "their copy is theirs (sync all on); the shared one is forgotten");
  assert.ok(C.ignored.has(fileId));
  assert.equal(drive.files.get(fileId)!.appProperties!.deleted, "0");
  assert.deepEqual(kinds(await C.sync()), []);
  // The copy went to the colleague's own Drive, not to the owner's.
  assert.equal(syncFiles(drive).filter((f) => f.owner === "tok2").length, 1);
  // Access removed: the owner's file disappears from the colleague's list.
  await A.client.unshare(fileId, "p-tok2");
  assert.deepEqual((await A.client.permissions(fileId)).map((x) => x.role), ["owner"]);
});

await test("sharing: an editor's changes go back to the owner; the owner's deletion leaves the editor a copy", async () => {
  const drive = new FakeDrive();
  drive.accounts.set("colleague@example.org", "tok2");
  const A = computer(drive, "tok", 0, "Linux computer"), C = computer(drive, "tok2", 1000, "Windows computer");
  const id = A.store.create("Joint study", "u-j");
  await A.sync({ all: false, only: "u-j" });
  const fileId = A.state["u-j"].fileId;
  await A.client.share(fileId, "colleague@example.org", "writer", "", false);
  drive.pick(fileId, "tok2");
  await C.sync({ all: false, only: "u-j" });
  C.store.addPlate(C.store.byUid("u-j")!, "09:00");
  assert.deepEqual(kinds(await C.sync({ all: false })), ["uploaded"]);
  assert.equal(syncFiles(drive).length, 1, "written to the owner's file");
  assert.deepEqual(kinds(await A.sync({ all: false })), ["updated"]);
  assert.equal(A.store.plates("u-j"), 1);
  await A.store.remove(id);
  assert.deepEqual(kinds(await A.sync({ all: false })), ["deletedInDrive"]);
  assert.deepEqual(kinds(await C.sync({ all: false })), ["detached"]);
  assert.equal(C.store.exps.size, 1, "the editor keeps the experiment as their own");
  assert.notEqual([...C.store.exps.values()][0].experiments[0].uid, "u-j");
});

await test("sync: a file whose declared hash is not exact (another app version) does not cause false conflicts", async () => {
  const drive = new FakeDrive();
  drive.accounts.set("colleague@example.org", "tok2");
  const A = computer(drive, "tok", 0, "Linux computer"), C = computer(drive, "tok2", 1000, "Windows computer");
  A.store.addPlate(A.store.create("Run 5", "u-5"), "10:00");
  await A.sync({ only: "u-5" });
  const file = syncFiles(drive)[0];
  file.appProperties!.hash = "hash-of-another-version";
  await A.client.share(file.id, "colleague@example.org", "reader", "", false);
  drive.pick(file.id, "tok2");
  assert.deepEqual(kinds(await C.sync({ all: false, only: "u-5" })), ["downloaded"]);
  assert.deepEqual(kinds(await C.sync({ all: false })), [], "read-only and unchanged: no 'my copy'");
  assert.equal(C.store.exps.size, 1);
});

await test("sync: a file written by another computer during the sync is not overwritten", async () => {
  const drive = new FakeDrive();
  const A = computer(drive, "tok", 0, "Linux computer"), B = computer(drive, "tok", 1000, "Mac");
  const id = A.store.create("Run 8", "u-8");
  await A.sync();
  await B.sync();
  A.store.addPlate(id, "10:00");
  B.store.addPlate(B.store.byUid("u-8")!, "11:00");
  // B uploads between A's listing and A's upload.
  const realFetch = drive.fetch;
  let raced = false;
  (A.client as unknown as { opts: { fetch: typeof fetch } }).opts.fetch = (async (u: string, init?: RequestInit) => {
    if (!raced && /\/files\/f\d+\?fields/.test(String(u))) { raced = true; await B.sync(); }
    return realFetch(u, init);
  }) as typeof fetch;
  const r = await A.sync();
  assert.equal(r.errors.length, 1);
  assert.deepEqual(kinds(r), []);
  assert.deepEqual(JSON.parse(syncFiles(drive)[0].content).plates.map((p: Rec) => p.created_at), ["2026-11-02T11:00"], "B's upload is kept");
  assert.deepEqual(kinds(await A.sync()), ["conflict", "uploaded"], "next time it is a normal conflict");
});

/** Runs ``other`` just before the first upload of ``c`` that replaces a file (after its last check). */
function raceAtUpload(c: ReturnType<typeof computer>, drive: FakeDrive, other: () => Promise<unknown>) {
  let raced = false;
  (c.client as unknown as { opts: { fetch: typeof fetch } }).opts.fetch = (async (u: string, init?: RequestInit) => {
    if (!raced && init?.method === "PATCH" && String(u).includes("/upload/")) { raced = true; await other(); }
    return drive.fetch(u, init);
  }) as typeof fetch;
}
const platesInDrive = (drive: FakeDrive) => syncFiles(drive).filter((f) => f.appProperties!.deleted !== "1")
  .flatMap((f) => JSON.parse(f.content).plates.map((p: Rec) => String(p.created_at).slice(11))).sort();

await test("sync: two computers that upload at the same moment keep both edits", async () => {
  const drive = new FakeDrive();
  const A = computer(drive, "tok", 0, "Linux computer"), B = computer(drive, "tok", 1000, "Mac");
  A.store.create("Run 8", "u-8");
  await A.sync();
  await B.sync();
  A.store.addPlate(A.store.byUid("u-8")!, "10:00");
  B.store.addPlate(B.store.byUid("u-8")!, "11:00");
  // B's upload lands after A's last check: A overwrites it without knowing.
  raceAtUpload(A, drive, () => B.sync());
  assert.deepEqual(kinds(await A.sync()), ["uploaded"]);
  assert.deepEqual(platesInDrive(drive), ["10:00"]);
  assert.deepEqual(kinds(await B.sync()), ["conflict", "uploaded"], "B sees that its version was overwritten");
  assert.deepEqual(kinds(await A.sync()), ["downloaded"]);
  assert.deepEqual(platesInDrive(drive), ["10:00", "11:00"]);
  assert.deepEqual(B.store.names(), A.store.names());
  assert.deepEqual(kinds(await B.sync()), []);
});

await test("sync: an edit uploaded while another computer deletes the experiment comes back", async () => {
  const drive = new FakeDrive();
  const A = computer(drive, "tok", 0, "Linux computer"), B = computer(drive, "tok", 1000, "Mac");
  A.store.create("Run 8", "u-8");
  await A.sync();
  await B.sync();
  B.store.addPlate(B.store.byUid("u-8")!, "11:00");
  await A.store.remove(A.store.byUid("u-8")!);
  raceAtUpload(A, drive, () => B.sync());
  assert.deepEqual(kinds(await A.sync()), ["deletedInDrive"]);
  assert.deepEqual(kinds(await B.sync()), ["restored"]);
  assert.deepEqual(platesInDrive(drive), ["11:00"]);
  assert.deepEqual(kinds(await A.sync()), ["downloaded"]);
});

await test("sync: two computers that create the file of the same experiment at the same time keep both versions", async () => {
  const drive = new FakeDrive();
  const A = computer(drive, "tok", 0, "Linux computer"), B = computer(drive, "tok", 1000, "Mac");
  A.store.create("Run 8", "u-8");
  await B.store.add((await A.store.export(A.store.byUid("u-8")!)).blob); // from a backup file
  A.store.addPlate(A.store.byUid("u-8")!, "10:00");
  B.store.addPlate(B.store.byUid("u-8")!, "11:00");
  await A.sync();
  const theirs = syncFiles(drive)[0];
  theirs.trashed = true; // not visible yet for B
  await B.sync();
  theirs.trashed = false;
  assert.deepEqual(kinds(await B.sync()), ["conflict", "uploaded"]);
  assert.deepEqual(B.store.names().length, 2);
  assert.equal(B.store.plates("u-8"), 1);
});

await test("sync: many edits made elsewhere are followed without false conflicts", async () => {
  const drive = new FakeDrive();
  const A = computer(drive, "tok", 0, "Linux computer"), B = computer(drive, "tok", 1000, "Mac");
  A.store.create("Run 8", "u-8");
  await A.sync();
  await B.sync();
  for (let i = 0; i < 140; i++) {
    B.store.addPlate(B.store.byUid("u-8")!, `${100 + i}`);
    assert.deepEqual(kinds(await B.sync()), ["uploaded"]);
  }
  for (const [k, v] of Object.entries(syncFiles(drive)[0].appProperties!)) assert.ok(new TextEncoder().encode(k + v).length <= 124, k);
  assert.deepEqual(kinds(await A.sync()), ["updated"]);
  // The app of another version does not write the history: its edits are followed as before.
  const f = syncFiles(drive)[0];
  A.store.addPlate(A.store.byUid("u-8")!, "999");
  const { blob: b, hash } = await A.store.export(A.store.byUid("u-8")!);
  f.content = await b.text();
  f.appProperties!.hash = hash;
  assert.deepEqual(kinds(await B.sync()), ["updated"]);
  // And a tombstone written by it too.
  Object.assign(f.appProperties!, { hash: "", deleted: "1" });
  assert.deepEqual(kinds(await B.sync()), ["deleted"]);
});

await test("sync: failures of one experiment are reported, connection failures stop and are retried later", async () => {
  const drive = new FakeDrive();
  const A = computer(drive, "tok", 0, "Linux computer");
  A.store.create("One", "u-a");
  A.store.create("Two", "u-b");
  await A.sync(); // folders
  A.store.addPlate(A.store.byUid("u-a")!, "10:00");
  A.store.addPlate(A.store.byUid("u-b")!, "10:00");
  // The first upload is refused (e.g. a file locked by a Drive policy), the second goes through.
  const realFetch = drive.fetch;
  let refused = false;
  (A.client as unknown as { opts: { fetch: typeof fetch } }).opts.fetch = (async (u: string, init?: RequestInit) => {
    if (String(u).includes("/upload/") && !refused) { refused = true; return Response.json({ error: { code: 403, message: "locked" } }, { status: 403 }); }
    return realFetch(u, init);
  }) as typeof fetch;
  const r = await A.sync();
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0].message, /locked/);
  assert.deepEqual(kinds(r), ["uploaded"]);
  assert.deepEqual(kinds(await A.sync()), ["uploaded"], "retried next time");
  // Offline: the sync stops with an error the caller shows; the state keeps what was done.
  A.store.addPlate(A.store.byUid("u-a")!, "11:00");
  (A.client as unknown as { opts: { isOnline: () => boolean } }).opts.isOnline = () => false;
  await assert.rejects(A.sync(), (e: unknown) => e instanceof DriveError && e.kind === "offline");
});

await test("notices: a new share is announced on the experiments the recipient already opened, only to them", async () => {
  const drive = new FakeDrive();
  drive.accounts.set("colleague@example.org", "tok2");
  drive.accounts.set("other@example.org", "tok3");
  const A = computer(drive, "tok", 0, "Linux computer"), C = computer(drive, "tok2", 1000, "Windows computer");
  const O = computer(drive, "tok3", 2000, "Mac");
  for (const [uid, name] of [["u-1", "Ward 3"], ["u-2", "Ward 4"], ["u-3", "Outbreak ICU – a very long name that will not fit in the 124 bytes allowed by Google Drive appProperties"]]) {
    A.store.create(name, uid);
    await A.sync({ all: false, only: uid });
  }
  const f1 = A.state["u-1"].fileId, f2 = A.state["u-2"].fileId, f3 = A.state["u-3"].fileId;
  // A first share has no notice in the app (only Google's e-mail): nothing of A is visible to the colleague yet.
  await A.client.share(f1, "colleague@example.org", "reader");
  await A.client.share(f1, "other@example.org", "reader");
  assert.equal(await announceShare(A.client, "colleague@example.org", f1, "Ward 3"), 0);
  drive.pick(f1, "tok2");
  drive.pick(f1, "tok3");
  await C.sync({ all: false, only: "u-1" });
  // Later shares are written on the files the colleague can already open.
  await A.client.share(f2, "colleague@example.org", "writer");
  assert.equal(await announceShare(A.client, "Colleague@Example.org ", f2, "Ward 4"), 1);
  await A.client.share(f3, "colleague@example.org", "reader");
  assert.equal(await announceShare(A.client, "colleague@example.org", f3, "Outbreak ICU – a very long name that will not fit in the 124 bytes allowed by Google Drive appProperties"), 2);
  const seenBy = async (comp: typeof C, email: string, known: string[] = []) =>
    invitationsFor(await comp.client.list("appProperties has { key='aj' and value='sync' } and trashed = false"), email, new Set(known));
  const inv = await seenBy(C, "colleague@example.org", [f1]);
  assert.deepEqual(inv.map((i) => i.fileId).sort(), [f2, f3].sort());
  assert.equal(inv.find((i) => i.fileId === f2)!.from, "lab");
  assert.ok(inv.find((i) => i.fileId === f3)!.name.startsWith("Outbreak ICU"));
  // Another person with access to the same file does not see the colleague's invitations.
  assert.deepEqual(await seenBy(O, "other@example.org", [f1]), []);
  // Opened (known) or dismissed experiments are not announced again; the owner never sees their own invitations.
  assert.deepEqual((await seenBy(C, "colleague@example.org", [f1, f2, f3])).length, 0);
  assert.deepEqual(await seenBy(A, "lab@example.org"), []);
  // Only the last few invitations are kept (sharing the same experiment again replaces its invitation).
  await announceShare(A.client, "colleague@example.org", f2, "Ward 4 again");
  assert.equal(readInvites(drive.files.get(f1)!).filter((i) => i.fileId === f2).length, 1);
  for (let i = 0; i < MAX_INVITES + 2; i++) await announceShare(A.client, "colleague@example.org", `other-${i}`, `Again ${i}`);
  const carrier = drive.files.get(f1)!;
  assert.equal(readInvites(carrier).length, MAX_INVITES);
  assert.equal(readInvites(carrier).at(-1)!.name, `Again ${MAX_INVITES + 1}`);
  assert.equal(carrier.appProperties!.aj, "sync");
  assert.deepEqual(kinds(await C.sync({ all: false })), []);
});

console.log(`\n${passed} tests passed`);
