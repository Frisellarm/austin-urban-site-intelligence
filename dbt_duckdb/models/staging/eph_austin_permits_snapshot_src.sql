{{ config(materialized = "ephemeral") }}

/*
  Slim snapshot input for stg_austin_permits excluding wide free-text `description`
  so local DuckDB SCD Type 2 version history stays compact.
*/

SELECT
    permit_number,
    permit_type,
    permit_type_desc,
    work_class,
    permit_class_mapped,
    permit_class,
    applied_date,
    issue_date,
    status_date,
    calendar_year_issued,
    expires_date,
    status_current,
    original_zip,
    council_district,
    latitude,
    longitude,
    total_job_valuation,
    total_new_add_sqft,
    housing_units,
    approval_latency_days,
    has_inverted_review_dates,
    socrata_updated_at,
    _ingested_at,
    _batch_id,
    _load_mode
FROM {{ ref('stg_austin_permits') }}
