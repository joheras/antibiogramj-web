import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  api, breakpointFamily, CUSTOM_BREAKPOINTS_LABEL, download, familyLabel, type CustomAntibiotic, type CustomAntibioticIn,
  type CustomBreakpointIn,
} from "../api";
import { cleanCustomAntibiotic, customAntibioticsWorkbook, parseCustomAntibiotics } from "../customAntibiotics";
import { useSession } from "../session";

const EMPTY: CustomAntibioticIn = { name: "", code: "", disk_content: "", drug_class: "", breakpoints: [{ family_id: null, susceptible: null, resistant: null, comments: "" }] };

/** Antibiotics defined by the user, with breakpoints of the laboratory (manual or from an Excel file). */
export default function AntibioticsPage() {
  const { catalog, reloadCatalog } = useSession();
  const [items, setItems] = useState<CustomAntibiotic[] | null>(null);
  const [editing, setEditing] = useState<{ id: number | null; data: CustomAntibioticIn } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const standard = catalog.standards.find((s) => s.is_default) ?? catalog.standards[0];

  const load = () => api.customAntibiotics().then(setItems).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);

  async function act(fn: () => Promise<string | void>) {
    setError(null);
    setNotice(null);
    try {
      const message = await fn();
      if (message) setNotice(message);
      await Promise.all([load(), reloadCatalog()]);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    act(async () => {
      const data = cleanCustomAntibiotic(editing.data);
      if (editing.id === null) await api.createCustomAntibiotic(data);
      else await api.updateCustomAntibiotic(editing.id, data);
      setEditing(null);
      return `${data.name} saved.`;
    });
  };

  const remove = (a: CustomAntibiotic) => {
    if (!confirm(`Delete ${a.name} ${a.disk_content}?`)) return;
    act(async () => { await api.deleteCustomAntibiotic(a.id); return `${a.name} deleted.`; });
  };

  const importFile = (file: File) => act(async () => {
    const parsed = await parseCustomAntibiotics(await file.arrayBuffer(), catalog.families, (f) => familyLabel(f.name, { valid_from: "2100-01-01" }));
    if (!confirm(`Import ${parsed.length} antibiotic(s) from ${file.name}? Antibiotics with the same name and disk content are updated (their breakpoints are replaced).`)) return;
    const { created, updated } = await api.importCustomAntibiotics(parsed);
    return `Imported ${file.name}: ${created} new, ${updated} updated.`;
  });

  const exportFile = (template: boolean) => {
    const blob = customAntibioticsWorkbook(template ? [] : items ?? [], catalog.families, standard, (f) => familyLabel(f.name, standard));
    download({ url: URL.createObjectURL(blob), filename: template ? "antibiogramj-custom-antibiotics-template.xlsx" : "antibiogramj-custom-antibiotics.xlsx" });
  };

  const limits = (b: CustomAntibiotic["breakpoints"][number]) => (b.available && b.susceptible !== null
    ? `S ${standard?.susceptible_op ?? "≥"} ${b.susceptible}, R ${standard?.resistant_op ?? "<"} ${b.resistant}` : "no breakpoints");

  return (
    <div className="page">
      <div className="page-head">
        <h1>Antibiotics</h1>
        <div className="actions">
          <button onClick={() => exportFile(true)} title="Excel file to fill in with your antibiotics and breakpoints">Download template</button>
          {!!items?.length && <button onClick={() => exportFile(false)} title="Your antibiotics in the format of the template">Export to Excel</button>}
          <button onClick={() => fileRef.current?.click()} title="Add or update antibiotics from an Excel file made with the template">Import Excel…</button>
          <input ref={fileRef} type="file" hidden accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) importFile(f); }} />
          <button className="primary" onClick={() => setEditing(editing ? null : { id: null, data: structuredClone(EMPTY) })}>{editing ? "Cancel" : "New antibiotic"}</button>
        </div>
      </div>
      <p className="note">
        Add antibiotics that are not in the standards — for example the ones you impregnate on <b>blank disks</b> — with
        the zone-diameter breakpoints of your laboratory. They can be chosen for any disk of a plate. Their results are
        categorised with the S/R rules of the experiment's standard
        {standard && <> (e.g. {standard.name} {standard.version}: S {standard.susceptible_op} S breakpoint, R {standard.resistant_op} R breakpoint)</>} and
        labelled “{CUSTOM_BREAKPOINTS_LABEL}”. The expert rules, resistance phenotypes and EUCAST QC ranges do not use them.
        See <Link to="/help#custom-antibiotics">Help</Link>.
      </p>
      {notice && <p className="ok">{notice}</p>}
      {error && <p className="error" style={{ whiteSpace: "pre-line" }}>{error}</p>}

      {editing && <AntibioticForm value={editing.data} onChange={(data) => setEditing({ ...editing, data })} onSubmit={save} isNew={editing.id === null} />}

      {items === null ? <p className="muted">Loading…</p> : items.length === 0 ? (
        <div className="empty card">
          <p>You have not defined any antibiotics.</p>
          <p className="muted">Use <b>New antibiotic</b>, or fill in the Excel template and import it.</p>
        </div>
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr><th>Antibiotic</th><th>Code</th><th>Drug class</th><th>Breakpoints (mm)</th><th className="num">Results</th><th /></tr></thead>
            <tbody>
              {items.map((a) => (
                <tr key={a.id}>
                  <td>{a.name} <span className="muted">{a.disk_content}</span></td>
                  <td>{a.code}</td>
                  <td>{a.drug_class}</td>
                  <td>{a.breakpoints.length ? a.breakpoints.map((b) => (
                    <div key={b.id}><span className="muted">{breakpointFamily(b, catalog.families, standard)}:</span> {limits(b)}{b.comments && <span className="muted" title={b.comments}> ⓘ</span>}</div>
                  )) : <span className="muted">none (results “Not available”)</span>}</td>
                  <td className="num">{a.measurements}</td>
                  <td className="actions">
                    <button className="small" onClick={() => setEditing({ id: a.id, data: {
                      name: a.name, code: a.code, disk_content: a.disk_content, drug_class: a.drug_class,
                      breakpoints: a.breakpoints.map((b) => ({ family_id: b.family_id, susceptible: b.susceptible, resistant: b.resistant, comments: b.comments })),
                    } })}>Edit</button>
                    <button className="small" disabled={a.measurements > 0} onClick={() => remove(a)}
                      title={a.measurements ? "Used by saved results: delete those plates first" : "Delete"}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function AntibioticForm({ value, onChange, onSubmit, isNew }: {
  value: CustomAntibioticIn; onChange: (v: CustomAntibioticIn) => void; onSubmit: (e: React.FormEvent) => void; isNew: boolean;
}) {
  const { catalog } = useSession();
  const standard = catalog.standards.find((s) => s.is_default);
  const set = (k: "name" | "code" | "disk_content" | "drug_class") => (e: React.ChangeEvent<HTMLInputElement>) => onChange({ ...value, [k]: e.target.value });
  const setBp = (i: number, patch: Partial<CustomBreakpointIn>) =>
    onChange({ ...value, breakpoints: value.breakpoints.map((b, j) => (j === i ? { ...b, ...patch } : b)) });
  const mm = (v: string) => (v.trim() === "" ? null : Number(v.replace(",", ".")));
  const free = (i: number) => (id: number | null) => !value.breakpoints.some((b, j) => j !== i && b.family_id === id);
  return (
    <form className="card form-grid" onSubmit={onSubmit}>
      <h2 className="span2">{isNew ? "New antibiotic" : `Edit ${value.name}`}</h2>
      <label>Name<input required maxLength={200} value={value.name} onChange={set("name")} autoFocus placeholder="e.g. Fosfomycin" /></label>
      <label>Disk content (µg)<input maxLength={50} value={value.disk_content} onChange={set("disk_content")} placeholder="e.g. 200" /></label>
      <label>Code<input maxLength={50} value={value.code} onChange={set("code")} placeholder={[value.name, value.disk_content].filter(Boolean).join(" ") || "label on the plate"} /></label>
      <label>Drug class<input maxLength={200} value={value.drug_class} onChange={set("drug_class")} placeholder="Lab-defined" /></label>
      <div className="span2">
        <h3>Zone-diameter breakpoints (mm)</h3>
        <p className="muted small">One per bacteria family at most; the one of the family is used before the one for all families.
          Leave S and R empty for an antibiotic without breakpoints.</p>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Bacteria family</th><th>S {standard?.susceptible_op ?? "≥"}</th><th>R {standard?.resistant_op ?? "<"}</th><th>Comments</th><th /></tr></thead>
            <tbody>
              {value.breakpoints.map((b, i) => (
                <tr key={i}>
                  <td>
                    <select value={b.family_id ?? ""} onChange={(e) => setBp(i, { family_id: e.target.value ? Number(e.target.value) : null })}>
                      <option value="" disabled={!free(i)(null)}>All families</option>
                      {catalog.families.map((f) => <option key={f.id} value={f.id} disabled={!free(i)(f.id)}>{familyLabel(f.name, standard)}</option>)}
                    </select>
                  </td>
                  <td><input type="number" min={0.5} max={100} step={0.5} value={b.susceptible ?? ""} aria-label="S breakpoint (mm)"
                    onChange={(e) => setBp(i, { susceptible: mm(e.target.value) })} /></td>
                  <td><input type="number" min={0.5} max={100} step={0.5} value={b.resistant ?? ""} aria-label="R breakpoint (mm)"
                    onChange={(e) => setBp(i, { resistant: mm(e.target.value) })} /></td>
                  <td><input maxLength={1000} value={b.comments} onChange={(e) => setBp(i, { comments: e.target.value })} /></td>
                  <td><button type="button" className="small" onClick={() => onChange({ ...value, breakpoints: value.breakpoints.filter((_, j) => j !== i) })}>Remove</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <button type="button" className="link" disabled={value.breakpoints.length > catalog.families.length}
          onClick={() => {
            const family = [null, ...catalog.families.map((f) => f.id)].find((id) => !value.breakpoints.some((b) => b.family_id === id));
            onChange({ ...value, breakpoints: [...value.breakpoints, { family_id: family ?? null, susceptible: null, resistant: null, comments: "" }] });
          }}>Add a breakpoint for another family</button>
      </div>
      <div className="span2"><button className="primary">Save</button></div>
    </form>
  );
}
