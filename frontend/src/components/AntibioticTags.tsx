import { CUSTOM_BREAKPOINTS_LABEL, type Breakpoint, type Measurement } from "../api";
import { INDICATIONS, restrictions } from "../indication";

/** Marks of a result: custom antibiotic (lab-defined breakpoints), blank disk, and the same antibiotic on several
 *  disks (``count`` readings in the antibiogram; all are shown, the expert rules use the most resistant one). */
export default function AntibioticTags({ m, count = 1 }: { m: Pick<Measurement, "antibiotic" | "blank_disk">; count?: number }) {
  return (
    <>
      {m.antibiotic.custom && <span className="tag tag-warn" title={CUSTOM_BREAKPOINTS_LABEL}>custom</span>}
      {m.blank_disk && <span className="tag tag-plain" title="Blank disk impregnated by the lab">blank disk</span>}
      {count > 1 && <span className="tag tag-plain" title={`${m.antibiotic.name} was read on ${count} disks: every reading is shown; the expert rules and phenotypes use the most resistant one and warn when they disagree`}>×{count}</span>}
    </>
  );
}

/** Reinterpretations: the new standard has no breakpoint for the case used before (e.g. other species). */
export function CaseWarning({ m }: { m: Pick<Measurement, "previous_case"> }) {
  return m.previous_case
    ? <div className="small"><span className="tag tag-warn">check breakpoint</span> Before: “{m.previous_case}”</div> : null;
}

/** Breakpoints in brackets, screening tests and breakpoints of one indication: the category is not enough by itself. */
export function RestrictionTags({ breakpoint }: { breakpoint: Pick<Breakpoint, "case" | "comments" | "available"> | null | undefined }) {
  if (!breakpoint?.available) return null;
  return <>{restrictions(breakpoint).map((r) => <span key={r.label} className="tag tag-warn" title={r.title}>{r.label}</span>)}</>;
}

export function IndicationSelect({ value, onChange }: { value: string; onChange: (indication: string) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      {INDICATIONS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select>
  );
}
