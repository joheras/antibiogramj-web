"""Custom antibiotics with lab-defined breakpoints, blank disks and the same antibiotic on several disks."""

from io import BytesIO

import pytest
from openpyxl import load_workbook
from test_api import IMAGES, client_for  # noqa: F401  (sets up the test database first)

from app.models import CUSTOM_ID_BASE


@pytest.fixture(scope="module")
def carol():
    return client_for("carol@example.org")


@pytest.fixture(scope="module")
def dave():
    return client_for("dave@example.org")


def _families(c) -> dict[str, int]:
    return {f["name"]: f["id"] for f in c.get("/api/catalog/families").json()}


def test_custom_antibiotics_crud(carol, dave):
    fam = _families(carol)
    body = {"name": "Fosfomycin", "code": "FOS 200", "disk_content": "200", "drug_class": "Phosphonics",
            "breakpoints": [{"family_id": fam["Enterobacteriaceae"], "susceptible": 24, "resistant": 21},
                            {"family_id": None, "susceptible": 20, "resistant": 15, "comments": "Lab protocol 3"}]}
    r = carol.post("/api/custom-antibiotics", json=body)
    assert r.status_code == 201, r.text
    fos = r.json()
    assert fos["custom"] and fos["id"] >= CUSTOM_ID_BASE and fos["measurements"] == 0
    assert [(b["family_id"], b["susceptible"], b["resistant"], b["standard_id"], b["custom"]) for b in fos["breakpoints"]] \
        == [(fam["Enterobacteriaceae"], 24, 21, None, True), (None, 20, 15, None, True)]
    assert all(b["id"] >= CUSTOM_ID_BASE for b in fos["breakpoints"])

    # Visible to its owner only, next to the catalogue
    assert any(a["id"] == fos["id"] and a["custom"] for a in carol.get("/api/catalog/antibiotics").json())
    assert all(a["id"] != fos["id"] for a in dave.get("/api/catalog/antibiotics").json())
    assert dave.get("/api/custom-antibiotics").json() == []
    assert dave.put(f"/api/custom-antibiotics/{fos['id']}", json=body).status_code == 404
    assert dave.delete(f"/api/custom-antibiotics/{fos['id']}").status_code == 404
    # ... and another user may define an antibiotic with the same name
    assert dave.post("/api/custom-antibiotics", json=body).status_code == 201

    # Validation
    bad = {**body, "breakpoints": [{"family_id": None, "susceptible": 10, "resistant": 15}]}
    assert carol.post("/api/custom-antibiotics", json=bad).status_code == 422  # S < R
    bad = {**body, "breakpoints": [{"family_id": None, "susceptible": 20}]}
    assert carol.post("/api/custom-antibiotics", json=bad).status_code == 422  # R missing
    bad = {**body, "breakpoints": [{"family_id": None, "susceptible": 20, "resistant": 15}] * 2}
    assert carol.post("/api/custom-antibiotics", json=bad).status_code == 422  # one per family
    bad = {**body, "breakpoints": [{"family_id": 999999, "susceptible": 20, "resistant": 15}]}
    assert carol.post("/api/custom-antibiotics", json=bad).status_code == 422  # unknown family
    assert carol.post("/api/custom-antibiotics", json=body).status_code == 409  # already defined

    # Without breakpoints, without code: the code is made from the name and content
    r = carol.post("/api/custom-antibiotics", json={"name": "  Lab   extract ", "disk_content": "5"})
    assert r.status_code == 201
    extract = r.json()
    assert (extract["name"], extract["code"], extract["drug_class"], extract["breakpoints"]) == \
        ("Lab extract", "Lab extract 5", "Lab-defined", [])

    # Import (e.g. from the Excel template): updates by name and disk content, creates the others
    r = carol.post("/api/custom-antibiotics/import", json={"antibiotics": [
        {**body, "name": "fosfomycin", "breakpoints": [{"family_id": None, "susceptible": 22, "resistant": 16}]},
        {"name": "Colistin lab", "disk_content": "10", "breakpoints": [{"susceptible": 15, "resistant": 15}]}]})
    assert r.status_code == 200, r.text
    assert r.json() == {"created": 1, "updated": 1}
    own = {a["name"]: a for a in carol.get("/api/custom-antibiotics").json()}
    assert set(own) == {"fosfomycin", "Lab extract", "Colistin lab"}
    assert [(b["family_id"], b["susceptible"]) for b in own["fosfomycin"]["breakpoints"]] == [(None, 22)]
    # the breakpoint for all families keeps its id
    assert own["fosfomycin"]["breakpoints"][0]["id"] == fos["breakpoints"][1]["id"]
    r = carol.post("/api/custom-antibiotics/import", json={"antibiotics": [{"name": "A"}, {"name": "a"}]})
    assert r.status_code == 422  # repeated in the file

    assert carol.delete(f"/api/custom-antibiotics/{extract['id']}").status_code == 204
    assert carol.put(f"/api/custom-antibiotics/{fos['id']}", json=body).status_code == 200


