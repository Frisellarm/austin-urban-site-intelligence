# System Architecture & Technology Choices

## Two Separate End-to-End Flows

The project maintains **two independent dbt projects & SQL dialects** backed by shared Python extraction scripts:
- **[Flow 1: BigQuery Cloud](flow_bigquery.md)** (`dbt/`, profile `atx_permits`) — DDL-only BigQuery Standard SQL for \$0/mo BigQuery Sandbox.
- **[Flow 2: Local DuckDB](flow_duckdb.md)** (`dbt_duckdb/`, profile `atx_permits_duckdb`) — Native DuckDB SQL with full DML (`MERGE` YAML snapshots + 14-day audit log).

```mermaid
flowchart TD
    subgraph Sources["Free Public Sources"]
        S1["Austin Permits - Socrata 3syk-w9eu"]
        S2["Austin Zoning Cases - Socrata edir-dcnf"]
        S3["TxDOT AADT Traffic - ArcGIS REST"]
        S4["US Census 2022 ZBP + TIGERweb ZCTA"]
    end

    subgraph BQFlow["Flow 1: BigQuery Cloud (dbt/ - atx_permits)"]
        L1["load_permits.py + load_enrichments.py"]
        R["BigQuery raw.*"]
        STG["dbt/ staging.* or dev_sandbox (DDL)"]
        MRT["dbt/ marts.* or dev_sandbox (DDL)"]
        L1 --> R --> STG --> MRT
    end

    subgraph DuckFlow["Flow 2: Local DuckDB (dbt_duckdb/ - atx_permits_duckdb)"]
        L2["ingest/*.py --target duckdb"]
        DR["DuckDB raw.*"]
        DS["dbt_duckdb/ staging.*"]
        DSNAP["snapshots.yml (MERGE SCD2)"]
        DM["dbt_duckdb/ marts.* + 14d Audit"]
        L2 --> DR --> DS --> DSNAP --> DM
        DS --> DM
    end

    subgraph BI["Dual BI Layer"]
        LS["Looker Studio - Live BigQuery"]
        TR["Tremor + Leaflet App - GitHub Pages or Local"]
    end

    Sources --> L1
    Sources --> L2
    MRT --> LS
    MRT -->|"export_marts.py --target prod"| TR
    DM -->|"export_marts.py --target local"| TR
    DSNAP & DM -.->|"sync_duckdb_to_bigquery.py (Zero-DML Parquet)"| MRT
```

## Why Each Tool Was Chosen

| Layer | Choice | Why We Chose It (and What We Avoided) |
| --- | --- | --- |
| **Ingestion** | Standalone `uv` scripts ([load_permits.py](../ingest/load_permits.py), [load_enrichments.py](../ingest/load_enrichments.py)) + YAML ([config.yml](../ingest/config.yml)) | **~1s cold start** via PEP 723 inline dependencies, zero external state DB needed, and explicit `$select` column pruning (19 cols vs. 70+ raw cols). Supports both BigQuery batch loads and local DuckDB via `--target duckdb`. |
| **Cloud Warehouse** | Google BigQuery (`atx-permits-dw-prod`, `US`) | Serverless **$0.00/mo Always-Free Tier** (**10 GiB** active storage, **1 TiB/mo** queries) with native `ST_DISTANCE` / `ST_GEOGPOINT` geospatial functions for Looker Studio & GitHub Pages. |
| **Local Engine** | DuckDB (`dbt_duckdb/local_warehouse.duckdb`) | Zero-cost offline warehouse supporting native `MERGE` DML, dbt v1.9+ YAML snapshots, and isolated `dev_sandbox.duckdb` cloning without touching GCP. |
| **Transformation** | Separate `dbt/` (`dbt-bigquery`) **+** `dbt_duckdb/` (`dbt-duckdb`) | Splitting projects keeps native BigQuery Standard SQL separate from native DuckDB SQL (zero confusing cross-dialect Jinja wrappers). |
| **Orchestration** | GitHub Actions | Serverless compute (**unlimited free minutes** on public repos) for `07:00 UTC` BigQuery + DuckDB snapshot sync runs, PR DuckDB DML CI, and Pages deploys. |
| **BI & Visualization** | Looker Studio **+** Tremor (`React 18` + `Leaflet`) | **Looker Studio** provides zero-ops live BigQuery reporting; **Tremor + Leaflet** gives version-controlled UI, bidirectional cross-filtering, real Census ZIP choropleth polygons, and the **Snapshot Audit Log (14d)** tab. |

## $0.00/Month Cost & Quota Guardrails

1. **Batch Loads Only (No `insertAll`):** All Python loaders write local Snappy Parquet and call `load_table_from_file()`, which is free in BigQuery.
2. **Partitioning Strategy for Historical Data:** `stg_austin_permits` partitions `issue_date` by **`MONTH`** (not `DAY`) because Austin permits span 1921–2026 (~38,000 days, which would exceed BigQuery's 10,000-partition table limit).
3. **BigQuery Sandbox DDL-Only Models (No DML):** BigQuery Sandbox projects without an attached billing account disallow DML (`MERGE`, `UPDATE`, `DELETE`). All dbt models materialize as `table` (`CREATE OR REPLACE TABLE`, < 250 MB/night ≈ 7.5 GB/mo out of 1 TiB/mo free tier) while `load_permits.py` handles incremental extraction via `WRITE_APPEND` batch Parquet loads.
4. **Per-Query Byte Caps:** [profiles.yml.example](../dbt/profiles.yml.example) sets `maximum_bytes_billed: 5368709120` (5 GiB/query), and [export_marts.py](../dashboard/scripts/export_marts.py) caps dashboard exports at `100 MB`.
5. **Pre-Aggregated Marts:** BI layers query small `marts` tables (<10 MB total) rather than scanning `raw` or `staging`.
