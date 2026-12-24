# /// script
# requires-python = ">=3.11"
# dependencies = [
#     "duckdb>=1.1.0",
#     "google-cloud-bigquery>=3.25.0",
#     "pyarrow>=17.0.0",
#     "python-dotenv>=1.0.1",
#     "pyyaml>=6.0.2",
# ]
# ///
"""Sync DuckDB snapshot and 14-day audit tables to/from BigQuery using free batch Parquet loads.

Cost & Sandbox Guardrails ($0.00/mo):
- Zero BigQuery DML (`MERGE`/`UPDATE`/`DELETE`): pushes via `load_table_from_file()`
  with `WRITE_TRUNCATE` from local Snappy Parquet, which is 100% Sandbox-compatible.
- `pull` restores prior `snapshots.*` history from BigQuery into DuckDB via REST
  `list_rows().to_arrow(create_bqstorage_client=False)` so ephemeral CI runners retain
  SCD Type 2 history across nightly runs.
"""

from __future__ import annotations

import argparse
import logging
import os
import re
import sys
import tempfile
from pathlib import Path

import duckdb
import pyarrow.parquet as pq
from dotenv import find_dotenv, load_dotenv
from google.api_core.exceptions import Forbidden, NotFound
from google.cloud import bigquery

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ingest.metadata_docs import apply_bigquery_descriptions, apply_duckdb_comments

DEFAULT_DUCKDB_PATH = Path(__file__).resolve().parent.parent / "dbt_duckdb" / "local_warehouse.duckdb"
IDENTIFIER_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")

DEFAULT_AUDIT_MART_TABLES = [
    "mart_snapshot_audit_log_14d",
    "mart_snapshot_health",
    "mart_zoning_change_log",
    "mart_permit_change_log",
    "mart_zip_permit_change_summary",
]

DEFAULT_SNAPSHOT_TABLES = [
    "snap_austin_zoning_cases",
    "snap_austin_permits",
    "snap_austin_txdot_aadt",
]

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%dT%H:%M:%SZ",
)
logger = logging.getLogger("sync_duckdb_to_bigquery")


def _validate_ident(name: str) -> str:
    clean = name.strip()
    if not IDENTIFIER_RE.match(clean):
        raise ValueError(f"Unsafe SQL identifier: {name!r}")
    return clean


def ensure_bq_dataset(
    client: bigquery.Client,
    project_id: str,
    dataset_id: str,
    location: str,
) -> None:
    dataset_ref = f"{project_id}.{dataset_id}"
    try:
        client.get_dataset(dataset_ref)
    except NotFound:
        ds = bigquery.Dataset(dataset_ref)
        ds.location = location
        try:
            client.create_dataset(ds, exists_ok=True)
            logger.info("Created missing BigQuery dataset: %s (location=%s)", dataset_ref, location)
        except Forbidden as exc:
            raise RuntimeError(
                f"Dataset '{dataset_ref}' does not exist and credentials lack dataset creation access."
            ) from exc


def _duckdb_table_exists(conn: duckdb.DuckDBPyConnection, schema_name: str, table_name: str) -> bool:
    rows = conn.execute(
        """
        SELECT COUNT(*)
        FROM information_schema.tables
        WHERE table_schema = ? AND table_name = ?
        """,
        [schema_name, table_name],
    ).fetchall()
    return bool(rows and rows[0][0] > 0)


def run_push(
    duckdb_path: Path,
    project_id: str,
    location: str,
    marts_dataset: str,
    snapshots_dataset: str,
    include_snapshots: bool,
    dry_run: bool,
) -> None:
    if not duckdb_path.exists():
        raise FileNotFoundError(f"DuckDB database not found: {duckdb_path}")

    sync_plan: list[tuple[str, str, str]] = [
        ("marts", marts_dataset, tbl) for tbl in DEFAULT_AUDIT_MART_TABLES
    ]
    if include_snapshots:
        sync_plan.extend(("snapshots", snapshots_dataset, tbl) for tbl in DEFAULT_SNAPSHOT_TABLES)

    conn = duckdb.connect(str(duckdb_path), read_only=True)
    bq_client: bigquery.Client | None = None
    if not dry_run:
        bq_client = bigquery.Client(project=project_id, location=location)
        ensured_datasets: set[str] = set()
        for _, dst_ds, _ in sync_plan:
            ds_clean = _validate_ident(dst_ds)
            if ds_clean not in ensured_datasets:
                ensure_bq_dataset(bq_client, project_id=project_id, dataset_id=ds_clean, location=location)
                ensured_datasets.add(ds_clean)

    try:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp_path = Path(tmp_dir)
            for src_schema, dst_ds, table_name in sync_plan:
                s_clean = _validate_ident(src_schema)
                d_clean = _validate_ident(dst_ds)
                t_clean = _validate_ident(table_name)

                if not _duckdb_table_exists(conn, s_clean, t_clean):
                    logger.warning("Skipping missing DuckDB table %s.%s", s_clean, t_clean)
                    continue

                arrow_tbl = conn.sql(f'SELECT * FROM "{s_clean}"."{t_clean}"').to_arrow_table()
                parquet_file = tmp_path / f"{s_clean}__{t_clean}.parquet"
                pq.write_table(arrow_tbl, parquet_file, compression="snappy")
                size_kb = parquet_file.stat().st_size / 1024.0

                if dry_run:
                    has_tbl_doc, doc_cols = apply_bigquery_descriptions(
                        client=None,
                        project_id=project_id,
                        dataset_id=d_clean,
                        table_id=t_clean,
                        logical_layer=s_clean,
                        dry_run=True,
                    )
                    logger.info(
                        "[DRY-RUN] Would batch load %s.%s -> %s.%s.%s (%d rows, %.1f KB Parquet; docs: table=%s, %d cols)",
                        s_clean,
                        t_clean,
                        project_id,
                        d_clean,
                        t_clean,
                        arrow_tbl.num_rows,
                        size_kb,
                        has_tbl_doc,
                        doc_cols,
                    )
                    continue

                assert bq_client is not None
                table_ref = f"{project_id}.{d_clean}.{t_clean}"
                job_config = bigquery.LoadJobConfig(
                    source_format=bigquery.SourceFormat.PARQUET,
                    write_disposition=bigquery.WriteDisposition.WRITE_TRUNCATE,
                )
                with parquet_file.open("rb") as fh:
                    job = bq_client.load_table_from_file(
                        fh, table_ref, location=location, job_config=job_config
                    )
                job.result()
                apply_bigquery_descriptions(
                    client=bq_client,
                    project_id=project_id,
                    dataset_id=d_clean,
                    table_id=t_clean,
                    logical_layer=s_clean,
                )
                logger.info(
                    "Batch-loaded %s.%s -> %s (%d rows, %.1f KB)",
                    s_clean,
                    t_clean,
                    table_ref,
                    arrow_tbl.num_rows,
                    size_kb,
                )
    finally:
        conn.close()