def test_blank_disks_duplicates_and_labels(carol, dave):
    fam = _families(carol)
    standards = carol.get("/api/catalog/standards").json()
    eucast = next(s for s in standards if s["is_default"])
    clsi = next(s for s in standards if s["name"] == "CLSI")
    fos = next(a for a in carol.get("/api/custom-antibiotics").json() if a["name"] == "Fosfomycin")
    exp = carol.post("/api/experiments", json={"name": "Blank disks", "standard_id": eucast["id"]}).json()

    up = carol.post("/api/analysis/uploads", files={"file": ("1.tiff", (IMAGES / "1.tiff").read_bytes(), "image/tiff")}).json()
    uid = up["upload_id"]
    carol.post(f"/api/analysis/uploads/{uid}/process", json={"crop": up["plate"], "auto_contrast": True})
    disks = carol.post(f"/api/analysis/uploads/{uid}/disks").json()["disks"]
    ids = [x["antibiotic_id"] for x in carol.post(f"/api/analysis/uploads/{uid}/identify", json={"disks": disks}).json()["results"]]
    # Disk 1 is a blank disk with the lab's fosfomycin; disks 2 and 3 carry the same antibiotic.
    ids[0], ids[2] = fos["id"], ids[1]
    body = {"disks": disks, "antibiotic_ids": ids, "family_id": fam["Enterobacteriaceae"],
            "standard_id": eucast["id"], "disk_mm": 6}
    assert dave.post(f"/api/analysis/uploads/{uid}/halos", json=body).status_code == 404  # not dave's upload
    halos = carol.post(f"/api/analysis/uploads/{uid}/halos", json=body)
    assert halos.status_code == 200, halos.text
    results = halos.json()["results"]
    # The breakpoint of the family first, then the one for all families
    assert [(b["family_id"], b["custom"]) for b in results[0]["breakpoints"]] == [(fam["Enterobacteriaceae"], True), (None, True)]
    d = results[0]["diameter_mm"]
    assert results[0]["category"] == ("Susceptible" if d >= 24 else "Resistant" if d < 21 else "Intermediate")

    measurements = [{"antibiotic_id": i, "breakpoint_id": h["breakpoint_id"], "disk": dk, "halo_r": h["halo_r"]}
                    for i, h, dk in zip(ids, results, disks)]
    measurements[0]["blank_disk"] = True
    plate_in = {"upload_id": uid, "experiment_id": exp["id"], "disk_mm": 6, "measurements": measurements,
                "bacteria": {"family_id": fam["Enterobacteriaceae"], "genus": "Escherichia", "species": "coli"}}
    # Dave cannot use Carol's custom antibiotic, even on his own upload
    dave_up = dave.post("/api/analysis/uploads", files={"file": ("1.tiff", (IMAGES / "1.tiff").read_bytes(), "image/tiff")}).json()
    dave.post(f"/api/analysis/uploads/{dave_up['upload_id']}/process", json={"crop": None})
    dave_exp = dave.post("/api/experiments", json={"name": "x"}).json()
    r = dave.post("/api/plates", json={**plate_in, "upload_id": dave_up["upload_id"], "experiment_id": dave_exp["id"]})
    assert r.status_code == 422
    assert dave.post(f"/api/analysis/uploads/{dave_up['upload_id']}/halos", json=body).status_code == 404

    r = carol.post("/api/plates", json=plate_in)
    assert r.status_code == 201, r.text
    ms = r.json()["measurements"]
    assert len(ms) == len(disks) and ms[1]["antibiotic"]["id"] == ms[2]["antibiotic"]["id"]  # both readings kept
    assert ms[0]["antibiotic"]["custom"] and ms[0]["breakpoint"]["custom"] and ms[0]["blank_disk"]
    assert not any(m["blank_disk"] for m in ms[1:])

    from app.db import SessionLocal
    from app.models import LearnedTemplate
    with SessionLocal() as db:  # a blank disk has no code to learn
        assert not db.query(LearnedTemplate).filter(LearnedTemplate.antibiotic_id == fos["id"]).count()

    # Excel export: the source of the interpretation of each result
    wb = load_workbook(BytesIO(carol.get(f"/api/experiments/{exp['id']}/export.xlsx").content))
    assert wb.sheetnames == ["Summary", "Antibiogram 1", "Custom antibiotics"]
    header = [c.value for c in wb["Summary"][6]]
    rows = [dict(zip(header, r)) for r in wb["Summary"].iter_rows(min_row=7, values_only=True)]
    assert rows[0]["Standard"] == "Custom breakpoints (lab-defined, not EUCAST/CLSI)" and rows[0]["Blank disk"] == "Yes"
    assert {r["Standard"] for r in rows[1:]} == {"EUCAST 16.1"}
    assert wb["Antibiogram 1"]["A11"].value == "Fosfomycin 200 [custom breakpoints, blank disk]"
    custom_rows = list(wb["Custom antibiotics"].iter_rows(min_row=3, values_only=True))
    assert [r[4:7] for r in custom_rows] == [("Enterobacterales", 24, 21), ("All families", 20, 15)]

    # Reinterpretation: custom antibiotics keep their breakpoints, applied with the rules of the new standard
    copy = carol.post(f"/api/experiments/{exp['id']}/reinterpret", json={"standard_id": clsi["id"]}).json()
    cms = carol.get(f"/api/experiments/{copy['id']}").json()["antibiograms"][0]["plates"][0]["measurements"]
    assert cms[0]["breakpoint"]["id"] == ms[0]["breakpoint"]["id"] and cms[0]["blank_disk"]
    assert cms[0]["category"] == ("Susceptible" if d >= 24 else "Resistant" if d <= 21 else "Intermediate")
    assert cms[1]["antibiotic"]["id"] == cms[2]["antibiotic"]["id"]

    # In use: cannot be deleted; a removed breakpoint leaves the measurements without one (category kept)
    assert carol.delete(f"/api/custom-antibiotics/{fos['id']}").status_code == 409
    assert next(a for a in carol.get("/api/custom-antibiotics").json() if a["id"] == fos["id"])["measurements"] == 2
    only_all = {"name": "Fosfomycin", "code": "FOS 200", "disk_content": "200", "drug_class": "Phosphonics",
                "breakpoints": [{"family_id": None, "susceptible": 20, "resistant": 15}]}
    assert carol.put(f"/api/custom-antibiotics/{fos['id']}", json=only_all).status_code == 200
    m0 = carol.get(f"/api/experiments/{exp['id']}").json()["antibiograms"][0]["plates"][0]["measurements"][0]
    assert m0["breakpoint"] is None and m0["category"] == ms[0]["category"]
    assert carol.delete(f"/api/experiments/{exp['id']}").status_code == 204
    assert carol.delete(f"/api/experiments/{copy['id']}").status_code == 204
    assert carol.delete(f"/api/custom-antibiotics/{fos['id']}").status_code == 204


