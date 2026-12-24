# /// script
# requires-python = ">=3.11"
# dependencies = [
#     "duckdb>=1.1.0",
#     "google-cloud-bigquery>=3.25.0",
#     "httpx>=0.27.0",
#     "pyarrow>=17.0.0",
#     "python-dotenv>=1.0.1",
#     "pyyaml>=6.0.2",
# ]
# ///
"""Batch enrichment loader for Austin EV Park & Business Expansion Analytics ($0/mo).

Extracts three free public enrichment datasets into BigQuery `raw` (or `dev_sandbox`):
1. TxDOT Annual Average Daily Traffic (AADT) road segments in Austin Metro (ArcGIS REST)
2. City of Austin Zoning Cases (`edir-dcnf` on Socrata)
3. US Census 2022 ZIP Code Business Patterns (`zbp22totals.zip` + `zbp22detail.zip`)
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import io
import logging
import os
import re
import tempfile
import time
import uuid
import zipfile
from pathlib import Path
from typing import Any

import httpx
import pyarrow as pa
import pyarrow.parquet as pq
import yaml
from dotenv import find_dotenv, load_dotenv
from google.api_core.exceptions import Forbidden, NotFound
from google.cloud import bigquery

from duckdb_loader import DEFAULT_DUCKDB_PATH, load_parquet_to_duckdb
from metadata_docs import apply_bigquery_descriptions

DEFAULT_CONFIG_PATH = Path(__file__).resolve().with_name("config.yml")
ZIP_RE = re.compile(r"\b(\d{5})(?:-\d{4})?\s*$")
TX_AUSTIN_ZIP_RE = re.compile(r"\b(78\d{3})\b")

AADT_SCHEMA = pa.schema(
    [
        pa.field("object_id", pa.int64()),
        pa.field("gid", pa.int64()),
        pa.field("route_name", pa.string()),
        pa.field("route_prefix", pa.string()),
        pa.field("route_number", pa.string()),
        pa.field("roadbed_type", pa.string()),
        pa.field("aadt_cur", pa.int64()),
        pa.field("system_class", pa.string()),
        pa.field("ext_date", pa.string()),
        pa.field("shape_length", pa.float64()),
        pa.field("latitude", pa.float64()),
        pa.field("longitude", pa.float64()),
        pa.field("_ingested_at", pa.timestamp("us", tz="UTC")),
        pa.field("_batch_id", pa.string()),
        pa.field("_load_mode", pa.string()),
    ]
)

ZONING_SCHEMA = pa.schema(
    [
        pa.field("folderrsn", pa.string()),
        pa.field("case_number", pa.string()),
        pa.field("permit_number", pa.string()),
        pa.field("case_name", pa.string()),
        pa.field("case_type", pa.string()),
        pa.field("work_type", pa.string()),
        pa.field("sub_type", pa.string()),
        pa.field("detailed_status", pa.string()),
        pa.field("existing_zoning", pa.string()),
        pa.field("proposed_zoning", pa.string()),
        pa.field("existing_land_use", pa.string()),
        pa.field("proposed_land_use", pa.string()),
        pa.field("site_address", pa.string()),
        pa.field("zip_code", pa.string()),
        pa.field("council_district", pa.int64()),
        pa.field("latitude", pa.float64()),
        pa.field("longitude", pa.float64()),
        pa.field("tcad_id", pa.string()),
        pa.field("application_start_date", pa.date32()),
        pa.field("final_date", pa.date32()),
        pa.field("status_date", pa.date32()),
        pa.field("data_portal_update", pa.timestamp("us", tz="UTC")),
        pa.field("_ingested_at", pa.timestamp("us", tz="UTC")),
        pa.field("_batch_id", pa.string()),
        pa.field("_load_mode", pa.string()),
    ]
)

ZBP_SCHEMA = pa.schema(
    [
        pa.field("zip_code", pa.string()),
        pa.field("reference_year", pa.int64()),
        pa.field("city", pa.string()),
        pa.field("state_abbr", pa.string()),
        pa.field("county_name", pa.string()),
        pa.field("total_establishments", pa.int64()),
        pa.field("total_employees", pa.int64()),
        pa.field("annual_payroll_usd_thousands", pa.int64()),
        pa.field("restaurants_cafes_est", pa.int64()),
        pa.field("grocery_convenience_est", pa.int64()),
        pa.field("gas_stations_est", pa.int64()),
        pa.field("retail_trade_est", pa.int64()),
        pa.field("fitness_recreation_est", pa.int64()),
        pa.field("ambulatory_healthcare_est", pa.int64()),
        pa.field("accommodation_food_est", pa.int64()),
        pa.field("_ingested_at", pa.timestamp("us", tz="UTC")),
        pa.field("_batch_id", pa.string()),
        pa.field("_load_mode", pa.string()),
    ]
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%dT%H:%M:%SZ",
)
logger = logging.getLogger("load_enrichments")


def load_config(config_path: Path) -> dict[str, Any]:
    with config_path.open("r", encoding="utf-8") as fh:
        data = yaml.safe_load(fh)
    if not isinstance(data, dict):
        raise ValueError(f"Invalid YAML config structure in {config_path}")
    return data


def parse_str(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text if text else None


def parse_int(value: Any) -> int | None:
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    try:
        return int(float(text))
    except (ValueError, OverflowError):
        return None


def parse_float(value: Any) -> float | None:
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    try:
        return float(text)
    except ValueError:
        return None


def parse_date(value: Any) -> dt.date | None:
    if value is None:
        return None
    text = str(value).strip()
    if len(text) < 10:
        return None
    try:
        return dt.date.fromisoformat(text[:10])
    except ValueError:
        return None


def parse_timestamp(value: Any) -> dt.datetime | None:
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    try:
        parsed = dt.datetime.fromisoformat(text.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=dt.timezone.utc)
        return parsed.astimezone(dt.timezone.utc)
    except ValueError:
        return None


def extract_zip_from_address(address: str | None) -> str | None:
    if not address:
        return None
    match = TX_AUSTIN_ZIP_RE.search(address) or ZIP_RE.search(address)
    return match.group(1) if match else None


def request_json_with_retry(
    client: httpx.Client,
    url: str,
    params: dict[str, Any] | None = None,
    max_retries: int = 5,
) -> Any:
    for attempt in range(1, max_retries + 1):
        try:
            response = client.get(url, params=params)
            if response.status_code in {429, 500, 502, 503, 504}:
                raise httpx.HTTPStatusError(
                    f"Transient HTTP {response.status_code}",
                    request=response.request,
                    response=response,
                )
            response.raise_for_status()
            return response.json()
        except (httpx.RequestError, httpx.HTTPStatusError, ValueError) as exc:
            if attempt == max_retries:
                raise
            wait_s = min(2**attempt, 30)
            logger.warning("Request failed (%d/%d): %s. Retrying in %ds...", attempt, max_retries, exc, wait_s)
            time.sleep(wait_s)
    return None


def ensure_dataset_exists(
    client: bigquery.Client,
    project_id: str,
    dataset_id: str,
    location: str,
) -> None:
    dataset_ref = f"{project_id}.{dataset_id}"
    try:
        client.get_dataset(dataset_ref)
    except NotFound:
        dataset = bigquery.Dataset(dataset_ref)
        dataset.location = location
        try:
            client.create_dataset(dataset, exists_ok=True)
            logger.info("Created missing BigQuery dataset: %s (location=%s)", dataset_ref, location)
        except Forbidden as exc:
            raise RuntimeError(
                f"Dataset '{dataset_ref}' does not exist and credentials lack 'bigquery.datasets.create'. "
                f"Create it manually: bq mk --location={location} --dataset {project_id}:{dataset_id}"
            ) from exc


def batch_load_parquet(
    client: bigquery.Client,
    parquet_path: Path,
    project_id: str,
    dataset_id: str,
    table_id: str,
    location: str,
    clustering_fields: list[str] | None = None,
) -> None:
    table_ref = f"{project_id}.{dataset_id}.{table_id}"
    job_config = bigquery.LoadJobConfig(
        source_format=bigquery.SourceFormat.PARQUET,
        write_disposition=bigquery.WriteDisposition.WRITE_TRUNCATE,
        clustering_fields=clustering_fields or None,
    )
    with parquet_path.open("rb") as fh:
        job = client.load_table_from_file(fh, table_ref, location=location, job_config=job_config)
    job.result()
    apply_bigquery_descriptions(
        client=client,
        project_id=project_id,
        dataset_id=dataset_id,
        table_id=table_id,
        logical_layer="raw",
    )
    dest = client.get_table(table_ref)
    logger.info("Loaded %s: %d rows (%d KB)", table_ref, dest.num_rows, (dest.num_bytes or 0) // 1024)


def extract_txdot_aadt(
    cfg: dict[str, Any],
    parquet_path: Path,
    ingested_at: dt.datetime,
    batch_id: str,
) -> int:
    aadt_cfg = cfg["enrichments"]["txdot_aadt"]
    endpoint = str(aadt_cfg["endpoint"])
    bbox = str(aadt_cfg["bbox"])
    page_size = int(aadt_cfg.get("page_size", 2000))

    offset = 0
    total_rows = 0

    with (
        httpx.Client(timeout=httpx.Timeout(60.0)) as client,
        pq.ParquetWriter(parquet_path, AADT_SCHEMA, compression="snappy") as writer,
    ):
        while True:
            params = {
                "geometry": bbox,
                "geometryType": "esriGeometryEnvelope",
                "inSR": "4326",
                "outSR": "4326",
                "outFields": "OBJECTID,GID,RTE_NM,RTE_PRFX,RTE_NBR,RDBD_TYPE,AADT_CUR,SYSTEM,EXT_DATE,Shape__Length",
                "returnGeometry": "true",
                "resultOffset": offset,
                "resultRecordCount": page_size,
                "f": "json",
            }
            payload = request_json_with_retry(client, endpoint, params=params)
            features = payload.get("features", []) if isinstance(payload, dict) else []
            if not features:
                break

            cols: dict[str, list[Any]] = {f.name: [] for f in AADT_SCHEMA}
            for feat in features:
                attrs = feat.get("attributes", {})
                geom = feat.get("geometry") or {}
                paths = geom.get("paths") or []
                lat: float | None = None
                lon: float | None = None
                if paths and isinstance(paths[0], list) and paths[0]:
                    longest_path = max(paths, key=len)
                    midpoint = longest_path[len(longest_path) // 2]
                    if isinstance(midpoint, (list, tuple)) and len(midpoint) >= 2:
                        lon = parse_float(midpoint[0])
                        lat = parse_float(midpoint[1])

                cols["object_id"].append(parse_int(attrs.get("OBJECTID")))
                cols["gid"].append(parse_int(attrs.get("GID")))
                cols["route_name"].append(parse_str(attrs.get("RTE_NM")))
                cols["route_prefix"].append(parse_str(attrs.get("RTE_PRFX")))
                cols["route_number"].append(parse_str(attrs.get("RTE_NBR")))
                cols["roadbed_type"].append(parse_str(attrs.get("RDBD_TYPE")))
                cols["aadt_cur"].append(parse_int(attrs.get("AADT_CUR")))
                cols["system_class"].append(parse_str(attrs.get("SYSTEM")))
                cols["ext_date"].append(parse_str(attrs.get("EXT_DATE")))
                cols["shape_length"].append(parse_float(attrs.get("Shape__Length")))
                cols["latitude"].append(lat)
                cols["longitude"].append(lon)
                cols["_ingested_at"].append(ingested_at)
                cols["_batch_id"].append(batch_id)
                cols["_load_mode"].append("full_refresh")

            writer.write_table(pa.Table.from_pydict(cols, schema=AADT_SCHEMA))
            total_rows += len(features)
            logger.info("[txdot_aadt] Extracted %d segments (cumulative=%d)", len(features), total_rows)
            if len(features) < page_size and not payload.get("exceededTransferLimit"):
                break
            offset += len(features)

    return total_rows


def extract_zoning_cases(
    cfg: dict[str, Any],
    parquet_path: Path,
    ingested_at: dt.datetime,
    batch_id: str,
) -> int:
    zoning_cfg = cfg["enrichments"]["zoning_cases"]
    endpoint = str(zoning_cfg["endpoint"])
    page_size = int(zoning_cfg.get("page_size", 50_000))
    order_by = str(zoning_cfg.get("order_by", ":id"))
    select_expr = ",".join(zoning_cfg["select_fields"])

    headers: dict[str, str] = {"Accept": "application/json"}
    app_token = os.environ.get("SOCRATA_APP_TOKEN", "").strip()
    if app_token:
        headers["X-App-Token"] = app_token

    offset = 0
    total_rows = 0

    with (
        httpx.Client(headers=headers, timeout=httpx.Timeout(60.0)) as client,
        pq.ParquetWriter(parquet_path, ZONING_SCHEMA, compression="snappy") as writer,
    ):
        while True:
            params = {
                "$select": select_expr,
                "$order": order_by,
                "$limit": page_size,
                "$offset": offset,
            }
            rows = request_json_with_retry(client, endpoint, params=params)
            if not rows:
                break

            cols: dict[str, list[Any]] = {f.name: [] for f in ZONING_SCHEMA}
            for row in rows:
                site_address = parse_str(row.get("site_address"))
                cols["folderrsn"].append(parse_str(row.get("folderrsn")))
                cols["case_number"].append(parse_str(row.get("case_number")))
                cols["permit_number"].append(parse_str(row.get("permit_number")))
                cols["case_name"].append(parse_str(row.get("case_name")))
                cols["case_type"].append(parse_str(row.get("case_type")))
                cols["work_type"].append(parse_str(row.get("work_type")))
                cols["sub_type"].append(parse_str(row.get("sub_type")))
                cols["detailed_status"].append(parse_str(row.get("detailed_status")))
                cols["existing_zoning"].append(parse_str(row.get("existing_zoning")))
                cols["proposed_zoning"].append(parse_str(row.get("proposed_zoning")))
                cols["existing_land_use"].append(parse_str(row.get("existing_land_use")))
                cols["proposed_land_use"].append(parse_str(row.get("proposed_land_use")))
                cols["site_address"].append(site_address)
                cols["zip_code"].append(extract_zip_from_address(site_address))
                cols["council_district"].append(parse_int(row.get("council_district")))
                cols["latitude"].append(parse_float(row.get("latitude")))
                cols["longitude"].append(parse_float(row.get("longitude")))
                cols["tcad_id"].append(parse_str(row.get("tcad_id")))
                cols["application_start_date"].append(parse_date(row.get("application_start_date")))
                cols["final_date"].append(parse_date(row.get("final_date")))
                cols["status_date"].append(parse_date(row.get("status_date")))
                cols["data_portal_update"].append(parse_timestamp(row.get("data_portal_update")))
                cols["_ingested_at"].append(ingested_at)
                cols["_batch_id"].append(batch_id)
                cols["_load_mode"].append("full_refresh")

            writer.write_table(pa.Table.from_pydict(cols, schema=ZONING_SCHEMA))
            total_rows += len(rows)
            logger.info("[zoning_cases] Extracted %d rows (cumulative=%d)", len(rows), total_rows)
            if len(rows) < page_size:
                break
            offset += page_size

    return total_rows


def extract_census_zbp(
    cfg: dict[str, Any],
    parquet_path: Path,
    ingested_at: dt.datetime,
    batch_id: str,
) -> int:
    zbp_cfg = cfg["enrichments"]["census_zbp"]
    totals_url = str(zbp_cfg["totals_url"])
    detail_url = str(zbp_cfg["detail_url"])
    state_abbr = str(zbp_cfg.get("state_abbr", "TX")).upper()
    zip_prefixes = tuple(str(p) for p in zbp_cfg.get("zip_prefixes", ["786", "787"]))
    ref_year = int(zbp_cfg.get("reference_year", 2022))

    with httpx.Client(timeout=httpx.Timeout(120.0)) as client:
        logger.info("[census_zbp] Downloading totals ZIP: %s", totals_url)
        totals_resp = client.get(totals_url)
        totals_resp.raise_for_status()

        logger.info("[census_zbp] Downloading detail ZIP: %s", detail_url)
        detail_resp = client.get(detail_url)
        detail_resp.raise_for_status()

    totals_by_zip: dict[str, dict[str, Any]] = {}
    with zipfile.ZipFile(io.BytesIO(totals_resp.content)) as zf:
        with zf.open(zf.namelist()[0]) as raw_file:
            reader = csv.DictReader(io.TextIOWrapper(raw_file, encoding="utf-8", errors="replace"))
            for row in reader:
                zcode = (row.get("zip") or "").strip()
                st = (row.get("stabbr") or "").strip().upper()
                if st == state_abbr and zcode.startswith(zip_prefixes):
                    totals_by_zip[zcode] = {
                        "city": parse_str(row.get("city")),
                        "state_abbr": st,
                        "county_name": parse_str(row.get("cty_name")),
                        "total_establishments": parse_int(row.get("est")) or 0,
                        "total_employees": parse_int(row.get("emp")) or 0,
                        "annual_payroll_usd_thousands": parse_int(row.get("ap")) or 0,
                    }

    naics_counts: dict[str, dict[str, int]] = {
        z: {
            "restaurants_cafes_est": 0,
            "grocery_convenience_est": 0,
            "gas_stations_est": 0,
            "retail_trade_est": 0,
            "fitness_recreation_est": 0,
            "ambulatory_healthcare_est": 0,
            "accommodation_food_est": 0,
        }
        for z in totals_by_zip
    }

    with zipfile.ZipFile(io.BytesIO(detail_resp.content)) as zf:
        with zf.open(zf.namelist()[0]) as raw_file:
            reader = csv.DictReader(io.TextIOWrapper(raw_file, encoding="utf-8", errors="replace"))
            for row in reader:
                zcode = (row.get("zip") or "").strip()
                if zcode not in naics_counts:
                    continue
                naics = (row.get("naics") or "").strip()
                est = parse_int(row.get("est")) or 0
                bucket = naics_counts[zcode]
                if naics == "7225//":
                    bucket["restaurants_cafes_est"] += est
                elif naics == "4451//":
                    bucket["grocery_convenience_est"] += est
                elif naics == "4471//":
                    bucket["gas_stations_est"] += est
                elif naics in {"44----", "45----"}:
                    bucket["retail_trade_est"] += est
                elif naics == "7139//":
                    bucket["fitness_recreation_est"] += est
                elif naics == "621///":
                    bucket["ambulatory_healthcare_est"] += est
                elif naics == "72----":
                    bucket["accommodation_food_est"] += est

    cols: dict[str, list[Any]] = {f.name: [] for f in ZBP_SCHEMA}
    for zcode in sorted(totals_by_zip):
        t = totals_by_zip[zcode]
        n = naics_counts[zcode]
        cols["zip_code"].append(zcode)
        cols["reference_year"].append(ref_year)
        cols["city"].append(t["city"])
        cols["state_abbr"].append(t["state_abbr"])
        cols["county_name"].append(t["county_name"])
        cols["total_establishments"].append(t["total_establishments"])
        cols["total_employees"].append(t["total_employees"])
        cols["annual_payroll_usd_thousands"].append(t["annual_payroll_usd_thousands"])
        cols["restaurants_cafes_est"].append(n["restaurants_cafes_est"])
        cols["grocery_convenience_est"].append(n["grocery_convenience_est"])
        cols["gas_stations_est"].append(n["gas_stations_est"])
        cols["retail_trade_est"].append(n["retail_trade_est"])
        cols["fitness_recreation_est"].append(n["fitness_recreation_est"])
        cols["ambulatory_healthcare_est"].append(n["ambulatory_healthcare_est"])
        cols["accommodation_food_est"].append(n["accommodation_food_est"])
        cols["_ingested_at"].append(ingested_at)
        cols["_batch_id"].append(batch_id)
        cols["_load_mode"].append("full_refresh")

    table = pa.Table.from_pydict(cols, schema=ZBP_SCHEMA)
    pq.write_table(table, parquet_path, compression="snappy")
    logger.info("[census_zbp] Extracted %d Austin-metro ZIP records.", len(totals_by_zip))
    return len(totals_by_zip)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Load Austin traffic (TxDOT AADT), zoning cases, and Census ZBP enrichments to BigQuery."
    )
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG_PATH)
    parser.add_argument("--project-id", default=None)
    parser.add_argument("--dataset", default=None)
    parser.add_argument("--location", default=None)
    parser.add_argument(
        "--sources",
        nargs="+",
        choices=["all", "txdot_aadt", "zoning_cases", "census_zbp"],
        default=["all"],
        help="Which enrichment sources to run (default: all).",
    )
    parser.add_argument(
        "--target",
        choices=["bigquery", "duckdb"],
        default="bigquery",
        help="Destination warehouse backend (default: bigquery).",
    )
    parser.add_argument(
        "--duckdb-path",
        type=Path,
        default=None,
        help=f"Local DuckDB database path when --target duckdb (default: {DEFAULT_DUCKDB_PATH}).",
    )
    parser.add_argument("--dry-run", action="store_true", help="Extract to local Parquet without uploading.")
    return parser.parse_args()


def main() -> None:
    load_dotenv(find_dotenv(usecwd=True), override=False)
    args = parse_args()
    cfg = load_config(args.config)
    bq_cfg = cfg["bigquery"]
    enr_cfg = cfg["enrichments"]

    project_id = args.project_id or os.environ.get("GCP_PROJECT_ID") or str(bq_cfg["project_id"])
    dataset_id = args.dataset or os.environ.get("BQ_RAW_DATASET") or str(bq_cfg["dataset"])
    location = args.location or str(bq_cfg.get("location", "US"))

    selected = (
        ["txdot_aadt", "zoning_cases", "census_zbp"]
        if "all" in args.sources
        else args.sources
    )

    ingested_at = dt.datetime.now(dt.timezone.utc)
    batch_id = f"{ingested_at.strftime('%Y%m%dT%H%M%SZ')}_{uuid.uuid4().hex[:8]}"
    duckdb_path = args.duckdb_path or Path(os.environ.get("DUCKDB_PATH") or str(DEFAULT_DUCKDB_PATH))

    bq_client: bigquery.Client | None = None
    if not args.dry_run and args.target == "bigquery":
        bq_client = bigquery.Client(project=project_id, location=location)
        ensure_dataset_exists(bq_client, project_id=project_id, dataset_id=dataset_id, location=location)

    runners = {
        "txdot_aadt": (extract_txdot_aadt, enr_cfg["txdot_aadt"]),
        "zoning_cases": (extract_zoning_cases, enr_cfg["zoning_cases"]),
        "census_zbp": (extract_census_zbp, enr_cfg["census_zbp"]),
    }

    with tempfile.TemporaryDirectory() as tmp_dir:
        tmp_path = Path(tmp_dir)
        for source_key in selected:
            extractor, src_cfg = runners[source_key]
            parquet_path = tmp_path / f"{source_key}.parquet"
            row_count = extractor(
                cfg=cfg,
                parquet_path=parquet_path,
                ingested_at=ingested_at,
                batch_id=batch_id,
            )
            if row_count == 0:
                logger.warning("[%s] Zero rows extracted; skipping load.", source_key)
                continue
            if args.dry_run:
                logger.info("[%s] Dry-run complete (%d rows).", source_key, row_count)
                continue
            if args.target == "duckdb":
                load_parquet_to_duckdb(
                    db_path=duckdb_path,
                    schema_name=dataset_id,
                    table_name=str(src_cfg["table"]),
                    parquet_path=parquet_path,
                    full_refresh=True,
                )
                continue
            assert bq_client is not None
            batch_load_parquet(
                client=bq_client,
                parquet_path=parquet_path,
                project_id=project_id,
                dataset_id=dataset_id,
                table_id=str(src_cfg["table"]),
                location=location,
                clustering_fields=[str(c) for c in src_cfg.get("clustering_fields", [])],
            )


if __name__ == "__main__":
    main()
