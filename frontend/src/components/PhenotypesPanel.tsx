import { useEffect, useState } from "react";
import type { Antibiogram } from "../api";
import { FREE_TEXT_TESTS, supplementaryTestsFor } from "../expertRules";
import { GUIDE_URL, PHENOTYPE_SOURCES, STAGE_LABEL, STATUS_LABEL, type PhenotypeReport, type PhenotypeStatus } from "../phenotypes";

const STATUS_CLASS: Record<PhenotypeStatus, string> = {
  positive: "rule-mechanism", "screen-positive": "rule-warning", indeterminate: "rule-warning", negative: "rule-info",
};

/** Resistance phenotypes of an antibiogram (phenotypes.ts): screening, confirmation and the disk pairs used.
 *  With ``antibiogram`` and ``onTests`` the ESBL decision (set manually, reporting policy) can be edited. */
export default function PhenotypesPanel({ report, compact = false, antibiogram, onTests }: {
  report: PhenotypeReport; compact?: boolean; antibiogram?: Antibiogram; onTests?: (tests: Record<string, string>) => void;
}) {
  const { phenotypes, pairs, unpaired } = report;
  const esblTests = antibiogram && onTests ? supplementaryTestsFor(antibiogram).filter((t) => t.phenotypes) : [];
  if (!phenotypes.length && !pairs.length && !unpaired.length && !esblTests.length) return null;
  return (
    <div className="expert-rules phenotypes">
      <h3>Resistance phenotypes</h3>
      {antibiogram && onTests && esblTests.length > 0 && <EsblDecision antibiogram={antibiogram} onTests={onTests} />}
      {phenotypes.length === 0 ? (
        <p className="muted">No resistance-mechanism screening applies to this organism and these disks.</p>
      ) : (
        <ul className="rules">
          {phenotypes.map((p) => (
            <li key={p.mechanism} className={STATUS_CLASS[p.status]}>
              <span className="rule-kind">{p.mechanism} · {STATUS_LABEL[p.status]} <span className="muted">({STAGE_LABEL[p.stage]})</span></span>
              <span><b>{p.result}</b>{p.automatic && <span className="muted small"> · automatic result: {p.automatic.result}</span>}</span>
              <details open={!compact && p.status !== "negative"}>
                <summary className="small">Why</summary>
                <ul className="evidence small">
                  {p.evidence.map((e, i) => <li key={i}>{e}</li>)}
                </ul>
                {p.notes.length > 0 && (
                  <ul className="phenotype-notes small">
                    {p.notes.map((n, i) => <li key={i}>{n}</li>)}
                  </ul>
                )}
              </details>
              <span className="muted small"><a href={GUIDE_URL} target="_blank" rel="noreferrer">{p.source}</a></span>
            </li>
          ))}
        </ul>
      )}
      {pairs.length > 0 && (
        <div className="table-wrap">
          <table className="pairs">
            <thead><tr><th>Combination disk</th><th className="num">Zone</th><th>Plain disk</th><th className="num">Zone</th><th className="num">Increase</th></tr></thead>
            <tbody>
              {pairs.map((p) => (
                <tr key={p.combination.id}>
                  <td>{p.combination.antibiotic.name} <span className="muted">{p.combination.antibiotic.disk_content}</span></td>
                  <td className="num">{Math.round(p.combination.diameter_mm)} mm</td>
                  <td>{p.base.antibiotic.name} <span className="muted">{p.base.antibiotic.disk_content}</span>
                    {!p.samePlate && <span className="muted small"> (other plate)</span>}</td>
                  <td className="num">{Math.round(p.base.diameter_mm)} mm</td>
                  <td className="num"><b>{p.increase >= 0 ? "+" : ""}{p.increase} mm</b></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {unpaired.length > 0 && (
        <p className="note">
          No plain disk to compare with: {unpaired.map((m) => `${m.antibiotic.name} ${m.antibiotic.disk_content}`).join(", ")}.
          Add the plain disk (same content) on this or another plate of the antibiogram.
        </p>
      )}
      <p className="muted small">
        Presumptive phenotypes for infection control and surveillance: they do not change the categories (only the
        ESBL reporting policy changes the reported ones) and must be confirmed (genotypically when required). Sources: {PHENOTYPE_SOURCES}.
      </p>
    </div>
  );
}

const REASON = "esbl_override_reason";

/** ESBL set manually (confirmed or excluded, with a reason) and the reporting policy of ESBL producers; stored
 *  with the supplementary tests of the antibiogram. */
function EsblDecision({ antibiogram, onTests }: { antibiogram: Antibiogram; onTests: (tests: Record<string, string>) => void }) {
  const tests = antibiogram.supplementary_tests;
  const [reason, setReason] = useState(tests[REASON] ?? "");
  useEffect(() => setReason(tests[REASON] ?? ""), [tests[REASON]]);
  const save = (changes: Record<string, string>) => {
    const next = { ...tests, ...changes };
    for (const [k, v] of Object.entries(next)) if (!v) delete next[k];
    if (!next.esbl_override) delete next[REASON];
    onTests(next);
  };
  const saveReason = () => { if (reason.trim() !== (tests[REASON] ?? "")) save({ [REASON]: reason.trim() }); };
  const options = Object.fromEntries(supplementaryTestsFor(antibiogram).filter((t) => t.phenotypes).map((t) => [t.key, t]));
  return (
    <details className="supplementary esbl-decision" open={Boolean(tests.esbl_override || tests.esbl_report)}>
      <summary>ESBL decision{tests.esbl_override && <span className="tag">{tests.esbl_override === "confirmed" ? "confirmed manually" : "excluded manually"}</span>}</summary>
      <div className="form-grid">
        {options.esbl_override && (
          <label>{options.esbl_override.label}
            <select value={tests.esbl_override ?? ""} onChange={(e) => save({ esbl_override: e.target.value })}>
              <option value="">Automatic (from the disks and tests)</option>
              {options.esbl_override.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
        )}
        {tests.esbl_override && (
          <label>{FREE_TEXT_TESTS[REASON].label}
            <input value={reason} maxLength={FREE_TEXT_TESTS[REASON].max} placeholder={tests.esbl_override === "confirmed" ? "e.g. CTX-M detected by PCR at the reference laboratory" : "e.g. chromosomal K1 enzyme of K. oxytoca"}
              onChange={(e) => setReason(e.target.value)} onBlur={saveReason}
              onKeyDown={(e) => { if (e.key === "Enter") saveReason(); }} />
          </label>
        )}
        {options.esbl_report && (
          <label>{options.esbl_report.label}
            <select value={tests.esbl_report ?? ""} onChange={(e) => save({ esbl_report: e.target.value })}>
              <option value="">As tested (EUCAST expert rules v3)</option>
              {options.esbl_report.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
        )}
      </div>
      <p className="muted small">
        The manual decision replaces the automatic ESBL result (kept as evidence) and is used by the expert rules. With
        the &ldquo;report resistant&rdquo; policy, ESBL producers are reported resistant to penicillins, cephalosporins and
        aztreonam (except temocillin, mecillinam, cefoxitin, cefiderocol and the inhibitor combinations); EUCAST
        expert rules v3 report them as tested.
      </p>
    </details>
  );
}
