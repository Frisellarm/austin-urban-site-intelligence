# Setup, Operations & Deployment Guide

## Prerequisites

- [`uv`](https://docs.astral.sh/uv/) (`uv --version`)
- Node.js 20+ & `npm` (for `dashboard/`)
- Optional `.env` in repo root with `SOCRATA_APP_TOKEN=...` (automatically loaded by `python-dotenv`, gitignored).
- *(BigQuery Flow Only)* Google Cloud SDK (`gcloud`) authenticated locally:
  ```bash
  gcloud auth application-default login
  gcloud config set project atx-permits-dw-prod
  ```

---

## Choose Your Local Execution Flow

> For dedicated step-by-step walkthroughs with flowcharts, see **[Flow 1: BigQuery Cloud](flow_bigquery.md)** or **[Flow 2: Local DuckDB](flow_duckdb.md)**.

### Flow A — Local DuckDB (`dbt_duckdb/`, Profile: `atx_permits_duckdb`)

Run the standalone DuckDB pipeline (`ingest` → `dbt_duckdb/local_warehouse.duckdb` `raw` → `staging` → `snapshots` → `marts` → Tremor dashboard) locally with **native DuckDB SQL**, **zero BigQuery calls**, and full `MERGE` DML snapshot history:

```bash
# 1. Extract & load permits + enrichments into dbt_duckdb/local_warehouse.duckdb (raw.*)
uv run ingest/load_permits.py --target duckdb --full-refresh   # or incremental without --full-refresh
uv run ingest/load_enrichments.py --target duckdb

# 2. Run dbt source freshness, staging, YAML snapshots, marts, and tests locally
cp dbt_duckdb/profiles.yml.example dbt_duckdb/profiles.yml
cd dbt_duckdb
uvx --from dbt-core --with dbt-duckdb dbt source freshness --profiles-dir . --target local
uvx --from dbt-core --with dbt-duckdb dbt build --profiles-dir . --target local

# 3. Export local DuckDB marts & launch the Tremor + Leaflet UI
cd ..
uv run dashboard/scripts/export_marts.py --target local
cd dashboard && npm install && npm run dev   # http://localhost:5173
```

---

### Flow B — BigQuery Cloud (`dbt/`, Profile: `atx_permits`)

#### 1. Cloud Ingestion (BigQuery `raw.*`)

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

#### 2. dbt (`dev_sandbox` vs. `prod` on BigQuery)

```bash
cp dbt/profiles.yml.example dbt/profiles.yml
cd dbt

# Isolated dev sandbox (writes to dev_sandbox, or set DBT_DATASET=<your_name>_dev)
uvx --from dbt-core --with dbt-bigquery dbt build --profiles-dir . --target dev

# Production (writes to staging and marts)
uvx --from dbt-core --with dbt-bigquery dbt source freshness --profiles-dir . --target prod
uvx --from dbt-core --with dbt-bigquery dbt build --profiles-dir . --target prod
```

#### 3. Local Tremor Dashboard (from BigQuery)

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
| **Variable** | `BQ_RAW_DATASET` | `raw` | `dev_sandbox` |
| **Variable** | `BQ_RAW_TABLE` | `austin_issued_permits` | `austin_issued_permits` |
| **Variable** | `DBT_TARGET` | `prod` | `dev` |
| **Variable** | `DBT_DATASET` | `staging` | `dev_sandbox` |

### Workflows
1. **[nightly_pipeline.yml](../.github/workflows/nightly_pipeline.yml):** Runs daily at `07:00 UTC` (plus manual `workflow_dispatch` with `environment`, `full_refresh`, `since`, `until`, `skip_enrichments`). In `prod`, also pulls prior `snapshots.*` into DuckDB, runs `dbt_duckdb build` (`MERGE` locally), and pushes updated snapshots + 14-day audit marts back to BigQuery via zero-DML Parquet batch loads ([sync_duckdb_to_bigquery.py](../scripts/sync_duckdb_to_bigquery.py)).
2. **[deploy_pages.yml](../.github/workflows/deploy_pages.yml):** Exports fresh `marts` data from BigQuery into memory on the runner (never committing JSON snapshots to `main`), builds `dashboard/dist`, and deploys to **GitHub Pages** (`https://frisellarm.github.io/austin-urban-site-intelligence/`).
   - **To enable on a public repo ($0/mo):** Make the repo **Public** under **Settings → General → Danger Zone**, then go to **Settings → Pages → Source** and select **GitHub Actions**.
3. **[ci_clone_prod_to_dev.yml](../.github/workflows/ci_clone_prod_to_dev.yml):** Runs on every PR into `main` (and via manual `workflow_dispatch`):
   - **DuckDB DML CI (always on, zero secrets required):** Builds a baseline DuckDB warehouse, clones it to `pr_<number>_dev.duckdb` via [duckdb_clone_env.py](../scripts/duckdb_clone_env.py), runs incremental ingestion + full DML `dbt build` (`snapshots.yml`, 14d audit log, tests), exports marts, builds the Vite dashboard, parses BigQuery `dbt/`, and cleans up the temporary `.duckdb` clone.
   - **Optional BigQuery Clone (auto-skips if unconfigured):** Only runs [bq_clone_env.py](../scripts/bq_clone_env.py) when `GCP_SA_KEY`, `GCP_PROJECT_ID`, and `ENABLE_BQ_PR_CLONE='true'` (or manual `run_bigquery_clone=true`) are set.
4. **[ci_cleanup_dev_clone.yml](../.github/workflows/ci_cleanup_dev_clone.yml):** Triggers automatically when a PR is merged or closed (`pull_request: types: [closed]`) to clean up ephemeral DuckDB clones and (if BigQuery dev env vars/secrets are configured) delete `pr_<number>_dev`, while refusing to touch `local_warehouse.duckdb`, `raw`, `staging`, `marts`, or `snapshots`.

---

## Contributing & Branching Workflow

All improvements should be developed on dedicated feature branches and reviewed via Pull Request before merging into `main`:

### Branch Naming Prefixes

| Prefix | Purpose | Example |
| --- | --- | --- |
| `feat/` | New data sources, dbt models, mart metrics, or dashboard features | `feat/ev-park-scoring` |
| `fix/` | Bug fixes in ingestion, SQL transformations, CI, or UI | `fix/leaflet-tab-resize` |
| `docs/` | Documentation, ERD diagrams, or README updates | `docs/branch-guidelines` |
| `refactor/` | Code or SQL cleanup without changing behavior | `refactor/parquet-batch-helper` |
| `ci/` | GitHub Actions workflows or deployment updates | `ci/pages-auto-deploy` |
| `chore/` | Config, dependency, or `.gitignore` maintenance | `chore/ignore-local-json` |

### Commit & PR Title Prefixes (Conventional Commits)

Prefix every commit message and PR title with `<type>:` (optionally scoped like `feat(duckdb):` or `fix(ci):`) so `git log` stays scannable:

| Commit Prefix | When to Use | Example |
| --- | --- | --- |
| `feat:` | New feature, model, snapshot, or dashboard view | `feat: add 14d snapshot audit log tab` |
| `fix:` | Bug fix in ingestion, SQL, CI, or frontend | `fix(ci): use ci_baseline_prod.duckdb for runner cleanup` |
| `docs:` | Documentation, diagrams, or harness updates | `docs: separate BigQuery and DuckDB flow guides` |
| `refactor:` | Code or SQL restructuring without behavior changes | `refactor: extract shared DuckDB parquet loader` |
| `ci:` | GitHub Actions workflows or deployment config | `ci: add PR DuckDB clone and auto-cleanup workflow` |
| `chore:` | Dependency bumps, `.gitignore`, or maintenance | `chore: ignore local .duckdb warehouse files` |

### Pull Request Checklist

1. **Prefixed branch, commits & PR title:** Use matching branch prefixes (`feat/`, `fix/`, `docs/`, ...) and commit/PR prefixes (`feat:`, `fix:`, `docs:`, `refactor:`, `ci:`, `chore:`).
2. **Clear description:** Summarize **what** changed, **why** it was needed, and any **BigQuery schema or cost impact** (e.g., whether `--full-refresh` is needed on existing tables).
3. **Sandbox / local isolation:** Test BigQuery changes against `dev_sandbox` (`dbt build --target dev`) or run `dbt_duckdb` locally (`dbt build --target local`) before opening a PR.
4. **Verification evidence:** Include outputs from `uv run ingest/load_permits.py --dry-run`, `dbt parse` / `dbt build`, and `npm run build` (if `dashboard/` was touched).
