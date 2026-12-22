# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Clone the local DuckDB warehouse (`local_warehouse.duckdb`) into an isolated dev/PR copy and clean it up.

Safety Guardrails:
- Never overwrites or deletes the primary local warehouse (`local_warehouse.duckdb`).
- Preserves all `raw`, `staging`, `snapshots` (SCD Type 2 DML history), and `marts` tables
  so local and PR runs test against real baseline data in milliseconds.
"""

from __future__ import annotations

import argparse
import logging
import shutil
from pathlib import Path

DBT_DUCKDB_DIR = Path(__file__).resolve().parent.parent / "dbt_duckdb"
DEFAULT_SOURCE_DB = DBT_DUCKDB_DIR / "local_warehouse.duckdb"
DEFAULT_TARGET_DB = DBT_DUCKDB_DIR / "dev_sandbox.duckdb"
PROTECTED_DB_NAMES = frozenset({"local_warehouse.duckdb"})

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%dT%H:%M:%SZ",
)
logger = logging.getLogger("duckdb_clone_env")


def _validate_target_db(target_db: Path, source_db: Path | None = None) -> Path:
    resolved_target = target_db.resolve()
    if resolved_target.name.lower() in PROTECTED_DB_NAMES:
        raise ValueError(
            f"Refusing to modify or delete protected primary DuckDB warehouse: {resolved_target}"
        )
    if source_db is not None and resolved_target == source_db.resolve():
        raise ValueError(
            f"Target DuckDB path ({resolved_target}) cannot equal source DuckDB path."
        )
    if resolved_target.suffix.lower() != ".duckdb":
        raise ValueError(f"Target path must end with .duckdb: {target_db}")
    return resolved_target


def run_clone(source_db: Path, target_db: Path, dry_run: bool) -> None:
    resolved_source = source_db.resolve()
    resolved_target = _validate_target_db(target_db, source_db=resolved_source)

    if dry_run:
        logger.info("[DRY-RUN] Would clone DuckDB %s -> %s", resolved_source, resolved_target)
        return

    if not resolved_source.exists():
        raise FileNotFoundError(
            f"Source DuckDB database does not exist: {resolved_source}. "
            "Initialize it first with ingest/load_permits.py --target duckdb and dbt_duckdb build."
        )

    resolved_target.parent.mkdir(parents=True, exist_ok=True)
    for stale_suffix in ("", ".wal", ".tmp"):
        stale = Path(f"{resolved_target}{stale_suffix}")
        if stale.exists():
            stale.unlink()

    shutil.copy2(resolved_source, resolved_target)
    size_mb = resolved_target.stat().st_size / (1024 * 1024)
    logger.info("Cloned DuckDB warehouse -> %s (%.2f MB)", resolved_target, size_mb)


def run_cleanup(target_db: Path, dry_run: bool) -> None:
    resolved_target = _validate_target_db(target_db)
    candidates = [Path(f"{resolved_target}{suffix}") for suffix in ("", ".wal", ".tmp")]
    existing = [p for p in candidates if p.exists()]

    if dry_run:
        logger.info("[DRY-RUN] Would remove DuckDB clone files: %s", [str(p) for p in candidates])
        return

    if not existing:
        logger.info("No DuckDB clone files found at %s; nothing to clean up.", resolved_target)
        return

    for path in existing:
        path.unlink()
        logger.info("Removed DuckDB clone file: %s", path)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Clone local DuckDB warehouse to an isolated dev/PR database and clean it up."
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    clone_p = subparsers.add_parser("clone", help="Clone local_warehouse.duckdb -> dev/PR .duckdb")
    clone_p.add_argument("--source-db", type=Path, default=DEFAULT_SOURCE_DB)
    clone_p.add_argument("--target-db", type=Path, default=DEFAULT_TARGET_DB)
    clone_p.add_argument("--dry-run", action="store_true")

    clean_p = subparsers.add_parser("cleanup", help="Delete a cloned dev/PR .duckdb database")
    clean_p.add_argument("--target-db", type=Path, default=DEFAULT_TARGET_DB)
    clean_p.add_argument("--dry-run", action="store_true")

    return parser.parse_args()


def main() -> None:
    args = parse_args()
    if args.command == "clone":
        run_clone(source_db=args.source_db, target_db=args.target_db, dry_run=args.dry_run)
    elif args.command == "cleanup":
        run_cleanup(target_db=args.target_db, dry_run=args.dry_run)


if __name__ == "__main__":
    main()
