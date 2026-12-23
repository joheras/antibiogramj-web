import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api, bacteriaLabel, familyLabel, increasedExposure, standardLabel, type Antibiogram, type ExperimentDetail, type Standard } from "../api";
import AsyncImage from "../components/AsyncImage";
import CategoryBadge from "../components/CategoryBadge";
import { EXPERT_SYSTEM_SOURCES } from "../expertRules";
import { indicationLabel } from "../indication";
import { PHENOTYPE_SOURCES, STATUS_LABEL as PHENOTYPE_STATUS } from "../phenotypes";
import { QC_SOURCE, qcResult, qcStrain, rangeLabel, STATUS_LABEL } from "../qc";
import { reportOf } from "../report";
import { specimenLabel } from "../specimens";
import { Legend } from "./PlatePage";
import "./ReportPage.css";

const HEADING_KEY = "aj.report.heading";
const day = (iso: string) => new Date(iso).toLocaleDateString();
/** A date without time ("2026-12-20"), in the format of the user and not moved by the time zone. */
const plainDay = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString();

/** Printable report of the antibiograms of an experiment, one per sheet. ?antibiogram=<id>: only that one. */
export default function ReportPage() {
  const id = Number(useParams().id);
  const [params, setParams] = useSearchParams();
  const only = Number(params.get("antibiogram")) || null;
  const [exp, setExp] = useState<ExperimentDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [images, setImages] = useState(true);
  const [heading, setHeading] = useState(() => localStorage.getItem(HEADING_KEY) ?? "");
  const [preparing, setPreparing] = useState(false);
  const papers = useRef<HTMLDivElement>(null);
  useEffect(() => { api.experiment(id).then(setExp).catch((e) => setError(e.message)); }, [id]);

  const shown = exp?.antibiograms.filter((a) => (only === null || a.id === only) && a.plates.some((p) => p.measurements.length)) ?? [];

  // The browser proposes the title of the page as the name of the PDF.
  const title = exp && `${exp.name}${only && shown[0] ? ` - ${bacteriaLabel(shown[0])}` : ""} - report`;
  useEffect(() => {
    if (!title) return;
    const before = document.title;
    document.title = title;
    return () => { document.title = before; };
  }, [title]);

  /** The images are loaded one by one: a report printed before would have holes. */
  async function print() {
    setPreparing(true);
    try {
      for (let i = 0; i < 100 && papers.current?.querySelector(".img-placeholder"); i++) await new Promise((r) => setTimeout(r, 100));
      await Promise.all([...(papers.current?.querySelectorAll("img") ?? [])].map((x) => x.decode().catch(() => undefined)));
      if (papers.current?.querySelector(".img-placeholder") && !confirm("Some images could not be loaded. Print without them?")) return;
      window.print();
    } finally {
      setPreparing(false);
    }
  }

  if (error) return <div className="page"><p className="error">{error}</p><Link to="/">Back</Link></div>;
  if (!exp) return <div className="page"><p className="muted">Loading…</p></div>;

  return (
    <div className="page report-page">
      <div className="no-print">
        <nav className="crumbs"><Link to="/">Experiments</Link> / <Link to={`/experiments/${exp.id}`}>{exp.name}</Link> / Report</nav>
        <section className="card report-options">
          <label>Antibiogram
            <select value={only ?? ""} onChange={(e) => setParams(e.target.value ? { antibiogram: e.target.value } : {}, { replace: true })}>
              <option value="">All, one per sheet</option>
              {exp.antibiograms.map((a) => <option key={a.id} value={a.id}>{bacteriaLabel(a)}</option>)}
            </select>
          </label>
          <label>Heading
            <input value={heading} maxLength={120} placeholder="Laboratory or center" onChange={(e) => {
              setHeading(e.target.value);
              try { localStorage.setItem(HEADING_KEY, e.target.value); } catch { /* only for this time */ }
            }} />
          </label>
          <label className="check"><input type="checkbox" checked={images} onChange={(e) => setImages(e.target.checked)} /> Plate images</label>
          <button className="primary" onClick={print} disabled={preparing || !shown.length}>{preparing ? "Loading images…" : "Print or save as PDF"}</button>
          <p className="muted small">To get a PDF, choose “Save as PDF” as the printer. The heading is remembered in this browser.</p>
        </section>
      </div>
      {!shown.length && <p className="muted">There are no results to report.</p>}
      <div ref={papers}>
        {shown.map((a) => <Paper key={a.id} a={a} exp={exp} heading={heading.trim()} images={images} />)}
      </div>
    </div>
  );
}

