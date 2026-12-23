import { useMemo } from "react";
import { Link } from "react-router-dom";
import { download, type ExperimentDetail } from "../api";
import { whonetExport, whonetFile } from "../whonet";

/** What the WHONET file will have and what is missing, before downloading it. */
export default function WhonetPanel({ experiment, onClose }: { experiment: ExperimentDetail; onClose: () => void }) {
  const data = useMemo(() => whonetExport(experiment), [experiment]);
  const save = () => download({
    url: URL.createObjectURL(new Blob([whonetFile(data)], { type: "text/plain" })),
    filename: `${experiment.name.replace(/[^\p{L}\p{N} ._-]+/gu, "_").trim() || "experiment"} WHONET.txt`,
  });
  return (
    <section className="card">
      <h2>Export to WHONET</h2>
      <p>{data.rows.length} isolate{data.rows.length === 1 ? "" : "s"}, with the zone diameters in whole millimetres. WHONET
        interprets them itself: the categories are not exported. Import the file with BacLink (<Link to="/help#whonet">how</Link>).</p>
      {data.issues.length > 0 && <div className="note"><b>Check before exporting</b><ul>{data.issues.map((i) => <li key={i}>{i}</li>)}</ul></div>}
      <p className="muted small">The file has the strain, sample and dates as you wrote them. Before sharing it, check that they do not identify a patient.</p>
      <div className="actions">
        <button className="primary" onClick={save} disabled={!data.rows.length}>Download</button>
        <button onClick={onClose}>Close</button>
      </div>
    </section>
  );
}