def test_catalogue_ids_stay_below_custom_ids():
    """Standards added after users defined antibiotics get catalogue ids, as in the browser catalogue."""
    from sqlalchemy import create_engine, func, select
    from sqlalchemy.orm import Session

    from app.config import settings
    from app.db import Base
    from app.models import Antibiotic, Breakpoint, User
    from app.standards import load_standard, next_custom_id

    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        load_standard(db, settings.seed_dir / "standards" / "EUCAST-6.0.xml", True, {})
        last = db.scalar(select(func.max(Antibiotic.id)))
        user = User(email="x@example.org", password_hash="x")
        db.add(user)
        db.flush()
        db.add(Antibiotic(id=next_custom_id(db, Antibiotic), owner_id=user.id, name="Amikacin", drug_class="Aminoglycosides",
                          disk_content="30", code="AK 30"))  # same as a catalogue row: allowed for a user
        db.add(Breakpoint(id=next_custom_id(db, Breakpoint), antibiotic_id=CUSTOM_ID_BASE, susceptible=1, resistant=1))
        db.flush()
        load_standard(db, settings.seed_dir / "standards" / "EUCAST-16.1.xml", False)
        catalogue = sorted(db.scalars(select(Antibiotic.id).where(Antibiotic.owner_id.is_(None))))
        assert catalogue == list(range(1, len(catalogue) + 1)) and len(catalogue) > last
        bps = sorted(db.scalars(select(Breakpoint.id).where(Breakpoint.standard_id.isnot(None))))
        assert bps == list(range(1, len(bps) + 1))
        assert next_custom_id(db, Antibiotic) == CUSTOM_ID_BASE + 1


