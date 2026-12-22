{{ config(materialized = "table") }}

/*
  Version-over-version audit trail for City of Austin zoning cases using the
  reusable `snapshot_changes` macro (local DuckDB DML workflow).
*/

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
