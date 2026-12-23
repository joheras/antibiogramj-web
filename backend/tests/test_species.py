"""Choice of the breakpoint by species, on the same cases as frontend/scripts/test-breakpoint-species.mts."""

import json
from pathlib import Path

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from app.config import settings
from app.db import Base
from app.indication import INDICATIONS, restrictions
from app.models import Antibiotic, Breakpoint, Family
from app.species import pick_breakpoint
from app.standards import load_standard

INDICATION_CASES = json.loads((Path(__file__).parent / "breakpoint_indication_cases.json").read_text())
CASES = json.loads((Path(__file__).parent / "breakpoint_species_cases.json").read_text())


@pytest.fixture(scope="module")
def catalogue():
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        yield db, {v: load_standard(db, settings.seed_dir / "standards" / f"EUCAST-{v}.xml") for v in ("6.0", "16.1")}


@pytest.mark.parametrize("version,family,antibiotic,genus,species,expected", CASES)
def test_breakpoint_of_the_species(catalogue, version, family, antibiotic, genus, species, expected):
    candidates = _candidates(catalogue, version, family, antibiotic)
    assert candidates
    chosen = pick_breakpoint(candidates, antibiotic, family, genus, species)
    assert (chosen.susceptible if chosen else None) == expected


def _candidates(catalogue, version, family, antibiotic):
    db, standards = catalogue
    return list(db.scalars(select(Breakpoint).join(Antibiotic, Breakpoint.antibiotic_id == Antibiotic.id)
                                 .join(Family, Breakpoint.family_id == Family.id)
                                 .where(Breakpoint.standard_id == standards[version].id, Family.name == family,
                                        Antibiotic.name == antibiotic).order_by(Breakpoint.id)))


@pytest.mark.parametrize("family,antibiotic,genus,species,indication,expected,limits", INDICATION_CASES)
def test_breakpoint_of_the_indication(catalogue, family, antibiotic, genus, species, indication, expected, limits):
    candidates = _candidates(catalogue, "16.1", family, antibiotic)
    assert candidates and indication in INDICATIONS
    chosen = pick_breakpoint(candidates, antibiotic, family, genus, species, indication)
    assert (" ".join(chosen.case.split()) if chosen else None) == expected
    assert (restrictions(chosen.case, chosen.comments) if chosen else []) == limits
