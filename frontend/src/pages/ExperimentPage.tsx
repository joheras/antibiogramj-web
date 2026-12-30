import { Suspense, useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { antibioticCounts, api, bacteriaLabel, download, familyLabel, MODE, standardLabel, type Antibiogram, type AntibiogramUpdate,
  type ExperimentDetail, type Measurement } from "../api";
import AsyncImage from "../components/AsyncImage";
import { indicationLabel } from "../indication";
import { specimenLabel } from "../specimens";
import AntibioticTags, { CaseWarning, RestrictionTags } from "../components/AntibioticTags";
import CategoryBadge from "../components/CategoryBadge";
import AntibiogramEditor from "../components/AntibiogramEditor";
import ExpertRulesPanel from "../components/ExpertRulesPanel";
import PhenotypesPanel from "../components/PhenotypesPanel";
import { OrderBar, SortTh, useResultsOrder } from "../components/ResultsOrder";
import { analyse } from "../phenotypes";
import { antibioticClass, groupRows } from "../results";
import { QcCell, QcPanel } from "../components/Qc";
import { qcStrain } from "../qc";
import ReinterpretPanel from "../components/ReinterpretPanel";
import WhonetPanel from "../components/WhonetPanel";
import { CATEGORY_NAME } from "../expertRules";
import { draftKey, dropDraft } from "../draft";
import { useSession } from "../session";
import { SaveExperimentButton } from "virtual:browser-ui";

export default function ExperimentPage() {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  const { catalog, user } = useSession();
  const [reinterpreting, setReinterpreting] = useState(false);
  const [whonet, setWhonet] = useState(false);
  const [exp, setExp] = useState<ExperimentDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [order, setOrder] = useResultsOrder();

  const load = useCallback(() => {
    api.experiment(id).then(setExp).catch((e) => setError(e.message));
  }, [id]);
  useEffect(load, [load]);

  async function removeExperiment() {
    if (!exp || !confirm(`Delete the experiment "${exp.name}" with all its antibiograms and plates? This cannot be undone.`)) return;
    await api.deleteExperiment(exp.id);
    void dropDraft(draftKey(user.id, exp.id)).catch(() => undefined);
    navigate("/");
  }

  async function removeAntibiogram(a: Antibiogram) {
    if (!confirm(`Delete the antibiogram of ${bacteriaLabel(a)} and its ${a.plates.length} plate(s)? This cannot be undone.`)) return;
    await api.deleteAntibiogram(a.id).catch((e) => setError(e.message));
    load();
  }

  async function updateAntibiogram(a: Antibiogram, data: Partial<AntibiogramUpdate>) {
    const { genus, species, strain, sample, comments, supplementary_tests, qc_strain, indication, specimen_date, specimen_type, condition } = a;
    await api.updateAntibiogram(a.id, { genus, species, strain, sample, comments, supplementary_tests, qc_strain, indication, specimen_date, specimen_type, condition, ...data });
    load();
  }

  if (error) return <div className="page"><p className="error">{error}</p><Link to="/">Back</Link></div>;
  if (!exp) return <div className="page"><p className="muted">Loading…</p></div>;

  const measurements = exp.antibiograms.flatMap((a) => a.plates.flatMap((p) => p.measurements));
  const reinterpreted = measurements.some((m) => m.original_standard_id != null);
  const lostBreakpoints = measurements.filter((m) => m.category === "Not available" && m.original_category && m.original_category !== "Not available").length;
  const originalStandard = (m: Measurement) => catalog.standards.find((s) => s.id === m.original_standard_id);

  return (
    <div className="page">
      <nav className="crumbs"><Link to="/">Experiments</Link> / {exp.name}</nav>
      <div className="page-head">
        <div>
          <h1>{exp.name}</h1>
          <p className="muted">
            <span className="tag">{exp.standard.name} {exp.standard.version}</span>{" "}
            Created {new Date(exp.created_at).toLocaleDateString()}
          </p>
          {exp.reinterpreted_from && (
            <p className="note">
              Reinterpretation of <b>{exp.reinterpreted_from}</b> with the breakpoints of {standardLabel(exp.standard)}: the same
              diameters, categorised again. That experiment is unchanged; the <b>Original</b> column shows the first
              interpretation of every result.
              {lostBreakpoints > 0 && <> {lostBreakpoints} result{lostBreakpoints === 1 ? "" : "s"} with a category in the first
                interpretation {lostBreakpoints === 1 ? "has" : "have"} no zone-diameter breakpoint in {standardLabel(exp.standard)} for
                this organism and {lostBreakpoints === 1 ? "is" : "are"} <b>Not available</b>.</>}
            </p>
          )}
          {exp.comments && <p>{exp.comments}</p>}
        </div>
        <div className="actions">
          <Link className="button primary" to={`/experiments/${exp.id}/add-plate`}>Add plate</Link>
          {measurements.length > 0 && <Link className="button" to={`/experiments/${exp.id}/report`}>Print report</Link>}
          <button onClick={() => api.exportExperiment(exp.id, exp.name).then(download).catch((e) => setError(e.message))}>Export to Excel</button>
          {measurements.length > 0 && <Link className="button" to={`/experiments/${exp.id}/compare`}>Compare groups</Link>}
          {measurements.length > 0 && <button onClick={() => setWhonet(!whonet)}>Export to WHONET…</button>}
          {measurements.length > 0 && <button onClick={() => setReinterpreting(!reinterpreting)}>Reinterpret with…</button>}
          {MODE === "browser" && <Suspense fallback={null}><SaveExperimentButton experimentId={exp.id} /></Suspense>}
          <button className="danger ghost" onClick={removeExperiment}>Delete</button>
        </div>
      </div>

      {whonet && <WhonetPanel experiment={exp} onClose={() => setWhonet(false)} />}
      {reinterpreting && (
        <ReinterpretPanel experiment={exp} onCancel={() => setReinterpreting(false)}
          onDone={(copy) => { setReinterpreting(false); navigate(`/experiments/${copy.id}`); }} />
      )}

      {exp.antibiograms.length === 0 ? (
        <div className="empty card">
          <p>This experiment has no antibiograms yet.</p>
          <p className="muted">Use <b>Add plate</b> to analyse an antibiogram image.</p>
        </div>
      ) : exp.antibiograms.map((a) => {
        const { report, evaluation } = analyse(a, exp.standard);
        const qc = qcStrain(a.qc_strain);
        const counts = antibioticCounts(a.plates.flatMap((p) => p.measurements));
        const rows = a.plates.flatMap((p, i) => p.measurements.map((m) => ({ m, plate: i + 1 })))
          .map((r, index) => {
            const category = evaluation.reported.get(r.m.id)?.category;
            return { ...r, index, reported: category ? CATEGORY_NAME[category] : null };
          });
        const columns = 9 + (qc ? 1 : 0) + (reinterpreted ? 1 : 0);
        return (
        <section key={a.id} className="card antibiogram">
          <div className="section-head">
            <div>
              <h2><i>{[a.genus, a.species].filter(Boolean).join(" ") || "Unnamed organism"}</i>{qc && <> <span className="tag" title={qc.name}>QC strain {qc.id}</span></>}</h2>
              <p className="muted">
                {familyLabel(a.family.name, exp.standard)}
                {a.strain && <> · strain {a.strain}</>}
                {a.condition && <> · condition {a.condition}</>}
                {a.sample && <> · sample {a.sample}</>}
                {(a.specimen_type || a.specimen_date) && <> · {[specimenLabel(a.specimen_type).toLowerCase() || "specimen", a.specimen_date].filter(Boolean).join(" of ")}</>}
                {a.indication && <> · {indicationLabel(a.indication)}</>}
                {" · "}{new Date(a.created_at).toLocaleDateString()}
              </p>
              {a.comments && <p>{a.comments}</p>}
            </div>
            <div className="actions">
              {rows.length > 0 && <Link className="button small" to={`/experiments/${exp.id}/report?antibiogram=${a.id}`}>Report</Link>}
              <button className="small" onClick={() => setEditing(a.id)}>Edit</button>
              <button className="danger ghost small" onClick={() => removeAntibiogram(a)}>Delete antibiogram</button>
            </div>
          </div>
          {editing === a.id && (
            <AntibiogramEditor antibiogram={a} onCancel={() => setEditing(null)}
              onSave={async (data) => { await updateAntibiogram(a, data); setEditing(null); }} />
          )}

          <div className="plates">
            {a.plates.map((p, i) => (
              <Link key={p.id} to={`/plates/${p.id}`} className="plate-thumb" title={p.original_filename}>
                <AsyncImage load={() => api.plateImage(p.id, true, p.edited_at)} deps={[p.id, p.edited_at]} alt={`Plate ${i + 1}`} />
                <span>Plate {i + 1}{p.bio_replicate && ` · replicate ${p.bio_replicate}`}</span>
              </Link>
            ))}
          </div>

          {rows.length > 0 && <OrderBar order={order} onOrder={setOrder} />}
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <SortTh k="antibiotic" order={order} onOrder={setOrder}>Antibiotic</SortTh>
                  <th>Code</th>
                  <SortTh k="class" order={order} onOrder={setOrder} title="Antibiotic class">Class</SortTh>
                  <SortTh k="plate" order={order} onOrder={setOrder}>Plate</SortTh>
                  <SortTh k="diameter" order={order} onOrder={setOrder} className="num">Diameter</SortTh>
                  {qc && <th>QC range</th>}
                  <SortTh k="category" order={order} onOrder={setOrder}>Category</SortTh>
                  <SortTh k="reported" order={order} onOrder={setOrder} title="Category to report after applying the expert rules">Reported</SortTh>
                  {reinterpreted && <th title="Category of the first interpretation, with its standard">Original</th>}
                  <th>Microcolonies</th><th>Interpretation</th>
                </tr>
              </thead>
              <tbody>
                {groupRows(rows, order).flatMap((g) => [
                  ...(g.name ? [<tr key={`class-${g.name}`} className="class-group"><td colSpan={columns}>{g.name}</td></tr>] : []),
                  ...g.rows.map(({ m, plate }) => (
                  <tr key={m.id}>
                    <td>{m.antibiotic.name} <span className="muted">{m.antibiotic.disk_content}</span>
                      <AntibioticTags m={m} count={counts.get(m.antibiotic.id)} /><RestrictionTags breakpoint={m.breakpoint} /><CaseWarning m={m} /></td>
                    <td>{m.antibiotic.code}</td>
                    <td className="muted small">{antibioticClass(m.antibiotic)}</td>
                    <td>{plate}</td>
                    <td className="num">{m.diameter_mm.toFixed(1)} mm</td>
                    {qc && <td><QcCell strain={qc} measurement={m} /></td>}
                    <td><CategoryBadge category={m.category} standard={exp.standard} /></td>
                    <td>{(() => {
                      const r = evaluation.reported.get(m.id);
                      return r?.category
                        ? <span className="reported" title={`Changed by ${r.rules.join(", ")}`}><CategoryBadge category={CATEGORY_NAME[r.category]} standard={exp.standard} /> *</span>
                        : <span className="muted">as tested</span>;
                    })()}</td>
                    {reinterpreted && <td>{m.original_category && (
                      <span className="original">
                        <CategoryBadge category={m.original_category} standard={originalStandard(m)} compact />{" "}
                        <span className="muted small">{standardLabel(originalStandard(m))}{m.original_overridden && <>, <b title="The category was set by hand; it is not carried over">set manually</b></>}</span>
                      </span>)}</td>}
                    <td>{m.microcolonies ? "Yes" : "No"}</td>
                    <td>{m.interpretation}</td>
                  </tr>
                  ))])}
              </tbody>
            </table>
          </div>
          {qc && <QcPanel antibiogram={a} />}
          {!qc && a.plates.some((p) => p.measurements.length > 0) && (
            <ExpertRulesPanel antibiogram={a} evaluation={evaluation} standardName={`${exp.standard.name} ${exp.standard.version}`}
              onEdit={() => setEditing(a.id)}
              onTests={(supplementary_tests) => updateAntibiogram(a, { supplementary_tests }).catch((e) => setError(e.message))} />
          )}
          {!qc && <PhenotypesPanel report={report} antibiogram={a}
            onTests={(supplementary_tests) => updateAntibiogram(a, { supplementary_tests }).catch((e) => setError(e.message))} />}
        </section>
        );
      })}
    </div>
  );
}
