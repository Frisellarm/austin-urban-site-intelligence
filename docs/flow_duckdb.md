# Flow 2: Local DuckDB Pipeline (`dbt_duckdb/`, Profile: `atx_permits_duckdb`)

Use this workflow when developing, testing, or running **100% locally in DuckDB** (`dbt_duckdb/local_warehouse.duckdb`). Because DuckDB has no Sandbox DML restriction, this flow runs the **complete end-to-end lifecycle including `MERGE` SCD Type 2 snapshots and 14-day field-level change audits** with zero GCP credentials or cloud billing.

> Looking for the production cloud BigQuery DDL pipeline? See **[Flow 1: BigQuery Cloud Pipeline](flow_bigquery.md)**.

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

    subgraph Ingest["2. Python -> DuckDB Loaders (--target duckdb)"]
        I1["load_permits.py --target duckdb (Watermark Append)"]
        I2["load_enrichments.py --target duckdb"]
        DL["ingest/duckdb_loader.py"]
    end

    subgraph DUCK["3. dbt_duckdb/local_warehouse.duckdb (Full DML Enabled)"]
        RAW["raw.* (local Parquet load)"]
        STG["staging.* (Native DuckDB SQL)"]
        SNAP["snapshots.yml (MERGE SCD Type 2 History)"]
        MRT["marts.* + snapshot_changes (14d Audit Log & Health)"]
    end

    subgraph Dev["4. Dev Clone & UI"]
        CLONE["scripts/duckdb_clone_env.py -> dev_sandbox.duckdb"]
        UI["export_marts.py --target local -> Tremor UI"]
        SYNC["Optional: sync_duckdb_to_bigquery.py (Parquet Batch Push)"]
    end

    S1 --> I1 --> DL --> RAW
    S2 --> I2 --> DL
    S3 --> I2
    S4 --> I2
    RAW --> STG --> SNAP --> MRT
    STG --> MRT
    DUCK -.->|"Clone & Cleanup"| CLONE
    MRT --> UI
    SNAP & MRT -.->|"Zero-DML Parquet Batch Load"| SYNC
```

---

## Key Characteristics

- **dbt Project & Profile:** `dbt_duckdb/` using profile `atx_permits_duckdb` ([dbt_duckdb/profiles.yml.example](../dbt_duckdb/profiles.yml.example)).
- **SQL Dialect:** 100% **native DuckDB SQL** (`DATEDIFF`, `COUNT(*) FILTER`, `QUANTILE_CONT`, `MODE`, `STRFTIME`, Haversine distance) — copy-pasteable directly into DuckDB CLI with zero BigQuery dialect wrappers.
- **Full DML & YAML Snapshots ([dbt_duckdb/snapshots/snapshots.yml](../dbt_duckdb/snapshots/snapshots.yml)):**
  - `snap_austin_zoning_cases` (`unique_key: folder_rsn`, `strategy: check`, `hard_deletes: invalidate`)
  - `snap_austin_permits` (`unique_key: permit_number`, via slim ephemeral input `eph_austin_permits_snapshot_src` excluding `description`, `hard_deletes: ignore`)
  - `snap_austin_txdot_aadt` (`unique_key: object_id`, `strategy: check`, `hard_deletes: invalidate`)
- **Reusable Change-Audit Macro ([dbt_duckdb/macros/snapshot_changes.sql](../dbt_duckdb/macros/snapshot_changes.sql)):** Wraps `LAG()` + `CONCAT_WS` to emit `prev_<col>`, `new_<col>`, `changed_fields`, and `change_summary` across any snapshot table, powering `mart_snapshot_audit_log_14d`, `mart_snapshot_health`, `mart_zoning_change_log`, and `mart_permit_change_log`.

---

## Step-by-Step Commands (DuckDB Flow)

### 1. Ingest Data into `dbt_duckdb/local_warehouse.duckdb` (`raw.*`)
```bash
# Extract trailing 30d permits + append incrementally on subsequent runs
uv run ingest/load_permits.py --target duckdb --lookback-days 30

# Or extract full historical permits locally (takes longer on first load)
# uv run ingest/load_permits.py --target duckdb --full-refresh

# Load TxDOT AADT, Austin Zoning Cases, and US Census 2022 ZBP
uv run ingest/load_enrichments.py --target duckdb
```

### 2. Run Staging, YAML Snapshots (`MERGE`), Marts & Tests (`dbt_duckdb/`)
```bash
cp dbt_duckdb/profiles.yml.example dbt_duckdb/profiles.yml
cd dbt_duckdb

# Check raw source freshness & build everything (models, snapshots, 77 data tests, 5 unit tests)
uvx --from dbt-core --with dbt-duckdb dbt source freshness --profiles-dir . --target local
uvx --from dbt-core --with dbt-duckdb dbt build --profiles-dir . --target local
```

### 3. Clone Locally for Isolated Testing & Clean Up ([scripts/duckdb_clone_env.py](../scripts/duckdb_clone_env.py))
```bash
# Clone local_warehouse.duckdb -> dev_sandbox.duckdb (instant file copy)
uv run scripts/duckdb_clone_env.py clone

# Run dbt build against the cloned dev database (PowerShell example)
$env:DUCKDB_PATH = (Resolve-Path dbt_duckdb\dev_sandbox.duckdb).Path
cd dbt_duckdb && uvx --from dbt-core --with dbt-duckdb dbt build --profiles-dir . --target local && cd ..
Remove-Item Env:\DUCKDB_PATH

# Delete the clone when done (refuses to touch local_warehouse.duckdb)
uv run scripts/duckdb_clone_env.py cleanup
```

### 4. Launch the Tremor Dashboard from Local DuckDB (Includes 14d Audit Tab)
```bash
uv run dashboard/scripts/export_marts.py --target local
cd dashboard && npm install && npm run dev   # http://localhost:5173
```

### 5. Optional: Batch-Load DuckDB Snapshots & Audit Log into BigQuery (Zero DML)
```bash
# Pushes mart_snapshot_audit_log_14d, mart_snapshot_health, change logs, and snapshots.snap_*
uv run scripts/sync_duckdb_to_bigquery.py push --bq-target prod --include-snapshots
```

---

## Automated PR CI Verification

Every Pull Request to `main` runs **[ci_clone_prod_to_dev.yml](../.github/workflows/ci_clone_prod_to_dev.yml)** (`duckdb-clone-dml-ci`), which automatically bootstraps a DuckDB baseline, clones it to `pr_<number>_dev.duckdb`, runs incremental ingestion + full DML `dbt build`, exports marts, builds the Vite UI, and cleans up the clone—requiring **zero GCP secrets**. On PR close/merge, **[ci_cleanup_dev_clone.yml](../.github/workflows/ci_cleanup_dev_clone.yml)** verifies cleanup.
