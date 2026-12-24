# Flow 1: BigQuery Cloud Pipeline (`dbt/`, Profile: `atx_permits`)

Use this workflow when running or deploying against **Google BigQuery** (`atx-permits-dw-prod`, location `US`) — the automated nightly cloud pipeline powering **Looker Studio** and **GitHub Pages** at **\$0.00/month**.

> Prefer an offline workflow with full `MERGE` DML and local SCD Type 2 snapshots? Use **[Flow 2: Local DuckDB Pipeline](flow_duckdb.md)** instead.

---

## Architecture & Flow

```mermaid
flowchart TD
    subgraph Sources["1. Public APIs & Files"]
        S1["Austin Permits - Socrata 3syk-w9eu"]
        S2["Austin Zoning Cases - Socrata edir-dcnf"]
        S3["TxDOT AADT - ArcGIS REST"]
        S4["US Census 2022 ZBP"]
    end

    subgraph Ingest["2. Python Parquet Batch Loaders (No target=duckdb)"]
        I1["ingest/load_permits.py -> WRITE_APPEND incremental"]
        I2["ingest/load_enrichments.py -> WRITE_TRUNCATE nightly"]
    end

    subgraph BQ["3. Google BigQuery - atx-permits-dw-prod (Sandbox DDL-Only)"]
        RAW["raw.* (DAY _ingested_at partitioned)"]
        STG["dbt/ -> staging.* or dev_sandbox (MONTH issue_date partitioned DDL)"]
        MRT["dbt/ -> marts.* or dev_sandbox (Pre-aggregated <10 MB DDL)"]
    end

    subgraph BI["4. Cloud BI Outputs"]
        LS["Looker Studio (Live BigQuery)"]
        PAGES["export_marts.py --target prod -> GitHub Pages"]
    end

    S1 --> I1 --> RAW
    S2 --> I2 --> RAW
    S3 --> I2
    S4 --> I2
    RAW --> STG --> MRT
    MRT --> LS
    MRT --> PAGES
```

---

## Key Characteristics

- **dbt Project & Profile:** `dbt/` using profile `atx_permits` ([dbt/profiles.yml.example](../dbt/profiles.yml.example)).
- **SQL Dialect:** 100% **BigQuery Standard SQL** (`DATE_DIFF`, `REGEXP_EXTRACT`, `COUNTIF`, `APPROX_QUANTILES`, `ST_DISTANCE(ST_GEOGPOINT(...))`).
- **BigQuery Sandbox Guardrails:**
  - All dbt models materialize as `table` (`CREATE OR REPLACE TABLE` DDL) — **zero DML** (`MERGE`/`UPDATE`/`DELETE`) inside `dbt/`.
  - All ingestion scripts write local Snappy Parquet and use `bigquery.Client().load_table_from_file()` (free batch loads, zero `insertAll`).
  - Per-query caps: `maximum_bytes_billed: 5368709120` (5 GiB) in `dbt/profiles.yml.example` and `100 MB` in `dashboard/scripts/export_marts.py`.
- **Environment Isolation ([dbt/macros/generate_schema_name.sql](../dbt/macros/generate_schema_name.sql)):**
  - `--target dev` → writes everything into `atx-permits-dw-prod.dev_sandbox` (or `$DBT_DATASET`).
  - `--target prod` → writes to `atx-permits-dw-prod.staging` and `atx-permits-dw-prod.marts`.

---

## Step-by-Step Commands (BigQuery Flow)

### 1. Authenticate Google Cloud SDK
```bash
gcloud auth application-default login
gcloud config set project atx-permits-dw-prod
```

### 2. Ingest Raw Data into BigQuery (`raw.*`)
```bash
# Optional dry-run (no BigQuery writes)
uv run ingest/load_permits.py --dry-run --max-pages 1 --page-size 100

# Incremental permit load (auto-resolves BigQuery high watermark on issue_date/statusdate)
uv run ingest/load_permits.py

# Or initial full historical backfill (~2.39M rows)
uv run ingest/load_permits.py --full-refresh

# Load TxDOT AADT, Austin Zoning Cases, and US Census 2022 ZBP
uv run ingest/load_enrichments.py
```

### 3. Build & Test BigQuery Models (`dbt/`)
```bash
cp dbt/profiles.yml.example dbt/profiles.yml
cd dbt

# Offline syntax/DAG verification (no GCP credentials required)
uvx --from dbt-core --with dbt-bigquery dbt parse --no-partial-parse --profiles-dir . --target prod

# Isolated dev sandbox build
uvx --from dbt-core --with dbt-bigquery dbt build --profiles-dir . --target dev

# Production build (staging + marts)
uvx --from dbt-core --with dbt-bigquery dbt source freshness --profiles-dir . --target prod
uvx --from dbt-core --with dbt-bigquery dbt build --profiles-dir . --target prod
```

### 4. Clone Prod → Dev Sandbox & Clean Up (Optional)
```bash
# Dry-run or clone prod datasets into an isolated dev dataset
uv run scripts/bq_clone_env.py clone --target-dataset dev_sandbox --dry-run

# Clean up cloned tables when finished (refuses raw/staging/marts/snapshots)
uv run scripts/bq_clone_env.py cleanup --target-dataset dev_sandbox --keep-dataset
```

### 5. Export BigQuery Marts & Preview Dashboard
```bash
uv run dashboard/scripts/export_marts.py --target prod   # or --target dev
cd dashboard && npm install && npm run dev              # http://localhost:5173
```

---

## Automated Cloud Schedule

- **[nightly_pipeline.yml](../.github/workflows/nightly_pipeline.yml):** Runs at `07:00 UTC` daily (`load_permits.py` + `load_enrichments.py` + `dbt build --target prod`, plus the zero-DML Parquet batch sync from DuckDB snapshots).
- **[deploy_pages.yml](../.github/workflows/deploy_pages.yml):** Runs automatically when `nightly_pipeline.yml` succeeds, exporting `marts` from BigQuery and publishing to **GitHub Pages**.
