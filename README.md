# Austin Permitting & Growth Bottleneck Engine

An end-to-end, **$0.00/month** cloud analytics engineering pipeline tracking municipal construction permit volume, review/approval latency, permitted valuation, square footage, and housing unit growth across Austin ZIP codes and City Council districts.

> **Live Looker Studio Report:** [Austin Permitting & EV Park Growth Dashboard](https://datastudio.google.com/u/0/reporting/3ba31501-9e53-4deb-b5f4-e493ceb8ccdf/page/p_r6qlawk49d) (backed by `atx-permits-dw-prod.marts.*`)

## Architecture

```
City of Austin Open Data (Socrata 3syk-w9eu)
   │  Paginated SODA JSON API ($limit=50000, $order=:id)
   ▼
ingest/load_permits.py (uv + PEP 723, httpx + PyArrow)
   │  Streams to Snappy Parquet -> BigQuery batch load (free, no insertAll)
   ▼
BigQuery: atx-permits-dw-prod.raw.austin_issued_permits
   │  Partitioned by DAY(_ingested_at), clustered by (permit_number, issue_date)
   ▼
dbt: stg_austin_permits (incremental merge)
   │  Writes to `staging` (prod) or `benny_dev` (dev)
   │  Partitioned by MONTH(issue_date), clustered by (original_zip, permit_class_mapped, permit_type)
   ▼
dbt: mart_zip_permit_velocity (table)
   │  Writes to `marts` (prod) or `benny_dev` (dev)
   │  Monthly + rolling 90-day (~3-month) latency, valuation & housing metrics (<10 MB)
   ▼
Public BI (Looker Studio / Evidence.dev)
```

## $0.00/Month Free-Tier Cost Controls

Designed to operate strictly within BigQuery's Always-Free Tier (**10 GiB** active storage/month, **1 TiB** query processing/month) and custom daily quotas (**25 GiB/day** project-wide, **10 GiB/day** per user):

1. **Batch Loads Only:** `ingest/load_permits.py` streams pages into local Snappy Parquet and calls `bigquery.Client().load_table_from_file()`. BigQuery batch loads from files are free; streaming inserts (`insertAll`) are never used.
2. **Incremental Ingestion & Partition Pruning:** Nightly runs extract only rows where `issue_date` or `statusdate` falls within the incremental watermark window (skipping Socrata `:updated_at` because City of Austin resets `:updated_at` across all ~2.4M rows on republish). `raw.austin_issued_permits` is partitioned by `DAY(_ingested_at)`, so `stg_austin_permits` scans only the last 15 days of ingested partitions during incremental `merge` runs.
3. **Month Partitioning + Clustering:** `stg_austin_permits` partitions `issue_date` by `MONTH` (supporting historical permits back to 1921 without exceeding BigQuery's 10,000-partition limit) and clusters by `original_zip`, `permit_class_mapped`, and `permit_type`.
4. **Per-Query Byte Caps:** `dbt/profiles.yml.example` enforces `maximum_bytes_billed: 5368709120` (5 GiB) per query.
5. **Lightweight BI Marts:** `mart_zip_permit_velocity` pre-aggregates ~2.4M permits down to monthly `(issue_month, original_zip, council_district, permit_class_mapped)` slices (~a few MBs) so dashboards never scan `raw` or `staging`.
6. **Zero-Cost Compute:** Orchestrated via GitHub Actions cron on `ubuntu-latest` (free for public repositories).

## Repository Structure

```text
.
├── .github/workflows/nightly_pipeline.yml  # Nightly cron + manual full-refresh workflow
├── ingest/
│   ├── config.yml                          # Declarative Socrata, BQ, enrichment & watermark config
│   ├── load_permits.py                     # PEP 723 uv script: Socrata permits -> Parquet -> BigQuery
│   └── load_enrichments.py                 # PEP 723 uv script: TxDOT AADT, Zoning Cases & Census ZBP
├── dbt/
│   ├── dbt_project.yml
│   ├── profiles.yml.example                # Copy to dbt/profiles.yml for local runs
│   ├── macros/
│   │   └── generate_schema_name.sql        # Routes prod -> staging/marts, dev -> benny_dev
│   └── models/
│       ├── staging/
│       │   ├── sources.yml                 # raw.austin_issued_permits + enrichment sources
│       │   ├── stg_austin_permits.sql      # Deduplicated, typed, snake_case permits
│       │   ├── stg_austin_txdot_aadt.sql   # Cleaned TxDOT AADT traffic corridors
│       │   ├── stg_austin_zoning_cases.sql # Cleaned City of Austin zoning/rezoning cases
│       │   ├── stg_austin_census_zbp.sql   # Cleaned Census 2022 ZIP Business Patterns
│       │   ├── schema.yml                  # Schema tests & full column descriptions
│       │   └── stg_austin_permits_test.yml # dbt unit tests
│       └── marts/
│           ├── mart_zip_permit_velocity.sql          # Monthly & rolling 90d permit velocity mart
│           ├── mart_zip_business_growth.sql          # ZIP-level commercial expansion scorecard
│           ├── mart_ev_park_site_opportunities.sql   # ~1.1 km grid EV park site ranking mart
│           ├── schema.yml                            # Mart schema tests & full column descriptions
│           ├── mart_zip_permit_velocity_test.yml
│           ├── mart_zip_business_growth_test.yml
│           └── mart_ev_park_site_opportunities_test.yml
├── dashboard/
│   ├── scripts/
│   │   └── export_marts.py                 # Exports BigQuery marts -> static JSON (100 MB cap)
│   ├── public/data/                        # Exported mart JSON snapshots (or sample preview)
│   ├── src/
│   │   ├── App.tsx                         # Tremor two-tab cross-filtered analytics dashboard
│   │   └── components/AustinMap.tsx        # Keyless OpenStreetMap Leaflet map component
│   └── package.json
└── README.md
```

## Local Setup

### Prerequisites
- [`uv`](https://docs.astral.sh/uv/) installed (`uv --version`)
- Google Cloud SDK (`gcloud`) authenticated with Application Default Credentials:
  ```bash
  gcloud auth application-default login
  gcloud config set project atx-permits-dw-prod
  ```
- Optional: Socrata App Token (`SOCRATA_APP_TOKEN`) to prevent API throttling during full backfills.

### 1. Test Socrata Extraction Locally (No BigQuery Write)

```bash
uv run ingest/load_permits.py --dry-run --max-pages 1 --page-size 1000 --output-parquet /tmp/sample_permits.parquet
```

### 2. Run Ingestion Against BigQuery

Settings live in `ingest/config.yml` (Socrata endpoint, `$select` fields, BigQuery target, and watermark policy). Every loaded row includes bronze watermark/lineage columns (`socrata_updated_at`, `_ingested_at`, `_batch_id`, `_load_mode`), and incremental runs automatically query `GREATEST(MAX(issue_date), MAX(statusdate))` from `raw.austin_issued_permits` (with a 7-day safety overlap and 14-day fallback).

```bash
# Initial historical backfill (~2.4M rows, truncates raw.austin_issued_permits)
export SOCRATA_APP_TOKEN="your_socrata_app_token"
uv run ingest/load_permits.py --full-refresh

# Stateful incremental mode (uses BigQuery high watermark in ingest/config.yml)
uv run ingest/load_permits.py

# Replay / batch-update a specific historical window
uv run ingest/load_permits.py --since 2026-10-01 --until 2026-11-01

# Load TxDOT AADT traffic, Austin Zoning Cases, and Census 2022 Business Patterns
uv run ingest/load_enrichments.py
```

### 3. Run dbt (`benny_dev` sandbox vs. `prod`)

Copy the example profile and keep `dbt/profiles.yml` untracked (it is listed in `.gitignore`):

```bash
cp dbt/profiles.yml.example dbt/profiles.yml
```

Run against the isolated developer sandbox (`benny_dev`):

```bash
cd dbt
uvx --from dbt-core --with dbt-bigquery dbt compile --target dev
uvx --from dbt-core --with dbt-bigquery dbt build --target dev
```

Run against production (`staging` and `marts`):

```bash
cd dbt
uvx --from dbt-core --with dbt-bigquery dbt source freshness --target prod
uvx --from dbt-core --with dbt-bigquery dbt build --target prod
```

> **Note:** `macros/generate_schema_name.sql` routes `prod` models directly into `staging` and `marts`, while `dev` writes all models into `benny_dev` so collaborator experiments never affect production tables.

### 4. Run the Local Tremor Dashboard

The `dashboard/` app (`React 18` + `Tremor` + `Leaflet` over keyless OpenStreetMap tiles) reads static JSON exports from `dashboard/public/data/` so UI interactions incur **$0** BigQuery scans.

```bash
# 1. Export live BigQuery marts into dashboard/public/data/ (requires gcloud ADC or SA key)
uv run dashboard/scripts/export_marts.py --target prod   # or --target dev for benny_dev

# 2. Install frontend dependencies (first time only) and start Vite locally
cd dashboard
npm install
npm run dev
```

Open **`http://localhost:5173`** in your browser to explore both tabs:
- **EV Park Site Finder:** Top KPIs, interactive ~1.1 km grid Leaflet map, ZIP cross-filter summary table, and searchable site-level detail table.
- **Permitting Bottlenecks & Growth:** Monthly velocity/latency chart, Council District cross-filter table, ZIP latency map, and ZIP business expansion table.

To verify or preview the production static bundle locally:

```bash
cd dashboard
npm run build
npm run preview   # serves dist/ at http://localhost:4173
```

### 5. Looker Studio Report

- **Report URL:** [Austin Permitting & Growth Bottleneck Engine (Looker Studio)](https://datastudio.google.com/u/0/reporting/3ba31501-9e53-4deb-b5f4-e493ceb8ccdf/page/p_r6qlawk49d)
- **BigQuery Data Sources (`marts` dataset):**
  - `atx-permits-dw-prod.marts.mart_ev_park_site_opportunities` (EV Park grid candidates & scores)
  - `atx-permits-dw-prod.marts.mart_zip_business_growth` (ZIP choropleth, latency, zoning, traffic & Census ZBP)
  - `atx-permits-dw-prod.marts.mart_zip_permit_velocity` (Monthly & rolling 90-day permit velocity trends)

## Hosting Options ($0.00/month)

| Host | Works with **Private** Repo? | Cost | Notes |
| --- | --- | --- | --- |
| **GitHub Pages** | **No** on GitHub Free (requires **GitHub Pro**, $4/mo; public repos are free) | $0 (public repo) / $4/mo (private repo) | Even on GitHub Pro, the published site URL is public (true private auth requires GitHub Enterprise). |
| **Cloudflare Pages** | **Yes** | **$0/month** | Builds `dashboard/` (`npm run build`, output `dist`) directly from a private GitHub repo; optional Cloudflare Access login gate available free. |
| **Netlify (Starter)** | **Yes** | **$0/month** | Builds `dashboard/` (`dist`) directly from a private GitHub repo. |

> **Tip:** All secrets stay in GitHub Environment Secrets (never committed to Git). If you make this repository **public**, both **GitHub Pages** and **GitHub Actions** minutes become 100% free; if you keep it **private**, use **Cloudflare Pages** or **Netlify** for $0/month static hosting.

## GitHub Actions Configuration

In your GitHub repository **Settings → Environments**, configure `prod` (and optionally `dev`):

| Scope | Name | `prod` Value | `dev` Value |
| --- | --- | --- | --- |
| **Secret** | `GCP_SA_KEY` | JSON key for `github-dbt-runner@atx-permits-dw-prod.iam.gserviceaccount.com` | Dev SA JSON key |
| **Secret** | `SOCRATA_APP_TOKEN` | City of Austin Socrata App Token | City of Austin Socrata App Token |
| **Variable** | `GCP_PROJECT_ID` | `atx-permits-dw-prod` | `atx-permits-dw-prod` (or dev project) |
| **Variable** | `BQ_RAW_DATASET` | `raw` | `benny_dev` |
| **Variable** | `BQ_RAW_TABLE` | `austin_issued_permits` | `austin_issued_permits` |
| **Variable** | `DBT_TARGET` | `prod` | `dev` |
| **Variable** | `DBT_DATASET` | `staging` | `benny_dev` |

For initial seeding after pushing to GitHub, trigger **Actions → Austin Permits Nightly Pipeline → Run workflow** with `environment: prod` and `full_refresh: true`. Subsequent nightly runs execute incrementally against `prod` at `07:00 UTC`.
