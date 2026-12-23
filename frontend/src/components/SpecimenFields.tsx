import { SPECIMENS } from "../specimens";

interface Specimen { specimen_date?: string; specimen_type?: string }

/** Date and type of the specimen of an isolate (optional; surveillance programs such as WHONET need them). */
export default function SpecimenFields({ value, onChange }: { value: Specimen; onChange: (value: Specimen) => void }) {
  const { specimen_date = "", specimen_type = "" } = value;
  return (
    <>
      <label>Specimen date
        <input type="date" value={specimen_date} onChange={(e) => onChange({ specimen_date: e.target.value, specimen_type })} />
      </label>
      <label>Specimen type
        <select value={specimen_type} onChange={(e) => onChange({ specimen_date, specimen_type: e.target.value })}>
          <option value="">Not given</option>
          {SPECIMENS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
    </>
  );
}
