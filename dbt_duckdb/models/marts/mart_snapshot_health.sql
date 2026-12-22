{{ config(materialized = "table") }}

/*
  DuckDB Mart: Snapshot Coverage & 14-Day Change Health Summary.
  - Reports active record counts, superseded historical versions, and transitions
    captured within the trailing 14 days across all three SCD Type 2 snapshots.
*/

WITH permits_health AS (
    SELECT
        'Permits' AS dataset_name,
        'snap_austin_permits' AS snapshot_table,
        COUNT(*) AS total_versions,
        COUNT(*) FILTER (WHERE dbt_valid_to IS NULL) AS active_records,
        COUNT(*) FILTER (WHERE dbt_valid_to IS NOT NULL) AS historical_versions,
        MAX(dbt_valid_from) AS latest_snapshot_at
    FROM {{ ref('snap_austin_permits') }}
),

zoning_health AS (
    SELECT
        'Zoning Cases' AS dataset_name,
        'snap_austin_zoning_cases' AS snapshot_table,
        COUNT(*) AS total_versions,
        COUNT(*) FILTER (WHERE dbt_valid_to IS NULL) AS active_records,
        COUNT(*) FILTER (WHERE dbt_valid_to IS NOT NULL) AS historical_versions,
        MAX(dbt_valid_from) AS latest_snapshot_at
    FROM {{ ref('snap_austin_zoning_cases') }}
),

aadt_health AS (
    SELECT
        'TxDOT Traffic' AS dataset_name,
        'snap_austin_txdot_aadt' AS snapshot_table,
        COUNT(*) AS total_versions,
        COUNT(*) FILTER (WHERE dbt_valid_to IS NULL) AS active_records,
        COUNT(*) FILTER (WHERE dbt_valid_to IS NOT NULL) AS historical_versions,
        MAX(dbt_valid_from) AS latest_snapshot_at
    FROM {{ ref('snap_austin_txdot_aadt') }}
),

combined_health AS (
    SELECT * FROM permits_health
    UNION ALL
    SELECT * FROM zoning_health
    UNION ALL
    SELECT * FROM aadt_health
),

changes_14d AS (
    SELECT
        dataset_name,
        COUNT(*) AS changes_last_14d
    FROM {{ ref('mart_snapshot_audit_log_14d') }}
    GROUP BY dataset_name
)

SELECT
    h.dataset_name,
    h.snapshot_table,
    h.total_versions,
    h.active_records,
    h.historical_versions,
    COALESCE(c.changes_last_14d, 0) AS changes_last_14d,
    h.latest_snapshot_at
FROM combined_health AS h
LEFT JOIN changes_14d AS c
    ON h.dataset_name = c.dataset_name
ORDER BY h.active_records DESC
