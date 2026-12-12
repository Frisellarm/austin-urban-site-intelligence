# System Architecture & Technology Choices

## End-to-End Pipeline Flow

```mermaid
flowchart TD
    subgraph Sources["Free Public Sources"]
        S1["Austin Permits - Socrata 3syk-w9eu"]
        S2["Austin Zoning Cases - Socrata edir-dcnf"]
        S3["TxDOT AADT Traffic - ArcGIS REST"]
        S4["US Census 2022 ZBP + TIGERweb ZCTA"]
    end

    subgraph Ingest["GitHub Actions + uv Batch Ingest"]
        L1["load_permits.py - Snappy Parquet"]
        L2["load_enrichments.py - Snappy Parquet"]
    end

    subgraph BQ["Google BigQuery - atx-permits-dw-prod"]
        R["raw.* - DAY _ingested_at partitioned"]
        STG["staging.* or dev_sandbox - MONTH issue_date partitioned"]
        MRT["marts.* or dev_sandbox - Pre-aggregated <10 MB"]
    end

    subgraph BI["Dual BI Layer"]
        LS["Looker Studio - Live BigQuery"]
        TR["Tremor + Leaflet App - GitHub Pages"]
    end

    S1 --> L1 --> R
    S2 --> L2 --> R
    S3 --> L2
    S4 --> L2
    R --> STG --> MRT
    MRT --> LS
    MRT -->|"export_marts.py Static JSON"| TR
```

## Why Each Tool Was Chosen

| Layer | Choice | Why We Chose It (and What We Avoided) |
| --- | --- | --- |
| **Ingestion** | Standalone `uv` scripts ([load_permits.py](../ingest/load_permits.py), [load_enrichments.py](../ingest/load_enrichments.py)) + YAML ([config.yml](../ingest/config.yml)) | **~1s cold start** via PEP 723 inline dependencies, zero external state DB needed, and explicit `$select` column pruning (19 cols vs. 70+ raw cols). Avoided heavier Singer/Meltano stacks because `tap-socrata` lacks custom `issue_date OR statusdate` filtering and many BigQuery targets default to paid streaming inserts or require GCS staging buckets. |
| **Warehouse** | Google BigQuery (`atx-permits-dw-prod`, `US`) | Serverless **$0.00/mo Always-Free Tier** (**10 GiB** active storage, **1 TiB/mo** queries) with native `ST_DISTANCE` / `ST_GEOGPOINT` geospatial functions for spatial corridor joins. |
| **Transformation** | `dbt-bigquery` | SQL-first lineage, `CREATE OR REPLACE TABLE` DDL builds (BigQuery Sandbox compatible with zero DML), built-in schema tests (`unique`, `not_null`, `accepted_values`), dbt unit tests, source freshness checks, and `persist_docs` column metadata sync into BigQuery. |
| **Orchestration** | GitHub Actions (`07:00 UTC` cron) | Serverless compute (**unlimited free minutes** on public repos; 2,000 free min/mo on private repos) — eliminates GCP VM or Cloud Composer costs. |
| **BI & Visualization** | Looker Studio **+** Tremor (`React 18` + `Leaflet`) | **Looker Studio** provides zero-ops live BigQuery reporting; **Tremor + Leaflet** gives version-controlled UI, bidirectional click cross-filtering, real Census ZIP choropleth polygons, and $0 BigQuery query cost per pageview via static JSON exports. |

## $0.00/Month Cost & Quota Guardrails

1. **Batch Loads Only (No `insertAll`):** All Python loaders write local Snappy Parquet and call `load_table_from_file()`, which is free in BigQuery.
2. **Partitioning Strategy for Historical Data:** `stg_austin_permits` partitions `issue_date` by **`MONTH`** (not `DAY`) because Austin permits span 1921–2026 (~38,000 days, which would exceed BigQuery's 10,000-partition table limit).
3. **BigQuery Sandbox DDL-Only Models (No DML):** BigQuery Sandbox projects without an attached billing account disallow DML (`MERGE`, `UPDATE`, `DELETE`). All dbt models materialize as `table` (`CREATE OR REPLACE TABLE`, < 250 MB/night ≈ 7.5 GB/mo out of 1 TiB/mo free tier) while `load_permits.py` handles incremental extraction via `WRITE_APPEND` batch Parquet loads.
4. **Per-Query Byte Caps:** [profiles.yml.example](../dbt/profiles.yml.example) sets `maximum_bytes_billed: 5368709120` (5 GiB/query), and [export_marts.py](../dashboard/scripts/export_marts.py) caps dashboard exports at `100 MB`.
5. **Pre-Aggregated Marts:** BI layers query small `marts` tables (<10 MB total) rather than scanning `raw` or `staging`.
