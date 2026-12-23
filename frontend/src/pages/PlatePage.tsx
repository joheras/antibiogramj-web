import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { antibioticCounts, api, CUSTOM_BREAKPOINTS_LABEL, download, standardLabel, type Antibiogram, type Plate } from "../api";
import AntibioticTags, { CaseWarning, RestrictionTags } from "../components/AntibioticTags";
import { useImageUrl } from "../components/AsyncImage";
import CategoryBadge from "../components/CategoryBadge";
import PhenotypesPanel from "../components/PhenotypesPanel";
import { OrderBar, SortTh, useResultsOrder } from "../components/ResultsOrder";
import { antibioticClass, groupRows } from "../results";
import { detectPhenotypes } from "../phenotypes";
import { QcCell } from "../components/Qc";
import { qcStrain, qcResult, type QcStrain } from "../qc";
import { useSession } from "../session";

export default function PlatePage() {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  const { catalog } = useSession();
  const [plate, setPlate] = useState<Plate | null>(null);
  const [annotated, setAnnotated] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [qc, setQc] = useState<QcStrain | undefined>(undefined);
  const [antibiogram, setAntibiogram] = useState<Antibiogram | undefined>(undefined);
  const [order, setOrder] = useResultsOrder();
  useEffect(() => {
    api.plate(id).then(async (p) => {
      setPlate(p);
      // The QC strain is a property of the antibiogram of the plate.
      const exp = await api.experiment(p.experiment_id);
      const a = exp.antibiograms.find((x) => x.id === p.antibiogram_id);
      setAntibiogram(a);
      setQc(qcStrain(a?.qc_strain));
    }).catch((e) => setError(e.message));
  }, [id]);

  const experimentId = plate?.experiment_id;
  const imageUrl = useImageUrl(plate ? () => api.plateImage(plate.id, annotated, plate.edited_at) : null, [plate?.id, plate?.edited_at, annotated]);

  async function remove() {
    if (!plate || !confirm("Delete this plate and its measurements? This cannot be undone.")) return;
    await api.deletePlate(plate.id);
    navigate(experimentId ? `/experiments/${experimentId}` : "/");
  }

  if (error) return <div className="page"><p className="error">{error}</p><Link to="/">Back</Link></div>;
  if (!plate) return <div className="page"><p className="muted">Loading…</p></div>;

  const standard = (id: number | null | undefined) => catalog.standards.find((s) => s.id === id);
  const standards = [...new Set(plate.measurements.filter((m) => !m.antibiotic.custom).map((m) => m.standard_id))].map((id) => standardLabel(standard(id)));
  if (plate.measurements.some((m) => m.antibiotic.custom)) standards.push(CUSTOM_BREAKPOINTS_LABEL);
  const counts = antibioticCounts(plate.measurements);
  const reinterpreted = plate.measurements.some((m) => m.original_standard_id != null);
  const rows = plate.measurements.map((m, index) => ({ m, plate: 1, index }));
  const columns = 7 + (qc ? 1 : 0) + (reinterpreted ? 1 : 0);

  return (
    <div className="page">
      <nav className="crumbs">
        <Link to="/">Experiments</Link>
        {experimentId && <> / <Link to={`/experiments/${experimentId}`}>Experiment</Link></>} / Plate
      </nav>
      <div className="page-head">
        <div>
          <h1>Plate{qc && <> <span className="tag" title={qc.name}>QC strain {qc.id}</span></>}</h1>
          <p className="muted">
            {plate.original_filename} · {new Date(plate.created_at).toLocaleString()} · disk {plate.disk_mm} mm ·
            {" "}{plate.px_per_mm.toFixed(1)} px/mm
            {plate.edited_at && <> · edited {new Date(plate.edited_at).toLocaleString()}</>}
          </p>
          {standards.length > 0 && <p className="muted">Interpreted with <span className="tag">{standards.join(", ")}</span></p>}
        </div>
        <div className="actions">
          <Link className="button" to={`/plates/${plate.id}/edit`}>Edit plate</Link>
          <button onClick={() => api.plateImage(plate.id, true, plate.edited_at).then((url) => download({ url, filename: `plate-${plate.id}-annotated.jpg` }))}>Download image</button>
          <button className="danger ghost" onClick={remove}>Delete plate</button>
        </div>
      </div>
      {qc && (() => {
        const out = plate.measurements.filter((m) => ["low", "high"].includes(qcResult(qc, m).status)).length;
        return <p className={out ? "qc-alert" : "ok"}>{out ? `${out} result(s) of this ${qc.name} plate are out of the EUCAST QC range.` : `All results with a QC range are within it (${qc.name}).`}</p>;
      })()}
      <div className="split">
        <div>
          <label className="check">
            <input type="checkbox" checked={annotated} onChange={(e) => setAnnotated(e.target.checked)} /> Show annotations
          </label>
          {imageUrl ? <img className="plate-image" src={imageUrl} alt="Plate" /> : <div className="img-placeholder plate-image" />}
          <Legend />
        </div>
        <div className="table-wrap">
          {rows.length > 0 && <OrderBar order={order} onOrder={setOrder} />}
          <table>
            <thead><tr>
              <SortTh k="antibiotic" order={order} onOrder={setOrder}>Antibiotic</SortTh>
              <SortTh k="class" order={order} onOrder={setOrder} title="Antibiotic class">Class</SortTh>
              <SortTh k="diameter" order={order} onOrder={setOrder} className="num">Diameter</SortTh>
              {qc && <th>QC range</th>}<th>Breakpoints</th>
              <SortTh k="category" order={order} onOrder={setOrder}>Category</SortTh>
              {reinterpreted && <th>Original</th>}<th>Microcol.</th><th>Interpretation</th>
            </tr></thead>
            <tbody>
              {groupRows(rows, order).flatMap((g) => [
                ...(g.name ? [<tr key={`class-${g.name}`} className="class-group"><td colSpan={columns}>{g.name}</td></tr>] : []),
                ...g.rows.map(({ m }) => (
                <tr key={m.id}>
                  <td>{m.antibiotic.name} <span className="muted">{m.antibiotic.disk_content}</span>
                    <AntibioticTags m={m} count={counts.get(m.antibiotic.id)} /><RestrictionTags breakpoint={m.breakpoint} />
                    {m.breakpoint?.case && <div className="muted small">{m.breakpoint.case}</div>}
                    <CaseWarning m={m} /></td>
                  <td className="muted small">{antibioticClass(m.antibiotic)}</td>
                  <td className="num">{m.diameter_mm.toFixed(1)} mm</td>
                  {qc && <td><QcCell strain={qc} measurement={m} /></td>}
                  <td className="muted">{m.breakpoint?.available && m.breakpoint.susceptible !== null
                    ? `S ${m.breakpoint.susceptible} / R ${m.breakpoint.resistant}` : "–"}</td>
                  <td><CategoryBadge category={m.category} standard={standard(m.standard_id)} /></td>
                  {reinterpreted && <td>{m.original_category && <span className="original">
                    <CategoryBadge category={m.original_category} standard={standard(m.original_standard_id)} compact />{" "}
                    <span className="muted small">{standardLabel(standard(m.original_standard_id))}{m.original_overridden && ", set manually"}</span>
                  </span>}</td>}
                  <td>{m.microcolonies ? "Yes" : "No"}</td>
                  <td>{m.interpretation}</td>
                </tr>
                ))])}
            </tbody>
          </table>
          {antibiogram && !qc && <>
            <PhenotypesPanel report={detectPhenotypes(antibiogram)} compact />
            {antibiogram.plates.length > 1 && <p className="muted small">Phenotypes of the whole antibiogram ({antibiogram.plates.length} plates); the
              supplementary tests are recorded in the <Link to={`/experiments/${plate.experiment_id}`}>experiment</Link>.</p>}
          </>}
        </div>
      </div>
    </div>
  );
}

export function Legend() {
  return (
    <div className="legend">
      <span><i style={{ borderColor: "#ff00ff" }} /> Disk</span>
      <span><i style={{ borderColor: "#e6c000" }} /> Inhibition zone</span>
      <span><i style={{ borderColor: "#2f6fff" }} /> Susceptible limit</span>
      <span><i style={{ borderColor: "#ff3030" }} /> Resistant limit</span>
    </div>
  );
}
