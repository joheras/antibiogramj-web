import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, CUSTOM_BREAKPOINTS_LABEL, download, standardLabel, type ExperimentDetail } from "../api";
import CompareAnalysis from "../components/CompareAnalysis";
import DesignTable from "../components/DesignTable";
import { experimentCsv } from "../csv";
import { numberPlates } from "../design";

/** Research use: replicates and conditions of the plates, and comparison of the zone diameters between groups. */
export default function ComparePage() {
  const experimentId = Number(useParams().id);
  const [exp, setExp] = useState<ExperimentDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => setExp(await api.experiment(experimentId)), [experimentId]);
  useEffect(() => { load().catch((e) => setError(e.message)); }, [load]);

  if (!exp) return <div className="page">{error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>}<Link to="/">Back</Link></div>;

  const exportCsv = () => download({
    url: URL.createObjectURL(new Blob([experimentCsv(exp, (m) => (m.antibiotic.custom ? CUSTOM_BREAKPOINTS_LABEL : standardLabel(exp.standard)))], { type: "text/csv" })),
    filename: `${exp.name.replace(/[^\p{L}\p{N} ._-]+/gu, "_").trim() || "experiment"} zones.csv`,
  });

  async function eachPlate() {
    if (!exp || !confirm("Is every plate an independent culture? Plates of the same culture are technical replicates: counting them as biological ones gives false positives.\n\nThe replicates of all the plates of this experiment will be numbered again.")) return;
    try {
      setError(null);
      await api.updateDesign(exp.id, { antibiograms: [], plates: [...numberPlates(exp)].map(([id, bio_replicate]) => ({ id, bio_replicate })) });
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const plates = exp.antibiograms.some((a) => a.plates.length > 0);
  return (
    <div className="page">
      <nav className="crumbs"><Link to="/">Experiments</Link> / <Link to={`/experiments/${exp.id}`}>{exp.name}</Link> / Compare groups</nav>
      <div className="page-head">
        <div>
          <h1>Compare groups</h1>
          <p className="muted">Zone diameters of {exp.name}, between strains, conditions or compounds. <Link to="/help#compare">How it works</Link></p>
        </div>
        {plates && <div className="actions"><button onClick={exportCsv}>Export CSV</button></div>}
      </div>
      {error && <p className="error">{error}</p>}
      {plates ? <>
        <DesignTable key={exp.id} experiment={exp} onSaved={load} />
        <CompareAnalysis experiment={exp} onNumberPlates={eachPlate} />
      </> : <div className="empty card"><p>This experiment has no plates yet.</p></div>}
    </div>
  );
}
