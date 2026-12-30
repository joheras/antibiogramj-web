import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  api, bacteriaLabel, breakpointFamily, categorise, CATEGORIES, categoryLabel, familyLabel, NEAR_BREAKPOINT_MM, type BacteriaIn,
  type Circle, type Identification,
  type ExperimentDetail, type UploadResult,
} from "../api";
import { IndicationSelect, RestrictionTags } from "../components/AntibioticTags";
import { indicationFit, indicationLabel } from "../indication";
import SpecimenFields from "../components/SpecimenFields";
import { speciesStatus, type Isolate } from "../breakpointSpecies";
import { antibioticGroups } from "../customAntibiotics";
import CategoryBadge from "../components/CategoryBadge";
import { exampleBacteria, exampleFile } from "../example";
import { usesDesign } from "../design";
import { draftKey, dropDraft, loadDraft, saveDraft, type Draft, type WizardState } from "../draft";
import { clearHandoff, currentHandoff, photoDone, plateSaved, type PhotoSource } from "../handoff";
import { genusSuggestions, organismOf, speciesSuggestions } from "../expertRules";
import { useImageUrl } from "../components/AsyncImage";
import ImageEditor, { type EditorCircle } from "../components/ImageEditor";
import AntibioticSelect from "../components/AntibioticSelect";
import CircleNudge from "../components/CircleNudge";
import { nextPlateCircle, rotateCircle } from "../geometry";
import PhotoQualityNotice from "../components/PhotoQuality";
import { QcCell, QcStrainSelect } from "../components/Qc";
import { qcFamily, qcResult, qcStrain, QC_SOURCE } from "../qc";
import { onProgress } from "../progress";
import { useSession } from "../session";
import { choicesOf, keepChoices, keepReadings, lastDiskNumber, organismKey, printedContent, readingMm, usableDraft, withOrganism, zoneDoubt, type Choices, type Disk, type Reading } from "../wizardState";
import { Legend } from "./PlatePage";

const STEPS = ["Organism & image", "Pre-processing", "Disks", "Antibiotics", "Inhibition zones"];
const COLORS = { disk: "#ff00ff", halo: "#ffd400", s: "#2f6fff", r: "#ff3030", crop: "#00e0ff", done: "#2ecc71" };

let nextId = 0;
const newId = () => `d${++nextId}`;

