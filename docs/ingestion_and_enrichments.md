# Ingestion & Enrichment Design

## 1. Core Permits Stream (`ingest/load_permits.py`)

- **Source:** City of Austin Open Data — *Issued Construction Permits* (Socrata `3syk-w9eu`, ~2.39M rows).
- **Declarative Config:** All endpoint URLs, `$select` columns, BigQuery targets, and watermark settings live in [ingest/config.yml](../ingest/config.yml).
- **Authentication:** Reads optional `SOCRATA_APP_TOKEN` from `.env` (local via `python-dotenv`) or GitHub Environment Secrets (`X-App-Token` header) to avoid throttling during full backfills.

### Why Incremental Filtering Uses `issue_date` + `statusdate` (Not `:updated_at` or `applieddate`)

Live inspection of Socrata `3syk-w9eu` revealed two critical dataset behaviors:
1. **Why not Socrata `:updated_at`?** City of Austin's publisher periodically overwrites/re-publishes the dataset in place, resetting `:updated_at` across **all 2,388,826 rows**. Filtering on `:updated_at` silently pulls the entire 2.39M-row table every night.
2. **Why not `applieddate`?** Permits applied months or years earlier only enter or update in `3syk-w9eu` when issued or when status changes (e.g., `2023-018631 MP` was applied `2022-11-03` and issued `2026-12-01`). Filtering a 14-day window on `applieddate` returned only `368` rows, whereas `issue_date >= <14d> OR statusdate >= <14d>` captured **`11,939` rows** (1 Socrata page instead of 48) — both newly issued permits and status transitions on older permits.
3. **Why `$order=:id`?** Socrata executes `$where` server-side *before* sorting and pagination. Ordering by `:id` guarantees deterministic, tie-free pagination across `$offset` pages.

### Bronze Watermarks & Replayability

Every ingested row carries four lineage/watermark columns:
- `socrata_updated_at` — Source `:updated_at` timestamp.
- `_ingested_at` — Batch extraction UTC timestamp (`DAY` partition key in BigQuery).
- `_batch_id` — Unique run ID (`YYYYMMDDTHHMMSSZ_<hex>`) for auditing or rolling back a single batch.
- `_load_mode` — `'full_refresh'`, `'incremental'`, or `'backfill_window'`.

On default incremental runs, `load_permits.py` queries BigQuery (or local DuckDB when `--target duckdb` is passed) for `GREATEST(MAX(issue_date), MAX(statusdate))` across the last 60 days of `_ingested_at` records (with a 7-day safety overlap and 14-day fallback). Specific historical windows can also be replayed anytime using `--since` and `--until`. Both loaders write via shared Parquet helpers (`load_table_from_file()` for BigQuery, or [duckdb_loader.py](../ingest/duckdb_loader.py) for local DuckDB).

---

## 2. Public Enrichment Sources (`ingest/load_enrichments.py`)

Three free, zero-key public datasets enrich the permit stream in ~30 seconds:

| Dataset | Source | Records (Austin) | Why It Matters |
| --- | --- | --- | --- |
| **`austin_txdot_aadt`** | TxDOT `TxDOT_AADT` ArcGIS REST (`-97.95,30.10,-97.55,30.52`) | ~19,264 road segments | Measures Annual Average Daily Traffic (`aadt_cur`) and midpoint coordinates to find corridors with strong commuter volume without sitting inside highway congestion. |
| **`austin_zoning_cases`** | City of Austin Zoning Cases (`edir-dcnf`) | ~6,978 cases | Tracks active and approved rezonings (`CS`, `GR`, `MU`, `VMU`, `TOD`, `CBD`, `PUD`) — an early indicator of commercial/mixed-use expansion before building permits are issued. |
| **`austin_census_zbp`** | US Census 2022 ZIP Code Business Patterns (`zbp22totals.zip` + `zbp22detail.zip`) | 135 Austin-metro ZIPs (`786xx`/`787xx`) | Provides total businesses, payroll, and NAICS amenity counts (`7225//` restaurants/cafes, `4451//` grocery/convenience, `4471//` gas stations, `7139//` fitness/recreation) to score "charge & stretch" ecosystems. |
