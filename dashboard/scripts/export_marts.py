# /// script
# requires-python = ">=3.11"
# dependencies = [
#     "duckdb>=1.1.0",
#     "google-cloud-bigquery>=3.25.0",
#     "httpx>=0.27.0",
#     "python-dotenv>=1.0.1",
# ]
# ///
"""Export pre-aggregated mart tables to static JSON for the local Tremor dashboard.

Supports both BigQuery (`--target prod` / `--target dev`) and local DuckDB (`--target local`).
Cost Guardrails ($0.00/mo):
- Queries ONLY the small pre-aggregated `marts` tables (or `dev_sandbox` for --target dev).
- Never scans `raw` or `staging`, and enforces maximum_bytes_billed (100 MB) on BigQuery.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import logging
import os
import sys
from decimal import Decimal
from pathlib import Path
from typing import Any

import duckdb
import httpx
from dotenv import find_dotenv, load_dotenv
from google.api_core.exceptions import NotFound
from google.cloud import bigquery

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ingest.http_retry import request_json_with_retry

try:
    from dashboard.scripts.description_cleaner import enrich_permit_location_row
except ImportError:
    from description_cleaner import enrich_permit_location_row

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%dT%H:%M:%SZ",
)
logger = logging.getLogger("export_marts")

DEFAULT_DUCKDB_PATH = Path(__file__).resolve().parents[2] / "dbt_duckdb" / "local_warehouse.duckdb"

TIGERWEB_ZCTA_URL = (
    "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/"
    "PUMA_TAD_TAZ_UGA_ZCTA/MapServer/1/query"
)

DEFAULT_OUTPUT_DIR = Path(__file__).resolve().parent.parent / "public" / "data"

MART_QUERIES = {
    "ev_park_sites": """
        SELECT
            grid_id,
            grid_latitude,
            grid_longitude,
            primary_zip,
            primary_council_district,
            council_district_label,
            permits_24m,
            permits_90d,
            commercial_permits_24m,
            commercial_finish_out_and_sign_permits_24m,
            ev_charger_permits_24m,
            ev_charger_saturation_penalty,
            new_housing_units_24m,
            commercial_valuation_24m,
            total_new_add_sqft_24m,
            median_commercial_latency_days,
            zoning_cases_within_1500m,
            commercial_mixed_use_rezonings_within_1500m,
            active_zoning_cases_within_1500m,
            nearest_corridor_route,
            nearest_corridor_aadt,
            nearest_corridor_distance_meters,
            max_aadt_within_2km,
            nearest_major_corridor_route,
            nearest_major_corridor_aadt,
            distance_to_major_corridor_meters,
            is_off_highway_stretch_sweet_spot,
            zip_total_establishments,
            zip_restaurants_cafes_est,
            zip_grocery_convenience_est,
            zip_gas_stations_est,
            zip_fitness_recreation_est,
            zip_stretch_and_dine_amenities_est,
            ev_park_opportunity_score,
            site_tier
        FROM {table_prefix}mart_ev_park_site_opportunities{table_suffix}
        ORDER BY ev_park_opportunity_score DESC
    """,
    "zip_business_growth": """
        SELECT
            zip_code,
            city,
            county_name,
            primary_council_district,
            council_district_label,
            centroid_latitude,
            centroid_longitude,
            permits_24m,
            permits_12m,
            commercial_permits_24m,
            commercial_finish_out_and_sign_permits_24m,
            new_housing_units_24m,
            commercial_valuation_24m,
            total_new_add_sqft_24m,
            median_commercial_latency_days,
            total_zoning_cases,
            commercial_mixed_use_rezonings,
            active_zoning_cases,
            max_aadt_within_5km,
            avg_major_corridor_aadt_within_5km,
            total_establishments,
            total_employees,
            restaurants_cafes_est,
            grocery_convenience_est,
            gas_stations_est,
            retail_trade_est,
            fitness_recreation_est,
            stretch_and_dine_amenities_est,
            housing_units_per_100_businesses
        FROM {table_prefix}mart_zip_business_growth{table_suffix}
        ORDER BY commercial_valuation_24m DESC
    """,
    "zip_permit_velocity": """
        SELECT
            velocity_id,
            {issue_month_str_expr} AS issue_month,
            calendar_year,
            original_zip,
            council_district,
            council_district_label,
            permit_class_mapped,
            permits_issued,
            active_permits,
            avg_approval_latency_days,
            median_approval_latency_days,
            p90_approval_latency_days,
            total_job_valuation,
            total_new_add_sqft,
            total_housing_units,
            rolling_90d_permits_issued,
            rolling_90d_avg_approval_latency_days,
            rolling_90d_total_job_valuation,
            rolling_90d_total_housing_units,
            is_trailing_90d_period
        FROM {table_prefix}mart_zip_permit_velocity{table_suffix}
        WHERE issue_month >= {cutoff_date_expr}
        ORDER BY issue_month ASC, original_zip ASC
    """,
}

AUDIT_QUERIES = {
    "audit_log_14d": """
        SELECT
            audit_id,
            dataset_name,
            snapshot_table,
            record_key,
            secondary_label,
            zip_code,
            council_district,
            version_number,
            change_type,
            changed_at,
            {changed_date_str_expr} AS changed_date,
            changed_fields,
            change_summary,
            is_current
        FROM {table_prefix}mart_snapshot_audit_log_14d{table_suffix}
        ORDER BY changed_at DESC
        LIMIT 500
    """,
    "snapshot_health": """
        SELECT
            dataset_name,
            snapshot_table,
            total_versions,
            active_records,
            historical_versions,
            changes_last_14d,
            latest_snapshot_at
        FROM {table_prefix}mart_snapshot_health{table_suffix}
        ORDER BY active_records DESC
    """,
}

OPTIONAL_PERMIT_EXPLORER_QUERIES = {
    "permit_location_summary": """
        SELECT
            location_slice_id,
            original_zip,
            council_district,
            council_district_label,
            centroid_latitude,
            centroid_longitude,
            permit_class_mapped,
            permit_type,
            permit_type_desc,
            work_class,
            permits_24m,
            permits_90d,
            active_permits,
            final_permits,
            expired_or_hold_permits,
            median_approval_latency_days,
            total_job_valuation_24m,
            total_new_add_sqft_24m,
            total_housing_units_24m,
            ev_solar_electrical_count,
            remodel_finish_out_count,
            new_build_addition_count,
            mechanical_plumbing_count,
            distinct_descriptions_count,
            consolidated_descriptions,
            {latest_issue_date_str_expr} AS latest_issue_date
        FROM {table_prefix}mart_permit_location_summary{table_suffix}
        ORDER BY permits_24m DESC, total_job_valuation_24m DESC
    """,
    "permit_zip_changes": """
        SELECT
            zip_change_slice_id,
            original_zip,
            council_district,
            council_district_label,
            permit_class_mapped,
            total_change_events,
            unique_permits_changed,
            changes_last_14d,
            status_changes_count,
            valuation_changes_count,
            expiration_changes_count,
            housing_unit_changes_count,
            net_valuation_delta_usd,
            net_housing_units_delta,
            top_status_transitions,
            consolidated_change_summary,
            latest_changed_at
        FROM {table_prefix}mart_zip_permit_change_summary{table_suffix}
        ORDER BY total_change_events DESC, changes_last_14d DESC
    """,
}

# Lightweight BigQuery fallback over mart_permit_change_log (119 KB) if mart_zip_permit_change_summary
# has not been synced to BigQuery yet.
BQ_PERMIT_ZIP_CHANGES_FALLBACK = """
WITH base_changes AS (
    SELECT
        original_zip,
        council_district,
        COALESCE(permit_class_mapped, 'Other') AS permit_class_mapped,
        permit_number,
        changed_at,
        changed_fields,
        change_summary,
        prev_status_current,
        new_status_current,
        prev_total_job_valuation,
        new_total_job_valuation,
        prev_housing_units,
        new_housing_units
    FROM {table_prefix}mart_permit_change_log{table_suffix}
    WHERE original_zip IS NOT NULL
),
status_transition_counts AS (
    SELECT
        original_zip,
        council_district,
        permit_class_mapped,
        CONCAT(COALESCE(prev_status_current, 'NULL'), ' -> ', COALESCE(new_status_current, 'NULL'), ' (', CAST(COUNT(*) AS STRING), 'x)') AS transition_label,
        COUNT(*) AS transition_cnt
    FROM base_changes
    WHERE prev_status_current IS DISTINCT FROM new_status_current
    GROUP BY 1, 2, 3, prev_status_current, new_status_current
),
top_transitions AS (
    SELECT
        original_zip,
        council_district,
        permit_class_mapped,
        STRING_AGG(transition_label, ' | ' ORDER BY transition_cnt DESC, transition_label ASC LIMIT 4) AS top_status_transitions
    FROM status_transition_counts
    GROUP BY 1, 2, 3
),
recent_diff_highlights AS (
    SELECT
        original_zip,
        council_district,
        permit_class_mapped,
        STRING_AGG(CONCAT(permit_number, ': ', SUBSTR(change_summary, 1, 110)), ' || ' ORDER BY changed_at DESC, permit_number ASC LIMIT 4) AS consolidated_change_summary
    FROM base_changes
    WHERE change_summary IS NOT NULL AND TRIM(change_summary) != ''
    GROUP BY 1, 2, 3
),
agg_changes AS (
    SELECT
        original_zip,
        council_district,
        COALESCE(CONCAT('District ', CAST(council_district AS STRING)), 'Unassigned / ETJ') AS council_district_label,
        permit_class_mapped,
        COUNT(*) AS total_change_events,
        COUNT(DISTINCT permit_number) AS unique_permits_changed,
        COUNTIF(TIMESTAMP(changed_at) >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 14 DAY)) AS changes_last_14d,
        COUNTIF(CONTAINS_SUBSTR(changed_fields, 'status_current')) AS status_changes_count,
        COUNTIF(CONTAINS_SUBSTR(changed_fields, 'total_job_valuation')) AS valuation_changes_count,
        COUNTIF(CONTAINS_SUBSTR(changed_fields, 'expires_date')) AS expiration_changes_count,
        COUNTIF(CONTAINS_SUBSTR(changed_fields, 'housing_units')) AS housing_unit_changes_count,
        ROUND(SUM(COALESCE(new_total_job_valuation, 0.0) - COALESCE(prev_total_job_valuation, 0.0)), 2) AS net_valuation_delta_usd,
        SUM(COALESCE(new_housing_units, 0) - COALESCE(prev_housing_units, 0)) AS net_housing_units_delta,
        MAX(changed_at) AS latest_changed_at
    FROM base_changes
    GROUP BY 1, 2, 3, 4
)
SELECT
    CONCAT(ac.original_zip, '|', COALESCE(CAST(ac.council_district AS STRING), 'UNASSIGNED'), '|', ac.permit_class_mapped) AS zip_change_slice_id,
    ac.original_zip,
    ac.council_district,
    ac.council_district_label,
    ac.permit_class_mapped,
    ac.total_change_events,
    ac.unique_permits_changed,
    ac.changes_last_14d,
    ac.status_changes_count,
    ac.valuation_changes_count,
    ac.expiration_changes_count,
    ac.housing_unit_changes_count,
    ac.net_valuation_delta_usd,
    ac.net_housing_units_delta,
    tt.top_status_transitions,
    rh.consolidated_change_summary,
    ac.latest_changed_at
