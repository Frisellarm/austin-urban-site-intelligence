{{ config(materialized = "table") }}

/*
  DuckDB Mart: Unified 14-Day Snapshot Audit Log.
  - Combines post-baseline SCD Type 2 transitions across Permits, Zoning Cases,
    and TxDOT Traffic snapshots using the reusable `snapshot_changes` macro,
    filtered to the trailing 14 days for the Tremor Audit Dashboard.
*/

WITH zoning_changes AS (
    {{ snapshot_changes(
        ref('snap_austin_zoning_cases'),
        unique_key='folder_rsn',
        tracked_cols=[
            'detailed_status',
            'proposed_zoning',
            'proposed_land_use',
            'status_date',
            'final_date',
            'is_active_zoning_case',
        ],
        context_cols=[
            'case_number',
            'zip_code',
            'council_district',
        ],
        changes_only=true
    ) }}
),

permit_changes AS (
    {{ snapshot_changes(
        ref('snap_austin_permits'),
        unique_key='permit_number',
        tracked_cols=[
            'status_current',
            'status_date',
            'expires_date',
            'total_job_valuation',
            'housing_units',
        ],
        context_cols=[
            'original_zip',
            'council_district',
            'permit_class_mapped',
        ],
        changes_only=true
    ) }}
),

aadt_changes AS (
    {{ snapshot_changes(
        ref('snap_austin_txdot_aadt'),
        unique_key='object_id',
        tracked_cols=[
            'aadt_current',
            'extract_date',
            'is_major_corridor',
        ],
        context_cols=[
            'route_name',
            'route_prefix',
        ],
        changes_only=true
    ) }}
),

unified AS (
    SELECT
        CONCAT('Zoning Cases|', folder_rsn, '|v', CAST(version_number AS VARCHAR)) AS audit_id,
        'Zoning Cases' AS dataset_name,
        'snap_austin_zoning_cases' AS snapshot_table,
        folder_rsn AS record_key,
        case_number AS secondary_label,
        zip_code,
        council_district,
        version_number,
        change_type,
        changed_at,
        CAST(changed_at AS DATE) AS changed_date,
        changed_fields,
        change_summary,
        is_current
    FROM zoning_changes

    UNION ALL

    SELECT
        CONCAT('Permits|', permit_number, '|v', CAST(version_number AS VARCHAR)) AS audit_id,
        'Permits' AS dataset_name,
        'snap_austin_permits' AS snapshot_table,
        permit_number AS record_key,
        permit_class_mapped AS secondary_label,
        original_zip AS zip_code,
        council_district,
        version_number,
        change_type,
        changed_at,
        CAST(changed_at AS DATE) AS changed_date,
        changed_fields,
        change_summary,
        is_current
    FROM permit_changes

    UNION ALL

    SELECT
        CONCAT('TxDOT Traffic|', CAST(object_id AS VARCHAR), '|v', CAST(version_number AS VARCHAR)) AS audit_id,
        'TxDOT Traffic' AS dataset_name,
        'snap_austin_txdot_aadt' AS snapshot_table,
        CAST(object_id AS VARCHAR) AS record_key,
        route_name AS secondary_label,
        CAST(NULL AS VARCHAR) AS zip_code,
        CAST(NULL AS BIGINT) AS council_district,
        version_number,
        change_type,
        changed_at,
        CAST(changed_at AS DATE) AS changed_date,
        changed_fields,
        change_summary,
        is_current
    FROM aadt_changes
),

windowed AS (
    SELECT
        *,
        MAX(changed_at) OVER () AS max_changed_at
    FROM unified
)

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
    changed_date,
    changed_fields,
    change_summary,
    is_current
FROM windowed
WHERE CAST(changed_at AS TIMESTAMP) >= CAST(CURRENT_TIMESTAMP - INTERVAL '14 days' AS TIMESTAMP)
   OR CAST(changed_at AS TIMESTAMP) >= CAST(max_changed_at - INTERVAL '14 days' AS TIMESTAMP)
ORDER BY changed_at DESC, dataset_name ASC, record_key ASC
