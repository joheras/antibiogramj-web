"""AntibiogramJXML standards: loading and S/I/R categorisation.

Ported from workspace/xml/ReadXMLFile.java and AntibioticReading.setHalosize.
"""

from __future__ import annotations

import json
import math
import xml.etree.ElementTree as ET
from datetime import date
from pathlib import Path

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from .models import CUSTOM_ID_BASE, Antibiotic, Breakpoint, Family, Standard

SUSCEPTIBLE = "Susceptible"
INTERMEDIATE = "Intermediate"
RESISTANT = "Resistant"
NOT_AVAILABLE = "Not available"
CATEGORIES = [SUSCEPTIBLE, INTERMEDIATE, RESISTANT, NOT_AVAILABLE]

_EMPTY_DISK = {"-", "", " "}

# Default disk codes (Oxoid/EUCAST style). Users' disks may print other codes;
# the code is only a label, recognition uses the disk images.
ABBREVIATIONS = {
    "Amikacin": "AK", "Amoxicillin-clavulanic acid": "AMC", "Ampicillin": "AMP", "Ampicillin-sulbactam": "SAM",
    "Aztreonam": "ATM", "Benzylpenicillin": "P", "Cefaclor": "CEC", "Cefadroxil": "CFR", "Cefalexin": "CL",
    "Cefazolin": "KZ", "Cefepime": "FEP", "Cefixime": "CFM", "Cefotaxime": "CTX", "Cefoxitin": "FOX",
    "Cefpodoxime": "CPD", "Ceftaroline": "CPT", "Ceftazidime": "CAZ", "Ceftibuten": "CTB", "Ceftobiprole": "BPR",
    "Ceftolozane-tazobactam": "C/T", "Ceftriaxone": "CRO", "Cefuroxime iv": "CXM", "Cefuroxime oral": "CXM",
    "Chloramphenicol": "C", "Ciprofloxacin": "CIP", "Clindamycin": "DA", "Doripenem": "DOR", "Ertapenem": "ETP",
    "Erythromycin": "E", "Fusidic acid": "FD", "Gentamicin": "CN", "Imipenem": "IPM", "Levofloxacin": "LEV",
    "Linezolid": "LZD", "Mecillinam": "MEL", "Meropenem": "MEM", "Minocycline": "MH", "Moxifloxacin": "MXF",
    "Mupirocin": "MUP", "Nalidixic acid": "NA", "Netilmicin": "NET", "Nitrofurantoin": "F", "Norfloxacin": "NOR",
    "Ofloxacin": "OFX", "Oxacillin": "OX", "Pefloxacin": "PEF", "Piperacillin": "PRL",
    "Piperacillin-tazobactam": "TZP", "Quinupristin-dalfopristin": "QD", "Rifampicin": "RD", "Streptomycin": "S",
    "Teicoplanin": "TEC", "Telithromycin": "TEL", "Tetracycline": "TE", "Ticarcillin": "TIC",
    "Ticarcillin-clavulanic acid": "TIM", "Tigecycline": "TGC", "Tobramycin": "TOB", "Trimethoprim": "W",
    "Trimethoprim-sulfamethoxazole": "SXT", "Vancomycin": "VA",
}


def default_code(name: str, disk_content: str) -> str:
    abbreviation = ABBREVIATIONS.get(name)
    if abbreviation is None:
        return f"{name} {disk_content}"
    return abbreviation if len(disk_content) > 6 else f"{abbreviation} {disk_content}"


def _text(el: ET.Element, tag: str) -> str:
    found = el.find(tag)
    return (found.text or "") if found is not None else ""


def _number(value: str) -> float | None:
    try:
        return float(value.strip())
    except ValueError:
        return None


def next_catalog_id(db: Session, model) -> int:
    """Next id of a catalogue row: explicit, below CUSTOM_ID_BASE, whatever custom rows the table holds."""
    return (db.scalar(select(func.max(model.id)).where(model.id < CUSTOM_ID_BASE)) or 0) + 1


def next_custom_id(db: Session, model) -> int:
    return max(CUSTOM_ID_BASE, (db.scalar(select(func.max(model.id))) or 0) + 1)


def standard_key(path: Path) -> tuple[str, str]:
    """(name, version) of an AntibiogramJXML file."""
    meta = ET.parse(path).getroot().find("metadata")
    if meta is None:
        raise ValueError("Missing <metadata>")
    return _text(meta, "name").strip(), _text(meta, "version").strip()


