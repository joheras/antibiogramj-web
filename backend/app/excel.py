"""Excel export of an experiment (workspace/utils/ExcelGeneration.java).

The web interface builds its export in the browser (frontend/src/excel.ts) so that it includes the expert
system; this endpoint keeps the plain export for API clients.

A summary sheet with one row per measurement, followed by one sheet per
antibiogram with the same layout as the desktop application.
"""

import re
from io import BytesIO

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter

from . import qc
from .indication import restrictions
from .models import Experiment
from .standards import family_label

_BOLD = Font(bold=True)
_HEADER_FILL = PatternFill("solid", fgColor="DDE6F0")
_CATEGORY_FILL = {
    "Susceptible": PatternFill("solid", fgColor="D9F2D9"),
    "Intermediate": PatternFill("solid", fgColor="FFF2CC"),
    "Resistant": PatternFill("solid", fgColor="F8D7DA"),
}


def _header(ws, row: int, values: list[str]) -> None:
    for col, value in enumerate(values, start=1):
        cell = ws.cell(row=row, column=col, value=value)
        cell.font, cell.fill = _BOLD, _HEADER_FILL


def _autosize(ws) -> None:
    for col in ws.columns:
        width = max((len(str(c.value)) for c in col if c.value is not None), default=8)
        ws.column_dimensions[get_column_letter(col[0].column)].width = min(60, width + 2)


def _category(category: str, standard) -> str:
    """Since 2019 EUCAST defines I as "Susceptible, increased exposure" (stored as "Intermediate")."""
    increased = (standard.name.upper() == "EUCAST" and standard.valid_from is not None
                 and standard.valid_from.isoformat() >= "2019-01-01")
    return "Susceptible, increased exposure" if category == "Intermediate" and increased else category


INDICATION_LABEL = {"": "", "uti": "Uncomplicated UTI", "urinary": "Infection originating from the urinary tract",
                    "systemic": "Systemic infection", "meningitis": "Meningitis", "endocarditis": "Endocarditis",
                    "pneumonia": "Pneumonia"}  # frontend/src/indication.ts
SPECIMEN_LABEL = {"": "", "urine": "Urine", "blood": "Blood", "csf": "Cerebrospinal fluid", "stool": "Stool", "sputum": "Sputum",
                  "bronchial": "Bronchial sample", "throat": "Throat", "nose": "Nose", "ear": "Ear", "eye": "Eye", "wound": "Wound",
                  "abscess": "Abscess", "tissue": "Tissue", "fluid": "Other body fluid", "genital": "Genital",
                  "catheter": "Catheter", "other": "Other"}  # frontend/src/specimens.ts
CUSTOM_LABEL = "Custom breakpoints (lab-defined, not EUCAST/CLSI)"


def _standard(m) -> str:
    """Source of the interpretation: the standard, or the lab's own breakpoints of a custom antibiotic."""
    return CUSTOM_LABEL if m.antibiotic.custom else f"{m.standard.name} {m.standard.version}"


def _disk(m) -> str:
    tags = [t for t, on in (("custom breakpoints", m.antibiotic.custom), ("blank disk", m.blank_disk)) if on]
    return f"{m.antibiotic.name} {m.antibiotic.disk_content}" + (f" [{', '.join(tags)}]" if tags else "")


def antibiotic_class(drug_class: str | None) -> str:
    """Drug class of the catalogue without the footnote digits of some EUCAST tables ("Macrolides1")."""
    return re.sub(r"\d+$", "", drug_class or "").strip()


def _limit(bp, attr: str):
    return getattr(bp, attr) if bp is not None else None


_QC_FILL = {"in": PatternFill("solid", fgColor="D9F2D9"), "low": PatternFill("solid", fgColor="F8D7DA"),
            "high": PatternFill("solid", fgColor="F8D7DA")}


def _qc_cells(strain: dict | None, m) -> tuple[list, str | None]:
    """QC strain, range, target and result of a measurement (empty when not a QC strain), and the status."""
    if strain is None:
        return ["", "", "", ""], None
    if m.antibiotic.custom:  # EUCAST QC ranges are for the standardised commercial disks
        return [strain["id"], "", "", qc.STATUS_LABEL["no-range"]], "no-range"
    r, status = qc.result(strain, m.antibiotic.name, m.antibiotic.disk_content, m.diameter_mm)
    target = (r.get("target") or r.get("expected_category", "")) if r else ""
    return [strain["id"], qc.range_label(r) if r else "", target, qc.STATUS_LABEL[status]], status


