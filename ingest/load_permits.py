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
"""Paginated City of Austin Socrata permit extractor -> Parquet -> BigQuery batch loader.

Cost Guardrails ($0.00/mo target):
- Reads pipeline settings from `ingest/config.yml` (overridable via CLI flags).
- Uses BigQuery batch loads from local Parquet (`load_table_from_file`), which are free.
- Never uses BigQuery streaming inserts (`insertAll`).
- Supports `--full-refresh`, stateful high-watermark incremental loads, and `--since`/`--until`
  bounded replay windows, stamping every row with bronze watermark columns (`socrata_updated_at`,
  `_ingested_at`, `_batch_id`, `_load_mode`).
"""

from __future__ import annotations

import argparse
import datetime as dt
import logging
import os
import tempfile
import time
import uuid
from pathlib import Path
from typing import Any

import httpx
import pyarrow as pa
import pyarrow.parquet as pq
import yaml
from dotenv import find_dotenv, load_dotenv
from google.api_core.exceptions import Forbidden, NotFound
from google.cloud import bigquery

from duckdb_loader import DEFAULT_DUCKDB_PATH, load_parquet_to_duckdb, query_duckdb_high_watermark
from metadata_docs import apply_bigquery_descriptions

DEFAULT_CONFIG_PATH = Path(__file__).resolve().with_name("config.yml")

