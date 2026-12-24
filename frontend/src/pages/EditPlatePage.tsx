// Correct a saved plate without repeating the analysis: antibiotics, zones, breakpoints, categories, disks added,
// moved or removed, and the disk diameter. It is the last step of the wizard on the saved image.
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, type Circle, type ExperimentDetail, type Plate } from "../api";
import { speciesStatus } from "../breakpointSpecies";
import AntibioticSelect, { antibioticOptions } from "../components/AntibioticSelect";
import { useImageUrl } from "../components/AsyncImage";
import CircleNudge from "../components/CircleNudge";
import { organismOf } from "../expertRules";
import { plateSaved } from "../handoff";
import { indicationFit } from "../indication";
import { editedMeasurements, editRows, editScale, newReading, recategorised, withAntibiotic, type EditRow } from "../plateEdit";
import { useSession } from "../session";
import { zoneDoubt, type Reading } from "../wizardState";
import { HaloStep } from "./WizardPage";

export default function EditPlatePage() {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  const { catalog } = useSession();
  const [plate, setPlate] = useState<Plate | null>(null);
  const [exp, setExp] = useState<ExperimentDetail | null>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [rows, setRows] = useState<EditRow[]>([]);
  const [diskMm, setDiskMm] = useState(6);
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [legacy, setLegacy] = useState<string[]>([]);
  const saved = useRef("");
  const added = useRef(0);

  useEffect(() => {
    let alive = true;
    (async () => {
      const p = await api.plate(id);
      const e = await api.experiment(p.experiment_id);
      const { results } = p.measurements.length ? await api.plateHalos(id, { measure: false, antibiotic_ids: p.measurements.map((m) => m.antibiotic.id),
        disks: p.measurements.map((m) => ({ cx: m.disk_cx, cy: m.disk_cy, r: m.disk_r })) }) : { results: [] };
      if (!alive) return;
      const r = editRows(p, results.map((x) => x.breakpoints), e.standard);
      saved.current = JSON.stringify([r, p.disk_mm]);
      setLegacy(recategorised(p, r, e.standard).map((m) => m.antibiotic.name));
      setRows(r); setDiskMm(p.disk_mm); setSelected(r[0]?.disk.id ?? null); setExp(e); setPlate(p);
    })().catch((e) => { if (alive) setLoadError(e.message); });
    return () => { alive = false; };
  }, [id]);

  const src = useImageUrl(plate ? () => api.plateImage(plate.id, false) : null, [plate?.id]);
  useEffect(() => {
    if (!src) return;
    const img = new Image();
    img.onload = () => setSize({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => setLoadError("The image of this plate could not be opened");
    img.src = src;
  }, [src]);

  const changed = plate !== null && JSON.stringify([rows, diskMm]) !== saved.current;
  useEffect(() => {
    if (!changed) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [changed]);

  if (loadError) return <div className="page"><p className="error">{loadError}</p><Link to={`/plates/${id}`}>Back to the plate</Link></div>;
  const antibiogram = exp?.antibiograms.find((a) => a.id === plate?.antibiogram_id);
  if (!plate || !exp || !antibiogram || !src || !size) return <div className="page"><p className="muted">Loading…</p></div>;

  const isolate = organismOf(antibiogram);
  const undecided = (r: Reading) => r.breakpoint_id === null && !r.categoryOverride && r.breakpoints.some((b) =>
    indicationFit(b.case, isolate.indication) !== "other" && speciesStatus(b, catalog.antibioticById.get(r.of.antibiotic_id)?.name ?? "", isolate) === "unknown");
  const scale = editScale(plate, diskMm);
  const idx = Math.max(0, rows.findIndex((r) => r.disk.id === selected));
  const row = rows[idx];
  const setRow = (diskId: string, f: (r: EditRow) => EditRow) => setRows((rs) => rs.map((r) => (r.disk.id === diskId ? f(r) : r)));
  const moveDisk = (diskId: string, c: Circle) => setRow(diskId, (r) => ({ ...r, disk: { id: diskId, cx: c.cx, cy: c.cy, r: c.r } }));

  const run = async (message: string, f: () => Promise<void>) => {
    setBusy(message); setError(null);
    try { await f(); } catch (e) { setError((e as Error).message); } finally { setBusy(null); }
  };
  const setAntibiotic = (r: EditRow, antibiotic: number) => run("Looking up the breakpoints…", async () => {
    const { results: [h] } = await api.plateHalos(id, { disks: [r.disk], antibiotic_ids: [antibiotic], measure: false });
    setRow(r.disk.id, (x) => withAntibiotic(x, antibiotic, h.breakpoints, h.breakpoint_id));
  });
  /** The zone of one disk. The others are needed too: they limit how far it can reach. */
  const measureOne = async (disk: Circle, antibiotic: number, others: EditRow[]) => {
    const { results } = await api.plateHalos(id, { disks: [disk, ...others.map((o) => o.disk)].map(({ cx, cy, r }) => ({ cx, cy, r })),
      antibiotic_ids: [antibiotic, ...others.map((o) => o.antibiotic_id)] });
    return results[0];
  };
  const measure = (r: EditRow) => run("Measuring the zone…", async () => {
    const h = await measureOne(r.disk, r.antibiotic_id, rows.filter((x) => x !== r));
    setRow(r.disk.id, (x) => ({ ...x, reading: { ...x.reading, halo_r: h.halo_r, review: h.review, confirmed: false, checked: false, categoryOverride: null } }));
  });
  const addDisk = (cx: number, cy: number) => run("Measuring the zone…", async () => {
    setAdding(false);
    const radii = rows.map((r) => r.disk.r).sort((a, b) => a - b);
    const disk = { id: `new${++added.current}`, cx, cy, r: radii[radii.length >> 1] };
    // It starts with the antibiotic of the selected disk, to be changed: the user must check it before saving.
    const h = await measureOne(disk, row.antibiotic_id, rows);
    setRows((rs) => [...rs, { disk, antibiotic_id: row.antibiotic_id, blank: false, reading: newReading({ halo_r: h.halo_r, breakpoints: h.breakpoints,
      breakpoint_id: h.breakpoint_id, review: true, confirmed: false, checked: false }, disk, row.antibiotic_id, scale) }]);
    setSelected(disk.id);
  });
  const remove = (r: EditRow) => {
    if (!confirm(`Remove ${catalog.antibioticById.get(r.antibiotic_id)?.name ?? "this disk"} from the plate? It is not deleted until you save the changes.`)) return;
    const rest = rows.filter((x) => x !== r);
    setRows(rest);
    setSelected(rest[Math.min(idx, rest.length - 1)].disk.id);
  };
  const back = () => { if (!changed || confirm("Discard the changes of this plate?")) navigate(`/plates/${id}`); };
  const save = () => run("Saving the changes…", async () => {
    const pending = rows.filter((r) => zoneDoubt(r.reading, scale, exp.standard));
    if (pending.length) {
      setSelected(pending[0].disk.id);
      throw new Error(`${pending.length} disk(s) are marked "review": check the antibiotic and the zone of each of them, and confirm it, before saving`);
    }
    const open = rows.filter((r) => undecided(r.reading)).length;
    if (open && !confirm(`The breakpoint of ${open} antibiotic(s) depends on the species: they will be saved as "Not available". Save anyway?`)) return;
    await api.updatePlate(id, { disk_mm: diskMm, measurements: editedMeasurements(rows) });
    plateSaved(exp.id);
    navigate(`/plates/${id}`);
  });

  return (
    <div className="page wizard">
      <nav className="crumbs">
        <Link to="/">Experiments</Link> / <Link to={`/experiments/${exp.id}`}>{exp.name}</Link> / <Link to={`/plates/${id}`}>Plate</Link> / Edit
      </nav>
      <h1>Edit plate</h1>
      {error && <p className="error" role="alert">{error}</p>}
      {busy && <p className="muted" role="status">{busy}</p>}
      {legacy.length > 0 && <p className="note">Since this plate was saved, the rounding of the diameters or your own breakpoints have changed. If you
        save changes, these results also take the category shown here: {legacy.join(", ")}.</p>}
      <HaloStep
        src={src} width={size.width} height={size.height} disks={rows.map((r) => r.disk)} antibioticIds={rows.map((r) => r.antibiotic_id)}
        isolate={isolate} undecided={undecided} setOrganism={null} genus={antibiogram.genus} species={antibiogram.species}
        readings={rows.map((r) => r.reading)} pxPerMm={scale} diskMm={diskMm} exp={exp} target={antibiogram.id} qcId=""
        setReadings={(f) => setRows((rs) => {
          const next = typeof f === "function" ? f(rs.map((r) => r.reading)) : f;
          return rs.map((r, i) => ({ ...r, reading: next[i] }));
        })}
        selected={selected} setSelected={setSelected} onBack={back} backLabel="Cancel" onSave={save} saveLabel="Save changes" busy={!!busy || !changed}
        locked={!!busy} onMoveDisk={moveDisk} onAddDisk={adding ? addDisk : undefined}
        plateTools={<div className="edit-tools">
          <label>Disk diameter (mm)
            <input type="number" min={3} max={15} step={0.1} value={diskMm}
              onChange={(e) => { const v = Number(e.target.value); if (v >= 3 && v <= 15) setDiskMm(v); }} />
          </label>
          <button type="button" aria-pressed={adding} disabled={!!busy || rows.length >= 40} onClick={() => setAdding(!adding)}>{adding ? "Click the disk in the image…" : "Add a missing disk"}</button>
        </div>}
        diskTools={<>
          <div className="field"><span>Antibiotic</span>
            <AntibioticSelect key={row.disk.id} aria-label="Antibiotic of this disk" options={antibioticOptions(catalog.antibiotics)} value={row.antibiotic_id}
              disabled={!!busy} onChange={(v) => { if (v !== row.antibiotic_id) void setAntibiotic(row, v); }} />
          </div>
          <label className="check" title="Impregnated by the lab: its code is not learned"><input type="checkbox" checked={row.blank}
            onChange={(e) => setRow(row.disk.id, (r) => ({ ...r, blank: e.target.checked }))} /> Blank disk (no printed code)</label>
          <details><summary>Position of the disk</summary>
            <CircleNudge circle={row.disk} width={size.width} height={size.height} onChange={(c) => moveDisk(row.disk.id, c)} />
          </details>
          <div className="edit-tools">
            <button type="button" disabled={!!busy} onClick={() => measure(row)}>Measure the zone again</button>
            <button type="button" className="danger ghost" disabled={!!busy || rows.length < 2} onClick={() => remove(row)}>Remove this disk</button>
          </div>
        </>}
      />
    </div>
  );
}
