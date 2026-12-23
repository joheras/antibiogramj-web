"""Which breakpoint is for the species of the isolate? (same as frontend/src/breakpointSpecies.ts)

The breakpoint tables give several breakpoints for some antibiotics of a family, or one that is only for some
species. ``seed/breakpoint_species.json`` lists the species of every such case. When the species is not known, or
the table does not cover it, no breakpoint is chosen: the user decides.
"""

from __future__ import annotations

import json
import re
from functools import lru_cache
from typing import Literal

from .config import settings
from .indication import indication_fit, preference
from .models import Breakpoint

Status = Literal["yes", "no", "unknown"]


@lru_cache
def _table() -> dict:
    return json.loads((settings.seed_dir / "breakpoint_species.json").read_text(encoding="utf-8"))


def organism(genus: str, species: str) -> tuple[str, str]:
    """(genus, species) in lower case (organismOf in frontend/src/expertRules.ts)."""
    genus, species = " ".join(genus.lower().split()), " ".join(species.lower().split())
    if not genus and " " in species:
        genus, species = species.split(" ", 1)
    words = species.split(" ")
    if len(words) > 1 and genus and words[0] in (genus, f"{genus[0]}."):
        species = " ".join(words[1:])
    return genus, "" if re.fullmatch(r"spp?\.?", species) else species


def _member(names: list[str], genus: str, species: str) -> Status:
    out: Status = "no"
    for name in names:
        g, _, s = name.partition(" ")
        if g != genus:
            continue
        if not s or species == s or species.startswith(f"{s} "):
            return "yes"
        if not species:
            out = "unknown"
    return out


def covers(rule: dict, genus: str, species: str) -> Status:
    if not genus or genus.endswith("."):  # not given, or abbreviated
        return "unknown"
    excluded = _member(rule.get("exclude", []), genus, species)
    if excluded == "yes":
        return "no"
    if _member(rule.get("unsure", []), genus, species) == "yes":
        return "unknown"
    included = _member(rule["include"], genus, species) if "include" in rule else "yes"
    return "unknown" if included == "yes" and excluded == "unknown" else included


def rule_for(case: str) -> dict | None:
    return _table()["cases"].get(" ".join(case.split()))


def species_status(b: Breakpoint, antibiotic: str, family: str, genus: str, species: str) -> Status:
    """Is the breakpoint for this organism? "unknown": it depends on data that is not given."""
    if b.standard_id is None:  # custom antibiotic: the lab defines what it is for
        return "yes"
    genus, species = organism(genus, species)
    for x in _table()["antibiotics"]:
        if x["antibiotic"] == antibiotic and x["family"] == family and covers(x, genus, species) == "no":
            return "no"
    rule = rule_for(b.case)
    return covers(rule, genus, species) if rule else "yes"


def pick_breakpoint(candidates: list[Breakpoint], antibiotic: str, family: str, genus: str, species: str,
                    indication: str = "", case: str | None = None) -> Breakpoint | None:
    """The breakpoint for the organism: the one of the same case as before (reinterpretations), then the one of the
    indication, then one that names its species, then a general one. None when there is none for the species and
    indication, or when the species is needed to know it."""
    candidates = [b for b in candidates if b.standard_id is None or indication_fit(b.case, indication) != "other"]
    status = {id(b): species_status(b, antibiotic, family, genus, species) for b in candidates}
    same = next((b for b in candidates if case and b.case == case and status[id(b)] != "no"), None)
    if same:
        return same
    fit = [b for b in candidates if status[id(b)] == "yes"]
    return max(fit, key=lambda b: (*preference(b.case, indication), rule_for(b.case) is not None), default=None)
