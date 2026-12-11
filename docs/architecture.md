# System Architecture & Technology Choices

## End-to-End Pipeline Flow

```text
City of Austin Open Data (Socrata 3syk-w9eu + edir-dcnf)
TxDOT AADT (ArcGIS REST) + US Census ZBP (2022 Bulk ZIPs)
   │
   │  PEP 723 uv scripts (httpx + PyArrow -> Snappy Parquet)
   │  Free batch load via bigquery.Client().load_table_from_file()
   ▼
BigQuery `raw` (`atx-permits-dw-prod.raw`)
   │  austin_issued_permits (DAY(_ingested_at) partitioned)
   │  austin_txdot_aadt | austin_zoning_cases | austin_census_zbp
   ▼
dbt `staging` (or `dev_sandbox` in dev)
   │  stg_austin_permits (incremental merge, MONTH(issue_date) partitioned)
   │  stg_austin_txdot_aadt | stg_austin_zoning_cases | stg_austin_census_zbp
   ▼
dbt `marts` (or `dev_sandbox` in dev)
   │  mart_zip_permit_velocity | mart_zip_business_growth | mart_ev_park_site_opportunities
   ├──────────────────────────────────────────┐
   ▼                                          ▼
Looker Studio (Live BigQuery)        Tremor + Leaflet Static App (`dashboard/`)
                                     Exported JSON -> GitHub Pages ($0/mo public)
```

## Why Each Tool Was Chosen

| Layer | Choice | Why We Chose It (and What We Avoided) |
| --- | --- | --- |
| **Ingestion** | Standalone `uv` scripts ([load_permits.py](../ingest/load_permits.py), [load_enrichments.py](../ingest/load_enrichments.py)) + YAML ([config.yml](../ingest/config.yml)) | **~1s cold start** via PEP 723 inline dependencies, zero external state DB needed, and explicit `$select` column pruning (19 cols vs. 70+ raw cols). Avoided heavier Singer/Meltano stacks because `tap-socrata` lacks custom `issue_date OR statusdate` filtering and many BigQuery targets default to paid streaming inserts or require GCS staging buckets. |
| **Warehouse** | Google BigQuery (`atx-permits-dw-prod`, `US`) | Serverless **$0.00/mo Always-Free Tier** (**10 GiB** active storage, **1 TiB/mo** queries) with native `ST_DISTANCE` / `ST_GEOGPOINT` geospatial functions for spatial corridor joins. |
| **Transformation** | `dbt-bigquery` | SQL-first lineage, incremental `merge` pruning, built-in schema tests (`unique`, `not_null`, `accepted_values`), dbt unit tests, source freshness checks, and `persist_docs` column metadata sync into BigQuery. |
| **Orchestration** | GitHub Actions (`07:00 UTC` cron) | Serverless compute (**unlimited free minutes** on public repos; 2,000 free min/mo on private repos) — eliminates GCP VM or Cloud Composer costs. |
| **BI & Visualization** | Looker Studio **+** Tremor (`React 18` + `Leaflet`) | **Looker Studio** provides zero-ops live BigQuery reporting; **Tremor + Leaflet** gives version-controlled UI, bidirectional click cross-filtering, real Census ZIP choropleth polygons, and $0 BigQuery query cost per pageview via static JSON exports. |

## $0.00/Month Cost & Quota Guardrails

1. **Batch Loads Only (No `insertAll`):** All Python loaders write local Snappy Parquet and call `load_table_from_file()`, which is free in BigQuery.
2. **Partitioning Strategy for Historical Data:** `stg_austin_permits` partitions `issue_date` by **`MONTH`** (not `DAY`) because Austin permits span 1921–2026 (~38,000 days, which would exceed BigQuery's 10,000-partition table limit).
3. **Partition Pruning on Incremental Runs:** `raw.austin_issued_permits` is partitioned by `DAY(_ingested_at)`, so `stg_austin_permits` only scans the trailing `15` days of ingested partitions during nightly `merge` runs.
4. **Per-Query Byte Caps:** [profiles.yml.example](../dbt/profiles.yml.example) sets `maximum_bytes_billed: 5368709120` (5 GiB/query), and [export_marts.py](../dashboard/scripts/export_marts.py) caps dashboard exports at `100 MB`.
5. **Pre-Aggregated Marts:** BI layers query small `marts` tables (<10 MB total) rather than scanning `raw` or `staging`.
