{{ config(materialized = "table") }}

/*
  Version-over-version audit trail for Austin construction permits using the
  reusable `snapshot_changes` macro (local DuckDB DML workflow).
*/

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
