# Custom antibiotics, blank disks and repeated antibiotics

## Custom antibiotics

A user can define antibiotics that are not in the standards, with zone-diameter breakpoints of their laboratory
(page **Antibiotics**, by hand or by importing an Excel file made from the downloadable template).

| | |
|---|---|
| Fields | name (required), code (label drawn on the plate; default *name + disk content*), disk content, drug class (default *Lab-defined*) |
| Breakpoints | S and R in mm (both or neither, S ≥ R, 0–100), with comments; at most one per bacteria family plus one for **all families** (`family_id = null`). The family-specific one is used first. No breakpoint → *Not available* |
| Categorisation | `categorise()` with the **operators of the experiment's standard** (EUCAST S ≥ S, R < R; CLSI S ≥ S, R ≤ R), like catalogue breakpoints. The breakpoints do not belong to a standard (`standard_id = null`) |
| Labelling | Results show a **custom** tag; the Excel export writes *Custom breakpoints (lab-defined, not EUCAST/CLSI)* in the *Standard* column, tags the antibiotic name and adds a **Custom antibiotics** sheet with the breakpoints |
| Expert rules, phenotypes, QC | Not used: their names and categories are not EUCAST's, and EUCAST QC ranges are for standardised commercial disks |
| Reinterpretation | The copy keeps the same custom breakpoint, applied with the operators of the new standard |
| Editing | Breakpoints of a family keep their id when edited; a removed breakpoint leaves its saved measurements without breakpoint. Saved categories are never recalculated |
| Deleting | Refused while measurements use it (delete the plates first); its learned templates are deleted |
| Import | One row per breakpoint; rows with the same name and disk content are one antibiotic. Antibiotics with the same name and disk content as an existing one are **updated** (breakpoints replaced), the others created. Families by name (the catalogue name or the current one, e.g. *Enterobacteriaceae* / *Enterobacterales*); errors name the row |

### Ids

Catalogue ids are append-only and shared by the server and the browser build (`catalog.json`), so custom ids
(antibiotics and breakpoints) start at `CUSTOM_ID_BASE = 1 000 000` in both builds:

* **Server**: rows of `antibiotics` with `owner_id` (visible only to the owner: `/api/catalog/antibiotics` returns the
  catalogue and the user's own; `/api/custom-antibiotics` manages them) and `breakpoints` without standard. Ids are
  set explicitly: custom rows from `max(id) + 1` ≥ 1 000 000, catalogue rows (`load_standard`,
  `load_supplementary_disks`) from the highest id below it, so a standard added later still gets the ids of
  `catalog.json`. Antibiotic names are unique per owner. Existing databases are migrated on start
  (`allow_custom_antibiotics`: SQLite tables rebuilt, PostgreSQL constraints altered).
* **Browser**: IndexedDB store `custom_antibiotics` (database version 2), one record per antibiotic with its
  breakpoints and a `uid`. Backups and Google Drive copies add `custom_antibiotics` (only those used, for one
  experiment). On restore, a custom antibiotic with the same `uid` — or the same name, class and disk content — is
  reused; otherwise it is created with new ids, and the measurements and templates of the backup are remapped.
  Backups without custom antibiotics are unchanged (format version 1), so older versions still read them.

The OCR lexicon is the catalogue's; custom antibiotics are recognised only by the templates learned from the user's
confirmed (non-blank) disks.

## Blank disks

In step 4 a disk can be marked **blank** (a blank disk impregnated by the lab). It is not read by OCR/templates
(when returning to the step, only the other disks are identified), its antibiotic is chosen by hand — custom
antibiotics are listed first and the last antibiotic used for a blank disk is proposed — and it is never learned as a
template. The measurement stores `blank_disk`, shown as a tag and as the *Blank disk* column of the Excel export.

## The same antibiotic on several disks

The uniqueness check per plate was removed (server, browser and wizard), so an antibiotic may be on several disks of a
plate and on several plates. Decision:

* **Display**: every reading is a row of its own, marked ×N (N readings in the antibiogram, or in the plate on the plate
  page). The wizard tells which disks share an antibiotic.
* **Expert rules**: an agent's category is the most resistant of its readings and its diameter the smallest (as
  already done across plates). When the categories disagree, a *warning* names the readings. Suggested reported
  categories apply to every reading of the agent.
* **Phenotypes**: the smallest zone of a disk is used; a combination disk is paired with the plain disk on its plate.
* **QC**: each reading is checked against the range.
* **Excel**: one row per reading.
* **Reinterpretation**: each reading is recategorised; antibiotics listed under another drug class are matched for every
  reading (the old "not already on the plate" restriction is gone).