FROM agg_changes AS ac
LEFT JOIN top_transitions AS tt
    ON ac.original_zip = tt.original_zip
   AND COALESCE(ac.council_district, -1) = COALESCE(tt.council_district, -1)
   AND ac.permit_class_mapped = tt.permit_class_mapped
LEFT JOIN recent_diff_highlights AS rh
    ON ac.original_zip = rh.original_zip
   AND COALESCE(ac.council_district, -1) = COALESCE(rh.council_district, -1)
   AND ac.permit_class_mapped = rh.permit_class_mapped
ORDER BY ac.total_change_events DESC, ac.changes_last_14d DESC
"""


def json_default(obj: Any) -> Any:
    if isinstance(obj, (dt.date, dt.datetime)):
        return obj.isoformat()
    if isinstance(obj, Decimal):
        return int(obj) if obj == obj.to_integral_value() else float(obj)
    raise TypeError(f"Object of type {type(obj)} is not JSON serializable")


def fetch_zip_boundaries(zip_codes: list[str], output_path: Path) -> int:
    """Fetch generalized 2020 ZCTA GeoJSON boundaries from US Census TIGERweb (free, no key)."""
    clean_zips = sorted({z.strip() for z in zip_codes if z and z.strip().isdigit()})
    if not clean_zips:
        return 0

    features: list[dict[str, Any]] = []
    chunk_size = 25
    with httpx.Client(timeout=httpx.Timeout(60.0), follow_redirects=True) as client:
        for idx in range(0, len(clean_zips), chunk_size):
            chunk = clean_zips[idx : idx + chunk_size]
            quoted = ",".join(f"'{z}'" for z in chunk)
            payload = request_json_with_retry(
                client,
                TIGERWEB_ZCTA_URL,
                params={
                    "where": f"ZCTA5 IN ({quoted})",
                    "outFields": "ZCTA5,BASENAME",
                    "outSR": "4326",
                    "geometryPrecision": "4",
                    "maxAllowableOffset": "0.0005",
                    "f": "geojson",
                },
                max_retries=7,
                expected_type=dict,
                logger=logger,
                source_name="Census TIGERweb",
            )
            features.extend(payload.get("features", []))

    geojson = {"type": "FeatureCollection", "features": features}
    output_path.write_text(json.dumps(geojson), encoding="utf-8")
    print(f"Exported {len(features)} ZIP boundary polygons -> {output_path}")
    return len(features)


def main() -> None:
    load_dotenv(find_dotenv(usecwd=True), override=False)
    parser = argparse.ArgumentParser(description="Export BigQuery or local DuckDB marts to JSON for the Tremor dashboard.")
    parser.add_argument("--project-id", default=os.environ.get("GCP_PROJECT_ID", "atx-permits-dw-prod"))
    parser.add_argument("--target", choices=["prod", "dev", "local"], default="prod")
    parser.add_argument(
        "--duckdb-path",
        type=Path,
        default=None,
        help=f"Local DuckDB database path when --target local (default: {DEFAULT_DUCKDB_PATH}).",
    )
    parser.add_argument("--dataset", default=None, help="Override BigQuery dataset or DuckDB schema (defaults to marts for prod/local, dev_sandbox for dev).")
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT_DIR)
    parser.add_argument(
        "--boundaries-only",
        action="store_true",
        help="Only refresh austin_zip_boundaries.geojson using ZIPs already in output-dir JSONs.",
    )
    args = parser.parse_args()

    args.output_dir.mkdir(parents=True, exist_ok=True)
    zip_codes: set[str] = set()

    if args.boundaries_only:
        growth_path = args.output_dir / "zip_business_growth.json"
        ev_path = args.output_dir / "ev_park_sites.json"
        if growth_path.exists():
            zip_codes.update(r["zip_code"] for r in json.loads(growth_path.read_text(encoding="utf-8")) if r.get("zip_code"))
        if ev_path.exists():
            zip_codes.update(r["primary_zip"] for r in json.loads(ev_path.read_text(encoding="utf-8")) if r.get("primary_zip"))
        fetch_zip_boundaries(sorted(zip_codes), args.output_dir / "austin_zip_boundaries.geojson")
        return

    dataset = args.dataset or ("dev_sandbox" if args.target == "dev" else "marts")
    is_local = args.target == "local"

    metadata: dict[str, Any] = {
        "exported_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "project_id": "local_duckdb" if is_local else args.project_id,
        "dataset": dataset,
        "source": "duckdb_local" if is_local else "bigquery_live",
        "counts": {},
    }

    if is_local:
        duckdb_path = args.duckdb_path or Path(os.environ.get("DUCKDB_PATH") or str(DEFAULT_DUCKDB_PATH))
        conn = duckdb.connect(str(duckdb_path), read_only=True)
        table_prefix = f'"{dataset}".'
        table_suffix = ""
        issue_month_str_expr = "STRFTIME(CAST(issue_month AS DATE), '%Y-%m-%d')"
        changed_date_str_expr = "STRFTIME(CAST(changed_date AS DATE), '%Y-%m-%d')"
        latest_issue_date_str_expr = "STRFTIME(CAST(latest_issue_date AS DATE), '%Y-%m-%d')"
        cutoff_date_expr = "CAST(CURRENT_DATE - INTERVAL '36 months' AS DATE)"
    else:
        conn = None
        client = bigquery.Client(project=args.project_id, location="US")
        job_config = bigquery.QueryJobConfig(maximum_bytes_billed=100 * 1024 * 1024)  # 100 MB safety cap
        table_prefix = f"`{args.project_id}.{dataset}."
        table_suffix = "`"
        issue_month_str_expr = "FORMAT_DATE('%Y-%m-%d', issue_month)"
        changed_date_str_expr = "FORMAT_DATE('%Y-%m-%d', changed_date)"
        latest_issue_date_str_expr = "FORMAT_DATE('%Y-%m-%d', latest_issue_date)"
        cutoff_date_expr = "DATE_SUB(CURRENT_DATE(), INTERVAL 36 MONTH)"

    try:
        for name, template in MART_QUERIES.items():
            sql = template.format(
                table_prefix=table_prefix,
                table_suffix=table_suffix,
                issue_month_str_expr=issue_month_str_expr,
                cutoff_date_expr=cutoff_date_expr,
            )
            if conn is not None:
                cur = conn.execute(sql)
                col_names = [desc[0] for desc in cur.description]
                rows = [dict(zip(col_names, row)) for row in cur.fetchall()]
            else:
                rows = [dict(row.items()) for row in client.query(sql, job_config=job_config).result()]
            out_path = args.output_dir / f"{name}.json"
            out_path.write_text(json.dumps(rows, default=json_default), encoding="utf-8")
            metadata["counts"][name] = len(rows)
            for r in rows:
                for key in ("zip_code", "primary_zip", "original_zip"):
                    if r.get(key):
                        zip_codes.add(str(r[key]))
            print(f"Exported {len(rows)} rows -> {out_path}")

        for audit_name, audit_template in AUDIT_QUERIES.items():
            out_path = args.output_dir / f"{audit_name}.json"
            sql = audit_template.format(
                table_prefix=table_prefix,
                table_suffix=table_suffix,
                changed_date_str_expr=changed_date_str_expr,
            )
            if conn is not None:
                cur = conn.execute(sql)
                col_names = [desc[0] for desc in cur.description]
                rows = [dict(zip(col_names, row)) for row in cur.fetchall()]
            else:
                try:
                    rows = [dict(row.items()) for row in client.query(sql, job_config=job_config).result()]
                except NotFound:
                    print(f"Table for {audit_name} not synced to BigQuery yet; emitting empty array.")
                    rows = []
            out_path.write_text(json.dumps(rows, default=json_default), encoding="utf-8")
            metadata["counts"][audit_name] = len(rows)
            print(f"Exported {len(rows)} rows -> {out_path}")

        for opt_name, opt_template in OPTIONAL_PERMIT_EXPLORER_QUERIES.items():
            out_path = args.output_dir / f"{opt_name}.json"
            sql = opt_template.format(
                table_prefix=table_prefix,
                table_suffix=table_suffix,
                latest_issue_date_str_expr=latest_issue_date_str_expr,
            )
            if conn is not None:
                try:
                    cur = conn.execute(sql)
                    col_names = [desc[0] for desc in cur.description]
                    rows = [dict(zip(col_names, row)) for row in cur.fetchall()]
                except duckdb.CatalogException:
                    print(f"DuckDB table for {opt_name} not built yet; emitting empty array.")
                    rows = []
            else:
                try:
                    rows = [dict(row.items()) for row in client.query(sql, job_config=job_config).result()]
                except NotFound:
                    if opt_name == "permit_zip_changes":
                        try:
                            fb_sql = BQ_PERMIT_ZIP_CHANGES_FALLBACK.format(
                                table_prefix=table_prefix,
                                table_suffix=table_suffix,
                            )
                            rows = [dict(row.items()) for row in client.query(fb_sql, job_config=job_config).result()]
                        except NotFound:
                            rows = []
                    else:
                        print(f"Table for {opt_name} not materialized in BigQuery yet; emitting empty array.")
                        rows = []
            if opt_name == "permit_location_summary":
                rows = [enrich_permit_location_row(r) for r in rows]
            out_path.write_text(json.dumps(rows, default=json_default), encoding="utf-8")
            metadata["counts"][opt_name] = len(rows)
            for r in rows:
                if r.get("original_zip"):
                    zip_codes.add(str(r["original_zip"]))
            print(f"Exported {len(rows)} rows -> {out_path}")
    finally:
        if conn is not None:
            conn.close()

    boundary_count = fetch_zip_boundaries(
        sorted(zip_codes),
        args.output_dir / "austin_zip_boundaries.geojson",
    )
    metadata["counts"]["zip_boundaries"] = boundary_count

    (args.output_dir / "metadata.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    print(f"Done. Metadata written to {args.output_dir / 'metadata.json'}")


if __name__ == "__main__":
    main()
