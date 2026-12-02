// Google Drive connection, backups, auto-save, sync and sharing (browser build only; loaded lazily).
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  autosaveEnabled, clearMessage, connect, describe, disconnect, dismissInvitation, driveConfigured, importDriveBackup, linkedCount,
  listDriveBackups, openInvitation, openShared, pickerConfigured, previewDriveBackup, saveAllToDrive, saveExperimentToDrive, setAutosave,
  setShareNotices, setSyncAll, shareExperiment, shareNoticesEnabled, sharing, stopSharing, syncAllEnabled, syncNow, useDrive, type BackupPreview, type DriveFile,
  type ShareRole, type Sharing,
} from "../browser/cloud";

export function DriveStatus() {
  const { auth, sync } = useDrive();
  const [error, setError] = useState<string | null>(null);
  if (auth.status === "unconfigured") return null;
  const reconnect = () => { setError(null); connect().catch((e) => setError(describe(e))); };
  return (
    <>
      {(auth.status === "expired" || (auth.status === "disconnected" && sync.dirty > 0)) && (
        <p className="warn drive-banner">
          {auth.status === "expired" ? "The Google Drive session has expired" : "Google Drive is not connected"}
          {sync.dirty ? ` (${sync.dirty} experiment(s) waiting to be saved)` : ""}.{" "}
          <button className="small" onClick={reconnect}>Reconnect</button>
        </p>
      )}
      {auth.status === "connected" && pickerConfigured && sync.invitations.map((i) => (
        <p key={i.fileId} className="note drive-banner" role="status">
          <b>{i.from}</b> shared the experiment “{i.name}” with you.{" "}
          <button className="small primary" onClick={() => {
            setError(null);
            openInvitation(i.fileId).catch((e) => setError(describe(e)));
          }}>Open it</button>{" "}
          <button className="link small" onClick={() => dismissInvitation(i.fileId)} title="Hide this notice; you can still open it with Open shared experiment">Dismiss</button>
        </p>
      ))}
      {sync.busy && <p className="muted small">{sync.busy}</p>}
      {sync.message && (
        <p className={`${sync.message.kind === "ok" ? "ok" : sync.message.kind === "warn" ? "warn" : "error"} drive-banner`}>
          {sync.message.text} <button className="link small" onClick={clearMessage}>Dismiss</button>
        </p>
      )}
      {error && <p className="error">{error}</p>}
    </>
  );
}

