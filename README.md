# Austin Urban Growth & Site Intelligence Engine

An end-to-end, **$0.00/month** analytics engineering pipeline built to monitor **incoming City of Austin construction permits**—tracking what is being built across town, where development and permitting bottlenecks occur, and how that growth should influence **business expansion decisions**. Enriched with **TxDOT traffic counts**, **municipal zoning cases**, and **US Census business patterns**, we apply this intelligence to **site EV superchargers** in high-opportunity, underserved locations.

### Live Dashboards

- **Looker Studio (Live BigQuery):** [Austin Urban Growth & Site Intelligence Report](https://datastudio.google.com/u/0/reporting/3ba31501-9e53-4deb-b5f4-e493ceb8ccdf/page/p_r6qlawk49d)
- **Tremor + Leaflet Web App (GitHub Pages):** `https://frisellarm.github.io/austin-urban-site-intelligence/` *(custom React/Tailwind UI with bidirectional cross-filtering, Census ZCTA ZIP boundaries, Permit Explorer by Location, and the 14-day Snapshot Audit Log tab)*

---

## Project Scope & Core Questions Answered

**Overall Scope:** Track incoming permits entering Austin (permit types, consolidated scope tags, valuation, review velocity, and status transitions by ZIP and council district) to guide data-driven business siting and expansion decisions.  
**Applied Use Case:** Evaluate where to place new **EV superchargers** by scoring underserved corridors with strong commercial/residential momentum and deducting points where EV charger permits already exist.

1. **What is coming into town by location & ZIP?** Inspect permit types, work classes, cleaned scope tags (`Interior Remodel`, `New Duplex / Condo`, etc.), and status change flags across Austin ZIP codes and Council Districts.
2. **Where are municipal permitting bottlenecks & growth corridors?** Measure approval latency (`DATE_DIFF(issue_date, applied_date, DAY)`), rolling 90-day velocity, commercial finish-outs/remodels (`C-1001`, `C-1000`, `Sign Permit`), housing growth, and active rezonings (`edir-dcnf`).
3. **Where should new EV superchargers be placed?** Score ~1.1 km Austin spatial grid cells **250m–1,800m off major TxDOT corridors** (`>= 25,000` AADT) with dining/fitness amenities and incoming growth—while **deducting `-2.0 pts` per existing EV charger permit (capped at `-10.0 pts`)** so superchargers prioritize underserved areas instead of duplicating existing chargers.

---

## Two Separate Pipeline Flows (Choose Your Engine)

This repository keeps **BigQuery** and **DuckDB** in separate dbt projects, profiles, and native SQL dialects so neither pollutes the other:

| Flow | dbt Project & Profile | SQL & Materialization | Best For | Detailed Guide |
| --- | --- | --- | --- | --- |
| **1. BigQuery Cloud** | `dbt/` (`atx_permits`) | Pure BigQuery SQL (`CREATE OR REPLACE TABLE` DDL, zero DML) | \$0.00/mo Sandbox production warehouse, nightly cron, Looker Studio, GitHub Pages | [docs/flow_bigquery.md](docs/flow_bigquery.md) |
| **2. Local DuckDB** | `dbt_duckdb/` (`atx_permits_duckdb`) | Pure DuckDB SQL + `MERGE` YAML snapshots (`snapshots.yml`) | Offline development, full DML SCD Type 2 history, 14-day audit log, zero-secret PR CI | [docs/flow_duckdb.md](docs/flow_duckdb.md) |

### Flow 1 — BigQuery Cloud Flow

```mermaid
flowchart LR
    SRC1["Socrata + TxDOT + Census"] --> INGBQ["ingest/*.py (Parquet Batch Load)"]
    INGBQ --> BQRAW["BigQuery raw.*"]
    BQRAW --> DBT["dbt/ (BigQuery DDL)"]
    DBT --> BQMRT["BigQuery marts.*"]
    BQMRT --> LS["Looker Studio"]
    BQMRT -->|"export_marts.py --target prod"| GH["GitHub Pages UI"]
```

### Flow 2 — Local DuckDB Flow (Full DML + Snapshots)

```mermaid
flowchart LR
    SRC2["Socrata + TxDOT + Census"] --> INGDK["ingest/*.py --target duckdb"]
    INGDK --> DKRAW["DuckDB raw.*"]
    DKRAW --> DBTDUCK["dbt_duckdb/ (DuckDB SQL + snapshots.yml)"]
    DBTDUCK --> DKMRT["DuckDB marts.* + 14d Audit"]
    DKMRT -->|"export_marts.py --target local"| LOCALUI["Local Tremor UI"]
    DKMRT -.->|"Optional Parquet Batch Push"| BQSYNC["BigQuery marts & snapshots"]
```

---

## Key Engineering Highlights

- **Strict $0.00/month Cloud Footprint:** BigQuery batch Parquet loads only, `MONTH(issue_date)` + `DAY(_ingested_at)` partitioning, per-query byte caps, and GitHub Actions serverless cron (`07:00 UTC`).
- **Real-World Incremental Watermarking:** Filters Socrata on `issue_date` + `statusdate` (~12k rows/14d instead of all 2.39M rows, since Austin's Socrata ETL resets `:updated_at` across the whole dataset on republish).
- **Production Data Quality:** `stg_austin_permits` isolates ~860 inverted source dates, enforces `snake_case`, persists BigQuery column descriptions (`persist_docs`), and runs **22 schema tests + 4 dbt unit tests**.
- **Two Separate dbt Flows & Profiles:** Cloud `dbt/` (`atx_permits` profile: BigQuery `dev_sandbox` / `prod` DDL-only models) and local `dbt_duckdb/` (`atx_permits_duckdb` profile: native DuckDB SQL + YAML SCD Type 2 snapshots in `dbt_duckdb/snapshots/snapshots.yml` + `snapshot_changes` macro).

---

## Documentation (`docs/`)

Detailed context on why each component and design decision was chosen lives in [`docs/`](docs/):

| Guide | What It Covers |
| --- | --- |
| [Flow 1: BigQuery Cloud](docs/flow_bigquery.md) | End-to-end BigQuery `dbt/` flow (`atx_permits`), Sandbox DDL guardrails, `gcloud` setup, and cloning |
| [Flow 2: Local DuckDB](docs/flow_duckdb.md) | End-to-end DuckDB `dbt_duckdb/` flow (`atx_permits_duckdb`), YAML snapshots, 14d audit log, and local cloning |
| [System Architecture & Tech Choices](docs/architecture.md) | Stack rationale (`uv` vs. Meltano, BigQuery vs. DuckDB separation) and $0/mo cost guardrails |
| [Ingestion & Enrichments](docs/ingestion_and_enrichments.md) | Socrata `:updated_at` vs. `issue_date`/`statusdate` findings, bronze watermarks, TxDOT AADT, Zoning, and Census ZBP |
| [dbt Modeling & BI Layer](docs/modeling_and_bi.md) | Staging cleaning rules, mart schemas, YAML snapshots, `snapshot_changes` macro, and EV Park scoring |
| [Entity Relationship Diagram (ERD)](docs/erd.md) | Mermaid lineage & full `staging` / `marts` ERD with primary/foreign keys and spatial joins |
| [Setup, Operations & Contributing](docs/setup_and_operations.md) | Combined CLI reference, GitHub Actions CI/CD, branch prefixes, and PR checklist |
| [AI Coding Harness](AGENTS.md) | Unified repo rules & [workspace runbook skill](.agents/skills/pipeline-runbook/SKILL.md) for AI agents |

---

## Quickstart (Choose Your Flow)

### Option A — Local DuckDB (Zero GCP Setup, Full DML + Snapshots)
```bash
uv run ingest/load_permits.py --target duckdb --lookback-days 30
uv run ingest/load_enrichments.py --target duckdb
cp dbt_duckdb/profiles.yml.example dbt_duckdb/profiles.yml
cd dbt_duckdb && uvx --from dbt-core --with dbt-duckdb dbt build --profiles-dir . --target local && cd ..
uv run dashboard/scripts/export_marts.py --target local
cd dashboard && npm install && npm run dev   # http://localhost:5173
```

### Option B — BigQuery Cloud (Sandbox DDL, Requires `gcloud` ADC)
```bash
uv run ingest/load_permits.py --dry-run --max-pages 1 --page-size 100
cp dbt/profiles.yml.example dbt/profiles.yml
cd dbt && uvx --from dbt-core --with dbt-bigquery dbt build --profiles-dir . --target dev && cd ..
uv run dashboard/scripts/export_marts.py --target prod
cd dashboard && npm install && npm run dev   # http://localhost:5173
```

See [docs/flow_duckdb.md](docs/flow_duckdb.md), [docs/flow_bigquery.md](docs/flow_bigquery.md), and [docs/setup_and_operations.md](docs/setup_and_operations.md) for full details.
