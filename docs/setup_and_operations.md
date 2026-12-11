# Setup, Operations & Deployment Guide

## Prerequisites

- [`uv`](https://docs.astral.sh/uv/) (`uv --version`)
- Node.js 20+ & `npm` (for `dashboard/`)
- Google Cloud SDK (`gcloud`) authenticated for local BigQuery runs:
  ```bash
  gcloud auth application-default login
  gcloud config set project atx-permits-dw-prod
  ```
- Optional `.env` in repo root with `SOCRATA_APP_TOKEN=...` (automatically loaded by `python-dotenv`, gitignored).

---

## Local Pipeline Execution

### 1. Ingestion

```bash
# Dry-run Socrata permit extraction (no BigQuery write)
uv run ingest/load_permits.py --dry-run --max-pages 1 --page-size 100

# Initial full historical backfill (~2.39M rows -> raw.austin_issued_permits)
uv run ingest/load_permits.py --full-refresh

# Incremental run (auto-resolves BigQuery high watermark on issue_date/statusdate)
uv run ingest/load_permits.py

# Bounded historical replay
uv run ingest/load_permits.py --since 2026-10-01 --until 2026-11-01

# Load TxDOT AADT, Austin Zoning Cases, and Census 2022 ZBP enrichments
uv run ingest/load_enrichments.py
```

### 2. dbt (`benny_dev` Sandbox vs. `prod`)

```bash
cp dbt/profiles.yml.example dbt/profiles.yml
cd dbt

# Isolated dev sandbox (writes to benny_dev)
uvx --from dbt-core --with dbt-bigquery dbt build --profiles-dir . --target dev

# Production (writes to staging and marts)
uvx --from dbt-core --with dbt-bigquery dbt source freshness --profiles-dir . --target prod
uvx --from dbt-core --with dbt-bigquery dbt build --profiles-dir . --target prod
```

### 3. Local Tremor Dashboard

```bash
# Export live BigQuery marts + refresh 49 Austin ZIP GeoJSON polygons
uv run dashboard/scripts/export_marts.py --target prod

cd dashboard
npm install
npm run dev       # http://localhost:5173
# Or preview static production bundle:
npm run build && npm run preview   # http://localhost:4173
```

---

## GitHub Actions & GitHub Pages

### Repository Environment Configuration (`Settings → Environments`)

| Scope | Name | `prod` Value | `dev` Value |
| --- | --- | --- | --- |
| **Secret** | `GCP_SA_KEY` | JSON key for `github-dbt-runner@atx-permits-dw-prod.iam.gserviceaccount.com` | Dev SA JSON key |
| **Secret** | `SOCRATA_APP_TOKEN` | City of Austin Socrata App Token | City of Austin Socrata App Token |
| **Variable** | `GCP_PROJECT_ID` | `atx-permits-dw-prod` | `atx-permits-dw-prod` |
| **Variable** | `BQ_RAW_DATASET` | `raw` | `benny_dev` |
| **Variable** | `BQ_RAW_TABLE` | `austin_issued_permits` | `austin_issued_permits` |
| **Variable** | `DBT_TARGET` | `prod` | `dev` |
| **Variable** | `DBT_DATASET` | `staging` | `benny_dev` |

### Workflows
1. **[nightly_pipeline.yml](../.github/workflows/nightly_pipeline.yml):** Runs daily at `07:00 UTC` (plus manual `workflow_dispatch` with `environment`, `full_refresh`, `since`, `until`, `skip_enrichments`).
2. **[deploy_pages.yml](../.github/workflows/deploy_pages.yml):** Exports fresh `marts` data from BigQuery into memory on the runner (never committing JSON snapshots to `main`), builds `dashboard/dist`, and deploys to **GitHub Pages** (`https://frisellarm.github.io/austin-urban-site-intelligence/`).
   - **To enable on a public repo ($0/mo):** Make the repo **Public** under **Settings → General → Danger Zone**, then go to **Settings → Pages → Source** and select **GitHub Actions**.
