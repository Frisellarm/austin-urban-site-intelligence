---
name: pipeline-runbook
description: >-
  Project-specific verification and execution runbook for the Austin Urban Growth & Site
  Intelligence Engine (Socrata/TxDOT/Census ingestion, dbt BigQuery dev_sandbox/prod builds,
  and Tremor dashboard export/build). Use when validating changes or running the pipeline locally.
---

# Austin Urban Growth & Site Intelligence Runbook

## 1. Ingestion Verification (No BigQuery Write)

```bash
uv run ingest/load_permits.py --dry-run --max-pages 1 --page-size 100
uv run ingest/load_enrichments.py --dry-run
```

Confirm HTTP `200 OK` responses and expected row counts (~`19,264` TxDOT AADT segments, ~`6,978` zoning cases, `135` Census ZBP ZIPs).

## 2. Local DuckDB Flow (`dbt_duckdb/`, `atx_permits_duckdb` profile)

```bash
uv run ingest/load_permits.py --target duckdb --lookback-days 30
uv run ingest/load_enrichments.py --target duckdb
cd dbt_duckdb
uvx --from dbt-core --with dbt-duckdb dbt source freshness --profiles-dir . --target local
uvx --from dbt-core --with dbt-duckdb dbt build --profiles-dir . --target local
```

## 3. BigQuery Flow (`dbt/`, `atx_permits` profile)

```bash
cd dbt
uvx --from dbt-core --with dbt-bigquery dbt parse --no-partial-parse --profiles-dir . --target prod
uvx --from dbt-core --with dbt-bigquery dbt ls --profiles-dir . --target prod
```

When GCP Application Default Credentials are active (`gcloud auth application-default login`), run against the isolated sandbox:

```bash
uvx --from dbt-core --with dbt-bigquery dbt build --profiles-dir . --target dev
```

## 4. Tremor Dashboard Export & Static Build

```bash
uv run dashboard/scripts/export_marts.py --target local   # or --target prod / --target dev
cd dashboard
npm run build
```

Verify `tsc --noEmit` and `vite build` exit `0` without committing `dashboard/public/data/*.json`.