function Paper({ a, exp, heading, images }: { a: Antibiogram; exp: ExperimentDetail; heading: string; images: boolean }) {
  const standard: Standard = exp.standard;
  const r = useMemo(() => reportOf(a, standard), [a, standard]);
  const qc = qcStrain(a.qc_strain);
  const plates = a.plates.length > 1;
  const facts: [string, string][] = [
    ["Group", familyLabel(a.family.name, standard)], ["Strain", a.strain], ["Sample", a.sample],
    ["Specimen", specimenLabel(a.specimen_type)], ["Specimen date", a.specimen_date ? plainDay(a.specimen_date) : ""],
    ["Indication", indicationLabel(a.indication)], ["Analysed", [...new Set(a.plates.map((p) => day(p.created_at)))].join(", ")],
    ["Breakpoints", standardLabel(standard)], ["Experiment", exp.name],
  ];
  return (
    <article className="report-paper">
      <header>
        {heading && <p className="report-heading">{heading}</p>}
        <h1>{qc ? "Quality control of the disk diffusion test" : "Antibiogram by disk diffusion"}</h1>
        <p className="report-organism"><i>{[a.genus, a.species].filter(Boolean).join(" ") || "Organism not given"}</i>{qc && <> · {qc.name}</>}</p>
      </header>
      <dl className="report-facts">
        {facts.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
      </dl>
      {r.alerts.length > 0 && <div className="report-alert"><b>Check before using this report</b><ul>{r.alerts.map((x) => <li key={x}>{x}</li>)}</ul></div>}

      <table>
        <thead><tr>
          <th>Antibiotic</th><th>Disk</th>{plates && <th>Plate</th>}<th className="num">Zone (mm)</th>
          {qc ? <><th>Range (mm)</th><th>Result</th></> : <><th>Breakpoints (mm)</th><th>Category</th><th>Notes</th></>}
        </tr></thead>
        {r.groups.map((g) => (
          <tbody key={g.name}>
            <tr className="class-group"><td colSpan={9}>{g.name}</td></tr>
            {g.rows.map(({ m, plate, disk, limits, category, notes }) => {
              const control = qc && qcResult(qc, m);
              return (
                <tr key={m.id}>
                  <td>{m.antibiotic.name}</td>
                  <td>{disk}</td>
                  {plates && <td>{plate}</td>}
                  <td className="num">{m.diameter_mm.toFixed(1)}</td>
                  {control
                    ? <><td>{control.range ? rangeLabel(control.range) : "–"}</td><td>{control.status === "in" || control.status === "no-range" ? STATUS_LABEL[control.status] : <b>{STATUS_LABEL[control.status]}</b>}</td></>
                    : <><td>{limits}</td><td>{category ? <CategoryBadge category={category} standard={standard} /> : "Not available"}</td>
                      <td>{notes.join(", ")}</td></>}
                </tr>
              );
            })}
          </tbody>
        ))}
      </table>
      {!qc && <p className="report-small">S: susceptible. I: {increasedExposure(standard) ? "susceptible, increased exposure" : "intermediate"}. R: resistant.
        The zone is rounded to the whole millimetre before it is compared with the breakpoint. Not available: without a breakpoint that applies.</p>}
      {r.notes.length > 0 && <section><h2>Notes</h2><ol className="report-small">{r.notes.map((n) => <li key={n}>{n}</li>)}</ol></section>}

      {r.tests.length > 0 && <section><h2>Supplementary tests</h2><ul>{r.tests.map((t) => <li key={t.label}>{t.label}: <b>{t.result}</b></li>)}</ul></section>}
      {r.phenotypes.length > 0 && (
        <section><h2>Resistance phenotypes (presumptive)</h2>
          <ul>{r.phenotypes.map((p, i) => <li key={i}><b>{p.mechanism}: {PHENOTYPE_STATUS[p.status].toLowerCase()}</b>. {p.result}</li>)}</ul></section>
      )}
      {r.rules.length > 0 && (
        <section><h2>Comments of the expert system</h2>
          <ul>{r.rules.map((x, i) => <li key={i}>{x.message} <span className="report-small">({x.source})</span></li>)}</ul></section>
      )}
      {a.comments.trim() && <section><h2>Comments</h2><p className="report-comments">{a.comments}</p></section>}

      {images && (
        <section>
          <h2>Plate images</h2>
          <div className="report-images">
            {a.plates.map((p, i) => (
              <figure key={p.id}>
                <AsyncImage load={() => api.plateImage(p.id, true, p.edited_at)} deps={[p.id, p.edited_at]} alt={`Plate ${i + 1}`} />
                <figcaption>{plates && `Plate ${i + 1}. `}Disk of {p.disk_mm} mm{p.edited_at && `; corrected on ${day(p.edited_at)}`}</figcaption>
              </figure>
            ))}
          </div>
          <Legend />
        </section>
      )}
      <footer>
        <p className="report-sign"><span>Reviewed by</span><span>Date</span></p>
        <p className="report-small">Made with AntibiogramJ on {new Date().toLocaleDateString()}. Research and teaching tool, not a certified medical device: a
          microbiologist must validate the results. {qc ? QC_SOURCE : [r.rules.length > 0 && EXPERT_SYSTEM_SOURCES, r.phenotypes.length > 0 && PHENOTYPE_SOURCES].filter(Boolean).join("; ")}</p>
      </footer>
    </article>
  );
}
