# Austin Urban Growth & Site Intelligence Engine

An end-to-end, **$0.00/month** analytics engineering pipeline that ingests **2.39M+ City of Austin construction permits** and enriches them with **TxDOT traffic counts**, **municipal zoning cases**, and **US Census business patterns** to track permitting bottlenecks and pinpoint high-opportunity locations for **commercial expansion and EV charging parks**.

### Live Dashboards

- **Looker Studio (Live BigQuery):** [Austin Urban Growth & Site Intelligence Report](https://datastudio.google.com/u/0/reporting/3ba31501-9e53-4deb-b5f4-e493ceb8ccdf/page/p_r6qlawk49d)
- **Tremor + Leaflet Web App (GitHub Pages):** `https://frisellarm.github.io/austin-urban-site-intelligence/` *(custom React/Tailwind UI with bidirectional cross-filtering and Census ZCTA ZIP boundaries)*

---

## Objective & Core Questions Answered

1. **Where are municipal permitting bottlenecks?** Measure approval latency (`DATE_DIFF(issue_date, applied_date, DAY)`), rolling 90-day velocity, and valuation growth by Austin ZIP code and City Council district.
2. **Where are up-and-coming business corridors?** Combine recent commercial finish-outs/remodels (`C-1001`, `C-1000`, `Sign Permit`), housing unit growth, and active commercial/mixed-use rezonings (`edir-dcnf`).
3. **Where should new EV charging parks be placed?** Score ~1.1 km Austin spatial grid cells that sit **250m–1,800m off major TxDOT corridors** (`>= 25,000` AADT) with nearby dining/fitness amenities — capturing commuter traffic without sitting inside highway congestion.

---

## Architecture at a Glance

```text
Socrata (Permits 3syk-w9eu + Zoning edir-dcnf) + TxDOT AADT + US Census ZBP
   │  uv (PEP 723) -> Snappy Parquet -> BigQuery batch loads ($0, no insertAll)
   ▼
BigQuery `raw`  ──▶  dbt `staging` (deduped, snake_case)  ──▶  dbt `marts` (<10 MB)
                                                                 │
                     ┌───────────────────────────────────────────┴──────────────────┐
                     ▼                                                              ▼
              Looker Studio                                              Tremor + Leaflet App
         (live BigQuery marts)                                    (static JSON export -> GitHub Pages)
```

---

## Key Engineering Highlights

- **Strict $0.00/month Cloud Footprint:** BigQuery batch Parquet loads only, `MONTH(issue_date)` + `DAY(_ingested_at)` partitioning, per-query byte caps, and GitHub Actions serverless cron (`07:00 UTC`).
- **Real-World Incremental Watermarking:** Filters Socrata on `issue_date` + `statusdate` (~12k rows/14d instead of all 2.39M rows, since Austin's Socrata ETL resets `:updated_at` across the whole dataset on republish).
- **Production Data Quality:** `stg_austin_permits` isolates ~860 inverted source dates, enforces `snake_case`, persists BigQuery column descriptions (`persist_docs`), and runs **22 schema tests + 4 dbt unit tests**.
- **Isolated Environments:** `dev` targets `dev_sandbox` (overridable via `DBT_DATASET`); `prod` routes directly to `raw`, `staging`, and `marts`.

---

## Documentation (`docs/`)

Detailed context on why each component and design decision was chosen lives in [`docs/`](docs/):

| Guide | What It Covers |
| --- | --- |
| [System Architecture & Tech Choices](docs/architecture.md) | Stack rationale (`uv` vs. Meltano, BigQuery partitioning, Tremor vs. Looker Studio) and $0/mo cost guardrails |
| [Ingestion & Enrichments](docs/ingestion_and_enrichments.md) | Socrata `:updated_at` vs. `issue_date`/`statusdate` findings, bronze watermarks, TxDOT AADT, Zoning, and Census ZBP |
| [dbt Modeling & BI Layer](docs/modeling_and_bi.md) | Staging cleaning rules, mart schemas, EV Park scoring formula, tests, and dual BI architecture |
| [Entity Relationship Diagram (ERD)](docs/erd.md) | Mermaid lineage & full `staging` / `marts` ERD with primary/foreign keys and spatial joins |
| [Setup, Operations & Contributing](docs/setup_and_operations.md) | Local `dev_sandbox`/`prod` commands, branch prefixes, PR checklist, and GitHub Pages |
| [AI Coding Harness](AGENTS.md) | Unified repo rules & [workspace runbook skill](.agents/skills/pipeline-runbook/SKILL.md) for AI agents |

---

## Quickstart (Local)

```bash
# 1. Dry-run Socrata permit ingestion (reads SOCRATA_APP_TOKEN from .env if present)
uv run ingest/load_permits.py --dry-run --max-pages 1 --page-size 100

# 2. Export live BigQuery marts & run the local Tremor dashboard (requires gcloud ADC)
uv run dashboard/scripts/export_marts.py --target prod
cd dashboard && npm install && npm run dev   # http://localhost:5173
```

See [docs/setup_and_operations.md](docs/setup_and_operations.md) for full `dbt build` and GitHub Actions deployment instructions.
