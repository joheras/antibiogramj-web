# Google Drive and phone capture (browser version)

The browser version can optionally use the user's **own** Google Drive to

* save experiments (per experiment, or all of them) and load them on another computer;
* auto-save an experiment every time a plate is saved;
* **keep all experiments in sync** between the computers where the same Google account is connected (opt-in);
* **share an experiment** with another person's Google account (can view / can edit); they open it in their
  AntibiogramJ with **Open shared experiment** (Google Picker) and it stays in sync;
* send photos taken with a phone (**Capture**) to `AntibiogramJ/Inbox`, and analyse them later on a computer
  (**Inbox** → *Analyse* opens the wizard with the photo and organism data; after saving, the photo goes to
  `Inbox/Processed`).

The **Inbox** also has a local import queue (no cloud) for photos copied to the computer by other means.

## How it works

* Sign-in: [Google Identity Services](https://developers.google.com/identity/oauth2/web/guides/use-token-model)
  token client. `accounts.google.com/gsi/client` is loaded only when the user clicks *Connect Google Drive*.
  The access token (≈1 h) is kept in memory only. It is **renewed at the user's next click or key press** from
  5 minutes before it expires (or once it has expired): a capturing `click`/`keydown` listener calls
  `requestAccessToken({ prompt: "", login_hint })` synchronously inside the gesture, as browsers only allow
  Google's pop-up there (it opens and closes by itself); Drive calls started by that click wait for the new token,
  and what was queued is sent after it. A silent renewal without any pop-up is not possible on a static site (the
  token model has no refresh tokens and no hidden-iframe flow; refresh tokens need the authorization-code flow
  with a client secret on a server). If the pop-up is blocked or closed, renewal stops (no repeated pop-ups) and
  the app asks the user to **Reconnect**, keeping pending work (auto-saves, photo uploads) queued. After a page
  reload the user connects again (the e-mail used as login hint is not stored).
* Scope: `https://www.googleapis.com/auth/drive.file` only (non-sensitive): the app sees only files it created
  and files the user chooses in the Google Picker.
* Drive REST API v3 from the browser (`src/browser/drive.ts`, sync engine `src/browser/sync.ts`, both tested by
  `npm run test:drive` against a fake Drive with several accounts).
* Layout in Drive:
  ```
  AntibiogramJ/
    Backups/   <experiment>.antibiogramj.json          one file per experiment, updated in place
               All experiments <date>.antibiogramj.json  "Save all" (new file each time)
    Sync/      <experiment>.antibiogramj.json          live copy of each synced or shared experiment
               <experiment> (deleted).antibiogramj.json  tombstone of an experiment deleted while synced
    Inbox/     <date> <organism> <id>.jpg / .json (sidecar) [/ original.<ext>]
      Processed/
  ```
* Backups use the same format as *Back up* to a file. Experiments have a stable `uid`; loading never overwrites
  (an experiment already present is added as a copy).
* Conflicts: each device remembers the Drive `version` of the files it wrote/read. If the file changed in Drive
  since (another computer saved it), the device writes a separate `(conflict, <device> <date>)` copy instead.
* Sync (`sync.ts`): one file per experiment in `AntibiogramJ/Sync`, in the backup format (one experiment),
  with `appProperties` `aj=sync`, `uid`, `name`, `hash`, `deleted`. The files are listed by `appProperties`
  (not by folder), so experiments shared with the user and opened with the Picker are included.
  * `hash` is a SHA-256 of the experiment's records without local ids or image keys (sorted keys), the same in
    every browser holding the same experiment, so first syncs of experiments that are already on both sides
    (e.g. loaded earlier from a backup) are linked without transfers. Images are not hashed: a plate's image never
    changes without its record.
  * Each browser keeps, per account (keyed by the id of the account's `AntibiogramJ` folder) and per experiment,
    the hash both sides had at the last sync (`aj.drive.syncState.<folder id>` in localStorage). Then:
    only the local side changed → upload; only Drive changed → the local experiment is replaced (same local id);
    both changed, or a read-only shared experiment was edited here → the Drive version stays as the experiment and
    the local version becomes a separate experiment *"<name> (conflict copy, <device> <date>)"* (or *"my copy"*),
    which syncs as a new experiment. Nothing is overwritten without a copy.
  * Only what the user deletes is deleted in Drive (`src/browser/deletions.ts` keeps the uids). An experiment missing
    for another reason, e.g. a browser that lost its database, is downloaded again.
  * An experiment changed here while the sync runs is neither replaced nor deleted: it is left for the next sync.
  * Deletions: an experiment deleted locally whose file is unchanged turns its file into a tombstone (small JSON,
    `deleted=1`; the file is not trashed, so the other computers learn about it), and the other computers delete
    it if they had not changed it; if they had, the edit wins and the experiment comes back. A file removed by hand
    from Drive is recreated from the local copy.
  * When: on connecting, on *Sync now*, 3 s after a plate is saved, when the page becomes visible / the connection
    returns and every 2 minutes while connected. A sync without changes costs two list requests.
  * "Keep all experiments in sync" is off by default (per account and browser). When off, only the experiments
    shared by or with the user are synced ("linked", `keep`).
  * Drive v3 has no conditional update (If-Match): just before overwriting a file the app reads its hash again
    and, if it changed since the listing, leaves it for the next sync (where it is a normal conflict). The
    remaining window is the duration of one upload request.
* Sharing (`cloud.ts` `shareExperiment`): the experiment is synced (so it gets its file in `Sync/` and stays
  linked) and a Drive permission (`type=user`, `role=reader|writer`) is created for the e-mail address; Google
  e-mails the person (optional) with the app link `…/#/?open=<fileId>`. The experiment page lists the people with
  access and can remove them (Drive permissions API; allowed with `drive.file` on files the app created).
  * The recipient's app cannot see the file (scope `drive.file`) until they choose it in the **Google Picker**
    (`src/browser/picker.ts`, `setAppId(<project number>)` grants `drive.file` access to the chosen file). The
    link `#/?open=<fileId>` shows the Picker with just that file (`DocsView.setFileIds`). Then it is downloaded and
    kept in sync like the user's own experiments, even with "sync all" off.
  * *Can edit*: the recipient's changes are written to the owner's file (owner's quota) and reach the owner on
    their next sync. *Can view*: the recipient's own edits stay in a "my copy" experiment of theirs.
  * The recipient deleting it only forgets it in their browser (the file id is remembered so it is not downloaded
    again; *Open shared experiment* brings it back). The owner deleting it leaves the recipient's copy as their own
    experiment. Revoking access: the recipient keeps a copy (it is re-created in their own `Sync/` folder).
  * Without the Picker API key (below), sharing still works for the owner, and the recipient can download the
    file from *Shared with me* in Drive and use **Restore** (a copy, not linked).
  * Alternatives considered: broader scopes (`drive`, `drive.readonly`) are restricted/sensitive and need a
    security assessment; Drive's "Open with" integration needs the Drive UI integration and installing the app in
    each user's Drive; "anyone with the link" sharing is not offered because of the clinical nature of the data.
* Notices of new shares (`invites.ts`): the recipient's app cannot discover a file shared with them before it is
  picked, but it sees the files of the same person it already opened. So `shareExperiment` also writes an
  invitation on the sharer's sync files that the recipient can already open (found with
  `'me' in owners and ('<email>' in readers or '<email>' in writers)`): appProperties `inv0`…`inv4` =
  `<recipient tag>|<file id>|<name>` (the last 5; the same experiment again replaces its invitation; 124 bytes per
  key and value, so the name is shortened). The tag is the first 12 hex digits of SHA-256 of the lower-case
  address: other people with access to that file (their apps read the same appProperties) do not see it, and the
  address is not written. After each sync the recipient's app lists the sync files shared with them and shows the
  invitations for its own tag whose file is not synced, ignored or dismissed (`aj.drive.dismissedInvites.<folder id>`)
  as a banner with *Open it* (the Picker restricted to that file); on by default, `aj.drive.shareNotices.<folder id>`.
  The first share from a person has no in-app notice (only Google's e-mail with the `#/?open=` link), and the notice
  appears at the recipient's next sync (every 2 minutes while connected with something shared or synced).
* Captures: photos are downscaled to 3000 px JPEG (the original can be added); the JSON sidecar (organism,
  strain, sample, notes, device, date, small thumbnail) is uploaded last and marks the capture complete. Uploads
  are queued in IndexedDB (`antibiogramj-capture` database) and retried when back online; interrupted uploads
  reuse the parts already sent.

## Google Cloud setup (owner of the deployment)

1. Create a project at <https://console.cloud.google.com/> and enable the **Google Drive API**.
2. OAuth consent screen: *External*; app name, support and developer e-mails; scope `.../auth/drive.file`;
   publishing status *Testing* with the test users' Gmail addresses (max. 100).
3. Credentials → *OAuth client ID* → *Web application*, authorised JavaScript origins
   `https://joheras.github.io` and `http://localhost:8090` (no redirect URIs; no client secret is used).
4. Put the client ID (public, not a secret) in `frontend/.env.browser` as `VITE_GOOGLE_CLIENT_ID`.
5. To open experiments shared by other people: enable the **Google Picker API** in the same project, create an
   **API key** (Credentials → Create credentials → API key), restrict it to *Websites*
   `https://joheras.github.io/*` and `http://localhost:8090/*` and to the API *Google Picker API*, and put it in
   `frontend/.env.browser` as `VITE_GOOGLE_API_KEY` (public by design; the restrictions protect it). The Picker's
   app id is the project number, taken from the client ID (override with `VITE_GOOGLE_APP_ID`). Without the key the
   *Open shared experiment* button is hidden.
6. To leave *Testing* (so anyone can sign in without the "unverified app" warning) Google verifies the brand:
   home page `https://joheras.github.io/antibiogramj-web/`, privacy policy
   `https://joheras.github.io/antibiogramj-web/privacy.html` (linked from the app footer), the domain verified in
   Google Search Console by a project owner, and optionally a logo. `drive.file` needs no scope verification.

Local testing with the real client ID: `npm run build:browser` and serve `dist-browser/` at
`http://localhost:8090` (e.g. `python3 -m http.server 8090 --directory dist-browser`); open it as `localhost`,
not `127.0.0.1`. While the app is in *Testing*, both the owner and the person an experiment is shared with must be
test users.