def run_pull(
    duckdb_path: Path,
    project_id: str,
    location: str,
    snapshots_dataset: str,
    dry_run: bool,
) -> None:
    d_clean = _validate_ident(snapshots_dataset)
    if dry_run:
        for tbl in DEFAULT_SNAPSHOT_TABLES:
            logger.info(
                "[DRY-RUN] Would pull %s.%s.%s -> %s (snapshots.%s)",
                project_id,
                d_clean,
                tbl,
                duckdb_path,
                tbl,
            )
        return

    bq_client = bigquery.Client(project=project_id, location=location)
    duckdb_path.parent.mkdir(parents=True, exist_ok=True)
    conn = duckdb.connect(str(duckdb_path))
    try:
        conn.execute('CREATE SCHEMA IF NOT EXISTS "snapshots"')
        for tbl in DEFAULT_SNAPSHOT_TABLES:
            t_clean = _validate_ident(tbl)
            table_ref = f"{project_id}.{d_clean}.{t_clean}"
            try:
                bq_client.get_table(table_ref)
            except NotFound:
                logger.info("No prior snapshot table at %s; DuckDB will initialize baseline.", table_ref)
                continue

            arrow_tbl = bq_client.list_rows(table_ref).to_arrow(create_bqstorage_client=False)
            if arrow_tbl.num_rows == 0:
                logger.info("Snapshot table %s is empty; skipping pull.", table_ref)
                continue

            conn.register("_bq_pull_stage", arrow_tbl)
            conn.execute(
                f'CREATE OR REPLACE TABLE "snapshots"."{t_clean}" AS SELECT * FROM _bq_pull_stage'
            )
            conn.unregister("_bq_pull_stage")
            apply_duckdb_comments(
                conn,
                schema_name="snapshots",
                table_name=t_clean,
                logical_layer="snapshots",
            )
            logger.info(
                "Pulled %s -> %s (snapshots.%s, %d rows)",
                table_ref,
                duckdb_path,
                t_clean,
                arrow_tbl.num_rows,
            )
    finally:
        conn.close()


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Sync DuckDB snapshot & 14d audit tables to/from BigQuery without DML."
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    for cmd in ("push", "pull"):
        sub = subparsers.add_parser(cmd)
        sub.add_argument(
            "--duckdb-path",
            type=Path,
            default=Path(os.environ.get("DUCKDB_PATH") or str(DEFAULT_DUCKDB_PATH)),
        )
        sub.add_argument("--project-id", default=os.environ.get("GCP_PROJECT_ID", "atx-permits-dw-prod"))
        sub.add_argument("--location", default="US")
        sub.add_argument("--bq-target", choices=["prod", "dev"], default="prod")
        sub.add_argument("--snapshots-dataset", default=None)
        sub.add_argument("--dry-run", action="store_true")
        if cmd == "push":
            sub.add_argument("--marts-dataset", default=None)
            sub.add_argument(
                "--include-snapshots",
                action="store_true",
                help="Also batch-load raw SCD Type 2 snapshot tables (`snapshots.snap_*`) to BigQuery.",
            )

    return parser.parse_args()


def main() -> None:
    load_dotenv(find_dotenv(usecwd=True), override=False)
    args = parse_args()
    default_marts = "dev_sandbox" if args.bq_target == "dev" else "marts"
    default_snaps = "dev_sandbox" if args.bq_target == "dev" else "snapshots"
    snapshots_ds = args.snapshots_dataset or default_snaps

    if args.command == "push":
        marts_ds = args.marts_dataset or default_marts
        run_push(
            duckdb_path=args.duckdb_path,
            project_id=args.project_id,
            location=args.location,
            marts_dataset=marts_ds,
            snapshots_dataset=snapshots_ds,
            include_snapshots=args.include_snapshots,
            dry_run=args.dry_run,
        )
    elif args.command == "pull":
        run_pull(
            duckdb_path=args.duckdb_path,
            project_id=args.project_id,
            location=args.location,
            snapshots_dataset=snapshots_ds,
            dry_run=args.dry_run,
        )


if __name__ == "__main__":
    main()
