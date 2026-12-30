from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import inspect, select, text
from sqlalchemy.schema import CreateTable

from .config import BASE_DIR, settings
from .db import Base, SessionLocal, engine
from .models import Antibiotic, Breakpoint, Standard
from .routers import analysis, auth, catalog, custom, experiments
from .standards import load_standard, load_supplementary_disks, standard_key

# Loaded on first start, in the same order as the desktop application so the
# antibiotic ids of the bundled templates (seed/templates/<id>) match. New standards
# are appended (never inserted) so existing ids do not change; the flag marks the
# default standard for new experiments.
SEED_STANDARDS = [("EUCAST-6.0.xml", False), ("CLSI-2015.xml", False), ("EUCAST-16.1.xml", True)]
# Disks without breakpoints used to detect resistance mechanisms (combination disks with inhibitors). They are
# loaded after the first SEED_DISKS_AFTER standards, so standards appended later never change their ids.
SEED_DISKS = "supplementary_disks.json"
SEED_DISKS_AFTER = 3
FRONTEND_DIST = Path(BASE_DIR.parent / "frontend" / "dist")


def init_db() -> None:
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    Base.metadata.create_all(engine)
    add_missing_columns()
    allow_custom_antibiotics()
    with SessionLocal() as db:
        seed_standards(db)
        analysis.purge_old_uploads(db)


# Columns added after the first release: (table, column, DDL type). create_all() does not add columns to
# existing tables.
ADDED_COLUMNS = [("antibiograms", "supplementary_tests", "JSON"),
                 ("antibiograms", "qc_strain", "VARCHAR(50) NOT NULL DEFAULT ''"),
                 ("antibiograms", "indication", "VARCHAR(20) NOT NULL DEFAULT ''"),
                 ("antibiograms", "specimen_date", "VARCHAR(10) NOT NULL DEFAULT ''"),
                 ("antibiograms", "specimen_type", "VARCHAR(20) NOT NULL DEFAULT ''"),
                 ("antibiograms", "condition", "VARCHAR(100) NOT NULL DEFAULT ''"),
                 ("plates", "bio_replicate", "VARCHAR(20) NOT NULL DEFAULT ''"),
                 ("measurements", "printed_content", "VARCHAR(10)"),
                 ("experiments", "reinterpreted_from", "VARCHAR(250)"),
                 ("measurements", "original_standard_id", "INTEGER REFERENCES standards(id)"),
                 ("measurements", "original_category", "VARCHAR(45)"),
                 ("measurements", "original_overridden", "BOOLEAN"),
                 ("measurements", "previous_case", "VARCHAR(500)"),
                 ("antibiotics", "owner_id", "INTEGER REFERENCES users(id)"),
                 ("measurements", "blank_disk", "BOOLEAN"),
                 ("plates", "edited_at", "TIMESTAMP WITH TIME ZONE")]


def add_missing_columns(bind=None) -> None:
    bind = bind if bind is not None else engine
    inspector = inspect(bind)
    with bind.begin() as conn:
        for table, column, ddl in ADDED_COLUMNS:
            if inspector.has_table(table) and column not in {c["name"] for c in inspector.get_columns(table)}:
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}"))


