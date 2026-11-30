import { CUSTOM_BREAKPOINTS_LABEL, type Measurement } from "../api";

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
