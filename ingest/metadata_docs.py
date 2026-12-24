"""Shared YAML-driven table & column metadata documentation sync for DuckDB and BigQuery.

Reads canonical descriptions from dbt YAML definitions (`sources.yml`, `schema.yml`,
`snapshots.yml`) so ingestion scripts and BigQuery batch syncs persist warehouse
documentation without duplicating description text in Python code.
"""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml

logger = logging.getLogger(__name__)

REPO_ROOT = Path(__file__).resolve().parent.parent
IDENTIFIER_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")

# Maps snapshot upstream staging refs (including ephemeral wrappers) to staging schema models.
SNAPSHOT_STAGING_FALLBACKS: dict[str, str] = {
    "snap_austin_permits": "stg_austin_permits",
    "snap_austin_zoning_cases": "stg_austin_zoning_cases",
    "snap_austin_txdot_aadt": "stg_austin_txdot_aadt",
}


@dataclass(frozen=True)
class TableMetadataSpec:
    description: str | None
    columns: dict[str, str]


def _clean_text(value: Any) -> str | None:
    if value is None:
        return None
    cleaned = " ".join(str(value).replace("\x00", "").split())
    return cleaned if cleaned else None


def _sql_quote_literal(value: str) -> str:
    return "'" + value.replace("\x00", "").replace("'", "''") + "'"


def _validate_ident(name: str) -> str:
    clean = name.strip()
    if not IDENTIFIER_RE.match(clean):
        raise ValueError(f"Unsafe SQL identifier: {name!r}")
    return clean