/** "Connect Google Drive" or, when connected, the account and the backup actions. */
export default function DrivePanel({ experimentCount, onImported }: { experimentCount: number; onImported: (n: number) => void }) {
  const { auth, sync } = useDrive();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [backups, setBackups] = useState<DriveFile[] | null>(null);
  const [autosave, setAuto] = useState(autosaveEnabled());
  const [params, setParams] = useSearchParams();
  const openId = params.get("open");

  // Reload the experiment list when a sync changed it.
  const revision = useRef(sync.revision);
  useEffect(() => {
    if (sync.revision !== revision.current) { revision.current = sync.revision; onImported(0); }
  }, [sync.revision, onImported]);

  if (!driveConfigured) return null;

  async function run(message: string, fn: () => Promise<void>) {
    setBusy(message);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (e) {
      setError(describe(e));
    } finally {
      setBusy(null);
    }
  }

  const doConnect = () => run("Connecting to Google Drive…", connect);

  const load = (b: DriveFile) => run(`Downloading ${b.name}…`, async () => {
    const p: BackupPreview = await previewDriveBackup(b);
    const existing = p.experiments.filter((e) => e.exists);
    const names = p.experiments.map((e) => `• ${e.name}${e.exists ? " (already here: added as a copy)" : ""}`).join("\n");
    if (!confirm(`Add ${p.experiments.length} experiment(s) from Google Drive to this browser?\n\n${names}`
      + (existing.length ? "\n\nExperiments already in this browser are not overwritten." : ""))) return;
    const n = await importDriveBackup(p);
    setNotice(`${n} experiment(s) loaded from Google Drive.`);
    onImported(n);
  });

  const connectedOrExpired = auth.status === "connected" || auth.status === "expired";
  const syncAll = connectedOrExpired && syncAllEnabled();
  const notices = connectedOrExpired && shareNoticesEnabled();
  const linked = connectedOrExpired ? linkedCount() : 0;

  const toggleSyncAll = (on: boolean) => {
    if (on && !confirm(`Keep all the experiments of this browser (${experimentCount}) in sync with the folder AntibiogramJ/Sync of ${auth.status === "connected" ? auth.email : "your Google Drive"}?\n\n`
      + "Do the same on your other computers to see and continue the same experiments there. Changes and deletions are "
      + "sent both ways; if an experiment is changed in two places at once, both versions are kept.")) return;
    setSyncAll(on).catch((e) => setError(describe(e)));
  };

  const open = (ids: string[] = []) => run("Opening the Google Picker…", async () => {
    if (auth.status !== "connected") await connect();
    const names = await openShared(ids);
    if (names.length) {
      setNotice(`Opened: ${names.join(", ")}.`);
      onImported(names.length);
    }
    if (ids.length) setParams({}, { replace: true });
  });

  return (
    <section className="card drive-panel">
      <div className="section-head">
        <div>
          <h2>Google Drive</h2>
          {connectedOrExpired ? (
            <p className="muted small">Connected as <b>{auth.email}</b>. AntibiogramJ only sees the files it creates in the
              folder <i>AntibiogramJ</i> of your Drive.</p>
          ) : (
            <p className="muted small">Optional: save experiments to your own Google Drive, load them on another computer and
              receive photos taken with your phone. Nothing is sent anywhere else. <a href="privacy.html" target="_blank" rel="noreferrer">Privacy</a></p>
          )}
        </div>
        <div className="actions">
          {auth.status === "connecting" && <span className="muted small">Waiting for Google…</span>}
          {auth.status === "disconnected" && (
            <button className="primary" onClick={doConnect} disabled={!!busy}>{auth.wasConnected ? "Reconnect Google Drive" : "Connect Google Drive"}</button>
          )}
          {auth.status === "expired" && <button className="primary" onClick={doConnect} disabled={!!busy}>Reconnect</button>}
          {auth.status === "connected" && (
            <>
              <button onClick={() => run("Saving all experiments to Google Drive…", async () => {
                const f = await saveAllToDrive(experimentCount);
                setNotice(`Saved "${f.name}" in AntibiogramJ/Backups.`);
              })} disabled={!!busy || experimentCount === 0}>Save all to Drive</button>
              <button onClick={() => run("Listing backups…", async () => setBackups(backups ? null : await listDriveBackups()))} disabled={!!busy}>
                {backups ? "Close list" : "Load from Drive"}</button>
              {(syncAll || linked > 0) && (
                <button onClick={() => run("Syncing…", async () => { await syncNow(); })} disabled={!!busy || !!sync.busy}>Sync now</button>
              )}
              {pickerConfigured && <button onClick={() => open()} disabled={!!busy}>Open shared experiment…</button>}
              <Link className="button" to="/inbox">Inbox</Link>
            </>
          )}
          {connectedOrExpired && <button className="ghost small" onClick={() => { setBackups(null); void disconnect(); }}>Disconnect</button>}
        </div>
      </div>
      {openId && (
        <p className="warn drive-banner">
          {pickerConfigured ? "Someone shared an AntibiogramJ experiment with you." : "Someone shared an AntibiogramJ experiment with you, but opening shared experiments is not configured in this build: download the file from \"Shared with me\" in Google Drive and use Restore."}
          {pickerConfigured && <button className="small primary" onClick={() => open([openId])} disabled={!!busy}>Open it</button>}
          <button className="link small" onClick={() => setParams({}, { replace: true })}>Dismiss</button>
        </p>
      )}
      {connectedOrExpired && (
        <label className="check small">
          <input type="checkbox" checked={syncAll} onChange={(e) => toggleSyncAll(e.target.checked)} />
          Keep all experiments in sync with Google Drive, to use them on several computers
          {syncAll && sync.lastSync && <span className="muted"> (last sync {sync.lastSync.toLocaleTimeString()})</span>}
          {!syncAll && linked > 0 && <span className="muted"> ({linked} shared experiment(s) are kept in sync anyway)</span>}
        </label>
      )}
      {connectedOrExpired && pickerConfigured && (
        <label className="check small" title="Works for people who have already shared an experiment with you that you opened; the first one arrives by Google's e-mail">
          <input type="checkbox" checked={notices} onChange={(e) => setShareNotices(e.target.checked).catch((err) => setError(describe(err)))} />
          Tell me when someone shares another experiment with me
        </label>
      )}
      {connectedOrExpired && (
        <label className="check small">
          <input type="checkbox" checked={autosave} onChange={(e) => { setAuto(e.target.checked); setAutosave(e.target.checked); }} />
          Save a backup of the experiment to AntibiogramJ/Backups every time a plate is saved
        </label>
      )}
      {busy && <p className="muted small">{busy}</p>}
      {notice && <p className="ok">{notice}</p>}
      {error && <p className="error">{error}</p>}
      {backups && (
        backups.length === 0 ? <p className="muted">There are no backups in AntibiogramJ/Backups yet.</p> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Backup</th><th>Saved</th><th className="num">Size</th><th /></tr></thead>
              <tbody>
                {backups.map((b) => (
                  <tr key={b.id}>
                    <td>
                      {b.appProperties?.aj === "full" ? <><b>All experiments</b> <span className="muted">({b.appProperties.count ?? "?"})</span></>
                        : <b>{b.appProperties?.name ?? b.name}</b>}
                      {b.appProperties?.conflict && <span className="tag tag-warn">conflict copy</span>}
                      <div className="muted small">{b.name}</div>
                    </td>
                    <td>{b.modifiedTime ? new Date(b.modifiedTime).toLocaleString() : ""}</td>
                    <td className="num">{b.size ? `${(Number(b.size) / 1e6).toFixed(1)} MB` : ""}</td>
                    <td className="actions"><button className="small" onClick={() => load(b)} disabled={!!busy}>Load</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}
    </section>
  );
}

/** "Save to Drive" for one experiment (shown when connected). */
export function SaveExperimentButton({ experimentId }: { experimentId: number }) {
  const { auth } = useDrive();
  const [state, setState] = useState<{ busy?: boolean; text?: string; kind?: "ok" | "warn" | "error" }>({});
  const [sharingOpen, setSharingOpen] = useState(false);
  if (auth.status !== "connected" && auth.status !== "expired") return null;
  const save = async () => {
    setState({ busy: true });
    try {
      const r = await saveExperimentToDrive(experimentId);
      setState(r.conflict
        ? { kind: "warn", text: `This experiment was changed in Google Drive from another device; saved as a separate copy "${r.name}".` }
        : { kind: "ok", text: "Saved to Google Drive (AntibiogramJ/Backups)." });
    } catch (e) {
      setState({ kind: "error", text: describe(e) });
    }
  };
  return (
    <>
      <button onClick={save} disabled={state.busy}>{state.busy ? "Saving…" : "Save to Drive"}</button>
      <button onClick={() => setSharingOpen(!sharingOpen)} disabled={auth.status !== "connected"}
        title="Share this experiment with another person through Google Drive">{sharingOpen ? "Close sharing" : "Share…"}</button>
      {state.text && <p className={`${state.kind} drive-inline`}>{state.text}</p>}
      {sharingOpen && <ShareExperiment experimentId={experimentId} />}
    </>
  );
}

function ShareExperiment({ experimentId }: { experimentId: number }) {
  const [info, setInfo] = useState<Sharing | null | undefined>(undefined);
  const [form, setForm] = useState<{ email: string; role: ShareRole; message: string; notify: boolean }>({ email: "", role: "reader", message: "", notify: true });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    sharing(experimentId).then(setInfo).catch((e) => { setInfo(null); setError(describe(e)); });
  }, [experimentId]);

  async function run(message: string, fn: () => Promise<void>) {
    setBusy(message);
    setError(null);
    setNotice(null);
    try { await fn(); } catch (e) { setError(describe(e)); } finally { setBusy(null); }
  }

  const share = (e: React.FormEvent) => {
    e.preventDefault();
    void run("Sharing…", async () => {
      setInfo(await shareExperiment(experimentId, form.email, form.role, form.message, form.notify));
      setNotice(`Shared with ${form.email}${form.notify ? "; Google sends them an e-mail with the link" : ""}.`);
      setForm({ ...form, email: "", message: "" });
    });
  };

  const others = info?.permissions.filter((p) => p.role !== "owner") ?? [];
  return (
    <div className="card drive-share drive-inline">
      <h3>Share this experiment</h3>
      <p className="muted small">The experiment (plates, images and results) is saved to a file in <i>AntibiogramJ/Sync</i> of
        your Google Drive and kept in sync from now on. The other person needs a Google account: they open AntibiogramJ,
        connect their Drive and click <b>Open shared experiment</b> (or the link in Google's e-mail). With <b>Can edit</b>,
        the plates they add come back to you when you both sync; with <b>Can view</b>, their changes stay in their own copy.
        Do not share patient-identifying data.</p>
      {info === undefined ? <p className="muted small">Checking who has access…</p> : info && !info.canShare ? (
        <p className="muted small">Only its owner can share this experiment.</p>
      ) : (
        <form className="form-grid" onSubmit={share}>
          <label>Google account e-mail
            <input type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="colleague@example.org" />
          </label>
          <label>Access
            <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as ShareRole })}>
              <option value="reader">Can view</option>
              <option value="writer">Can edit</option>
            </select>
          </label>
          <label className="span2">Message (optional)
            <textarea maxLength={500} value={form.message} onChange={(e) => setForm({ ...form, message: e.target.value })} />
          </label>
          <label className="check small span2">
            <input type="checkbox" checked={form.notify} onChange={(e) => setForm({ ...form, notify: e.target.checked })} />
            Send an e-mail from Google with the link
          </label>
          <div className="span2"><button className="primary" disabled={!!busy}>Share</button></div>
        </form>
      )}
      {others.length > 0 && (
        <>
          <h4>People with access</h4>
          <ul className="share-list">
            {others.map((p) => (
              <li key={p.id}>
                {p.displayName || p.emailAddress || p.type} {p.emailAddress && p.displayName ? <span className="muted">({p.emailAddress})</span> : null}
                {" "}<span className="tag">{p.role === "writer" ? "can edit" : p.role === "reader" ? "can view" : p.role}</span>
                {info!.ownedByMe && (
                  <button className="link small" disabled={!!busy} onClick={() => run("Removing access…", async () => {
                    await stopSharing(info!.fileId, p.id);
                    setInfo(await sharing(experimentId));
                  })}>Remove</button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {info && (
        <p className="small">Link for the people with access:{" "}
          <button type="button" className="link small" onClick={() => navigator.clipboard.writeText(info.link).then(() => setNotice("Link copied."), () => setNotice(info.link))}>Copy link</button>
        </p>
      )}
      {busy && <p className="muted small">{busy}</p>}
      {notice && <p className="ok">{notice}</p>}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