export default function WizardPage() {
  const experimentId = Number(useParams().id);
  const navigate = useNavigate();
  const { catalog, user } = useSession();
  const [params] = useSearchParams();
  const isExample = params.get("example") === "1";
  // A photo chosen in the Inbox (Google Drive or the local import queue).
  const [handoff] = useState(() => (params.get("from") === "inbox" ? currentHandoff() : null));

  const [exp, setExp] = useState<ExperimentDetail | null>(null);
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Step 0
  const [target, setTarget] = useState<"new" | number>("new");
  const [bacteria, setBacteria] = useState<BacteriaIn>({ family_id: 0, genus: "", species: "", strain: "", sample: "", comments: "", qc_strain: "", indication: "", specimen_date: "", specimen_type: "" });
  const [bioReplicate, setBioReplicate] = useState(""); // of the next plate only
  const [file, setFile] = useState<File | null>(null);
  const [upload, setUpload] = useState<UploadResult | null>(null);
  // Step 1
  const [crop, setCrop] = useState<Circle | null>(null);
  const [autoContrast, setAutoContrast] = useState(true);
  const [working, setWorking] = useState<{ width: number; height: number; version: number } | null>(null);
  const [originalVersion, setOriginalVersion] = useState(0);
  // Quarter turns clockwise applied to the photo, and the plates of this photo already saved (several plates in
  // one photo): both are re-applied when the photo is uploaded again for its next plate.
  const [turns, setTurns] = useState(0);
  const [donePlates, setDonePlates] = useState<Circle[]>([]);
  const [handoffDone, setHandoffDone] = useState(false);
  /** Where the photo came from, until its first plate is saved. */
  const [source, setSource] = useState<PhotoSource | null>(handoff?.source ?? null);
  // Step 2
  const [disks, setDisks] = useState<Disk[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [addMode, setAddMode] = useState(false);
  const [diskMm, setDiskMm] = useState(6);
  // Step 3
  const [antibioticIds, setAntibioticIds] = useState<(number | null)[]>([]);
  const [choices, setChoices] = useState<Choices>({}); // antibioticIds by disk, as they were on leaving step 3
  const [idents, setIdents] = useState<Identification[]>([]);
  // Blank disks impregnated by the lab (by disk id): chosen by hand, not identified nor learned.
  const [blankDisks, setBlankDisks] = useState<Set<string>>(new Set());
  const [lastBlank, setLastBlank] = useState<number | null>(null);
  // Custom antibiotics first, then the catalogue by drug class (customAntibiotics.ts antibioticGroups).
  const abOptions = useMemo(() => antibioticGroups(catalog.antibiotics).flatMap(([group, abs]) =>
    abs.map((a) => ({ value: a.id, name: a.name, code: a.code, content: a.disk_content, group }))), [catalog.antibiotics]);
  // Step 4
  const [readings, setReadings] = useState<Reading[]>([]);
  const [pxPerMm, setPxPerMm] = useState(1);

  useEffect(() => {
    api.experiment(experimentId).then((e) => {
      setExp(e);
      if (e.antibiograms.length) setTarget(e.antibiograms[e.antibiograms.length - 1].id);
      if (handoff) {
        setFile(handoff.file);
        const b = handoff.bacteria;
        const same = (x?: string, y?: string) => (x ?? "").trim().toLowerCase() === (y ?? "").trim().toLowerCase();
        const match = b.genus?.trim() && e.antibiograms.find((a) => same(a.genus, b.genus) && same(a.species, b.species)
          && same(a.strain, b.strain) && same(a.sample, b.sample));
        if (match) setTarget(match.id);
        else {
          setTarget("new");
          setBacteria((cur) => ({ ...cur, ...b, family_id: b.family_id || cur.family_id }));
        }
      }
    }).catch((e) => setError(e.message));
  }, [experimentId]);

  // "Try it with an example plate": fill in the organism and load the bundled image.
  const loadExample = () => {
    setTarget("new");
    setBacteria(exampleBacteria(catalog));
    exampleFile().then(pickFile).catch((e) => setError(e.message));
  };
  useEffect(() => { if (isExample) loadExample(); }, [isExample]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Another photo: start again without rotation or saved plates. */
  const pickFile = (f: File | null) => {
    setFile(f);
    setTurns(0);
    setDonePlates([]);
  };

  // ------------------------------------------------------------ draft of the analysis (draft.ts)
  const key = draftKey(user.id, experimentId);
  const [found, setFound] = useState<{ draft: Draft; file: File } | null>(null);
  const expCreated = exp?.created_at;
  useEffect(() => {
    if (expCreated) loadDraft(key, expCreated).then(setFound).catch(() => undefined); // storage blocked: no drafts
  }, [key, expCreated]);

  /** Writes what is not stored yet; null when everything is. */
  const pending = useRef<(() => Promise<void>) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saved = useRef(false); // the plate is saved: nothing to keep until the next photo is opened
  useEffect(() => {
    if (!upload || !file || !expCreated || saved.current) return;
    const state: WizardState = { step, target, bacteria, crop, autoContrast, turns, donePlates, disks, diskMm, antibioticIds, choices,
      idents, blankDisks: [...blankDisks], lastBlank, readings, pxPerMm, source, bioReplicate };
    const write = async () => {
      await saveDraft({ key, experiment: expCreated, saved_at: Date.now(), state }, file);
      if (pending.current === write) pending.current = null;
    };
    pending.current = write;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void write().catch(() => undefined), 300);
  }, [upload, file, expCreated, key, step, target, bacteria, crop, autoContrast, turns, donePlates, disks, diskMm, antibioticIds, choices,
    idents, blankDisks, lastBlank, readings, pxPerMm, source, bioReplicate]);
  useEffect(() => {
    // Asks before leaving only if the draft could not be stored (or not yet).
    const leaving = (e: BeforeUnloadEvent) => { if (pending.current) e.preventDefault(); };
    window.addEventListener("beforeunload", leaving);
    return () => {
      window.removeEventListener("beforeunload", leaving);
      clearTimeout(timer.current);
      void pending.current?.().catch(() => undefined); // another page of the app
    };
  }, []);

  /** The plate was saved, or the draft is not wanted. */
  const forgetDraft = async () => {
    clearTimeout(timer.current);
    pending.current = null;
    setFound(null);
    await dropDraft(key).catch(() => undefined);
  };

  const resume = () => run("Recovering the analysis…", async () => {
    const s = usableDraft(found!.draft.state, exp!.antibiograms.map((a) => a.id), (id) => catalog.antibioticById.has(id));
    if (s.step > 0) {
      const up = await uploadTurned(found!.file, s.turns);
      const res = s.step > 1 ? await api.process(up.upload_id, s.crop, s.autoContrast) : null;
      setUpload(up);
      setOriginalVersion((v) => v + 1);
      setWorking((w) => res && { ...res, version: (w?.version ?? 0) + 1 });
    }
    nextId = Math.max(nextId, lastDiskNumber([...s.disks, ...s.readings.map((r) => r.of.disk)]));
    setFile(found!.file); setTarget(s.target); setBacteria(s.bacteria); setBioReplicate(s.bioReplicate ?? ""); setTurns(s.turns); setDonePlates(s.donePlates);
    setCrop(s.crop); setAutoContrast(s.autoContrast); setDisks(s.disks); setDiskMm(s.diskMm);
    setAntibioticIds(s.antibioticIds); setChoices(s.choices); setIdents(s.idents);
    setBlankDisks(new Set(s.blankDisks)); setLastBlank(s.lastBlank); setReadings(s.readings); setPxPerMm(s.pxPerMm);
    setSource(s.source); setHandoffDone(true);
    setSelected(s.step > 2 ? (s.disks[Math.max(0, s.readings.findIndex((r) => !r.checked))]?.id ?? null) : null);
    setFound(null);
    setStep(s.step);
  });

  const familyId = target === "new" ? bacteria.family_id : exp?.antibiograms.find((a) => a.id === target)?.family.id ?? 0;

  // The organism of the plate: it selects the breakpoints.
  const chosenAntibiogram = target === "new" ? null : exp?.antibiograms.find((a) => a.id === target);
  const { genus, species, indication = "" } = chosenAntibiogram ?? bacteria;
  const isolate = organismOf({ family: { name: catalog.families.find((f) => f.id === familyId)?.name ?? "" }, genus, species, indication });
  /** Its breakpoint depends on the species, and nobody has chosen one. */
  const undecided = (r: Reading) => r.breakpoint_id === null && !r.categoryOverride
    && r.breakpoints.some((b) => indicationFit(b.case, indication) !== "other" && speciesStatus(b, catalog.antibioticById.get(r.of.antibiotic_id)?.name ?? "", isolate) === "unknown");

  /** Genus, species and indication given in the last step: only the breakpoints change. */
  const setOrganism = target !== "new" ? null : (g: string, s: string, i: string) => {
    setBacteria({ ...bacteria, genus: g, species: s, indication: i });
    const o = organismOf({ family: { name: catalog.families.find((f) => f.id === familyId)?.name ?? "" }, genus: g, species: s, indication: i });
    setReadings((rs) => withOrganism(rs, o, (id) => catalog.antibioticById.get(id)?.name ?? ""));
  };

  async function run(message: string, fn: () => Promise<void>) {
    setBusy(message);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  // ------------------------------------------------------------ transitions
  async function uploadTurned(photo: File, quarterTurns: number): Promise<UploadResult> {
    const up = await api.upload(photo);
    if (!quarterTurns) return up;
    const r = await api.rotate(up.upload_id, quarterTurns);
    return { ...up, width: r.width, height: r.height, plate: up.plate && rotateCircle(up.plate, quarterTurns, up.width, up.height) };
  }

  const toPreprocessing = () => run("Uploading image and locating the plate…", async () => {
    if (!file) throw new Error("Choose an image of the plate");
    if (target === "new" && !bacteria.family_id) throw new Error("Choose the bacteria family");
    if (found && !confirm("There is an unfinished analysis in this experiment. Starting this one discards it. Continue?")) return;
    const up = await uploadTurned(file, turns);
    saved.current = false;
    setFound(null);
    setUpload(up);
    setOriginalVersion((v) => v + 1);
    setCrop(donePlates.length ? nextPlateCircle(up.plate, donePlates, up.width, up.height) : up.plate);
    setStep(1);
  });

  const rotate = (t: 1 | -1) => run("Rotating the image…", async () => {
    const up = upload!;
    const r = await api.rotate(up.upload_id, t);
    const turn = (c: Circle) => rotateCircle(c, t, up.width, up.height);
    setUpload({ ...up, width: r.width, height: r.height, plate: up.plate && turn(up.plate) });
    setCrop((c) => c && turn(c));
    setDonePlates((ds) => ds.map(turn));
    setTurns((x) => (x + t + 4) % 4);
    setOriginalVersion((v) => v + 1);
  });

  const toDisks = () => run("Pre-processing and detecting antibiotic disks…", async () => {
    const res = await api.process(upload!.upload_id, crop, autoContrast);
    setWorking((w) => ({ ...res, version: (w?.version ?? 0) + 1 }));
    const found = await api.detectDisks(upload!.upload_id);
    setDisks(found.disks.map((d) => ({ ...d, id: newId() })));
    setSelected(null);
    setStep(2);
  });

  const toAntibiotics = () => run("Reading the antibiotic codes…", async () => {
    if (!disks.length) throw new Error("Add at least one disk");
    // Blank disks have no printed code: they are not identified.
    const toRead = disks.filter((d) => !blankDisks.has(d.id));
    const read = toRead.length
      ? (await api.identify(upload!.upload_id, toRead, familyId && exp ? { family_id: familyId, standard_id: exp.standard.id } : undefined)).results
      : [];
    const res = { results: disks.map((d): Identification => (blankDisks.has(d.id) ? { antibiotic_id: null, score: 0 } : read[toRead.indexOf(d)])) };
    // Keep the user's previous choices when coming back to this step.
    setAntibioticIds(keepChoices(disks, res.results.map((r) => r.antibiotic_id), choices));
    setIdents(res.results);
    setStep(3);
  });

  const toHalos = () => run("Measuring inhibition zones…", async () => {
    if (antibioticIds.some((x) => x === null)) throw new Error("Choose the antibiotic of every disk");
    const ids = antibioticIds as number[]; // the same antibiotic may be on several disks
    const res = await api.halos(upload!.upload_id, {
      disks, antibiotic_ids: ids, family_id: familyId, standard_id: exp!.standard.id, genus, species, indication, disk_mm: diskMm,
    });
    setPxPerMm(res.px_per_mm);
    const fresh = res.results.map((r, i): Reading => ({
      halo_r: r.halo_r, breakpoints: r.breakpoints, breakpoint_id: r.breakpoint_id, categoryOverride: null,
      microcolonies: false, interpretation: "", checked: false, review: r.review, confirmed: false,
      of: { disk: disks[i], antibiotic_id: ids[i], px_per_mm: res.px_per_mm, organism: organismKey(isolate) },
    }));
    setReadings(keepReadings(fresh, readings));
    setChoices(choicesOf(disks, ids));
    setSelected(disks[0]?.id ?? null);
    setStep(4);
  });

  /** Saves the plate; with `another`, goes back to the first step to analyse another plate of the same photo. */
  const save = (another = false) => run("Saving the plate…", async () => {
    const doubtful = readings.map((r) => zoneDoubt(r, pxPerMm, exp!.standard) !== null);
    if (doubtful.includes(true)) {
      setSelected(disks[doubtful.indexOf(true)].id);
      throw new Error(`${doubtful.filter(Boolean).length} inhibition zone(s) are marked "review" (unclear edge, or close to the breakpoint): adjust or confirm each of them before saving`);
    }
    const unchecked = readings.filter((r) => !r.checked).length;
    if (unchecked && !confirm(`${unchecked} antibiotic(s) have not been checked. Save anyway?`)) return;
    const open = readings.filter(undecided).length;
    if (open && !confirm(`The breakpoint of ${open} antibiotic(s) depends on the species: they will be saved as "Not available". Save anyway?`)) return;
    const plate = await api.savePlate({
      upload_id: upload!.upload_id,
      antibiogram_id: target === "new" ? null : target,
      experiment_id: target === "new" ? experimentId : null,
      bacteria: target === "new" ? bacteria : null,
      disk_mm: diskMm, bio_replicate: bioReplicate,
      measurements: disks.map((d, i) => ({
        antibiotic_id: antibioticIds[i]!, breakpoint_id: readings[i].breakpoint_id,
        disk: { cx: d.cx, cy: d.cy, r: d.r }, halo_r: readings[i].halo_r,
        category: readings[i].categoryOverride, microcolonies: readings[i].microcolonies,
        interpretation: readings[i].interpretation, blank_disk: blankDisks.has(d.id),
        printed_content: blankDisks.has(d.id) ? null : printedContent(idents[i], antibioticIds[i]),
      })),
    });
    saved.current = true;
    setBioReplicate(""); // another plate of the photo may be of another culture: it is not assumed
    await forgetDraft();
    if (source) {
      await photoDone(source);
      setSource(null);
    }
    if (handoff && !handoffDone) {
      clearHandoff(handoff);
      setHandoffDone(true);
    }
    plateSaved(exp!.id);
    if (!another) {
      navigate(`/plates/${plate.id}`);
      return;
    }
    setExp(await api.experiment(experimentId));
    setTarget(plate.antibiogram_id);
    setDonePlates((ds) => [...ds, crop ?? { cx: upload!.width / 2, cy: upload!.height / 2, r: Math.min(upload!.width, upload!.height) / 2 }]);
    setUpload(null);
    setWorking(null);
    setDisks([]);
    setAntibioticIds([]);
    setChoices({});
    setIdents([]);
    setReadings([]);
    setSelected(null);
    setStep(0);
    window.scrollTo(0, 0);
  });

  const originalSrc = useImageUrl(upload ? () => api.uploadImage(upload.upload_id, "original", originalVersion) : null,
    [upload?.upload_id, originalVersion]);
  const workingSrc = useImageUrl(upload && working ? () => api.uploadImage(upload.upload_id, "working", working.version) : null,
    [upload?.upload_id, working?.version]) ?? "";

  const selectedIndex = disks.findIndex((d) => d.id === selected);

  if (!exp) return <div className="page">{error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>}</div>;


  return (
    <div className="page wizard">
      <nav className="crumbs"><Link to="/">Experiments</Link> / <Link to={`/experiments/${exp.id}`}>{exp.name}</Link> / Add plate</nav>
      <ol className="stepper">
        {STEPS.map((s, i) => <li key={s} className={i === step ? "current" : i < step ? "done" : ""}><span>{i + 1}</span>{s}</li>)}
      </ol>
      <p className="stepper-compact" aria-hidden>Step {step + 1}/{STEPS.length} · <b>{STEPS[step]}</b></p>
      {found && step === 0 && !busy && (
        <div className="note draft-note" role="status">
          <span><b>Unfinished analysis.</b> {found.file.name}, {new Date(found.draft.saved_at).toLocaleString()}, step {found.draft.state.step + 1} ({STEPS[found.draft.state.step]}).</span>
          <span className="btn-row">
            <button className="primary" onClick={resume}>Continue it</button>
            <button onClick={() => { if (confirm("Discard the unfinished analysis?")) void forgetDraft(); }}>Discard</button>
          </span>
        </div>
      )}
      {isExample && !donePlates.length && (
        <p className="note">
          <b>Example plate.</b> The organism and the image are already filled in: press <b>Next</b> at every step and
          compare with the worked example in <Link to="/help#example">Help</Link>.
        </p>
      )}
      {donePlates.length > 0 && step === 0 && (
        <p className="note">
          <b>{donePlates.length} plate{donePlates.length === 1 ? "" : "s"} of this photo saved.</b> Check the organism of the
          next plate of the same photo and press <b>Next</b>; the plates already analysed are shown in green.
        </p>
      )}
      {handoff && !handoffDone && step === 0 && (
        <p className="note">{handoff.label} Check the organism data and press <b>Next</b>.</p>
      )}
      {error && <p className="error">{error}</p>}
      {busy && <Busy message={busy} />}

      {step === 0 && (
        <StepOrganism
          exp={exp} target={target} setTarget={setTarget} bacteria={bacteria} setBacteria={setBacteria}
          bioReplicate={bioReplicate} setBioReplicate={setBioReplicate}
          file={file} setFile={pickFile} onNext={toPreprocessing} onExample={loadExample} busy={!!busy}
        />
      )}

      {step === 1 && upload && (
        <div className="step-layout">
          <ImageEditor
            src={originalSrc ?? ""} width={upload.width} height={upload.height}
            circles={[
              ...donePlates.map((c, i): EditorCircle => ({ id: `done${i}`, ...c, color: COLORS.done, dashed: true, label: `✓ ${i + 1}` })),
              ...(crop ? [{ id: "crop", ...crop, color: COLORS.crop, edit: "both" as const }] : []),
            ]}
            selectedId="crop" onChange={(_, c) => setCrop(c)}
          />
          <aside className="panel">
            <h2>Pre-processing</h2>
            <PhotoQualityNotice quality={upload.quality} />
            <p className="help">Adjust the circle to the Petri dish: drag it to move it and use the handle to resize it. The image is cropped to the circle.</p>
            <div className="btn-row">
              <button onClick={() => rotate(-1)} disabled={!!busy} title="Rotate 90° anticlockwise">⟲ Rotate left</button>
              <button onClick={() => rotate(1)} disabled={!!busy} title="Rotate 90° clockwise">⟳ Rotate right</button>
            </div>
            <CircleNudge circle={crop} onChange={setCrop} width={upload.width} height={upload.height}
              emptyText="The whole image is used: choose a circle above to crop it." />
            <div className="btn-col">
              <button onClick={() => setCrop(upload.plate)} disabled={!upload.plate}>Automatic selection</button>
              <button onClick={() => setCrop({ cx: upload.width / 2, cy: upload.height / 2, r: Math.min(upload.width, upload.height) / 2 })}>Centred circle</button>
              <button onClick={() => setCrop(null)}>Use the whole image</button>
            </div>
            {!upload.plate && <p className="muted small">The plate could not be located automatically.</p>}
            <p className="muted small">Several plates in this photo? Analyse one; at the last step choose <b>Save and analyse another plate of this photo</b>.</p>
            <label className="check"><input type="checkbox" checked={autoContrast} onChange={(e) => setAutoContrast(e.target.checked)} /> Automatic brightness &amp; contrast</label>
            <Nav onBack={() => setStep(0)} onNext={toDisks} busy={!!busy} />
          </aside>
        </div>
      )}

      {step === 2 && working && (
        <div className="step-layout">
          <ImageEditor
            src={workingSrc} width={working.width} height={working.height}
            circles={disks.map((d, i) => ({ ...d, color: COLORS.disk, edit: "both", label: String(i + 1) }))}
            selectedId={selected} onSelect={setSelected}
            onChange={(id, c) => setDisks((ds) => ds.map((d) => (d.id === id ? { ...d, ...c } : d)))}
            cursor={addMode ? "crosshair" : undefined}
            onBackgroundClick={addMode ? (x, y) => {
              const r = disks.length ? median(disks.map((d) => d.r)) : Math.min(working.width, working.height) * 0.04;
              const d = { id: newId(), cx: x, cy: y, r };
              setDisks((ds) => [...ds, d]);
              setSelected(d.id);
              setAddMode(false);
            } : undefined}
          />
          <aside className="panel" onKeyDown={(e) => {
            if ((e.key === "Delete" || e.key === "Backspace") && selected && (e.target as HTMLElement).tagName !== "INPUT") {
              setDisks((ds) => ds.filter((d) => d.id !== selected));
              setSelected(null);
            }
          }} tabIndex={-1}>
            <h2>Antibiotic disks</h2>
            <p className="help">{disks.length} disk(s) detected. Check that every disk is marked and fits its border: drag to move, use the handle to resize. Pinch or use + to zoom in.</p>
            <div className="btn-row">
              <button className={addMode ? "primary" : ""} onClick={() => setAddMode(!addMode)}>{addMode ? "Tap the image…" : "Add disk"}</button>
              <button disabled={!selected} onClick={() => { setDisks((ds) => ds.filter((d) => d.id !== selected)); setSelected(null); }}>Delete disk</button>
            </div>
            <CircleNudge
              circle={disks.find((d) => d.id === selected) ?? null} width={working.width} height={working.height}
              onChange={(c) => setDisks((ds) => ds.map((d) => (d.id === selected ? { ...d, ...c } : d)))}
              title={selectedIndex >= 0 ? `Disk ${selectedIndex + 1}` : undefined} emptyText="Tap a disk to fine-tune its position and size."
            />
            <button className="link" onClick={() => run("Detecting antibiotic disks…", async () => {
              const found = await api.detectDisks(upload!.upload_id);
              setDisks(found.disks.map((d) => ({ ...d, id: newId() })));
            })}>Detect again</button>
            <h3>Scale</h3>
            <label>Disk diameter (mm)
              <input type="number" min={1} max={50} step={0.1} value={diskMm} onChange={(e) => setDiskMm(Number(e.target.value) || 6)} />
            </label>
            {disks.length > 0 && <p className="muted small">Mean disk diameter {(2 * mean(disks.map((d) => d.r))).toFixed(1)} px → {(2 * mean(disks.map((d) => d.r)) / diskMm).toFixed(2)} px/mm</p>}
            <Nav onBack={() => setStep(1)} onNext={toAntibiotics} busy={!!busy}>
              <span className="nav-info">{disks.length} disk{disks.length === 1 ? "" : "s"}</span>
            </Nav>
          </aside>
        </div>
      )}

      {step === 3 && working && (
        <div className="step-layout">
          <ImageEditor
            src={workingSrc} width={working.width} height={working.height}
            circles={disks.map((d, i) => ({
              ...d, color: COLORS.disk, label: `${i + 1}${antibioticIds[i] !== null ? " " + catalog.antibioticById.get(antibioticIds[i]!)?.code : ""}`,
            }))}
            selectedId={selected} onSelect={setSelected}
          />
          <aside className="panel">
            <h2>Antibiotics</h2>
            <p className="help">The codes printed on the disks are read automatically. Check the ones marked “check” and correct any mistake: AntibiogramJ learns from your confirmed choices.
              Mark <b>blank</b> the blank disks impregnated in your lab and choose their antibiotic (<Link to="/antibiotics">your antibiotics</Link>). The same antibiotic may be on several disks.</p>
            {idents.some((r) => r.no_reader) && (
              <p className="note">The reader of the printed codes could not be loaded: the disks were only compared with the stored
                images, which is less reliable. Check your connection and <button className="link" onClick={toAntibiotics} disabled={!!busy}>read
                the codes again</button> (it replaces the antibiotics below), or check every disk.</p>
            )}
            <div className="ab-list">
              {disks.map((d, i) => {
                const blank = blankDisks.has(d.id);
                const r = blank ? undefined : idents[i];
                const choose = (v: number | null) => {
                  setAntibioticIds((xs) => xs.map((x, j) => (j === i ? v : x)));
                  if (blank && v !== null) setLastBlank(v);
                };
                const setBlank = (on: boolean) => {
                  setBlankDisks((s) => { const n = new Set(s); if (on) n.add(d.id); else n.delete(d.id); return n; });
                  const current = antibioticIds[i] !== null ? catalog.antibioticById.get(antibioticIds[i]!) : undefined;
                  if (on && !current?.custom) choose(lastBlank ?? catalog.antibiotics.find((a) => a.custom)?.id ?? null);
                  if (!on) choose(idents[i]?.antibiotic_id ?? null);
                };
                const auto = r && r.antibiotic_id !== null && r.antibiotic_id === antibioticIds[i];
                const other = r?.suggestions?.find((s) => s.antibiotic_id === antibioticIds[i] && s.other_content);
                const same = antibioticIds[i] !== null ? antibioticIds.flatMap((x, j) => (j !== i && x === antibioticIds[i] ? [j + 1] : [])) : [];
                return (
                  <div key={d.id} className={`ab-row ${selected === d.id ? "sel" : ""}`} onClick={() => setSelected(d.id)}>
                    <span className="num-badge">{i + 1}</span>
                    <div className="ab-main">
                      <div className="ab-line">
                        <AntibioticSelect options={abOptions} value={antibioticIds[i]} onChange={choose} aria-label={`Antibiotic of disk ${i + 1}`} />
                        <label className="blank-toggle" title="Blank disk impregnated by the lab: not identified from the image" onClick={(e) => e.stopPropagation()}>
                          <input type="checkbox" checked={blank} onChange={(e) => setBlank(e.target.checked)} /> blank
                        </label>
                        {auto && !r.review && <span className="auto" title={r.code_read ? `Code read: ${r.code_read}` : "Recognised automatically"}>auto</span>}
                        {auto && r.review && <span className="auto review" title={r.source === "ocr" ? `Code read: ${r.code_read}` : "Recognised by a stored template; the printed code could not be read with confidence"}>check</span>}
                      </div>
                      {other && <div className="note small">Printed <b>{other.code}</b>, but the breakpoints of the standard are for the disk of <b>{other.other_content}{/^[\d.-]+$/.test(other.other_content!) && " µg"}</b>: the zones are not comparable. Check the disk.</div>}
                      {same.length > 0 && <div className="muted small">Same antibiotic as disk {same.join(", ")}: every reading is kept.</div>}
                      {r?.review && !!r.suggestions?.length && (
                        <div className="ab-suggest">
                          <span>Read as</span>
                          {r.suggestions.map((s) => (
                            <button key={s.antibiotic_id} type="button" className={`chip ${antibioticIds[i] === s.antibiotic_id ? "on" : ""}`}
                              title={`${catalog.antibioticById.get(s.antibiotic_id)?.name ?? ""} (confidence ${s.confidence})`}
                              onClick={(e) => { e.stopPropagation(); choose(s.antibiotic_id); }}>{s.code}</button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            <Nav onBack={() => { setChoices(choicesOf(disks, antibioticIds)); setStep(2); }} onNext={toHalos} busy={!!busy}>
              {selectedIndex >= 0 && (
                <span className="nav-info"><span className="num-badge">{selectedIndex + 1}</span>
                  {antibioticIds[selectedIndex] !== null ? catalog.antibioticById.get(antibioticIds[selectedIndex]!)?.name : "—"}</span>
              )}
            </Nav>
          </aside>
        </div>
      )}

      {step === 4 && working && (
        <HaloStep
          src={workingSrc} width={working.width} height={working.height} disks={disks} antibioticIds={antibioticIds as number[]}
          isolate={isolate} undecided={undecided} setOrganism={setOrganism} genus={genus} species={species}
          readings={readings} setReadings={setReadings} pxPerMm={pxPerMm} diskMm={diskMm} exp={exp} target={target} qcId={bacteria.qc_strain}
          selected={selected} setSelected={setSelected} onBack={() => setStep(3)} onSave={() => save()}
          onSaveAnother={() => save(true)} busy={!!busy}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ step 0
function StepOrganism({ exp, target, setTarget, bacteria, setBacteria, bioReplicate, setBioReplicate, file, setFile, onNext, onExample, busy }: {
  exp: ExperimentDetail; target: "new" | number; setTarget: (t: "new" | number) => void;
  bacteria: BacteriaIn; setBacteria: (b: BacteriaIn) => void; bioReplicate: string; setBioReplicate: (v: string) => void; file: File | null; setFile: (f: File | null) => void;
  onNext: () => void; onExample: () => void; busy: boolean;
}) {
  const [designOpen, setDesignOpen] = useState(() => usesDesign(exp) || !!bioReplicate || !!bacteria.condition);
  const { catalog } = useSession();
  const set = (k: keyof BacteriaIn) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setBacteria({ ...bacteria, [k]: k === "family_id" ? Number(e.target.value) : e.target.value });
  const preview = useMemo(() => (file && !/\.tiff?$/i.test(file.name) ? URL.createObjectURL(file) : null), [file]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  const distinct = (k: "genus" | "species") => [...new Set(exp.antibiograms.map((a) => a[k]).filter(Boolean))];

  return (
    <div className="card step0">
      <section>
        <h2>Organism</h2>
        {exp.antibiograms.length > 0 && (
          <div className="radio-col">
            {exp.antibiograms.map((a) => (
              <label key={a.id} className="check">
                <input type="radio" checked={target === a.id} onChange={() => setTarget(a.id)} />
                Add to antibiogram: <b>{bacteriaLabel(a)}</b> {a.qc_strain && <span className="tag">QC</span>} <span className="muted">({familyLabel(a.family.name, exp.standard)}, {a.plates.length} plate{a.plates.length === 1 ? "" : "s"})</span>
              </label>
            ))}
            <label className="check"><input type="radio" checked={target === "new"} onChange={() => setTarget("new")} /> New antibiogram (new organism)</label>
          </div>
        )}
        {target === "new" && (
          <div className="form-grid">
            <label className="span2">Quality-control strain
              <QcStrainSelect value={bacteria.qc_strain} onChange={(id) => {
                const s = qcStrain(id);
                setBacteria(s
                  ? { ...bacteria, qc_strain: id, genus: s.genus, species: s.species, strain: s.id,
                      family_id: qcFamily(s, catalog.families)?.id ?? bacteria.family_id }
                  : { ...bacteria, qc_strain: "" });
              }} />
              <span className="muted small">Mark the plate of a EUCAST QC strain to compare its zones with the QC ranges ({QC_SOURCE}).</span>
            </label>
            <label className="span2">Bacteria family / group (as in the standard)
              <select required value={bacteria.family_id || ""} onChange={set("family_id")}>
                <option value="" disabled>Choose…</option>
                {catalog.families.map((f) => <option key={f.id} value={f.id}>{familyLabel(f.name, exp.standard)}</option>)}
              </select>
            </label>
            <label>Genus<input list="genus-list" value={bacteria.genus} onChange={set("genus")} maxLength={100} /></label>
            <label>Species<input list="species-list" value={bacteria.species} onChange={set("species")} maxLength={100} /></label>
            <span className="muted small span2">Enter both: some breakpoints are only for some species.</span>
            <label className="span2">Indication
              <IndicationSelect value={bacteria.indication ?? ""} onChange={(indication) => setBacteria({ ...bacteria, indication })} />
              <span className="muted small">Optional: some breakpoints are only for urinary infections, meningitis…</span>
            </label>
            <label>Strain<input value={bacteria.strain} onChange={set("strain")} maxLength={100} /></label>
            <label>Sample<input value={bacteria.sample} onChange={set("sample")} maxLength={100} /></label>
            <SpecimenFields value={bacteria} onChange={(v) => setBacteria({ ...bacteria, ...v })} />
            <label className="span2">Comments<textarea value={bacteria.comments} onChange={set("comments")} maxLength={1000} /></label>
            <datalist id="genus-list">{genusSuggestions(distinct("genus")).map((g) => <option key={g} value={g} />)}</datalist>
            <datalist id="species-list">{speciesSuggestions(bacteria.genus, distinct("species")).map((g) => <option key={g} value={g} />)}</datalist>
          </div>
        )}
        <details className="research-design" open={designOpen} onToggle={(e) => setDesignOpen(e.currentTarget.open)}>
          <summary>Research design (optional)</summary>
          <p className="muted small">To compare strains or treatments afterwards in <b>Compare groups</b>.</p>
          <div className="form-grid">
            {target === "new" && (
              <label>Condition<input value={bacteria.condition ?? ""} onChange={set("condition")} maxLength={100} placeholder="e.g. 2% NaCl" /></label>
            )}
            <label>Biological replicate of this plate
              <input value={bioReplicate} onChange={(e) => setBioReplicate(e.target.value)} maxLength={20} placeholder="e.g. 1" />
              <span className="muted small">An independent culture. Plates or disks of the same culture have the same replicate.</span>
            </label>
          </div>
        </details>
      </section>
      <section>
        <h2>Plate image</h2>
        <label className="dropzone">
          <input type="file" accept="image/*,.tif,.tiff" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          {preview ? <img src={preview} alt="" /> : <span>{file ? file.name : "Choose or drop an image (JPEG, PNG, TIFF…)"}</span>}
        </label>
        <div className="photo-buttons">
          {/* On phones and tablets, opens the rear camera directly. */}
          <label className="button primary camera-button">
            <input type="file" accept="image/*" capture="environment" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            📷 Take photo
          </label>
          <label className="button">
            <input type="file" accept="image/*,.tif,.tiff" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            Choose file
          </label>
        </div>
        <p className="muted small">
          No photo at hand? <button className="link" onClick={onExample}>Use the example plate</button> (E. coli, 7 disks).
          See <Link to="/help#photos">how to take good photos</Link>.
        </p>
        <div className="nav"><span className="nav-info">{file ? file.name : ""}</span><button className="primary" onClick={onNext} disabled={busy}>Next</button></div>
      </section>
    </div>
  );
}

// ------------------------------------------------------------------ step 4
/** The organism in the last step: some breakpoints depend on the species or the indication. */
function OrganismFields({ genus, species, indication, needed, onApply }: {
  genus: string; species: string; indication: string; needed: boolean; onApply: (genus: string, species: string, indication: string) => void;
}) {
  const [g, setG] = useState(genus), [s, setS] = useState(species), [ind, setInd] = useState(indication);
  return (
    <details open={needed}>
      <summary>Organism: <i>{[genus, species].filter(Boolean).join(" ") || "species not given"}</i>{indication && <> · {indicationLabel(indication)}</>}</summary>
      {needed && <p className="note small">The breakpoints of some antibiotics depend on the species.</p>}
      <form className="form-grid" onSubmit={(e) => { e.preventDefault(); onApply(g.trim(), s.trim(), ind); }}>
        <label>Genus<input list="halo-genus" value={g} onChange={(e) => setG(e.target.value)} maxLength={100} /></label>
        <label>Species<input list="halo-species" value={s} onChange={(e) => setS(e.target.value)} maxLength={100} /></label>
        <label className="span2">Indication<IndicationSelect value={ind} onChange={setInd} /></label>
        <button type="submit" disabled={g.trim() === genus && s.trim() === species && ind === indication}>Apply</button>
      </form>
      <datalist id="halo-genus">{genusSuggestions().map((x) => <option key={x} value={x} />)}</datalist>
      <datalist id="halo-species">{speciesSuggestions(g).map((x) => <option key={x} value={x} />)}</datalist>
    </details>
  );
}

/** Review of the zones, also used to correct a saved plate (EditPlatePage.tsx), which adds its own tools. */
export function HaloStep({ isolate, undecided, setOrganism, genus, species, src, width, height, disks, antibioticIds, readings, setReadings, pxPerMm, diskMm, exp, target, qcId, selected, setSelected, onBack, onSave, onSaveAnother, busy,
  locked = busy, backLabel = "Back", saveLabel = "Save plate", plateTools, diskTools, onMoveDisk, onAddDisk }: {
  isolate: Isolate; undecided: (r: Reading) => boolean;
  setOrganism: ((genus: string, species: string, indication: string) => void) | null; genus: string; species: string;
  src: string; width: number; height: number; disks: Disk[]; antibioticIds: number[]; readings: Reading[];
  setReadings: React.Dispatch<React.SetStateAction<Reading[]>>; pxPerMm: number; diskMm: number; exp: ExperimentDetail;
  target: "new" | number; qcId: string; selected: string | null; setSelected: (id: string | null) => void; onBack: () => void; onSave: () => void;
  onSaveAnother?: () => void; busy: boolean;
  /** Something is running: "Back" is disabled (``busy`` disables saving). */
  locked?: boolean; backLabel?: string; saveLabel?: string; plateTools?: React.ReactNode; diskTools?: React.ReactNode;
  /** When given, the selected disk can be dragged. */
  onMoveDisk?: (id: string, c: Circle) => void;
  /** When given, a click on the image adds a disk there. */
  onAddDisk?: (x: number, y: number) => void;
}) {
  const { catalog } = useSession();
  const qc = qcStrain(target === "new" ? qcId : exp.antibiograms.find((a) => a.id === target)?.qc_strain);
  const idx = Math.max(0, disks.findIndex((d) => d.id === selected));
  const reading = readings[idx];
  const disk = disks[idx];
  const diam = (r: Reading) => readingMm(r, pxPerMm);
  const doubt = (r: Reading) => zoneDoubt(r, pxPerMm, exp.standard);
  const bp = (r: Reading) => r.breakpoints.find((b) => b.id === r.breakpoint_id) ?? null;
  const category = (r: Reading) => r.categoryOverride ?? categorise(diam(r), bp(r), exp.standard);
  const update = (patch: Partial<Reading>) => setReadings((rs) => rs.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  const setDiameter = (mm: number) => update({ review: false, confirmed: true, halo_r: Math.max(disk.r, (Math.round(mm * 10) / 10 * pxPerMm) / 2) });

  const circles: EditorCircle[] = [];
  disks.forEach((d, i) => {
    const r = readings[i];
    const isSel = i === idx;
    if (isSel) {
      const b = bp(r);
      if (b?.resistant) circles.push({ id: "R", cx: d.cx, cy: d.cy, r: (b.resistant * pxPerMm) / 2, color: COLORS.r, dashed: true });
      if (b?.susceptible) circles.push({ id: "S", cx: d.cx, cy: d.cy, r: (b.susceptible * pxPerMm) / 2, color: COLORS.s, dashed: true });
    }
    circles.push({ id: `h${d.id}`, cx: d.cx, cy: d.cy, r: r.halo_r, color: COLORS.halo, dashed: doubt(r) !== null, edit: isSel ? "resize" : "none" });
    circles.push({
      id: d.id, cx: d.cx, cy: d.cy, r: d.r, color: r.checked ? "#2ecc71" : COLORS.disk,
      label: `${r.checked ? "✓ " : ""}${catalog.antibioticById.get(antibioticIds[i])?.code ?? ""}`,
      fill: "rgba(255,255,255,0.01)", edit: isSel && onMoveDisk ? "move" : undefined,
    });
  });

  const b = bp(reading);
  const status = (x: Reading["breakpoints"][number]) => speciesStatus(x, catalog.antibioticById.get(antibioticIds[idx])?.name ?? "", isolate);
  const otherIndication = (x: Reading["breakpoints"][number]) => !x.custom && indicationFit(x.case, isolate.indication) === "other";
  const noneFits = !b && reading.breakpoints.some((x) => x.available);
  const organismName = [isolate.genus && isolate.genus[0].toUpperCase() + isolate.genus.slice(1), isolate.species].filter(Boolean).join(" ") || "this organism";
  const maxMm = Math.max(50, Math.ceil(diam(reading) + 5));

  return (
    <div className="step-layout">
      <div>
        <ImageEditor
          src={src} width={width} height={height} circles={circles} selectedId={disk.id}
          onSelect={(id) => {
            if (!id) return;
            const d = disks.find((x) => x.id === id || `h${x.id}` === id);
            if (d) setSelected(d.id);
          }}
          onChange={(id, c) => {
            if (id === `h${disk.id}`) update({ review: false, confirmed: true, halo_r: Math.max(disk.r, c.r) });
            else if (id === disk.id) onMoveDisk?.(id, c);
          }}
          onBackgroundClick={onAddDisk} cursor={onAddDisk ? "crosshair" : undefined}
        />
        <Legend />
      </div>
      <aside className="panel">
        <h2>Inhibition zones</h2>
        {plateTools}
        {setOrganism && <OrganismFields key={`${genus}|${species}|${isolate.indication}`} genus={genus} species={species} indication={isolate.indication ?? ""} needed={readings.some(undecided)} onApply={setOrganism} />}
        <div className="halo-list">
          {disks.map((d, i) => (
            <button key={d.id} className={`halo-item ${i === idx ? "sel" : ""}`} onClick={() => setSelected(d.id)}>
              <span className="check-mark">{readings[i].checked ? "✓" : ""}</span>
              <span className="grow">{catalog.antibioticById.get(antibioticIds[i])?.name}</span>
              <span className="num">{diam(readings[i]).toFixed(1)}</span>
              {qc && (() => {
                const s = qcResult(qc, { antibiotic: catalog.antibioticById.get(antibioticIds[i])!, diameter_mm: diam(readings[i]) }).status;
                return s === "low" || s === "high" ? <span className="qc qc-low" title="Out of the QC range">QC ✗</span> : null;
              })()}
              {undecided(readings[i]) && <span className="auto review" title="The breakpoint depends on the species">choose</span>}
              {doubt(readings[i]) ? <span className="auto review" title={doubt(readings[i]) === "edge" ? "The edge of the zone is not clear: adjust or confirm it" : "Close to the susceptible breakpoint: adjust or confirm the zone"}>review</span>
                : <CategoryBadge category={category(readings[i])} standard={exp.standard} compact />}
            </button>
          ))}
        </div>

        <div className="detail">
          <h3>{catalog.antibioticById.get(antibioticIds[idx])?.name} {catalog.antibioticById.get(antibioticIds[idx])?.disk_content}</h3>
          {diskTools}
          {(reading.breakpoints.length > 1 || (reading.breakpoints.length === 1 && (status(reading.breakpoints[0]) !== "yes" || otherIndication(reading.breakpoints[0])))) && (
            <label>Breakpoint
              <select value={reading.breakpoint_id ?? ""} onChange={(e) => update({ breakpoint_id: Number(e.target.value) })}>
                {reading.breakpoint_id === null && <option value="">{undecided(reading) ? "Choose…" : "None for this isolate"}</option>}
                {reading.breakpoints.map((x) => <option key={x.id} value={x.id}>{x.case || (x.custom ? breakpointFamily(x, catalog.families, exp.standard) : "General")}{x.available ? ` (S ${exp.standard.susceptible_op} ${x.susceptible}, R ${exp.standard.resistant_op} ${x.resistant})` : " (not available)"}{status(x) === "no" ? " — other species" : otherIndication(x) && " — other indication"}</option>)}
              </select>
            </label>
          )}
          <p className="limits">
            {b?.available && b.susceptible !== null
              ? <>Susceptible <b>{exp.standard.susceptible_op} {b.susceptible} mm</b> · Resistant <b>{exp.standard.resistant_op} {b.resistant} mm</b>{b.case && <span className="muted"> · {b.case}</span>}
                <RestrictionTags breakpoint={b} />
                {b.custom && <span className="tag tag-warn" title={`Breakpoints defined in your lab (${breakpointFamily(b, catalog.families, exp.standard)}), applied with the S/R rules of ${exp.standard.name} ${exp.standard.version}`}>custom breakpoints</span>}</>
              : catalog.antibioticById.get(antibioticIds[idx])?.custom
                ? <span className="muted">No breakpoint of your lab for this organism (custom antibiotic).</span>
                : noneFits ? <span className="note small" style={{ display: "block" }}>{undecided(reading)
                  ? <>The breakpoint of this antibiotic depends on the species. {isolate.genus && isolate.species ? <>The standard does not say which one is for <i>{organismName}</i>: choose it.</>
                    : <>Choose it here, or {setOrganism ? "enter the genus and species above" : "enter them in the antibiogram, on the experiment page"}.</>}</>
                  : <>{exp.standard.name} {exp.standard.version} has no zone-diameter breakpoint of this antibiotic for <i>{organismName}</i>{isolate.indication && <> in this indication ({indicationLabel(isolate.indication)})</>}, only for other {isolate.indication ? "species or indications" : "species"}.</>}</span>
                : <span className="muted">No zone-diameter breakpoint in {exp.standard.name} {exp.standard.version} for this organism.</span>}
          </p>
          {b && status(b) === "no" && <p className="note small">This breakpoint is not for <i>{organismName}</i>: do not report this category.</p>}
          {b && status(b) !== "no" && otherIndication(b) && <p className="note small">This breakpoint is not for the indication given ({indicationLabel(isolate.indication)}).</p>}
          {b?.comments && <details><summary>Breakpoint notes</summary><p className="small">{b.comments}</p></details>}
          {qc && (
            <p className="limits">QC range ({qc.id}):{" "}
              <QcCell strain={qc} measurement={{ antibiotic: catalog.antibioticById.get(antibioticIds[idx])!, diameter_mm: diam(reading) }} />
            </p>
          )}

          {reading.review && <p className="note small">The edge of this zone is not clear (reflections, merged zones or thin
            growth), so it has no category yet. Compare the yellow circle with the photo or the plate and adjust it, or press
            <b> Confirm this zone</b> if it is right.</p>}
          {doubt(reading) === "breakpoint" && <p className="note small">This zone is less than {NEAR_BREAKPOINT_MM} mm above the susceptible
            breakpoint: a small error of the automatic measurement could report a resistant isolate as susceptible. Compare the
            yellow circle with the photo or measure the zone on the plate, and adjust it, or press <b>Confirm this zone</b> if it is right.</p>}
          <div className="field" role="group" aria-label="Inhibition zone diameter (mm)">
            <span>Inhibition zone diameter (mm)</span>
            <div className="slider-row">
              <button type="button" className="step-btn" aria-label="0.5 mm smaller" onClick={() => setDiameter(diam(reading) - 0.5)}>−</button>
              <input type="range" aria-label="Diameter in mm (slider)" min={Math.min(diskMm, diam(reading))} max={maxMm} step={0.1} value={diam(reading)}
                onChange={(e) => update({ review: false, confirmed: true, halo_r: (Number(e.target.value) * pxPerMm) / 2 })} />
              <button type="button" className="step-btn" aria-label="0.5 mm larger" onClick={() => setDiameter(diam(reading) + 0.5)}>+</button>
              <input type="number" aria-label="Diameter in mm" min={diskMm} max={150} step={0.1} value={diam(reading)}
                onChange={(e) => setDiameter(Number(e.target.value))} />
            </div>
          </div>
          <label>Category
            <select value={reading.categoryOverride ?? ""} onChange={(e) => update({ categoryOverride: e.target.value || null })}>
              <option value="">Automatic: {doubt(reading) ? "review the zone first" : categoryLabel(categorise(diam(reading), b, exp.standard), exp.standard)}</option>
              {CATEGORIES.map((c) => <option key={c} value={c}>{categoryLabel(c, exp.standard)} (manual)</option>)}
            </select>
          </label>
          <label className="check"><input type="checkbox" checked={reading.microcolonies} onChange={(e) => update({ microcolonies: e.target.checked })} /> Microcolonies</label>
          <label>Interpretation<textarea maxLength={1000} value={reading.interpretation} onChange={(e) => update({ interpretation: e.target.value })} /></label>
          <button className="primary" onClick={() => {
            update({ checked: true, review: false, confirmed: true });
            const next = readings.findIndex((r, i) => i !== idx && !r.checked);
            if (next >= 0) setSelected(disks[next].id);
          }}>{reading.checked ? "Checked ✓" : doubt(reading) ? "Confirm this zone" : "Mark as checked"}</button>
        </div>

        {onSaveAnother && <button onClick={onSaveAnother} disabled={busy} title="Saves this plate and goes back to the first step with the same photo">
          Save and analyse another plate of this photo
        </button>}
        <div className="nav">
          <button onClick={onBack} disabled={locked}>{backLabel}</button>
          <span className="nav-info">
            <span className="nav-wide muted small">{readings.filter((r) => r.checked).length}/{readings.length} checked</span>
            <span className="nav-narrow">
              <b>{catalog.antibioticById.get(antibioticIds[idx])?.code}</b> {diam(reading).toFixed(1)} mm{" "}
              {doubt(reading) ? <span className="auto review">review</span> : <CategoryBadge category={category(reading)} standard={exp.standard} compact />}
            </span>
          </span>
          <button className="primary" onClick={onSave} disabled={busy}>{saveLabel}</button>
        </div>
      </aside>
    </div>
  );
}

/** Back / Next; on phones it is a bar fixed at the bottom of the screen. */
function Nav({ onBack, onNext, busy, children }: { onBack: () => void; onNext: () => void; busy: boolean; children?: React.ReactNode }) {
  return (
    <div className="nav">
      <button onClick={onBack} disabled={busy}>Back</button>
      {children ?? <span />}
      <button className="primary" onClick={onNext} disabled={busy}>Next</button>
    </div>
  );
}

/** Overlay shown while computing, with the progress reported by the analysis. */
function Busy({ message }: { message: string }) {
  const [detail, setDetail] = useState<string | null>(null);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const off = onProgress(setDetail);
    const start = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 500);
    return () => { off(); clearInterval(timer); };
  }, [message]);
  return (
    <div className="busy" role="status" aria-live="polite">
      <div className="spinner" />
      <span>{message}</span>
      {(detail || seconds >= 2) && <span className="busy-detail">{detail}{seconds >= 2 ? ` (${seconds} s)` : ""}</span>}
    </div>
  );
}

function mean(xs: number[]) { return xs.reduce((a, b) => a + b, 0) / xs.length; }
function median(xs: number[]) { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; }
