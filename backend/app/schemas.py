import re
from datetime import date, datetime
from typing import Annotated, Literal

from pydantic import BaseModel, BeforeValidator, ConfigDict, EmailStr, Field, field_validator, model_validator

from . import qc


class ORM(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# ---------------------------------------------------------------------- auth
class RegisterIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    name: str = Field(default="", max_length=100)
    lab: str = Field(default="", max_length=200)
    city: str = Field(default="", max_length=100)
    country: str = Field(default="", max_length=100)


class LoginIn(BaseModel):
    email: EmailStr
    password: str = Field(max_length=128)


class UserOut(ORM):
    id: int
    email: str
    name: str
    lab: str
    city: str
    country: str


# ----------------------------------------------------------------- catalogue
class StandardOut(ORM):
    id: int
    name: str
    version: str
    valid_from: date | None
    susceptible_op: str
    resistant_op: str
    is_default: bool


class FamilyOut(ORM):
    id: int
    name: str


class AntibioticOut(ORM):
    id: int
    name: str
    drug_class: str
    disk_content: str
    code: str
    custom: bool = False  # defined by the user, with breakpoints of the user


class BreakpointOut(ORM):
    id: int
    standard_id: int | None  # None: breakpoint of a custom antibiotic (applied with the experiment's standard)
    family_id: int | None    # None: custom breakpoint for all bacteria families
    antibiotic_id: int
    case: str
    available: bool
    susceptible: float | None
    resistant: float | None
    comments: str
    custom: bool = False


# --------------------------------------------------------- custom antibiotics
class CustomBreakpointIn(BaseModel):
    family_id: int | None = None  # None: all bacteria families
    susceptible: float | None = Field(default=None, gt=0, le=100)
    resistant: float | None = Field(default=None, gt=0, le=100)
    comments: str = Field(default="", max_length=1000)

    @model_validator(mode="after")
    def _limits(self):
        if (self.susceptible is None) != (self.resistant is None):
            raise ValueError("Give both the S and the R breakpoints, or neither")
        if self.susceptible is not None and self.susceptible < self.resistant:
            raise ValueError("The S breakpoint cannot be smaller than the R breakpoint")
        return self


class CustomAntibioticIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    code: str = Field(default="", max_length=50)
    disk_content: str = Field(default="", max_length=50)
    drug_class: str = Field(default="", max_length=200)
    breakpoints: list[CustomBreakpointIn] = Field(default_factory=list, max_length=100)

    @field_validator("name", "code", "disk_content", "drug_class")
    @classmethod
    def _strip(cls, value: str) -> str:
        return " ".join(value.split())

    @model_validator(mode="after")
    def _one_per_family(self):
        if not self.name:
            raise ValueError("The name is required")
        families = [b.family_id for b in self.breakpoints]
        if len(set(families)) != len(families):
            raise ValueError("Only one breakpoint per bacteria family (and one for all families)")
        return self


class CustomAntibioticOut(AntibioticOut):
    breakpoints: list[BreakpointOut]
    measurements: int = 0  # how many measurements use it (it cannot be deleted while used)


class CustomImportIn(BaseModel):
    antibiotics: list[CustomAntibioticIn] = Field(min_length=1, max_length=500)


class CustomImportOut(BaseModel):
    created: int
    updated: int


# --------------------------------------------------------------- experiments
class ExperimentIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    comments: str = Field(default="", max_length=1000)
    standard_id: int | None = None


class ExperimentOut(ORM):
    id: int
    name: str
    comments: str
    standard_id: int
    created_at: datetime
    reinterpreted_from: str | None = None


class ReinterpretIn(BaseModel):
    standard_id: int
    name: str | None = Field(default=None, min_length=1, max_length=100)


class ExperimentSummary(ExperimentOut):
    antibiogram_count: int
    plate_count: int


Indication = Literal["", "uti", "urinary", "systemic", "meningitis", "endocarditis", "pneumonia"]  # indication.py


# Same as SPECIMENS in frontend/src/specimens.ts.
SpecimenType = Literal["", "urine", "blood", "csf", "stool", "sputum", "bronchial", "throat", "nose", "ear", "eye", "wound",
                       "abscess", "tissue", "fluid", "genital", "catheter", "other"]


def _iso_date(value: str) -> str:
    if value:
        try:
            if date.fromisoformat(value).isoformat() != value:
                raise ValueError
        except ValueError:
            raise ValueError("The specimen date is not a date (YYYY-MM-DD)") from None
    return value


def _known_qc_strain(value: str) -> str:
    if value and qc.strain(value) is None:
        raise ValueError(f"Unknown QC strain: {value}")
    return value


def _label(value):
    """Text of a design field: without control characters nor spare spaces (cleanLabel in frontend/src/design.ts)."""
    return re.sub(r"[\x00-\x1f\x7f\s]+", " ", value).strip() if isinstance(value, str) else value


Condition = Annotated[str, BeforeValidator(_label), Field(max_length=100)]
BioReplicate = Annotated[str, BeforeValidator(_label), Field(max_length=20)]


class BacteriaIn(BaseModel):
    family_id: int
    genus: str = Field(default="", max_length=100)
    species: str = Field(default="", max_length=100)
    strain: str = Field(default="", max_length=100)
    sample: str = Field(default="", max_length=100)
    comments: str = Field(default="", max_length=1000)
    qc_strain: str = Field(default="", max_length=50)
    indication: Indication = ""
    specimen_date: str = Field(default="", max_length=10)
    specimen_type: SpecimenType = ""
    condition: Condition = ""

    _qc = field_validator("qc_strain")(_known_qc_strain)
    _date = field_validator("specimen_date")(_iso_date)


class CircleIO(BaseModel):
    cx: float
    cy: float
    r: float = Field(gt=0)


class MeasurementOut(ORM):
    id: int
    antibiotic: AntibioticOut
    breakpoint: BreakpointOut | None
    standard_id: int
    disk_cx: float
    disk_cy: float
    disk_r: float
    halo_r: float
    diameter_mm: float
    category: str
    microcolonies: bool
    interpretation: str
    blank_disk: bool = False
    printed_content: str | None = None
    original_standard_id: int | None = None
    original_category: str | None = None
    original_overridden: bool | None = None
    previous_case: str | None = None

    @field_validator("blank_disk", mode="before")
    @classmethod
    def _none_is_false(cls, value):  # rows created before the column existed
        return bool(value)


class PlateOut(ORM):
    id: int
    antibiogram_id: int
    experiment_id: int
    original_filename: str
    disk_mm: float
    px_per_mm: float
    created_at: datetime
    edited_at: datetime | None = None
    bio_replicate: str = ""
    measurements: list[MeasurementOut]


# Supplementary tests and their allowed results (same as SUPPLEMENTARY_TESTS in frontend/src/expertRules.ts).
SUPPLEMENTARY_TESTS: dict[str, set[str]] = {
    "inducible_clindamycin": {"positive", "negative"},
    "mec": {"positive", "negative"},
    "van": {"vanA", "vanB", "negative"},
    "esbl": {"positive", "negative"},
    "carbapenemase": {"KPC", "MBL", "OXA-48", "positive", "negative"},
    "beta_lactamase": {"positive", "negative"},
    # resistance phenotypes (frontend/src/phenotypes.ts)
    "esbl_ddst": {"positive", "negative", "indeterminate"},
    "ampc_confirmation": {"positive", "negative"},
    "carbapenemase_synergy_mm": {str(mm) for mm in range(2, 11)},
    # manual ESBL decision and the reporting of ESBL producers
    "penicillin_zone_edge": {"sharp", "fuzzy"},
    "esbl_override": {"confirmed", "excluded"},
    "esbl_report": {"resistant"},
}
# Free-text entries of the supplementary tests and their maximum length (same as FREE_TEXT_TESTS in expertRules.ts).
FREE_TEXT_TESTS: dict[str, int] = {"esbl_override_reason": 300}


class AntibiogramOut(ORM):
    id: int
    experiment_id: int
    family: FamilyOut
    genus: str
    species: str
    strain: str
    sample: str
    comments: str
    created_at: datetime
    supplementary_tests: dict[str, str] = Field(default_factory=dict)
    qc_strain: str = ""
    indication: str = ""
    specimen_date: str = ""
    specimen_type: str = ""
    condition: str = ""
    plates: list[PlateOut]

    @field_validator("supplementary_tests", mode="before")
    @classmethod
    def _none_is_empty(cls, value):  # rows created before the column existed
        return value or {}

    @field_validator("qc_strain", mode="before")
    @classmethod
    def _none_is_blank(cls, value):
        return value or ""


class AntibiogramUpdate(BaseModel):
    genus: str = Field(default="", max_length=100)
    species: str = Field(default="", max_length=100)
    strain: str = Field(default="", max_length=100)
    sample: str = Field(default="", max_length=100)
    comments: str = Field(default="", max_length=1000)
    supplementary_tests: dict[str, str] = Field(default_factory=dict)
    qc_strain: str = Field(default="", max_length=50)
    indication: Indication = ""
    specimen_date: str = Field(default="", max_length=10)
    specimen_type: SpecimenType = ""
    condition: Condition | None = None  # None (clients before this field): it does not change

    _qc = field_validator("qc_strain")(_known_qc_strain)
    _date = field_validator("specimen_date")(_iso_date)

    @field_validator("supplementary_tests")
    @classmethod
    def _known_tests(cls, value: dict[str, str]) -> dict[str, str]:
        for key, result in value.items():
            if key in FREE_TEXT_TESTS:
                if len(result) > FREE_TEXT_TESTS[key]:
                    raise ValueError(f"{key} is longer than {FREE_TEXT_TESTS[key]} characters")
                continue
            if result not in SUPPLEMENTARY_TESTS.get(key, set()):
                raise ValueError(f"Unknown supplementary test result: {key}={result}")
        return value


class ConditionIn(BaseModel):
    id: int
    condition: Condition


class ReplicateIn(BaseModel):
    id: int
    bio_replicate: BioReplicate


class DesignUpdate(BaseModel):
    """Conditions and biological replicates of an experiment; those not listed do not change."""

    antibiograms: list[ConditionIn] = Field(default_factory=list, max_length=5000)
    plates: list[ReplicateIn] = Field(default_factory=list, max_length=5000)


class ExperimentDetail(ExperimentOut):
    standard: StandardOut
    antibiograms: list[AntibiogramOut]


# ------------------------------------------------------------------ analysis
class QualityMetrics(BaseModel):
    plate_found: bool
    plate_diameter_px: int | None
    plate_fraction: float | None
    outside_fraction: float
    sharpness: float
    glare_fraction: float
    width: int
    height: int


class PhotoQuality(BaseModel):
    """Non-blocking warnings about the photo (codes; texts and tips are in the frontend)."""

    warnings: list[str]
    metrics: QualityMetrics


class UploadOut(BaseModel):
    upload_id: str
    width: int
    height: int
    plate: CircleIO | None
    quality: PhotoQuality


class RotateIn(BaseModel):
    turns: int = Field(ge=-3, le=3)  # quarter turns clockwise (negative: anticlockwise)


class ProcessIn(BaseModel):
    crop: CircleIO | None = None  # crop to the bounding box of this circle
    auto_contrast: bool = False


class ProcessOut(BaseModel):
    width: int
    height: int


class DisksOut(BaseModel):
    disks: list[CircleIO]


class IdentifyIn(BaseModel):
    disks: list[CircleIO] = Field(max_length=40)
    # Used to choose among catalogue rows with the same name (the one with breakpoints).
    family_id: int | None = None
    standard_id: int | None = None


class Suggestion(BaseModel):
    antibiotic_id: int
    code: str               # lexicon code read, e.g. "AK 30"
    confidence: float       # OCR log-likelihood ratio, 0 = perfect reading
    # Disk content of the catalogue antibiotic when it is not the printed one (e.g. "5" for a CTX 30 disk).
    other_content: str | None = None


class Identification(BaseModel):
    antibiotic_id: int | None
    score: int              # template matches (0 = no template recognised the disk)
    source: Literal["ocr", "template"] | None = None
    review: bool = False    # not read with enough confidence: the user should check it
    confidence: float | None = None
    code_read: str | None = None
    text_read: str | None = None   # unconstrained OCR reading
    suggestions: list[Suggestion] = []


class IdentifyOut(BaseModel):
    results: list[Identification]


class HalosIn(BaseModel):
    disks: list[CircleIO] = Field(max_length=40)
    antibiotic_ids: list[int] = Field(max_length=40)
    family_id: int
    standard_id: int
    genus: str = Field(default="", max_length=100)    # some breakpoints are only for some species
    species: str = Field(default="", max_length=100)
    indication: Indication = ""
    disk_mm: float = Field(default=6.0, gt=0, le=50)


class HaloResult(BaseModel):
    halo_r: float
    diameter_mm: float
    review: bool  # the edge is not clear: the user must adjust or confirm the zone
    near_breakpoint: bool  # susceptible by less than 3 mm with breakpoint_id: the user must adjust or confirm the zone
    breakpoints: list[BreakpointOut]
    breakpoint_id: int | None
    category: str


class HalosOut(BaseModel):
    px_per_mm: float
    results: list[HaloResult]


class MeasurementIn(BaseModel):
    antibiotic_id: int
    breakpoint_id: int | None = None
    disk: CircleIO
    halo_r: float = Field(gt=0)
    category: str | None = None  # manual override; computed when omitted
    microcolonies: bool = False
    interpretation: str = Field(default="", max_length=1000)
    blank_disk: bool = False  # blank disk impregnated by the lab (not learned as a template)
    printed_content: str | None = Field(default=None, max_length=10, pattern=r"^[\d.-]+$")  # read on the disk


class PlateIn(BaseModel):
    upload_id: str
    antibiogram_id: int | None = None
    experiment_id: int | None = None
    bacteria: BacteriaIn | None = None
    disk_mm: float = Field(default=6.0, gt=0, le=50)
    measurements: list[MeasurementIn] = Field(min_length=1, max_length=40)
    bio_replicate: BioReplicate = ""


# ---------------------------------------------------------- editing a plate
class PlateZonesIn(BaseModel):
    """Zones and breakpoints for disks of a saved plate."""

    disks: list[CircleIO] = Field(min_length=1, max_length=40)
    antibiotic_ids: list[int] = Field(min_length=1, max_length=40)
    measure: bool = True  # False: only the breakpoints, with the disk itself as the zone


class MeasurementEdit(MeasurementIn):
    id: int | None = None  # the measurement of the plate it corrects; None: a disk that was missing


class PlateUpdate(BaseModel):
    disk_mm: float = Field(gt=0, le=50)
    measurements: list[MeasurementEdit] = Field(min_length=1, max_length=40)
