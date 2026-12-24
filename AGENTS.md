# AGENTS.md — AI Coding Harness & Engineering Standards

Instructions for AI coding assistants (Antigravity, Codex, Claude Code, Cursor) working in **Austin Urban Growth & Site Intelligence Engine**.

## 1. Project Context & $0.00/Month Guardrails

- **Warehouse:** Google BigQuery (`atx-permits-dw-prod`, location `US`).
- **Batch Loads Only:** Never use BigQuery streaming inserts (`insertAll`). All ingestion scripts must write local Snappy Parquet and use `bigquery.Client().load_table_from_file()`.
- **Partitioning & Clustering:**
  - `raw.austin_issued_permits` is partitioned by `DAY(_ingested_at)` and clustered by `permit_number, issue_date`.
  - `stg_austin_permits` is partitioned by `MONTH(issue_date)` (historical permits go back to 1921, which exceeds BigQuery's partition limit under `DAY` partitioning) and clustered by `original_zip, permit_class_mapped, permit_type`.
- **Query Caps:** Preserve `maximum_bytes_billed` in `dbt/profiles.yml.example` (`5 GiB`) and `dashboard/scripts/export_marts.py` (`100 MB`).
- **Two Separate dbt Projects & Profiles:** Keep `dbt/` (`atx_permits` profile, pure BigQuery SQL with `CREATE OR REPLACE TABLE` DDL and no DML so Sandbox never fails) separate from `dbt_duckdb/` (`atx_permits_duckdb` profile, pure DuckDB SQL + YAML `snapshots/snapshots.yml` + `snapshot_changes` macro in `dbt_duckdb/local_warehouse.duckdb`).
- **Sandbox & Local Isolation:** Never write experimental BigQuery changes to `raw`, `staging`, or `marts`. Use `--target dev` (`dev_sandbox`, or `DBT_DATASET=<your_name>_dev`) in `dbt/`, or run offline experiments in `dbt_duckdb/`.

## 2. Ingestion Rules (`ingest/`)

- Keep scripts standalone with `uv` PEP 723 inline metadata (`# /// script ... # ///`) and read settings from `ingest/config.yml`.
- **Socrata `3syk-w9eu` Incremental Rule:** Do **not** filter incrementally on `:updated_at` (Austin's publisher resets `:updated_at` across all ~2.39M rows on republish) or `applieddate` (misses older applications issued recently). Filter on `issue_date` or `statusdate`, and paginate with `$order=:id`.
- Preserve bronze watermark/lineage columns (`socrata_updated_at`, `_ingested_at`, `_batch_id`, `_load_mode`) and call `ensure_dataset_exists()` before starting extraction.

## 3. dbt Rules (`dbt/`)

- Enforce strict **`snake_case`** for all staging and mart column names (e.g., `permit_type`, `applied_date`, `status_date`, `expires_date`).
- Keep `+persist_docs: { relation: true, columns: true }` enabled in `dbt_project.yml` and document **every** column in `sources.yml` and `schema.yml`.
- Maintain schema tests (`unique`, `not_null`, `accepted_values`) and dbt unit tests (`*_test.yml`) alongside models.
- Guard `approval_latency_days` against inverted Socrata dates (`issue_date < applied_date` → `NULL`, flagged via `has_inverted_review_dates`).

## 4. Dashboard Rules (`dashboard/`)

- `dashboard/` is a static `React 18` + `Tremor` + `Leaflet` app (`vite.config.ts` uses `base: "./"`).
- **No API keys for maps:** Use keyless OpenStreetMap tiles (`https://tile.openstreetmap.org/{z}/{x}/{y}.png`) and US Census TIGERweb 2020 ZCTA GeoJSON boundaries (`austin_zip_boundaries.geojson`).
- Keep `ResizeObserver` + `isVisible` `map.invalidateSize()` in `AustinMap.tsx` so Leaflet renders properly inside Tremor tabs.
- Never commit `.env`, `dbt/profiles.yml`, GCP JSON keys, or exported `dashboard/public/data/*.json` snapshots.

## 5. Git Branching & Pull Request Workflow

- Always work on prefixed branches rather than committing feature work directly to `main`:
  - `feat/<topic>` | `fix/<topic>` | `docs/<topic>` | `refactor/<topic>` | `ci/<topic>` | `chore/<topic>`
- Always prefix commit messages and PR titles using Conventional Commits (`<type>: <summary>` or `<type>(<scope>): <summary>`):
  - `feat:` | `fix:` | `docs:` | `refactor:` | `ci:` | `chore:`
- Every PR description must state **what** changed, **why**, any **BigQuery schema/`--full-refresh` impact**, and **verification commands/results**.
- Run the relevant checks before finishing:
  - Ingestion: `uv run ingest/load_permits.py --dry-run --max-pages 1 --page-size 100`
  - dbt (BigQuery flow): `cd dbt && uvx --from dbt-core --with dbt-bigquery dbt parse --no-partial-parse --profiles-dir . --target prod`
  - dbt (DuckDB flow): `cd dbt_duckdb && uvx --from dbt-core --with dbt-duckdb dbt build --profiles-dir . --target local`
  - Dashboard: `cd dashboard && npm run build`
  - Clone helpers: `uv run scripts/duckdb_clone_env.py clone --dry-run` and `uv run scripts/bq_clone_env.py clone --target-dataset pr_test_dev --dry-run`