def experiment_workbook(experiment: Experiment) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Summary"
    ws.append(["Experiment", experiment.name])
    ws.append(["Standard", f"{experiment.standard.name} {experiment.standard.version}"])
    ws.append(["Comments", experiment.comments])
    any_qc = any(qc.strain(a.qc_strain) for a in experiment.antibiograms)
    ws.append(["QC ranges", qc.source() if any_qc else "No QC strains in this experiment"])
    ws.append(["Reinterpretation of", experiment.reinterpreted_from or ""])
    _header(ws, 6, ["Antibiogram", "Family", "Genus", "Species", "Strain", "Sample", "Plate", "Antibiotic",
                    "Antibiotic class", "Code", "Disk content", "Diameter (mm)", "Category", "Microcolonies", "Interpretation",
                    "Breakpoint case", "S limit (mm)", "R limit (mm)", "QC strain", "QC range (mm)", "QC target",
                    "QC result", "Standard", "Original standard", "Original category", "Blank disk", "Indication",
                    "Restrictions of the breakpoint", "Specimen date", "Specimen type",
                    "Condition", "Biological replicate"])
    for a in experiment.antibiograms:
        strain = qc.strain(a.qc_strain)
        for p in a.plates:
            for m in p.measurements:
                qc_cells, status = _qc_cells(strain, m)
                original = m.original_standard
                ws.append([a.id, family_label(a.family.name, experiment.standard), a.genus, a.species, a.strain,
                           a.sample, p.id, m.antibiotic.name, antibiotic_class(m.antibiotic.drug_class),
                           m.antibiotic.code, m.antibiotic.disk_content, m.diameter_mm,
                           _category(m.category, experiment.standard),
                           "Yes" if m.microcolonies else "No", m.interpretation,
                           (m.breakpoint.case if m.breakpoint else "")
                           + (f" [CHECK: was \"{m.previous_case}\"]" if m.previous_case else ""), _limit(m.breakpoint, "susceptible"),
                           _limit(m.breakpoint, "resistant"), *qc_cells, _standard(m),
                           f"{original.name} {original.version}" if original else "",
                           (_category(m.original_category, original)
                            + (" (set manually)" if m.original_overridden else "")) if original else "",
                           "Yes" if m.blank_disk else "No", INDICATION_LABEL[a.indication or ""],
                           "; ".join(restrictions(m.breakpoint.case, m.breakpoint.comments)) if m.breakpoint and m.breakpoint.available else "",
                           a.specimen_date, SPECIMEN_LABEL[a.specimen_type or ""], a.condition, p.bio_replicate])
                fill = _CATEGORY_FILL.get(m.category)
                if fill:
                    ws.cell(row=ws.max_row, column=13).fill = fill
                if status in _QC_FILL:
                    ws.cell(row=ws.max_row, column=22).fill = _QC_FILL[status]
    _autosize(ws)

    for i, a in enumerate(experiment.antibiograms, start=1):
        strain = qc.strain(a.qc_strain)
        ws = wb.create_sheet(f"Antibiogram {i}")
        _header(ws, 1, ["Bacteria information", "", "", "Date"])
        ws.cell(row=2, column=4, value=a.created_at.strftime("%Y-%m-%d"))
        for row, (label, value) in enumerate([("Family", family_label(a.family.name, experiment.standard)), ("Species", a.species),
                                              ("Genus", a.genus), ("Strain number", a.strain),
                                              ("Sample", a.sample), ("Comments", a.comments)], start=2):
            ws.cell(row=row, column=1, value=label).font = _BOLD
            ws.cell(row=row, column=2, value=value)
        if strain:
            ws.cell(row=8, column=1, value="QC strain").font = _BOLD
            ws.cell(row=8, column=2, value=f"{strain['name']} ({qc.source()})")
        ws.cell(row=9, column=1, value="Antibiotics").font = _BOLD
        _header(ws, 10, ["Antibiotic name", "Antibiotic class", "Category", "Microcolonies", "Interpretation", "Diameter (mm)", "Plate",
                         *(["QC range (mm)", "QC target", "QC result"] if strain else [])])
        for p in a.plates:
            for m in p.measurements:
                qc_cells, status = _qc_cells(strain, m)
                ws.append([_disk(m), antibiotic_class(m.antibiotic.drug_class),
                           _category(m.category, experiment.standard),
                           "Yes" if m.microcolonies else "No", m.interpretation, m.diameter_mm, p.id,
                           *(qc_cells[1:] if strain else [])])
                fill = _CATEGORY_FILL.get(m.category)
                if fill:
                    ws.cell(row=ws.max_row, column=3).fill = fill
                if status in _QC_FILL:
                    ws.cell(row=ws.max_row, column=10).fill = _QC_FILL[status]
        _autosize(ws)

    custom = {m.antibiotic.id: m.antibiotic for a in experiment.antibiograms for p in a.plates for m in p.measurements
              if m.antibiotic.custom}
    if custom:
        ws = wb.create_sheet("Custom antibiotics")
        ws.append([f"Breakpoints defined by the laboratory, applied with the S/R rules of {experiment.standard.name} "
                   f"{experiment.standard.version} (S {experiment.standard.susceptible_op} S breakpoint, "
                   f"R {experiment.standard.resistant_op} R breakpoint). They are not EUCAST or CLSI breakpoints."])
        _header(ws, 2, ["Antibiotic", "Code", "Disk content", "Drug class", "Family", "S breakpoint (mm)",
                        "R breakpoint (mm)", "Comments"])
        for antibiotic in sorted(custom.values(), key=lambda x: (x.name, x.disk_content)):
            rows = sorted(antibiotic.breakpoints, key=lambda b: (b.family is None, b.family.name if b.family else ""))
            rows = rows or [None]
            for bp in rows:
                family = "" if bp is None else "All families" if bp.family is None else \
                    family_label(bp.family.name, experiment.standard)
                ws.append([antibiotic.name, antibiotic.code, antibiotic.disk_content, antibiotic.drug_class, family,
                           _limit(bp, "susceptible"), _limit(bp, "resistant"), bp.comments if bp else "No breakpoints"])
        _autosize(ws)

    buffer = BytesIO()
    wb.save(buffer)
    return buffer.getvalue()
