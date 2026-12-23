"""Indication of the breakpoints and restrictions of a result (same as frontend/src/indication.ts).

The *case* of a breakpoint says what it is for: "(uncomplicated UTI only)", "(meningitis)", "(screen only)"...
The antibiogram may say what the isolate is from; then the breakpoint of that indication is chosen.
"""

from __future__ import annotations

import re
from typing import Literal

INDICATIONS = ("", "uti", "urinary", "systemic", "meningitis", "endocarditis", "pneumonia")
Fit = Literal["named", "general", "other"]

_NAMED = [  # text of the case, indications it is for
    ("uncomplicated uti", ("uti",)),
    ("originating from the urinary tract", ("urinary", "uti")),
    ("systemic infections", ("systemic", "meningitis", "endocarditis", "pneumonia")),
    ("meningitis", ("meningitis",)), ("endocarditis", ("endocarditis",)), ("pneumonia", ("pneumonia",)),
    ("prophylaxis", ("prophylaxis",)),
]
_OTHER_THAN = re.compile(r"other than ((?:meningitis|endocarditis|pneumonia)(?: and (?:meningitis|endocarditis|pneumonia))*)")


def _text(case: str) -> str:
    return " ".join(case.lower().split())


def _named(case: str) -> tuple[str, ...] | None:
    text = _OTHER_THAN.sub("", _text(case))
    return next((names for key, names in _NAMED if key in text), None)


def indication_fit(case: str, indication: str) -> Fit:
    """Is the case for this indication? "general": it does not name it, but does not leave it out."""
    if not indication:
        return "general"
    other = _OTHER_THAN.search(_text(case))
    if other and indication in other[1].split(" and "):
        return "other"
    names = _named(case)
    return "general" if names is None else "named" if indication in names else "other"


def is_screen(case: str) -> bool:
    return "(screen" in _text(case)


def preference(case: str, indication: str) -> tuple[int, int]:
    """Order of the breakpoints that fit: the indication, then clinical breakpoints before screening tests."""
    names = _named(case)
    score = 0
    if indication and names and indication in names:
        # The oral breakpoints of infections of urinary origin are not assumed: the route is not known.
        score = 0 if indication == "urinary" and _text(case).startswith("oral") else 2 if names[0] == indication else 1
    return score, 0 if is_screen(case) else 1


def restrictions(case: str, comments: str) -> list[str]:
    """What the category cannot be used for without more information."""
    out = []
    if "breakpoints in brackets (" in (comments or "").lower():
        out.append("in brackets")
    if is_screen(case):
        out.append("screening test")
    names = _named(case)
    label = {"uti": "uncomplicated UTI only", "urinary": "urinary tract origin only", "meningitis": "meningitis only",
             "endocarditis": "endocarditis only", "pneumonia": "pneumonia only", "prophylaxis": "prophylaxis only"}
    if names and names[0] in label:
        out.append(label[names[0]])
    return out