ARROW_SCHEMA = pa.schema(
    [
        pa.field("permit_number", pa.string()),
        pa.field("permittype", pa.string()),
        pa.field("permit_type_desc", pa.string()),
        pa.field("work_class", pa.string()),
        pa.field("permit_class_mapped", pa.string()),
        pa.field("permit_class", pa.string()),
        pa.field("applieddate", pa.date32()),
        pa.field("issue_date", pa.date32()),
        pa.field("statusdate", pa.date32()),
        pa.field("calendar_year_issued", pa.int64()),
        pa.field("expiresdate", pa.date32()),
        pa.field("status_current", pa.string()),
        pa.field("original_zip", pa.string()),
        pa.field("council_district", pa.int64()),
        pa.field("latitude", pa.float64()),
        pa.field("longitude", pa.float64()),
        pa.field("total_job_valuation", pa.float64()),
        pa.field("total_new_add_sqft", pa.float64()),
        pa.field("housing_units", pa.int64()),
        pa.field("description", pa.string()),
        # Bronze / watermark columns
        pa.field("socrata_updated_at", pa.timestamp("us", tz="UTC")),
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
logger = logging.getLogger("load_permits")


def load_config(config_path: Path) -> dict[str, Any]:
    """Load YAML pipeline configuration."""
    with config_path.open("r", encoding="utf-8") as fh:
        data = yaml.safe_load(fh)
    if not isinstance(data, dict):
        raise ValueError(f"Invalid YAML config structure in {config_path}")
    return data


def parse_date(value: Any) -> dt.date | None:
    """Parse a Socrata calendar_date string (YYYY-MM-DD...) into a Python date."""
    if value is None:
        return None
    text = str(value).strip()
    if len(text) < 10:
        return None
    try:
        return dt.date.fromisoformat(text[:10])
    except ValueError:
        return None


def parse_timestamp(value: Any, *, end_of_day: bool = False) -> dt.datetime | None:
    """Parse an ISO-8601 date or UTC timestamp into an aware UTC datetime."""
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    try:
        if len(text) == 10:
            parsed_date = dt.date.fromisoformat(text)
            day_time = dt.time(23, 59, 59, 999000) if end_of_day else dt.time.min
            return dt.datetime.combine(parsed_date, day_time, tzinfo=dt.timezone.utc)
        parsed = dt.datetime.fromisoformat(text.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=dt.timezone.utc)
        return parsed.astimezone(dt.timezone.utc)
    except ValueError:
        return None


def parse_int(value: Any) -> int | None:
    """Safely coerce numeric or decimal-formatted strings to int."""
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
    """Safely coerce numeric strings to float."""
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    try:
        return float(text)
    except ValueError:
        return None


def parse_str(value: Any) -> str | None:
    """Trim string values and convert empty strings to None."""
    if value is None:
        return None
    text = str(value).strip()
    return text if text else None


def rows_to_arrow_batch(
    rows: list[dict[str, Any]],
    ingested_at: dt.datetime,
    batch_id: str,
    load_mode: str,
) -> pa.Table:
    """Convert a page of Socrata JSON objects into a strongly typed PyArrow Table."""
    columns: dict[str, list[Any]] = {field.name: [] for field in ARROW_SCHEMA}

    for row in rows:
        columns["permit_number"].append(parse_str(row.get("permit_number")))
        columns["permittype"].append(parse_str(row.get("permittype")))
        columns["permit_type_desc"].append(parse_str(row.get("permit_type_desc")))
        columns["work_class"].append(parse_str(row.get("work_class")))
        columns["permit_class_mapped"].append(parse_str(row.get("permit_class_mapped")))
        columns["permit_class"].append(parse_str(row.get("permit_class")))
        columns["applieddate"].append(parse_date(row.get("applieddate")))
        columns["issue_date"].append(parse_date(row.get("issue_date")))
        columns["statusdate"].append(parse_date(row.get("statusdate")))
        columns["calendar_year_issued"].append(parse_int(row.get("calendar_year_issued")))
        columns["expiresdate"].append(parse_date(row.get("expiresdate")))
        columns["status_current"].append(parse_str(row.get("status_current")))
        columns["original_zip"].append(parse_str(row.get("original_zip")))
        columns["council_district"].append(parse_int(row.get("council_district")))
        columns["latitude"].append(parse_float(row.get("latitude")))
        columns["longitude"].append(parse_float(row.get("longitude")))
        columns["total_job_valuation"].append(parse_float(row.get("total_job_valuation")))
        columns["total_new_add_sqft"].append(parse_float(row.get("total_new_add_sqft")))
        columns["housing_units"].append(parse_int(row.get("housing_units")))
        columns["description"].append(parse_str(row.get("description")))
        columns["socrata_updated_at"].append(parse_timestamp(row.get("socrata_updated_at")))
        columns["_ingested_at"].append(ingested_at)
        columns["_batch_id"].append(batch_id)
        columns["_load_mode"].append(load_mode)

    return pa.Table.from_pydict(columns, schema=ARROW_SCHEMA)


def query_table_high_watermark(
    project_id: str,
    dataset_id: str,
    table_id: str,
    location: str,
    scan_partition_days: int,
) -> dt.date | None:
    """Fetch MAX(issue_date, statusdate) from recent BigQuery partitions to resume incrementally."""
    client = bigquery.Client(project=project_id, location=location)
    table_ref = f"{project_id}.{dataset_id}.{table_id}"
    try:
        client.get_table(table_ref)
    except NotFound:
        logger.info("Raw table %s does not exist yet; skipping watermark query.", table_ref)
        return None

    sql = f"""
        SELECT
            GREATEST(
                COALESCE(MAX(CASE WHEN issue_date <= CURRENT_DATE() THEN issue_date END), DATE '1900-01-01'),
                COALESCE(MAX(CASE WHEN statusdate <= CURRENT_DATE() THEN statusdate END), DATE '1900-01-01')
            ) AS max_watermark
        FROM `{table_ref}`
        WHERE _ingested_at >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL @scan_days DAY)
    """
    job_config = bigquery.QueryJobConfig(
        query_parameters=[
            bigquery.ScalarQueryParameter("scan_days", "INT64", scan_partition_days),
        ]
    )
    rows = list(client.query(sql, job_config=job_config).result())
    if not rows or rows[0].max_watermark is None or rows[0].max_watermark <= dt.date(1900, 1, 1):
        return None
    return rows[0].max_watermark


def resolve_window(
    args: argparse.Namespace,
    cfg: dict[str, Any],
    now_utc: dt.datetime,
    project_id: str,
    dataset_id: str,
    table_id: str,
    location: str,
    duckdb_path: Path | None = None,
) -> tuple[str, str | None]:
    """Determine load mode and Socrata $where filter from CLI flags, YAML config, and BQ HWM."""
    if args.full_refresh:
        return "full_refresh", None

    since_date: dt.date | None = None
    until_date: dt.date | None = None

    if args.until:
        until_date = parse_date(args.until)
        if until_date is None:
            raise ValueError(f"Invalid --until ISO date/timestamp: {args.until}")

    if args.since:
        since_date = parse_date(args.since)
        if since_date is None:
            raise ValueError(f"Invalid --since ISO date/timestamp: {args.since}")
        load_mode = "backfill_window"
    else:
        load_mode = "incremental"
        wm_cfg = cfg.get("watermark", {})
        lookback_days = (
            args.lookback_days
            if args.lookback_days is not None
            else int(wm_cfg.get("default_lookback_days", 14))
        )
        overlap_days = int(wm_cfg.get("overlap_days", 7))
        use_hwm = bool(wm_cfg.get("use_table_high_watermark", True))

        # Explicit --lookback-days or --dry-run skips querying the warehouse for the stored watermark.
        if use_hwm and args.lookback_days is None and not args.dry_run:
            if args.target == "duckdb" and duckdb_path is not None:
                hwm = query_duckdb_high_watermark(
                    db_path=duckdb_path,
                    schema_name=dataset_id,
                    table_name=table_id,
                    scan_partition_days=int(wm_cfg.get("table_scan_partition_days", 60)),
                )
            else:
                hwm = query_table_high_watermark(
                    project_id=project_id,
                    dataset_id=dataset_id,
                    table_id=table_id,
                    location=location,
                    scan_partition_days=int(wm_cfg.get("table_scan_partition_days", 60)),
                )
            if hwm is not None:
                since_date = hwm - dt.timedelta(days=overlap_days)
                logger.info(
                    "Resolved %s high watermark=%s (applying %dd overlap -> since=%s)",
                    args.target,
                    hwm.isoformat(),
                    overlap_days,
                    since_date.isoformat(),
                )

        if since_date is None:
            since_date = (now_utc - dt.timedelta(days=lookback_days)).date()
            logger.info("Using %dd lookback window -> since=%s", lookback_days, since_date.isoformat())

    since_str = f"{since_date.isoformat()}T00:00:00"
    clauses = [f"(issue_date >= '{since_str}' OR statusdate >= '{since_str}')"]

    if until_date is not None:
        until_str = f"{until_date.isoformat()}T23:59:59"
        clauses.append(f"(issue_date <= '{until_str}' OR statusdate <= '{until_str}')")

    return load_mode, " AND ".join(clauses)


def fetch_page_with_retry(
    client: httpx.Client,
    endpoint: str,
    params: dict[str, Any],
    max_retries: int,
) -> list[dict[str, Any]]:
    """Fetch a single SODA API page with exponential backoff on transient failures."""
    for attempt in range(1, max_retries + 1):
        try:
            response = client.get(endpoint, params=params)
            if response.status_code in {429, 500, 502, 503, 504}:
                raise httpx.HTTPStatusError(
                    f"Transient HTTP {response.status_code}",
                    request=response.request,
                    response=response,
                )
            response.raise_for_status()
            payload = response.json()
            if not isinstance(payload, list):
                raise ValueError(f"Unexpected Socrata response type: {type(payload)}")
            return payload
        except (httpx.RequestError, httpx.HTTPStatusError, ValueError) as exc:
            if attempt == max_retries:
                raise
            wait_seconds = min(2**attempt, 30)
            logger.warning(
                "Socrata request failed (attempt %d/%d): %s. Retrying in %ds...",
                attempt,
                max_retries,
                exc,
                wait_seconds,
            )
            time.sleep(wait_seconds)
    return []


def extract_to_parquet(
    parquet_path: Path,
    cfg: dict[str, Any],
    where_clause: str | None,
    load_mode: str,
    batch_id: str,
    ingested_at: dt.datetime,
    page_size: int,
    max_pages: int | None = None,
) -> int:
    """Paginate Socrata endpoint and stream records into a Snappy-compressed Parquet file."""
    socrata_cfg = cfg["socrata"]
    endpoint = str(socrata_cfg["endpoint"])
    order_by = str(socrata_cfg.get("order_by", ":id"))
    timeout_seconds = float(socrata_cfg.get("timeout_seconds", 60.0))
    max_retries = int(socrata_cfg.get("max_retries", 5))
    select_expr = ",".join(socrata_cfg["select_fields"])

    if where_clause:
        logger.info("Mode=%s | batch_id=%s | $where=%s", load_mode, batch_id, where_clause)
    else:
        logger.info("Mode=%s | batch_id=%s | extracting complete dataset.", load_mode, batch_id)

    headers: dict[str, str] = {"Accept": "application/json"}
    app_token = os.environ.get("SOCRATA_APP_TOKEN", "").strip()
    if app_token:
        headers["X-App-Token"] = app_token
        logger.info("Using SOCRATA_APP_TOKEN from environment.")
    else:
        logger.warning("SOCRATA_APP_TOKEN not set; unauthenticated Socrata requests may be throttled.")

    total_rows = 0
    offset = 0
    page_num = 0

    with (
        httpx.Client(headers=headers, timeout=httpx.Timeout(timeout_seconds)) as client,
        pq.ParquetWriter(parquet_path, ARROW_SCHEMA, compression="snappy") as writer,
    ):
        while True:
            if max_pages is not None and page_num >= max_pages:
                logger.info("Reached --max-pages=%d limit; stopping extraction.", max_pages)
                break

            params: dict[str, Any] = {
                "$select": select_expr,
                "$order": order_by,
                "$limit": page_size,
                "$offset": offset,
            }
            if where_clause:
                params["$where"] = where_clause

            rows = fetch_page_with_retry(client, endpoint, params, max_retries=max_retries)
            if not rows:
                break

            batch = rows_to_arrow_batch(
                rows,
                ingested_at=ingested_at,
                batch_id=batch_id,
                load_mode=load_mode,
            )
            writer.write_table(batch)

            batch_count = len(rows)
            total_rows += batch_count
            page_num += 1
            logger.info("Extracted page %d (%d rows, cumulative=%d)", page_num, batch_count, total_rows)

            if batch_count < page_size:
                break
            offset += page_size

    return total_rows


def ensure_dataset_exists(
    client: bigquery.Client,
    project_id: str,
    dataset_id: str,
    location: str,
) -> None:
    """Create the target BigQuery dataset if missing (equivalent to CREATE SCHEMA IF NOT EXISTS)."""
    dataset_ref = f"{project_id}.{dataset_id}"
    try:
        client.get_dataset(dataset_ref)
        logger.info("Verified BigQuery dataset exists: %s", dataset_ref)
    except NotFound:
        dataset = bigquery.Dataset(dataset_ref)
        dataset.location = location
        try:
            client.create_dataset(dataset, exists_ok=True)
            logger.info("Created missing BigQuery dataset: %s (location=%s)", dataset_ref, location)
        except Forbidden as exc:
            raise RuntimeError(
                f"Dataset '{dataset_ref}' does not exist and the active credentials lack "
                f"'bigquery.datasets.create'. Create it manually with:\n"
                f"  bq mk --location={location} --dataset {project_id}:{dataset_id}"
            ) from exc


def load_parquet_to_bigquery(
    client: bigquery.Client,
    parquet_path: Path,
    project_id: str,
    dataset_id: str,
    table_id: str,
    location: str,
    partition_field: str,
    partition_type: str,
    clustering_fields: list[str],
    full_refresh: bool,
) -> None:
    """Batch load a local Parquet file into BigQuery (auto-creates table if missing)."""
    table_ref = f"{project_id}.{dataset_id}.{table_id}"

    if full_refresh:
        write_disposition = bigquery.WriteDisposition.WRITE_TRUNCATE
        schema_update_options: list[bigquery.SchemaUpdateOption] = []
    else:
        write_disposition = bigquery.WriteDisposition.WRITE_APPEND
        schema_update_options = [bigquery.SchemaUpdateOption.ALLOW_FIELD_ADDITION]

    job_config = bigquery.LoadJobConfig(
        source_format=bigquery.SourceFormat.PARQUET,
        write_disposition=write_disposition,
        schema_update_options=schema_update_options,
        time_partitioning=bigquery.TimePartitioning(
            type_=getattr(bigquery.TimePartitioningType, partition_type),
            field=partition_field,
        ),
        clustering_fields=clustering_fields,
    )

    logger.info(
        "Starting BigQuery batch load -> %s (disposition=%s, size=%.2f MB)",
        table_ref,
        write_disposition,
        parquet_path.stat().st_size / (1024 * 1024),
    )

    with parquet_path.open("rb") as source_file:
        load_job = client.load_table_from_file(
            source_file,
            table_ref,
            location=location,
            job_config=job_config,
        )

    load_job.result()
    apply_bigquery_descriptions(
        client=client,
        project_id=project_id,
        dataset_id=dataset_id,
        table_id=table_id,
        logical_layer="raw",
    )
    destination = client.get_table(table_ref)
    logger.info(
        "Batch load complete: %s now has %d total rows (%d MB).",
        table_ref,
        destination.num_rows,
        (destination.num_bytes or 0) // (1024 * 1024),
    )


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Extract Austin Issued Construction Permits from Socrata and batch-load to BigQuery."
    )
    parser.add_argument(
        "--config",
        type=Path,
        default=DEFAULT_CONFIG_PATH,
        help=f"Path to YAML config file (default: {DEFAULT_CONFIG_PATH}).",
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
    parser.add_argument("--project-id", default=None, help="Override BigQuery project ID.")
    parser.add_argument("--dataset", default=None, help="Override BigQuery raw dataset.")
    parser.add_argument("--table", default=None, help="Override BigQuery raw table.")
    parser.add_argument("--location", default=None, help="Override BigQuery location.")
    parser.add_argument(
        "--full-refresh",
        action="store_true",
        help="Extract complete history and overwrite raw table (WRITE_TRUNCATE).",
    )
    parser.add_argument(
        "--lookback-days",
        type=int,
        default=None,
        help="Override incremental lookback days (disables BQ high-watermark lookup for this run).",
    )
    parser.add_argument(
        "--since",
        default=None,
        help="Explicit lower bound (ISO date/timestamp) for replaying a batch window.",
    )
    parser.add_argument(
        "--until",
        default=None,
        help="Optional upper bound (ISO date/timestamp) for bounded batch replays.",
    )
    parser.add_argument("--page-size", type=int, default=None, help="Override Socrata $limit page size.")
    parser.add_argument(
        "--max-pages",
        type=int,
        default=None,
        help="Optional page cap for local smoke tests.",
    )
    parser.add_argument(
        "--output-parquet",
        type=Path,
        default=None,
        help="Optional local Parquet output path (defaults to a temporary file).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Extract to Parquet locally without loading into BigQuery.",
    )
    return parser.parse_args()


def main() -> None:
    load_dotenv(find_dotenv(usecwd=True), override=False)
    args = parse_args()
    cfg = load_config(args.config)
    bq_cfg = cfg["bigquery"]
    socrata_cfg = cfg["socrata"]

    project_id = args.project_id or os.environ.get("GCP_PROJECT_ID") or str(bq_cfg["project_id"])
    dataset_id = args.dataset or os.environ.get("BQ_RAW_DATASET") or str(bq_cfg["dataset"])
    table_id = args.table or os.environ.get("BQ_RAW_TABLE") or str(bq_cfg["table"])
    location = args.location or str(bq_cfg.get("location", "US"))
    page_size = args.page_size or int(socrata_cfg.get("page_size", 50_000))
    partition_field = str(bq_cfg.get("partition_field", "_ingested_at"))
    partition_type = str(bq_cfg.get("partition_type", "DAY")).upper()
    clustering_fields = [str(col) for col in bq_cfg.get("clustering_fields", ["permit_number", "issue_date"])]

    ingested_at = dt.datetime.now(dt.timezone.utc)
    batch_id = f"{ingested_at.strftime('%Y%m%dT%H%M%SZ')}_{uuid.uuid4().hex[:8]}"
    duckdb_path = args.duckdb_path or Path(os.environ.get("DUCKDB_PATH") or str(DEFAULT_DUCKDB_PATH))

    bq_client: bigquery.Client | None = None
    if not args.dry_run and args.target == "bigquery":
        bq_client = bigquery.Client(project=project_id, location=location)
        ensure_dataset_exists(
            client=bq_client,
            project_id=project_id,
            dataset_id=dataset_id,
            location=location,
        )

    load_mode, where_clause = resolve_window(
        args=args,
        cfg=cfg,
        now_utc=ingested_at,
        project_id=project_id,
        dataset_id=dataset_id,
        table_id=table_id,
        location=location,
        duckdb_path=duckdb_path,
    )

    def _load_target(parquet_file: Path) -> None:
        if args.dry_run:
            logger.info("Dry-run enabled; skipping %s load.", args.target)
            return
        if args.target == "duckdb":
            load_parquet_to_duckdb(
                db_path=duckdb_path,
                schema_name=dataset_id,
                table_name=table_id,
                parquet_path=parquet_file,
                full_refresh=args.full_refresh,
            )
            return
        assert bq_client is not None
        load_parquet_to_bigquery(
            client=bq_client,
            parquet_path=parquet_file,
            project_id=project_id,
            dataset_id=dataset_id,
            table_id=table_id,
            location=location,
            partition_field=partition_field,
            partition_type=partition_type,
            clustering_fields=clustering_fields,
            full_refresh=args.full_refresh,
        )

    if args.output_parquet is not None:
        args.output_parquet.parent.mkdir(parents=True, exist_ok=True)
        row_count = extract_to_parquet(
            parquet_path=args.output_parquet,
            cfg=cfg,
            where_clause=where_clause,
            load_mode=load_mode,
            batch_id=batch_id,
            ingested_at=ingested_at,
            page_size=page_size,
            max_pages=args.max_pages,
        )
        logger.info("Wrote %d rows to %s (batch_id=%s)", row_count, args.output_parquet, batch_id)
        if row_count > 0:
            _load_target(args.output_parquet)
    else:
        with tempfile.TemporaryDirectory() as tmp_dir:
            parquet_path = Path(tmp_dir) / "austin_issued_permits.parquet"
            row_count = extract_to_parquet(
                parquet_path=parquet_path,
                cfg=cfg,
                where_clause=where_clause,
                load_mode=load_mode,
                batch_id=batch_id,
                ingested_at=ingested_at,
                page_size=page_size,
                max_pages=args.max_pages,
            )
            logger.info("Extracted %d rows into temporary Parquet (batch_id=%s).", row_count, batch_id)
            if row_count == 0:
                logger.info("Zero rows matched filter; skipping %s load.", args.target)
                return
            _load_target(parquet_path)


if __name__ == "__main__":
    main()