def load_standard(db: Session, path: Path, is_default: bool = False,
                  legacy_ids: dict[tuple[str, str, str], int] | None = None) -> Standard:
    """Load an AntibiogramJXML file. Idempotent per (name, version).

    ``legacy_ids`` accumulates the ids the desktop application assigned to
    antibiotics (sequential, in loading order) so template folders can be mapped.
    """
    root = ET.parse(path).getroot()
    meta = root.find("metadata")
    if meta is None:
        raise ValueError("Missing <metadata>")
    name, version = _text(meta, "name").strip(), _text(meta, "version").strip()

    # The same (odd) mapping as the desktop application.
    susceptible_op = ">=" if _text(meta, "susceptibleGTorG").strip() == "GT" else ">"
    resistant_op = "<=" if _text(meta, "resistentLTorL").strip() == "LT" else "<"
    valid_from = None
    if _text(meta, "validFrom").strip():
        valid_from = date.fromisoformat(_text(meta, "validFrom").strip())

    standard = db.scalar(select(Standard).where(Standard.name == name, Standard.version == version))
    already_loaded = standard is not None
    if standard is None:
        standard = Standard(name=name, version=version, valid_from=valid_from, susceptible_op=susceptible_op,
                            resistant_op=resistant_op, is_default=is_default)
        db.add(standard)
        db.flush()

    families = {f.name: f for f in db.scalars(select(Family))}
    antibiotics = {(a.name, a.drug_class, a.disk_content): a
                   for a in db.scalars(select(Antibiotic).where(Antibiotic.owner_id.is_(None)))}
    next_antibiotic, next_breakpoint = next_catalog_id(db, Antibiotic), next_catalog_id(db, Breakpoint)

    for fbp in root.iter("familyBreakPoint"):
        family_name = _text(fbp, "bacteriaFamily").strip()
        family = families.get(family_name)
        if family is None:
            family = families[family_name] = Family(name=family_name)
            db.add(family)
            db.flush()
        for bp in fbp.iter("breakpoint"):
            ab = bp.find("antibiotic")
            if ab is None:
                continue
            raw_key = (_text(ab, "name"), _text(ab, "family"), _text(ab, "diskContent"))
            if raw_key[2] in _EMPTY_DISK:
                continue  # not testable by disk diffusion
            if legacy_ids is not None and raw_key not in legacy_ids:
                legacy_ids[raw_key] = len(legacy_ids)
            key = tuple(s.strip() for s in raw_key)
            antibiotic = antibiotics.get(key)
            if antibiotic is None:
                antibiotic = antibiotics[key] = Antibiotic(
                    id=next_antibiotic, name=key[0], drug_class=key[1], disk_content=key[2], code=default_code(key[0], key[2]),
                    legacy_id=legacy_ids.get(raw_key) if legacy_ids is not None else None)
                db.add(antibiotic)
                db.flush()
                next_antibiotic += 1
            if already_loaded:
                continue
            available = _text(bp, "available").strip() != "false"
            s_value = _number(_text(bp, "susceptible")) if available else None
            r_value = _number(_text(bp, "resistant")) if available else None
            if s_value is None or r_value is None:
                s_value = r_value = None
            db.add(Breakpoint(id=next_breakpoint, standard_id=standard.id, family_id=family.id, antibiotic_id=antibiotic.id,
                              case=_text(bp, "case").strip(), available=available, susceptible=s_value,
                              resistant=r_value, comments=" ".join(_text(bp, "comments").split())))
            next_breakpoint += 1
    db.flush()
    return standard


def load_supplementary_disks(db: Session, path: Path) -> list[Antibiotic]:
    """Append the disks used only to detect resistance mechanisms (seed/supplementary_disks.json).

    They have no breakpoints (their measurements are "Not available"); idempotent: existing rows are kept.
    """
    data = json.loads(path.read_text(encoding="utf-8"))
    existing = {(a.name, a.drug_class, a.disk_content): a
                for a in db.scalars(select(Antibiotic).where(Antibiotic.owner_id.is_(None)))}
    added = []
    for disk in data["disks"]:
        key = (disk["name"], data["drug_class"], disk["disk_content"])
        if key not in existing:
            antibiotic = existing[key] = Antibiotic(id=next_catalog_id(db, Antibiotic), name=key[0], drug_class=key[1], disk_content=key[2], code=disk["code"])
            db.add(antibiotic)
            db.flush()
            added.append(antibiotic)
    return added


