"""Antibiotics defined by the user (custom antibiotics), with zone-diameter breakpoints of their own.

They are visible only to their owner, have ids from CUSTOM_ID_BASE and are categorised with the S/R operators of
the experiment's standard; their results are labelled as lab-defined, not EUCAST/CLSI (docs/custom-antibiotics.md).
"""

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session, selectinload

from .. import storage
from ..auth import current_user
from ..db import get_db
from ..models import Antibiotic, Breakpoint, Family, LearnedTemplate, Measurement, User
from ..schemas import (AntibioticOut, BreakpointOut, CustomAntibioticIn, CustomAntibioticOut, CustomImportIn,
                       CustomImportOut)
from ..standards import next_custom_id

router = APIRouter(prefix="/api/custom-antibiotics", tags=["custom antibiotics"])

DEFAULT_CLASS = "Lab-defined"


def visible_antibiotics(user: User):
    """Condition of the antibiotics a user can use: the catalogue and their own."""
    return (Antibiotic.owner_id.is_(None)) | (Antibiotic.owner_id == user.id)


def _uses(db: Session, ids: list[int]) -> dict[int, int]:
    rows = db.execute(select(Measurement.antibiotic_id, func.count(Measurement.id))
                      .where(Measurement.antibiotic_id.in_(ids)).group_by(Measurement.antibiotic_id))
    return dict(rows.all())


def _out(antibiotic: Antibiotic, uses: int) -> CustomAntibioticOut:
    return CustomAntibioticOut(**AntibioticOut.model_validate(antibiotic).model_dump(),
                               breakpoints=[BreakpointOut.model_validate(b) for b in antibiotic.breakpoints],
                               measurements=uses)


def _own(db: Session, user: User) -> list[Antibiotic]:
    return list(db.scalars(select(Antibiotic).where(Antibiotic.owner_id == user.id)
                           .options(selectinload(Antibiotic.breakpoints))
                           .order_by(Antibiotic.name, Antibiotic.disk_content)))


def _get(db: Session, user: User, antibiotic_id: int) -> Antibiotic:
    antibiotic = db.get(Antibiotic, antibiotic_id)
    if antibiotic is None or antibiotic.owner_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    return antibiotic


def _apply(db: Session, user: User, antibiotic: Antibiotic, body: CustomAntibioticIn) -> None:
    """Copy the fields and the breakpoints (one per family; the rows of the families kept keep their ids)."""
    families = {f for f in (b.family_id for b in body.breakpoints) if f is not None}
    if families and len(families) != db.scalar(select(func.count(Family.id)).where(Family.id.in_(families))):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Unknown bacteria family")
    drug_class = body.drug_class or DEFAULT_CLASS
    clash = db.scalar(select(Antibiotic.id).where(
        Antibiotic.owner_id == user.id, Antibiotic.id != antibiotic.id, func.lower(Antibiotic.name) == body.name.lower(),
        func.lower(Antibiotic.drug_class) == drug_class.lower(), Antibiotic.disk_content == body.disk_content))
    if clash is not None:
        raise HTTPException(status.HTTP_409_CONFLICT,
                            f"You already have an antibiotic {body.name} {body.disk_content} in {drug_class}")
    antibiotic.name, antibiotic.disk_content, antibiotic.drug_class = body.name, body.disk_content, drug_class
    antibiotic.code = body.code or " ".join(filter(None, [body.name, body.disk_content]))[:50]
    db.flush()

    existing = {b.family_id: b for b in db.scalars(select(Breakpoint).where(Breakpoint.antibiotic_id == antibiotic.id))}
    for item in body.breakpoints:
        bp = existing.pop(item.family_id, None)
        if bp is None:
            bp = Breakpoint(id=next_custom_id(db, Breakpoint), standard_id=None, family_id=item.family_id,
                            antibiotic_id=antibiotic.id)
            db.add(bp)
        bp.case, bp.comments = "", item.comments
        bp.available = item.susceptible is not None
        bp.susceptible, bp.resistant = item.susceptible, item.resistant
        db.flush()
    for bp in existing.values():  # removed: the measurements keep their category, without a breakpoint
        db.execute(update(Measurement).where(Measurement.breakpoint_id == bp.id).values(breakpoint_id=None))
        db.delete(bp)
    db.flush()
    db.expire(antibiotic, ["breakpoints"])


def _create(db: Session, user: User, body: CustomAntibioticIn) -> Antibiotic:
    antibiotic = Antibiotic(id=next_custom_id(db, Antibiotic), owner_id=user.id, name=body.name, drug_class="",
                            disk_content="", code="")
    db.add(antibiotic)
    _apply(db, user, antibiotic, body)
    return antibiotic


@router.get("", response_model=list[CustomAntibioticOut])
def list_custom(db: Session = Depends(get_db), user: User = Depends(current_user)):
    antibiotics = _own(db, user)
    uses = _uses(db, [a.id for a in antibiotics])
    return [_out(a, uses.get(a.id, 0)) for a in antibiotics]


@router.post("", response_model=CustomAntibioticOut, status_code=201)
def create_custom(body: CustomAntibioticIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    antibiotic = _create(db, user, body)
    db.commit()
    return _out(antibiotic, 0)


@router.put("/{antibiotic_id}", response_model=CustomAntibioticOut)
def update_custom(antibiotic_id: int, body: CustomAntibioticIn, db: Session = Depends(get_db),
                  user: User = Depends(current_user)):
    antibiotic = _get(db, user, antibiotic_id)
    _apply(db, user, antibiotic, body)
    db.commit()
    return _out(antibiotic, _uses(db, [antibiotic.id]).get(antibiotic.id, 0))


@router.delete("/{antibiotic_id}", status_code=204)
def delete_custom(antibiotic_id: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    antibiotic = _get(db, user, antibiotic_id)
    used = _uses(db, [antibiotic.id]).get(antibiotic.id, 0)
    if used:
        raise HTTPException(status.HTTP_409_CONFLICT,
                            f"{antibiotic.name} is used by {used} measurement(s); delete those plates first")
    templates = list(db.scalars(select(LearnedTemplate).where(LearnedTemplate.antibiotic_id == antibiotic.id)))
    for t in templates:
        db.delete(t)
    for bp in db.scalars(select(Breakpoint).where(Breakpoint.antibiotic_id == antibiotic.id)):
        db.delete(bp)
    db.flush()
    db.delete(antibiotic)
    db.commit()
    for t in templates:
        storage.delete(t.path)


@router.post("/import", response_model=CustomImportOut)
def import_custom(body: CustomImportIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Create or update (same name and disk content) several antibiotics at once, e.g. read from the Excel template."""
    keys = [(a.name.lower(), a.disk_content.lower()) for a in body.antibiotics]
    if len(set(keys)) != len(keys):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "An antibiotic (name and disk content) is repeated")
    existing = {(a.name.lower(), a.disk_content.lower()): a for a in _own(db, user)}
    created = updated = 0
    for item in body.antibiotics:
        antibiotic = existing.get((item.name.lower(), item.disk_content.lower()))
        if antibiotic is None:
            _create(db, user, item)
            created += 1
        else:
            _apply(db, user, antibiotic, item)
            updated += 1
    db.commit()
    return CustomImportOut(created=created, updated=updated)
