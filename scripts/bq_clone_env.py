# /// script
# requires-python = ">=3.11"
# dependencies = [
#     "google-cloud-bigquery>=3.25.0",
#     "python-dotenv>=1.0.1",
# ]
# ///
"""Clone production BigQuery datasets into isolated dev/PR datasets and clean them up.

Safety & Cost Guardrails ($0.00/mo):
- Never modifies or deletes protected production datasets (`raw`, `staging`, `marts`, `snapshots`).
- Uses zero-copy `CREATE OR REPLACE TABLE ... CLONE ...` when billing/storage allows it
  (free base storage; only differential edits consume active storage).
- Automatically falls back to DDL `CREATE OR REPLACE TABLE ... AS SELECT *` if BigQuery
  Sandbox rejects `CLONE` without an attached billing account.
"""

from __future__ import annotations

import argparse
import logging
import os
import re
from typing import Iterable

from dotenv import find_dotenv, load_dotenv
from google.api_core.exceptions import BadRequest, Forbidden, NotFound
from google.cloud import bigquery

PROTECTED_DATASETS = frozenset({"raw", "staging", "marts", "snapshots"})
IDENTIFIER_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%dT%H:%M:%SZ",
)
logger = logging.getLogger("bq_clone_env")


def validate_dataset_name(name: str, allow_protected: bool = False) -> str:
    clean = name.strip()
    if not IDENTIFIER_RE.match(clean):
        raise ValueError(f"Invalid BigQuery dataset identifier: {name!r}")
    if not allow_protected and clean.lower() in PROTECTED_DATASETS:
        raise ValueError(
            f"Refusing destructive operation on protected dataset {clean!r}. "
            f"Protected datasets: {sorted(PROTECTED_DATASETS)}"
        )
    return clean


def ensure_dataset_exists(
    client: bigquery.Client,
    project_id: str,
    dataset_id: str,
    location: str,
) -> None:
    dataset_ref = f"{project_id}.{dataset_id}"
    try:
        client.get_dataset(dataset_ref)
        logger.info("Verified target dataset exists: %s", dataset_ref)
    except NotFound:
        dataset = bigquery.Dataset(dataset_ref)
        dataset.location = location
        client.create_dataset(dataset, exists_ok=True)
        logger.info("Created target dataset: %s (location=%s)", dataset_ref, location)


def build_clone_sql(
    project_id: str,
    source_dataset: str,
    target_dataset: str,
    table_name: str,
    use_ctas: bool = False,
) -> str:
    src_ref = f"`{project_id}.{source_dataset}.{table_name}`"
    dst_ref = f"`{project_id}.{target_dataset}.{table_name}`"
    if use_ctas:
        return f"CREATE OR REPLACE TABLE {dst_ref} AS SELECT * FROM {src_ref}"
    return f"CREATE OR REPLACE TABLE {dst_ref} CLONE {src_ref}"


def _clone_single_table(
    client: bigquery.Client,
    project_id: str,
    source_dataset: str,
    target_dataset: str,
    table_name: str,
    location: str,
    clone_mode: str,
) -> str:
    if clone_mode in ("auto", "clone"):
        clone_sql = build_clone_sql(project_id, source_dataset, target_dataset, table_name, use_ctas=False)
        try:
            client.query(clone_sql, location=location).result()
            return "CLONE"
        except (BadRequest, Forbidden) as exc:
            msg = str(exc).lower()
            if clone_mode == "clone":
                raise
            if "billing" in msg or "sandbox" in msg or "clone" in msg or "free tier" in msg:
                logger.warning(
                    "Zero-copy CLONE unavailable on %s.%s (%s); falling back to CTAS DDL.",
                    source_dataset,
                    table_name,
                    exc,
                )
            else:
                raise

    ctas_sql = build_clone_sql(project_id, source_dataset, target_dataset, table_name, use_ctas=True)
    client.query(ctas_sql, location=location).result()
    return "CTAS"