def round_mm(diameter: float) -> int:
    """Whole millimetre used to interpret a zone (half up, like roundMm in frontend/src/interpretation.ts)."""
    return math.floor(diameter + 0.5)


def categorise(diameter: float, breakpoint: Breakpoint | None, standard: Standard, whole_mm: bool = True) -> str:
    """S/I/R category of an inhibition-zone diameter in mm.

    Zones are read to the nearest millimetre (EUCAST disk diffusion reading guide), so the diameter is rounded
    before comparing it. ``whole_mm=False``: as in the versions that compared the tenths (see set_by_hand).
    """
    if whole_mm:
        diameter = round_mm(diameter)
    if breakpoint is None or not breakpoint.available or breakpoint.susceptible is None \
            or breakpoint.resistant is None:
        return NOT_AVAILABLE
    s, r = breakpoint.susceptible, breakpoint.resistant
    if (standard.susceptible_op == ">=" and diameter >= s) or (standard.susceptible_op == ">" and diameter > s):
        return SUSCEPTIBLE
    if (standard.resistant_op == "<" and diameter < r) or (standard.resistant_op == "<=" and diameter <= r):
        return RESISTANT
    return INTERMEDIATE


NEAR_BREAKPOINT_MM = 3  # chosen with the Dryad set 10.5061/dryad.5dv41nsfj (see "Measurement of the zones" in README.md)


def near_breakpoint(diameter: float, breakpoint: Breakpoint | None, standard: Standard) -> bool:
    """Is it susceptible by less than NEAR_BREAKPOINT_MM? The error of the automatic measurement could hide a resistant
    isolate, so the zone must be checked (same as nearBreakpoint in frontend/src/interpretation.ts)."""
    if categorise(diameter, breakpoint, standard) != SUSCEPTIBLE:
        return False
    s = breakpoint.susceptible
    first = math.ceil(s) if standard.susceptible_op == ">=" else math.floor(s) + 1  # smallest susceptible zone
    return round_mm(diameter) < first + NEAR_BREAKPOINT_MM


def set_by_hand(category: str, diameter: float, breakpoint: Breakpoint | None, standard: Standard) -> bool:
    """Was a stored category chosen by the user? Not if it is the automatic one, now or before the rounding."""
    return category not in (categorise(diameter, breakpoint, standard),
                            categorise(diameter, breakpoint, standard, whole_mm=False))


# Names the standards adopted later for the same groups (EUCAST and CLSI since 2019); families keep the
# original names in the database so that every standard shares them.
_RENAMED_FAMILIES = [("Enterobacteriaceae", "Enterobacterales"), ("Clostridium difficile", "Clostridioides difficile")]


def family_label(name: str, standard: Standard | None) -> str:
    """The name of a bacteria family as the standard calls it (same as familyLabel in frontend/src/api.ts)."""
    if standard is not None and standard.valid_from is not None and standard.valid_from.isoformat() >= "2019-01-01":
        for old, new in _RENAMED_FAMILIES:
            name = name.replace(old, new)
    return name


def breakpoint_candidates(db: Session, standard_id: int, family_id: int, antibiotic: Antibiotic) -> list[Breakpoint]:
    """Breakpoints that apply to an antibiotic for a standard and a bacteria family. Those of a custom antibiotic
    do not depend on the standard: the one of the family first, then the one for all families."""
    if antibiotic.owner_id is None:
        return list(db.scalars(select(Breakpoint).where(
            Breakpoint.standard_id == standard_id, Breakpoint.family_id == family_id,
            Breakpoint.antibiotic_id == antibiotic.id).order_by(Breakpoint.id)))
    rows = db.scalars(select(Breakpoint).where(
        Breakpoint.antibiotic_id == antibiotic.id, or_(Breakpoint.family_id == family_id, Breakpoint.family_id.is_(None))))
    return sorted(rows, key=lambda b: (b.family_id is None, b.id))


def changed_case(previous: Breakpoint | None, chosen: Breakpoint | None) -> str | None:
    """The case of the previous breakpoint when a reinterpretation had to use one of another case, which must be
    checked (e.g. other species); None when they are equivalent (same as changedCase in interpretation.ts)."""
    if previous is None or chosen is None or not previous.available or not chosen.available:
        return None
    before, now = " ".join(previous.case.split()), " ".join(chosen.case.split())
    # A breakpoint without a case is for the whole group: it covers the previous case.
    return None if not now or before == now else before or "General"
