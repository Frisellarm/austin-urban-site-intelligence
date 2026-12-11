# /// script
# requires-python = ">=3.11"
# dependencies = [
#     "google-cloud-bigquery>=3.25.0",
#     "httpx>=0.27.0",
#     "python-dotenv>=1.0.1",
# ]
# ///
"""Export pre-aggregated BigQuery mart tables to static JSON for the local Tremor dashboard.

Cost Guardrails ($0.00/mo):
- Queries ONLY the small pre-aggregated `marts` tables (or `dev_sandbox` for --target dev).
- Never scans `raw` or `staging`, and enforces maximum_bytes_billed (100 MB) per query.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
from pathlib import Path
from typing import Any

import httpx
from dotenv import find_dotenv, load_dotenv
from google.cloud import bigquery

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
        FROM `{project}.{dataset}.mart_ev_park_site_opportunities`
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
        FROM `{project}.{dataset}.mart_zip_business_growth`
        ORDER BY commercial_valuation_24m DESC
    """,
    "zip_permit_velocity": """
        SELECT
            velocity_id,
            FORMAT_DATE('%Y-%m-%d', issue_month) AS issue_month,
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
        FROM `{project}.{dataset}.mart_zip_permit_velocity`
        WHERE issue_month >= DATE_SUB(CURRENT_DATE(), INTERVAL 36 MONTH)
        ORDER BY issue_month ASC, original_zip ASC
    """,
}


def json_default(obj: Any) -> Any:
    if isinstance(obj, (dt.date, dt.datetime)):
        return obj.isoformat()
    raise TypeError(f"Object of type {type(obj)} is not JSON serializable")


def fetch_zip_boundaries(zip_codes: list[str], output_path: Path) -> int:
    """Fetch generalized 2020 ZCTA GeoJSON boundaries from US Census TIGERweb (free, no key)."""
    clean_zips = sorted({z.strip() for z in zip_codes if z and z.strip().isdigit()})
    if not clean_zips:
        return 0

    features: list[dict[str, Any]] = []
    chunk_size = 40
    with httpx.Client(timeout=httpx.Timeout(60.0)) as client:
        for idx in range(0, len(clean_zips), chunk_size):
            chunk = clean_zips[idx : idx + chunk_size]
            quoted = ",".join(f"'{z}'" for z in chunk)
            resp = client.get(
                TIGERWEB_ZCTA_URL,
                params={
                    "where": f"ZCTA5 IN ({quoted})",
                    "outFields": "ZCTA5,BASENAME",
                    "outSR": "4326",
                    "geometryPrecision": "4",
                    "maxAllowableOffset": "0.0005",
                    "f": "geojson",
                },
            )
            resp.raise_for_status()
            payload = resp.json()
            features.extend(payload.get("features", []))

    geojson = {"type": "FeatureCollection", "features": features}
    output_path.write_text(json.dumps(geojson), encoding="utf-8")
    print(f"Exported {len(features)} ZIP boundary polygons -> {output_path}")
    return len(features)


def main() -> None:
    load_dotenv(find_dotenv(usecwd=True), override=False)
    parser = argparse.ArgumentParser(description="Export BigQuery marts to JSON for local Tremor dashboard.")
    parser.add_argument("--project-id", default=os.environ.get("GCP_PROJECT_ID", "atx-permits-dw-prod"))
    parser.add_argument("--target", choices=["prod", "dev"], default="prod")
    parser.add_argument("--dataset", default=None, help="Override BigQuery dataset (defaults to marts for prod, dev_sandbox for dev).")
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

    dataset = args.dataset or ("marts" if args.target == "prod" else "dev_sandbox")
    client = bigquery.Client(project=args.project_id, location="US")
    job_config = bigquery.QueryJobConfig(maximum_bytes_billed=100 * 1024 * 1024)  # 100 MB safety cap

    metadata: dict[str, Any] = {
        "exported_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "project_id": args.project_id,
        "dataset": dataset,
        "source": "bigquery_live",
        "counts": {},
    }

    for name, template in MART_QUERIES.items():
        sql = template.format(project=args.project_id, dataset=dataset)
        rows = [dict(row.items()) for row in client.query(sql, job_config=job_config).result()]
        out_path = args.output_dir / f"{name}.json"
        out_path.write_text(json.dumps(rows, default=json_default), encoding="utf-8")
        metadata["counts"][name] = len(rows)
        for r in rows:
            for key in ("zip_code", "primary_zip", "original_zip"):
                if r.get(key):
                    zip_codes.add(str(r[key]))
        print(f"Exported {len(rows)} rows -> {out_path}")

    boundary_count = fetch_zip_boundaries(
        sorted(zip_codes),
        args.output_dir / "austin_zip_boundaries.geojson",
    )
    metadata["counts"]["zip_boundaries"] = boundary_count

    (args.output_dir / "metadata.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    print(f"Done. Metadata written to {args.output_dir / 'metadata.json'}")


if __name__ == "__main__":
    main()