def run_clone(
    project_id: str,
    source_datasets: Iterable[str],
    target_dataset: str,
    location: str,
    clone_mode: str,
    dry_run: bool,
) -> None:
    target = validate_dataset_name(target_dataset, allow_protected=False)
    sources = [validate_dataset_name(ds, allow_protected=True) for ds in source_datasets]
    if target in sources:
        raise ValueError(f"Target dataset {target!r} cannot be one of the source datasets {sources}.")

    if dry_run:
        logger.info("[DRY-RUN] Would ensure dataset %s.%s (location=%s)", project_id, target, location)
        for src in sources:
            logger.info("[DRY-RUN] Would inspect tables in %s.%s and clone/CTAS -> %s.%s", project_id, src, project_id, target)
            sample_sql = build_clone_sql(project_id, src, target, "<table_name>", use_ctas=(clone_mode == "ctas"))
            logger.info("[DRY-RUN] Example SQL: %s", sample_sql)
        return

    client = bigquery.Client(project=project_id, location=location)
    ensure_dataset_exists(client, project_id=project_id, dataset_id=target, location=location)

    cloned_count = 0
    seen_tables: set[str] = set()

    for src in sources:
        src_ref = f"{project_id}.{src}"
        try:
            tables = list(client.list_tables(src_ref))
        except NotFound:
            logger.warning("Source dataset %s does not exist; skipping.", src_ref)
            continue

        for item in tables:
            if item.table_type not in {"TABLE", "CLONE", "SNAPSHOT"}:
                logger.info("Skipping non-table %s.%s (type=%s)", src, item.table_id, item.table_type)
                continue
            if item.table_id in seen_tables:
                logger.warning(
                    "Table name collision for %s in %s; keeping earlier cloned copy in %s.",
                    item.table_id,
                    src,
                    target,
                )
                continue
            seen_tables.add(item.table_id)
            method = _clone_single_table(
                client=client,
                project_id=project_id,
                source_dataset=src,
                target_dataset=target,
                table_name=item.table_id,
                location=location,
                clone_mode=clone_mode,
            )
            cloned_count += 1
            logger.info("Cloned (%s) %s.%s -> %s.%s", method, src, item.table_id, target, item.table_id)

    logger.info("Finished cloning %d table(s) into %s.%s.", cloned_count, project_id, target)


def run_cleanup(
    project_id: str,
    target_dataset: str,
    location: str,
    delete_dataset: bool,
    dry_run: bool,
) -> None:
    target = validate_dataset_name(target_dataset, allow_protected=False)
    dataset_ref = f"{project_id}.{target}"

    if dry_run:
        action = "delete dataset and all tables" if delete_dataset else "delete all tables inside dataset"
        logger.info("[DRY-RUN] Would %s: %s", action, dataset_ref)
        return

    client = bigquery.Client(project=project_id, location=location)
    try:
        client.get_dataset(dataset_ref)
    except NotFound:
        logger.info("Target dataset %s does not exist; nothing to clean up.", dataset_ref)
        return

    if delete_dataset:
        try:
            client.delete_dataset(dataset_ref, delete_contents=True, not_found_ok=True)
            logger.info("Deleted ephemeral dataset %s (including all cloned tables).", dataset_ref)
            return
        except Forbidden as exc:
            logger.warning(
                "Lacked permission to drop dataset container %s (%s); deleting tables inside it instead.",
                dataset_ref,
                exc,
            )

    deleted = 0
    for item in client.list_tables(dataset_ref):
        table_ref = f"{dataset_ref}.{item.table_id}"
        client.delete_table(table_ref, not_found_ok=True)
        deleted += 1
        logger.info("Deleted cloned table/view: %s", table_ref)
    logger.info("Cleanup complete for %s (%d object(s) removed).", dataset_ref, deleted)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Clone prod BigQuery datasets to dev/PR datasets and clean up.")
    subparsers = parser.add_subparsers(dest="command", required=True)

    for sub_name in ("clone", "cleanup"):
        sub = subparsers.add_parser(sub_name)
        sub.add_argument("--project-id", default=os.environ.get("GCP_PROJECT_ID", "atx-permits-dw-prod"))
        sub.add_argument("--location", default="US")
        sub.add_argument("--target-dataset", required=True, help="Destination dev or PR dataset (never raw/staging/marts).")
        sub.add_argument("--dry-run", action="store_true", help="Print planned actions without calling BigQuery.")
        if sub_name == "clone":
            sub.add_argument(
                "--source-datasets",
                nargs="+",
                default=["raw", "staging", "marts"],
                help="Source prod datasets to clone (default: raw staging marts).",
            )
            sub.add_argument(
                "--clone-mode",
                choices=["auto", "clone", "ctas"],
                default="auto",
                help="Clone strategy: auto (CLONE with Sandbox CTAS fallback), clone, or ctas.",
            )
        else:
            sub.add_argument(
                "--keep-dataset",
                action="store_true",
                help="Delete tables inside target dataset while keeping the empty dataset container.",
            )

    return parser.parse_args()


def main() -> None:
    load_dotenv(find_dotenv(usecwd=True), override=False)
    args = parse_args()

    if args.command == "clone":
        run_clone(
            project_id=args.project_id,
            source_datasets=args.source_datasets,
            target_dataset=args.target_dataset,
            location=args.location,
            clone_mode=args.clone_mode,
            dry_run=args.dry_run,
        )
    elif args.command == "cleanup":
        run_cleanup(
            project_id=args.project_id,
            target_dataset=args.target_dataset,
            location=args.location,
            delete_dataset=not args.keep_dataset,
            dry_run=args.dry_run,
        )


if __name__ == "__main__":
    main()
