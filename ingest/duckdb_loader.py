"""Shared local DuckDB batch-load and watermark helpers for offline/local staging runs."""

from __future__ import annotations

import datetime as dt
import logging
import re
from pathlib import Path

import duckdb

try:
    from ingest.metadata_docs import apply_duckdb_comments
except ImportError:
    from metadata_docs import apply_duckdb_comments

logger = logging.getLogger(__name__)

DEFAULT_DUCKDB_PATH = Path(__file__).resolve().parent.parent / "dbt_duckdb" / "local_warehouse.duckdb"
IDENTIFIER_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


def _quote_ident(name: str) -> str:
    if not IDENTIFIER_RE.match(name):
        raise ValueError(f"Unsafe SQL identifier: {name!r}")
    return f'"{name}"'


def query_duckdb_high_watermark(
    db_path: Path,
    schema_name: str,
    table_name: str,
    scan_partition_days: int,
) -> dt.date | None:
    """Fetch MAX(issue_date, statusdate) from local DuckDB raw permits table."""
    if not db_path.exists():
        logger.info("Local DuckDB file %s does not exist yet; skipping watermark lookup.", db_path)
        return None

    conn = duckdb.connect(str(db_path), read_only=True)
    try:
        exists = conn.execute(
            """
            SELECT COUNT(*)
            FROM information_schema.tables
            WHERE table_schema = ? AND table_name = ?
            """,
            [schema_name, table_name],
        ).fetchone()
        if not exists or exists[0] == 0:
            logger.info("Local table %s.%s does not exist yet; skipping watermark lookup.", schema_name, table_name)
            return None

        q_schema = _quote_ident(schema_name)
        q_table = _quote_ident(table_name)
        sql = f"""
            SELECT
                GREATEST(
                    COALESCE(MAX(CASE WHEN issue_date <= CURRENT_DATE THEN issue_date END), DATE '1900-01-01'),
                    COALESCE(MAX(CASE WHEN statusdate <= CURRENT_DATE THEN statusdate END), DATE '1900-01-01')
                ) AS max_watermark
            FROM {q_schema}.{q_table}
            WHERE _ingested_at >= CURRENT_TIMESTAMP - INTERVAL '{int(scan_partition_days)} days'
        """
        row = conn.execute(sql).fetchone()
        if not row or row[0] is None:
            return None
        max_wm = row[0]
        if isinstance(max_wm, dt.datetime):
            max_wm = max_wm.date()
        if max_wm <= dt.date(1900, 1, 1):
            return None
        return max_wm
    finally:
        conn.close()


def load_parquet_to_duckdb(
    db_path: Path,
    schema_name: str,
    table_name: str,
    parquet_path: Path,
    full_refresh: bool,
) -> int:
    """Load a local Parquet extract into DuckDB (CREATE OR REPLACE on truncate, INSERT on append)."""
    db_path.parent.mkdir(parents=True, exist_ok=True)
    q_schema = _quote_ident(schema_name)
    q_table = _quote_ident(table_name)
    parquet_str = str(parquet_path.resolve())

    conn = duckdb.connect(str(db_path))
    try:
        conn.execute(f"CREATE SCHEMA IF NOT EXISTS {q_schema}")
        exists = conn.execute(
            """
            SELECT COUNT(*)
            FROM information_schema.tables
            WHERE table_schema = ? AND table_name = ?
            """,
            [schema_name, table_name],
        ).fetchone()
        table_exists = bool(exists and exists[0] > 0)

        if full_refresh or not table_exists:
            mode = "CREATE OR REPLACE"
            conn.execute(
                f"CREATE OR REPLACE TABLE {q_schema}.{q_table} AS SELECT * FROM read_parquet(?)",
                [parquet_str],
            )
        else:
            mode = "INSERT APPEND"
            conn.execute(
                f"INSERT INTO {q_schema}.{q_table} SELECT * FROM read_parquet(?)",
                [parquet_str],
            )

        count_row = conn.execute(f"SELECT COUNT(*) FROM {q_schema}.{q_table}").fetchone()
        total_rows = int(count_row[0]) if count_row else 0
        apply_duckdb_comments(conn, schema_name=schema_name, table_name=table_name, logical_layer="raw")
        logger.info(
            "DuckDB load complete -> %s (%s.%s, mode=%s, total_rows=%d)",
            db_path,
            schema_name,
            table_name,
            mode,
            total_rows,
        )
        return total_rows
    finally:
        conn.close()
