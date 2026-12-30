import { useMemo, useRef, useState } from "react";
import type { ExperimentDetail } from "../api";
import { analyse, DISCLAIMER, INITIAL_CHOICE, mm, pText, range, resolve, signedMm, type Analysis, type Choice } from "../comparison";
import type { Method, PairTest } from "../compareTypes";
import { zoneReadings, type CompareBy } from "../design";
import ZonePlot from "./ZonePlot";
import "./compareAnalysis.css";

const REASON = { "few-replicates": "Not compared: fewer than 2 replicates", "no-variation": "Not calculated: no variation" };

/** Goes to the table of the page where conditions and replicates are written. */
function goToDesign() {
  const table = document.getElementById("design");
  if (!table) return;
  table.scrollIntoView({ block: "start" });
  if (table.tabIndex < 0 && !table.hasAttribute("tabindex")) table.tabIndex = -1;
  table.focus({ preventScroll: true });
}

/** Choice of what to compare and its results. The choice is kept as made, and corrected (resolve) when the experiment changes. */
export default function CompareAnalysis({ experiment, onNumberPlates }: { experiment: ExperimentDetail; onNumberPlates: () => void }) {
  const [choice, setChoice] = useState<Choice>(INITIAL_CHOICE);
  const readings = useMemo(() => zoneReadings(experiment), [experiment]);
  const chosen = useMemo(() => resolve(readings, choice), [readings, choice]);
  const result = useMemo(() => analyse(readings, chosen), [readings, chosen]);
  const { by, target, targets, items, control, method } = chosen;
  const change = (data: Partial<Choice>) => setChoice((c) => ({ ...c, ...data }));
  const tick = (keys: string[], on: boolean) => setChoice((c) => ({
    ...c, ticks: { ...c.ticks, ...Object.fromEntries(keys.map((k) => [k, on])) }, control: !on && c.control !== null && keys.includes(c.control) ? null : c.control }));
  const noun = by === "group" ? "Groups" : "Disks";

  if (!target) return <section className="card compare-analysis"><p className="muted">{result.state === "done" ? "" : result.text}</p></section>;
  return (
    <div className="compare-analysis">
      <section className="card" aria-labelledby="compare-choice">
        <h2 id="compare-choice">What to compare</h2>
        <fieldset>
          <legend>Compare</legend>
          <div className="choices">
            {([["group", "Groups, for one disk"], ["disk", "Disks, within one group"]] as [CompareBy, string][]).map(([value, text]) => (
              <label key={value} className="check"><input type="radio" name="compare-by" checked={by === value} onChange={() => change({ by: value })} /> {text}</label>
            ))}
          </div>
        </fieldset>
        <div className="form-grid">
          <label>{by === "group" ? "Disk" : "Group"}
            <select value={target.key} onChange={(e) => change({ target: { ...choice.target, [by]: e.target.value } })}>
              {targets.map((t) => <option key={t.key} value={t.key}>{t.label}{t.qc ? " (QC)" : ""}</option>)}
            </select>
          </label>
          <label>Control
            <select value={control ?? ""} onChange={(e) => change({ control: e.target.value || null })}>
              <option value="">None (all pairs)</option>
              {items.filter((o) => o.ticked).map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
            </select>
          </label>
        </div>
        <fieldset>
          <legend>{noun}</legend>
          <div className="choices">
            {items.map((o) => (
              <label key={o.key} className="check">
                <input type="checkbox" checked={o.ticked} onChange={(e) => tick([o.key], e.target.checked)} />
                <span>{o.label}{o.qc && <> <span className="tag" title="Quality-control strain">QC</span></>}</span>
              </label>
            ))}
          </div>
          {items.length > 4 && (
            <div className="actions">
              <button type="button" className="small" onClick={() => tick(items.map((o) => o.key), true)}>Tick all</button>
              <button type="button" className="small" onClick={() => tick(items.map((o) => o.key), false)}>Untick all</button>
            </div>
          )}
        </fieldset>
        <fieldset>
          <legend>Method</legend>
          <div className="choices">
            {([["welch", "Welch (means)"], ["rank", "Ranks (Mann-Whitney, Kruskal-Wallis)"]] as [Method, string][]).map(([value, text]) => (
              <label key={value} className="check"><input type="radio" name="compare-method" checked={method === value} onChange={() => change({ method: value })} /> {text}</label>
            ))}
          </div>
          <p className="muted small">Choose the method before looking at the results. Welch does not assume equal variances.</p>
        </fieldset>
      </section>

      {result.state === "empty" && <section className="card"><p className="muted" role="status">{result.text}</p></section>}
      {result.state === "blocked" && (
        <section className="card" aria-labelledby="compare-blocked">
          <h2 id="compare-blocked">Biological replicates are missing</h2>
          <p role="status">{result.text}</p>
          <div className="actions">
            <button type="button" className="primary" onClick={onNumberPlates}>Each plate is a biological replicate</button>
            <button type="button" onClick={goToDesign}>Set them by hand</button>
          </div>
        </section>
      )}
      {result.state === "done" && <>
        <Results result={result} title={`${target.label}: zone diameter`} by={by} method={method}
          filename={`${experiment.name} ${target.label}`} />
        <Methods text={result.methods} />
      </>}
    </div>
  );
}

function Results({ result, title, filename, by, method }: {
  result: Extract<Analysis, { state: "done" }>; title: string; filename: string; by: CompareBy; method: Method;
}) {
  const { rows, comparison, warnings, tested } = result, global = comparison?.global;
  const name = new Map(rows.map((r) => [r.key, r.label])), welch = method === "welch";
  return (
    <section className="card" aria-labelledby="compare-results">
      <h2 id="compare-results">Results</h2>
      <p className="note">{DISCLAIMER}</p>
      {warnings.length > 0 && (
        <ul className="compare-notes" aria-label="Warnings">
          {warnings.map((w) => <li key={w.id} className={w.level === "warn" ? "warn" : "note"}>{w.text}</li>)}
        </ul>
      )}
      <ZonePlot title={title} columns={result.columns} diskMm={result.diskMm} filename={filename} />

      <div className="table-wrap" role="region" aria-label="Table of samples" tabIndex={0}>
        <table>
          <caption>Zone diameters (mm)</caption>
          <thead><tr><th scope="col">{by === "group" ? "Group" : "Disk"}</th><th scope="col" className="num">Biological replicates</th><th scope="col" className="num">Readings</th>
            <th scope="col" className="num">Mean</th><th scope="col" className="num">SD</th><th scope="col" className="num">95% CI of the mean</th></tr></thead>
          <tbody>
            {rows.map(({ key, label, qc, readings, summary: s }) => (
              <tr key={key}>
                <th scope="row">{label}{qc && <> <span className="tag">QC</span></>}</th>
                <td className="num">{s.n}</td><td className="num">{readings}</td><td className="num">{mm(s.mean)}</td>
                <td className="num">{s.sd === null ? "–" : mm(s.sd)}</td><td className="num">{s.ci ? range(s.ci) : "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {global && (
        <p><b>Global test</b> ({global.df1 + 1} {by === "group" ? "groups" : "disks"}): {global.test === "welch-anova"
          ? <>Welch's ANOVA, F({global.df1}, {global.df2?.toFixed(1)}) = {global.statistic.toFixed(2)}</>
          : <>Kruskal-Wallis, H({global.df1}) = {global.statistic.toFixed(2)}</>}, p {global.p < 0.001 ? "" : "= "}{pText(global.p)}.</p>
      )}

      {comparison ? <>
        <div className="table-wrap" role="region" aria-label="Table of comparisons" tabIndex={0}>
          <table>
            <caption>Comparisons</caption>
            <thead><tr><th scope="col">Comparison</th><th scope="col" className="num">Difference (mm)</th>{welch && <th scope="col" className="num">95% CI (mm)</th>}
              <th scope="col" className="num">p</th><th scope="col" className="num">p (Holm)</th></tr></thead>
            <tbody>{comparison.pairs.map((p) => <Pair key={JSON.stringify([p.a, p.b])} pair={p} a={name.get(p.a)!} b={name.get(p.b)!} welch={welch} />)}</tbody>
          </table>
        </div>
        <p className="muted small">
          “X − Y” is the zone of X minus that of Y{welch ? ", as a difference of means" : ", as a Hodges-Lehmann estimate (the median of all the differences)"}.
          {welch && " Each 95% CI is for its own comparison: the CIs are not corrected for multiple comparisons."}
          {tested > 0 && " A large p does not show that two zones are equal: it may be that there are too few replicates to tell."}
        </p>
      </> : <p className="muted">Tick at least two {by === "group" ? "groups" : "disks"} to compare them.</p>}
    </section>
  );
}

function Pair({ pair: p, a, b, welch }: { pair: PairTest; a: string; b: string; welch: boolean }) {
  // With one replicate the difference is not shown either: it would be read as a result.
  if (p.reason === "few-replicates") return <tr><th scope="row">{b} − {a}</th><td colSpan={welch ? 4 : 3} className="muted">{REASON[p.reason]}</td></tr>;
  return (
    <tr>
      <th scope="row">{b} − {a}</th>
      <td className="num">{signedMm(p.diff)}</td>
      {p.p === null ? <td colSpan={welch ? 3 : 2} className="muted">{p.reason && REASON[p.reason]}</td> : <>
        {welch && <td className="num">{p.ci ? range(p.ci, signedMm) : "–"}</td>}
        <td className="num">{pText(p.p)}</td><td className="num">{p.p_adj === null ? "–" : pText(p.p_adj)}</td>
      </>}
    </tr>
  );
}

function Methods({ text }: { text: string }) {
  const area = useRef<HTMLTextAreaElement>(null);
  /** The text copied, so that the notice goes away when it changes. */
  const [notice, setNotice] = useState<{ text: string; message: string } | null>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text); // undefined in a server without https
      setNotice({ text, message: "Copied." });
    } catch {
      area.current?.focus();
      area.current?.select();
      setNotice({ text, message: "The browser did not allow it. The text is selected: copy it with the keyboard or the menu." });
    }
  }
  return (
    <section className="card" aria-labelledby="compare-methods">
      <h2 id="compare-methods">Text for the methods section</h2>
      <p className="muted">It describes the analysis above and changes with it. Check it before using it.</p>
      <textarea ref={area} className="methods" readOnly value={text} aria-labelledby="compare-methods" />
      <div className="actions">
        <button type="button" onClick={copy}>Copy</button>
        <span className="muted small" role="status">{notice?.text === text ? notice.message : ""}</span>
      </div>
    </section>
  );
}
