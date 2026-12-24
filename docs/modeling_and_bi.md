# dbt Modeling, Data Quality & BI Layer

## Separate BigQuery vs. DuckDB Flows

- **`dbt/` (`atx_permits` profile, pure BigQuery SQL):**
  - **`--target prod`:** Routes staging models to `atx-permits-dw-prod.staging` and mart models to `atx-permits-dw-prod.marts` using `CREATE OR REPLACE TABLE` DDL (zero DML for BigQuery Sandbox compatibility).
  - **`--target dev`:** Writes all models and tests into `atx-permits-dw-prod.dev_sandbox` (or your own dataset via `DBT_DATASET=<your_name>_dev`).
- **`dbt_duckdb/` (`atx_permits_duckdb` profile, pure DuckDB SQL):**
  - **`--target local`:** Builds `raw`, `staging`, `snapshots`, and `marts` inside `dbt_duckdb/local_warehouse.duckdb` using native DuckDB syntax (`DATEDIFF`, `COUNT(*) FILTER`, `QUANTILE_CONT`, `MODE`, Haversine distance) so YAML SCD Type 2 snapshots (`MERGE` DML) execute locally with zero GCP dependency.

## Staging Cleaning & Standardization

All staging models enforce strict `snake_case` column naming and persist table/column descriptions directly into BigQuery metadata (`+persist_docs: { relation: true, columns: true }`).

Key transformations in [stg_austin_permits.sql](../dbt/models/staging/stg_austin_permits.sql):
- **Renaming:** Standardizes raw Socrata fields (`permittype` → `permit_type`, `applieddate` → `applied_date`, `statusdate` → `status_date`, `expiresdate` → `expires_date`).
- **Deduplication:** Retains the latest snapshot per `permit_number` (`ORDER BY _ingested_at DESC, statusdate DESC, socrata_updated_at DESC`).
- **Inverted-Date Guard:** Live data contains ~860 records where `issue_date < applied_date`. `approval_latency_days` returns `DATE_DIFF(issue_date, applied_date, DAY)` only when `issue_date >= applied_date`, setting anomalies to `NULL` and flagging `has_inverted_review_dates = TRUE`.
- **Bounds & Normalization:** Extracts 5-digit `original_zip` (`^\d{5}`), validates `council_district` (`1..10`), bounds coordinates to the Austin metro (`29.0..31.5`, `-99.0..-96.5`), and nulls negative valuations/sqft/units.

## Mart Models

| Mart | Grain | Key Metrics & Use Case |
| --- | --- | --- |
| [`mart_zip_permit_velocity`](../dbt/models/marts/mart_zip_permit_velocity.sql) | `(issue_month, original_zip, council_district, permit_class_mapped)` | Monthly & weighted rolling 90-day (~3-month) permit counts, mean/median/p90 approval latency, valuation, and housing units. |
| [`mart_zip_business_growth`](../dbt/models/marts/mart_zip_business_growth.sql) | `zip_code` | Macro commercial expansion scorecard joining 12m/24m permits and commercial review latency with zoning pipeline, 5 km peak AADT, Census ZBP establishments, and `housing_units_per_100_businesses`. |
| [`mart_ev_park_site_opportunities`](../dbt/models/marts/mart_ev_park_site_opportunities.sql) | `grid_id` (~1.1 km cell) | Applied EV supercharger site selector combining nearby major traffic (`max_aadt_within_2km`), an **off-highway stretch buffer** (`250m–1,800m` from corridors with `>= 25,000` AADT), trailing 24m commercial/housing permit growth, mixed-use rezonings within `1.5 km`, and ZIP stretch-and-dine amenities—minus an **existing EV charger saturation penalty** (`-2.0 pts` per EV charger permit, capped at `-10.0 pts`)—into a 0–100 `ev_park_opportunity_score`. |
| [`mart_permit_location_summary`](../dbt/models/marts/mart_permit_location_summary.sql) | `(original_zip, council_district, permit_class_mapped, permit_type, work_class)` | Pre-aggregated permit activity, status mixes, median review latency, and consolidated work descriptions by Austin ZIP and district for business siting exploration. |
| [`mart_zoning_change_log`](../dbt_duckdb/models/marts/mart_zoning_change_log.sql), [`mart_permit_change_log`](../dbt_duckdb/models/marts/mart_permit_change_log.sql) & [`mart_zip_permit_change_summary`](../dbt_duckdb/models/marts/mart_zip_permit_change_summary.sql) | `(entity_key, version_number)` / `(zip, district, class)` | Version-over-version (`prev_*` vs. `new_*`) change audits and rolled-up ZIP change-flag frequencies in `dbt_duckdb/` generated from [snapshots.yml](../dbt_duckdb/snapshots/snapshots.yml) via [`snapshot_changes`](../dbt_duckdb/macros/snapshot_changes.sql). |