def test_allow_custom_antibiotics_migration(tmp_path):
    """A database created before custom antibiotics: breakpoints get nullable standard and family, and
    antibiotic names are unique per owner; rows and references are kept."""
    from sqlalchemy import create_engine, inspect, text

    from app.main import add_missing_columns, allow_custom_antibiotics

    engine = create_engine(f"sqlite:///{tmp_path}/old.db")
    with engine.begin() as conn:
        for ddl in [
            "CREATE TABLE users (id INTEGER PRIMARY KEY, email VARCHAR(254))",
            "CREATE TABLE standards (id INTEGER PRIMARY KEY, name VARCHAR(45))",
            "CREATE TABLE families (id INTEGER PRIMARY KEY, name VARCHAR(200))",
            "CREATE TABLE antibiotics (id INTEGER NOT NULL, name VARCHAR(200) NOT NULL, drug_class VARCHAR(200) NOT NULL, "
            "disk_content VARCHAR(50) NOT NULL, code VARCHAR(50) NOT NULL, legacy_id INTEGER, PRIMARY KEY (id), "
            "UNIQUE (name, drug_class, disk_content), UNIQUE (legacy_id))",
            "CREATE TABLE breakpoints (id INTEGER NOT NULL, standard_id INTEGER NOT NULL, family_id INTEGER NOT NULL, "
            "antibiotic_id INTEGER NOT NULL, \"case\" VARCHAR(1000) NOT NULL, available BOOLEAN NOT NULL, susceptible FLOAT, "
            "resistant FLOAT, comments TEXT NOT NULL, PRIMARY KEY (id), FOREIGN KEY(standard_id) REFERENCES standards (id) "
            "ON DELETE CASCADE, FOREIGN KEY(family_id) REFERENCES families (id), "
            "FOREIGN KEY(antibiotic_id) REFERENCES antibiotics (id))",
            "CREATE INDEX ix_breakpoints_standard_id ON breakpoints (standard_id)",
            "CREATE TABLE measurements (id INTEGER PRIMARY KEY, antibiotic_id INTEGER REFERENCES antibiotics (id), "
            "breakpoint_id INTEGER REFERENCES breakpoints (id))",
            "INSERT INTO users VALUES (1, 'u@example.org')", "INSERT INTO standards VALUES (1, 'EUCAST')",
            "INSERT INTO families VALUES (1, 'Enterobacteriaceae')",
            "INSERT INTO antibiotics VALUES (1, 'Amikacin', 'Aminoglycosides', '30', 'AK 30', 0)",
            "INSERT INTO breakpoints VALUES (1, 1, 1, 1, '', 1, 18, 15, '')",
            "INSERT INTO measurements VALUES (1, 1, 1)",
        ]:
            conn.execute(text(ddl))
    add_missing_columns(engine)
    allow_custom_antibiotics(engine)
    allow_custom_antibiotics(engine)  # idempotent
    inspector = inspect(engine)
    columns = {c["name"]: c for c in inspector.get_columns("breakpoints")}
    assert columns["standard_id"]["nullable"] and columns["family_id"]["nullable"]
    assert [sorted(u["column_names"]) for u in inspector.get_unique_constraints("antibiotics")
            if "name" in u["column_names"]] == [["disk_content", "drug_class", "name", "owner_id"]]
    assert {"ix_breakpoints_standard_id", "ix_antibiotics_owner_id"} <= {
        i["name"] for t in ("breakpoints", "antibiotics") for i in inspector.get_indexes(t)}
    with engine.begin() as conn:
        assert conn.execute(text("SELECT susceptible FROM breakpoints WHERE id = 1")).scalar() == 18
        assert conn.execute(text("SELECT code FROM antibiotics WHERE id = 1")).scalar() == "AK 30"
        conn.execute(text("INSERT INTO antibiotics (id, name, drug_class, disk_content, code, owner_id) "
                          "VALUES (1000000, 'Amikacin', 'Aminoglycosides', '30', 'AK 30', 1)"))
        conn.execute(text("INSERT INTO breakpoints (id, antibiotic_id, \"case\", available, comments) "
                          "VALUES (1000000, 1000000, '', 1, '')"))
        assert conn.execute(text("PRAGMA foreign_key_check")).all() == []
