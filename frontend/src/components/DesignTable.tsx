import { useState } from "react";
import { Link } from "react-router-dom";
import { api, bacteriaLabel, type Antibiogram, type DesignUpdate, type ExperimentDetail } from "../api";
import { cleanLabel, CONDITION_MAX, numberPlates, REPLICATE_MAX } from "../design";
import AsyncImage from "./AsyncImage";

/** Table to give the condition of every antibiogram and the biological replicate of every plate, saved at once. */
export default function DesignTable({ experiment: e, onSaved }: { experiment: ExperimentDetail; onSaved: () => Promise<void> }) {
  const [conditions, setConditions] = useState<Record<number, string>>({}); // only what was changed
  const [replicates, setReplicates] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const condition = (a: Antibiogram) => conditions[a.id] ?? a.condition ?? "";
  const plates = e.antibiograms.flatMap((a) => a.plates);
  const data: DesignUpdate = {
    antibiograms: e.antibiograms.filter((a) => cleanLabel(condition(a), CONDITION_MAX) !== (a.condition ?? "")).map((a) => ({ id: a.id, condition: condition(a) })),
    plates: plates.filter((p) => cleanLabel(replicates[p.id] ?? p.bio_replicate, REPLICATE_MAX) !== (p.bio_replicate ?? "")).map((p) => ({ id: p.id, bio_replicate: replicates[p.id] ?? p.bio_replicate ?? "" })),
  };
  const changes = data.antibiograms.length + data.plates.length;

  /** Numbers the plates of every group, with the conditions as they are in the table. */
  const number = () => setReplicates(Object.fromEntries(
    numberPlates({ antibiograms: e.antibiograms.map((a) => ({ ...a, condition: condition(a) })) })));

  async function save(ev: React.FormEvent) {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.updateDesign(e.id, data);
      await onSaved();
      setConditions({});
      setReplicates({});
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
  }

  return (
    <form className="card design-table" id="design" tabIndex={-1} onSubmit={save}>
      <h2>Design</h2>
      <p>A <b>group</b> is a strain with a condition (a treatment, a mutant…). A <b>biological replicate</b> is an independent
        culture: give the same replicate to the plates of the same culture. Their disks are averaged, because they are not independent data.</p>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Plate</th><th>Organism and strain</th><th>Condition</th><th>Biological replicate</th></tr></thead>
          <tbody>
            {e.antibiograms.flatMap((a) => a.plates.map((p, i) => (
              <tr key={p.id}>
                <td><Link to={`/plates/${p.id}`} className="design-thumb" title={p.original_filename}>
                  <AsyncImage load={() => api.plateImage(p.id, true, p.edited_at)} deps={[p.id, p.edited_at]} alt="" /> Plate {i + 1}</Link></td>
                {i === 0 && <td rowSpan={a.plates.length}>{bacteriaLabel(a)}{a.qc_strain && <> <span className="tag">QC</span></>}</td>}
                {i === 0 && (
                  <td rowSpan={a.plates.length}>
                    <input aria-label={`Condition of ${bacteriaLabel(a)}`} value={condition(a)} maxLength={CONDITION_MAX} placeholder="None"
                      onChange={(ev) => setConditions({ ...conditions, [a.id]: ev.target.value })} />
                  </td>
                )}
                <td><input aria-label={`Biological replicate of plate ${i + 1} of ${bacteriaLabel(a)}`} value={replicates[p.id] ?? p.bio_replicate ?? ""}
                  maxLength={REPLICATE_MAX} placeholder="Not given" onChange={(ev) => setReplicates({ ...replicates, [p.id]: ev.target.value })} /></td>
              </tr>
            )))}
          </tbody>
        </table>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="actions">
        <button type="submit" className="primary" disabled={busy || !changes}>Save design</button>
        {changes > 0 && <button type="button" disabled={busy} onClick={() => { setConditions({}); setReplicates({}); }}>Discard changes</button>}
        <button type="button" disabled={busy} onClick={number} title="Only if every plate comes from its own culture">Each plate is a biological replicate</button>
        {changes > 0 && <span className="muted small" role="status">Not saved yet: the results below are those of the saved design.</span>}
      </div>
    </form>
  );
}