## YAML Snapshots & Change Tracking ([dbt_duckdb/snapshots/snapshots.yml](../dbt_duckdb/snapshots/snapshots.yml))

- Uses modern dbt v1.9+ YAML snapshot definitions (`strategy: check`, `hard_deletes: invalidate` on full-refresh enrichments and `hard_deletes: ignore` on windowed permits) for `snap_austin_zoning_cases`, `snap_austin_permits` (via slim ephemeral input `eph_austin_permits_snapshot_src`), and `snap_austin_txdot_aadt`.
- Reusable macro [`snapshot_changes`](../dbt_duckdb/macros/snapshot_changes.sql) wraps `LAG()` window comparisons for any snapshot table to inspect post-load updates.
- Executed inside `dbt_duckdb/` (`atx_permits_duckdb` profile) and synced back into BigQuery `snapshots.*` + `marts.*` via [sync_duckdb_to_bigquery.py](../scripts/sync_duckdb_to_bigquery.py) (`load_table_from_file()` Parquet batch loads—zero BigQuery DML) so GitHub Pages and Looker Studio display active snapshot history.

### EV Park Opportunity Score Weights

```text
ev_park_opportunity_score (0–100) = GREATEST(0.0,
  30%  Nearby Major Traffic Exposure (PERCENT_RANK of max_aadt_within_2km)
+ 20%  Off-Highway Stretch Buffer (20 pts if 250m–1,800m from >=25k AADT corridor; 10 pts if 100–250m or 1.8–2.5km)
+ 25%  Commercial & Housing Growth (PERCENT_RANK of commercial permits, housing units, log10 valuation)
+ 15%  Commercial / Mixed-Use Rezonings within 1.5 km
+ 10%  Stretch & Dine Amenities (restaurants/cafes, grocery/convenience, fitness/rec in primary_zip)
-  2.0 pts per existing EV charger permit in cell (capped at -10.0 pts to prioritize underserved areas)
)
```

## Testing & Freshness

- **Source Freshness:** Checks `_ingested_at` on `raw.austin_issued_permits` (`warn_after: 30h`, `error_after: 48h`).
- **Schema Tests (22 total):** `unique`, `not_null`, and `accepted_values` across staging and marts.
- **dbt Unit Tests (4 total):** Deterministic mock tests covering deduplication, inverted dates, rolling 90-day weighted latency, EV park spatial scoring, and ZIP growth joins.

## Dual BI Layer

1. **Looker Studio:** Connects directly to `atx-permits-dw-prod.marts.*` using Owner's Credentials for live cloud reporting.
2. **Tremor + Leaflet (`dashboard/`):** Exports the three `marts` tables plus Census TIGERweb 2020 ZIP boundary GeoJSON polygons (`austin_zip_boundaries.geojson`) via [export_marts.py](../dashboard/scripts/export_marts.py) and serves a zero-API-key OpenStreetMap + cross-filtered React dashboard.