def allow_custom_antibiotics(bind=None) -> None:
    """Schema of databases created before custom antibiotics: breakpoints without standard or family, and
    antibiotics unique per owner (not across all users)."""
    bind = bind if bind is not None else engine
    inspector = inspect(bind)
    if not inspector.has_table("breakpoints") or not inspector.has_table("antibiotics"):
        return
    columns = {c["name"]: c for c in inspector.get_columns("breakpoints")}
    relax = not columns["standard_id"]["nullable"] or not columns["family_id"]["nullable"]
    old_unique = [u for u in inspector.get_unique_constraints("antibiotics")
                  if set(u["column_names"]) == {"name", "drug_class", "disk_content"}]
    if not relax and not old_unique:
        return
    if bind.dialect.name == "sqlite":  # SQLite cannot alter constraints: the tables are rebuilt
        with bind.connect() as conn:
            conn.exec_driver_sql("PRAGMA foreign_keys=OFF")
            conn.commit()
            for table in ([Antibiotic.__table__] if old_unique else []) + ([Breakpoint.__table__] if relax else []):
                _rebuild_sqlite_table(conn, table)
            conn.commit()
            conn.exec_driver_sql("PRAGMA foreign_keys=ON")
            conn.commit()
        return
    with bind.begin() as conn:
        if relax:
            conn.execute(text("ALTER TABLE breakpoints ALTER COLUMN standard_id DROP NOT NULL"))
            conn.execute(text("ALTER TABLE breakpoints ALTER COLUMN family_id DROP NOT NULL"))
        if old_unique:
            for u in old_unique:
                conn.execute(text(f'ALTER TABLE antibiotics DROP CONSTRAINT "{u["name"]}"'))
            conn.execute(text("ALTER TABLE antibiotics ADD CONSTRAINT antibiotics_owner_id_name_drug_class_disk_content_key "
                              "UNIQUE (owner_id, name, drug_class, disk_content)"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_antibiotics_owner_id ON antibiotics (owner_id)"))


def _rebuild_sqlite_table(conn, table) -> None:
    """Recreate a table with its current definition, keeping its rows (https://sqlite.org/lang_altertable.html)."""
    new = f"{table.name}__new"
    ddl = str(CreateTable(table).compile(conn)).replace(f"CREATE TABLE {table.name} ", f"CREATE TABLE {new} ", 1)
    existing = {c["name"] for c in inspect(conn).get_columns(table.name)}
    columns = ", ".join(f'"{c.name}"' for c in table.columns if c.name in existing)
    conn.exec_driver_sql(ddl)
    conn.exec_driver_sql(f"INSERT INTO {new} ({columns}) SELECT {columns} FROM {table.name}")
    conn.exec_driver_sql(f"DROP TABLE {table.name}")
    conn.exec_driver_sql(f"ALTER TABLE {new} RENAME TO {table.name}")
    for index in table.indexes:
        index.create(conn, checkfirst=True)


def seed_standards(db) -> None:
    """Load the seed standards: all of them in an empty database, otherwise only the
    missing ones (existing standards and their breakpoints are left untouched)."""
    fresh = db.scalar(select(Standard.id).limit(1)) is None
    legacy_ids: dict | None = {} if fresh else None  # template ids only on a first load
    loaded = {(s.name, s.version) for s in db.scalars(select(Standard))}
    added = False
    for i, (filename, is_default) in enumerate(SEED_STANDARDS):
        path = settings.seed_dir / "standards" / filename
        if fresh or standard_key(path) not in loaded:
            load_standard(db, path, is_default, legacy_ids)
            added = added or is_default
        if i + 1 == SEED_DISKS_AFTER:
            load_supplementary_disks(db, settings.seed_dir / SEED_DISKS)
    if added:  # a newly seeded default replaces the previous one
        default = next(f for f, d in SEED_STANDARDS if d)
        key = standard_key(settings.seed_dir / "standards" / default)
        for standard in db.scalars(select(Standard)):
            standard.is_default = (standard.name, standard.version) == key
    db.commit()


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_db()
    yield


app = FastAPI(title="AntibiogramJ Web", version="2.0.0", lifespan=lifespan)

if settings.cors_origins:
    app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origins, allow_credentials=True,
                       allow_methods=["*"], allow_headers=["*"])


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "same-origin")
    return response


for r in (auth.router, catalog.router, custom.router, analysis.router, experiments.router):
    app.include_router(r)


@app.get("/api/health")
def health():
    return {"status": "ok"}


# Serve the built React application (single-page app) when it exists.
if FRONTEND_DIST.is_dir():
    app.mount("/assets", StaticFiles(directory=FRONTEND_DIST / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        candidate = (FRONTEND_DIST / path).resolve()
        if path and not path.startswith("api/") and candidate.is_file() and FRONTEND_DIST.resolve() in candidate.parents:
            return FileResponse(candidate)
        return FileResponse(FRONTEND_DIST / "index.html")