def _load_yaml(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {}
    with path.open("r", encoding="utf-8") as fh:
        loaded = yaml.safe_load(fh)
    return loaded if isinstance(loaded, dict) else {}


def _extract_columns(entry: dict[str, Any]) -> dict[str, str]:
    cols: dict[str, str] = {}
    for col in entry.get("columns") or []:
        if not isinstance(col, dict):
            continue
        col_name = col.get("name")
        col_desc = _clean_text(col.get("description"))
        if col_name and col_desc:
            cols[str(col_name)] = col_desc
    return cols


def _build_registry(repo_root: Path = REPO_ROOT) -> dict[tuple[str, str], TableMetadataSpec]:
    registry: dict[tuple[str, str], TableMetadataSpec] = {}

    # 1. Sources (`raw` layer): prefer dbt_duckdb sources, overlay/fallback with dbt sources.
    for src_path in (
        repo_root / "dbt" / "models" / "staging" / "sources.yml",
        repo_root / "dbt_duckdb" / "models" / "staging" / "sources.yml",
    ):
        data = _load_yaml(src_path)
        for src in data.get("sources") or []:
            if not isinstance(src, dict):
                continue
            for tbl in src.get("tables") or []:
                if not isinstance(tbl, dict) or not tbl.get("name"):
                    continue
                name = str(tbl["name"])
                existing = registry.get(("raw", name))
                merged_cols = dict(existing.columns) if existing else {}
                merged_cols.update(_extract_columns(tbl))
                desc = _clean_text(tbl.get("description")) or (existing.description if existing else None)
                registry[("raw", name)] = TableMetadataSpec(description=desc, columns=merged_cols)

    # 2. Models (`staging` & `marts`): load BigQuery project first, then overlay DuckDB project.
    model_specs: list[tuple[str, Path]] = [
        ("staging", repo_root / "dbt" / "models" / "staging" / "schema.yml"),
        ("staging", repo_root / "dbt_duckdb" / "models" / "staging" / "schema.yml"),
        ("marts", repo_root / "dbt" / "models" / "marts" / "schema.yml"),
        ("marts", repo_root / "dbt_duckdb" / "models" / "marts" / "schema.yml"),
    ]
    for layer, schema_path in model_specs:
        data = _load_yaml(schema_path)
        for model in data.get("models") or []:
            if not isinstance(model, dict) or not model.get("name"):
                continue
            name = str(model["name"])
            existing = registry.get((layer, name))
            merged_cols = dict(existing.columns) if existing else {}
            merged_cols.update(_extract_columns(model))
            desc = _clean_text(model.get("description")) or (existing.description if existing else None)
            registry[(layer, name)] = TableMetadataSpec(description=desc, columns=merged_cols)

    # 3. Snapshots (`snapshots`): inherit upstream staging column docs as fallback, then overlay snapshots.yml.
    snap_data = _load_yaml(repo_root / "dbt_duckdb" / "snapshots" / "snapshots.yml")
    for snap in snap_data.get("snapshots") or []:
        if not isinstance(snap, dict) or not snap.get("name"):
            continue
        name = str(snap["name"])
        merged_cols: dict[str, str] = {}
        fallback_stg = SNAPSHOT_STAGING_FALLBACKS.get(name)
        if fallback_stg and ("staging", fallback_stg) in registry:
            merged_cols.update(registry[("staging", fallback_stg)].columns)
        merged_cols.update(_extract_columns(snap))
        desc = _clean_text(snap.get("description"))
        registry[("snapshots", name)] = TableMetadataSpec(description=desc, columns=merged_cols)

    return registry


def resolve_table_metadata(
    table_name: str,
    logical_layer: str | None = None,
    repo_root: Path = REPO_ROOT,
) -> TableMetadataSpec | None:
    """Resolve table and column descriptions for `(logical_layer, table_name)`."""
    registry = _build_registry(repo_root=repo_root)
    if logical_layer and (logical_layer, table_name) in registry:
        return registry[(logical_layer, table_name)]
    for candidate_layer in ("marts", "snapshots", "staging", "raw"):
        if (candidate_layer, table_name) in registry:
            return registry[(candidate_layer, table_name)]
    return None


def apply_duckdb_comments(
    conn: Any,
    schema_name: str,
    table_name: str,
    logical_layer: str | None = None,
    repo_root: Path = REPO_ROOT,
) -> tuple[bool, int]:
    """Persist `COMMENT ON TABLE` and `COMMENT ON COLUMN` entries into DuckDB metadata."""
    spec = resolve_table_metadata(table_name=table_name, logical_layer=logical_layer, repo_root=repo_root)
    if spec is None:
        logger.debug("No YAML metadata found for DuckDB %s.%s; skipping comments.", schema_name, table_name)
        return False, 0

    s_clean = _validate_ident(schema_name)
    t_clean = _validate_ident(table_name)

    existing_cols = {
        row[0]
        for row in conn.execute(
            """
            SELECT column_name
            FROM information_schema.columns
            WHERE table_schema = ? AND table_name = ?
            """,
            [s_clean, t_clean],
        ).fetchall()
    }
    if not existing_cols:
        logger.debug("DuckDB table %s.%s has no visible columns; skipping comments.", s_clean, t_clean)
        return False, 0

    table_comment_applied = False
    if spec.description:
        conn.execute(f'COMMENT ON TABLE "{s_clean}"."{t_clean}" IS {_sql_quote_literal(spec.description)}')
        table_comment_applied = True

    cols_updated = 0
    for col_name, col_desc in spec.columns.items():
        if col_name not in existing_cols:
            continue
        c_clean = _validate_ident(col_name)
        conn.execute(
            f'COMMENT ON COLUMN "{s_clean}"."{t_clean}"."{c_clean}" IS {_sql_quote_literal(col_desc)}'
        )
        cols_updated += 1

    logger.info(
        "DuckDB comments applied -> %s.%s (table=%s, columns=%d/%d)",
        s_clean,
        t_clean,
        table_comment_applied,
        cols_updated,
        len(existing_cols),
    )
    return table_comment_applied, cols_updated


def apply_bigquery_descriptions(
    client: Any,
    project_id: str,
    dataset_id: str,
    table_id: str,
    logical_layer: str | None = None,
    repo_root: Path = REPO_ROOT,
    dry_run: bool = False,
) -> tuple[bool, int]:
    """Persist BigQuery table & SchemaField column descriptions via free metadata PATCH API."""
    spec = resolve_table_metadata(table_name=table_id, logical_layer=logical_layer, repo_root=repo_root)
    if spec is None:
        logger.debug("No YAML metadata found for BigQuery %s.%s.%s; skipping.", project_id, dataset_id, table_id)
        return False, 0

    if dry_run:
        return bool(spec.description), len(spec.columns)

    from google.cloud import bigquery

    table_ref = f"{project_id}.{dataset_id}.{table_id}"
    table = client.get_table(table_ref)

    update_fields: list[str] = []
    table_desc_updated = False
    if spec.description and table.description != spec.description:
        table.description = spec.description
        update_fields.append("description")
        table_desc_updated = True

    new_schema: list[bigquery.SchemaField] = []
    schema_changed = False
    cols_with_desc = 0
    for field in table.schema:
        desired = spec.columns.get(field.name)
        if desired:
            cols_with_desc += 1
        if desired and field.description != desired:
            api_repr = field.to_api_repr()
            api_repr["description"] = desired
            new_schema.append(bigquery.SchemaField.from_api_repr(api_repr))
            schema_changed = True
        else:
            new_schema.append(field)

    if schema_changed:
        table.schema = new_schema
        update_fields.append("schema")

    if update_fields:
        client.update_table(table, update_fields)
        logger.info(
            "BigQuery descriptions updated -> %s (fields=%s, described_cols=%d/%d)",
            table_ref,
            ",".join(update_fields),
            cols_with_desc,
            len(table.schema),
        )
    else:
        logger.info(
            "BigQuery descriptions already up to date -> %s (%d/%d columns documented)",
            table_ref,
            cols_with_desc,
            len(table.schema),
        )

    return bool(spec.description), cols_with_desc
