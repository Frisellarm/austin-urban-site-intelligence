{{
    config(
        materialized = "incremental",
        unique_key = "permit_number",
        incremental_strategy = "merge",
        on_schema_change = "sync_all_columns",
        partition_by = {
            "field": "issue_date",
            "data_type": "date",
            "granularity": "month"
        },
        cluster_by = ["original_zip", "permit_class_mapped", "permit_type"]
    )
}}

/*
  Staging model for City of Austin Issued Construction Permits (Socrata 3syk-w9eu).
  - Prunes raw partitions via _ingested_at during incremental runs.
  - Deduplicates by permit_number, retaining the latest _ingested_at / socrata_updated_at.
  - Normalizes ZIP codes, validates coordinate/valuation/district bounds, and safely
    calculates approval_latency_days (guarding against ~860 inverted Socrata dates).
*/

WITH source_pruned AS (
    SELECT
        permit_number,
        permittype,
        permit_type_desc,
        work_class,
        permit_class_mapped,
        permit_class,
        applieddate,
        issue_date,
        statusdate,
        calendar_year_issued,
        expiresdate,
        status_current,
        original_zip,
        council_district,
        latitude,
        longitude,
        total_job_valuation,
        total_new_add_sqft,
        housing_units,
        description,
        socrata_updated_at,
        _ingested_at,
        _batch_id,
        _load_mode
    FROM {{ source('austin_open_data', 'austin_issued_permits') }}
    WHERE permit_number IS NOT NULL
      AND TRIM(permit_number) != ''
    {% if is_incremental() %}
      AND _ingested_at >= TIMESTAMP_SUB(
          CURRENT_TIMESTAMP(),
          INTERVAL {{ var('lookback_days', 15) }} DAY
      )
    {% endif %}
),

deduplicated AS (
    SELECT
        *,
        ROW_NUMBER() OVER (
            PARTITION BY TRIM(permit_number)
            ORDER BY _ingested_at DESC, statusdate DESC, socrata_updated_at DESC
        ) AS _row_num
    FROM source_pruned
),

cleaned AS (
    SELECT
        TRIM(permit_number) AS permit_number,
        NULLIF(TRIM(permittype), '') AS permit_type,
        NULLIF(TRIM(permit_type_desc), '') AS permit_type_desc,
        NULLIF(TRIM(work_class), '') AS work_class,
        NULLIF(TRIM(permit_class_mapped), '') AS permit_class_mapped,
        NULLIF(TRIM(permit_class), '') AS permit_class,
        applieddate AS applied_date,
        issue_date,
        statusdate AS status_date,
        COALESCE(calendar_year_issued, EXTRACT(YEAR FROM issue_date)) AS calendar_year_issued,
        expiresdate AS expires_date,
        NULLIF(TRIM(status_current), '') AS status_current,
        REGEXP_EXTRACT(TRIM(original_zip), r'^(\d{5})') AS original_zip,
        CASE
            WHEN council_district BETWEEN 1 AND 10 THEN council_district
            ELSE NULL
        END AS council_district,
        CASE
            WHEN latitude BETWEEN 29.0 AND 31.5 THEN latitude
            ELSE NULL
        END AS latitude,
        CASE
            WHEN longitude BETWEEN -99.0 AND -96.5 THEN longitude
            ELSE NULL
        END AS longitude,
        CASE
            WHEN total_job_valuation >= 0 THEN total_job_valuation
            ELSE NULL
        END AS total_job_valuation,
        CASE
            WHEN total_new_add_sqft >= 0 THEN total_new_add_sqft
            ELSE NULL
        END AS total_new_add_sqft,
        CASE
            WHEN housing_units >= 0 THEN housing_units
            ELSE NULL
        END AS housing_units,
        NULLIF(TRIM(description), '') AS description,
        CASE
            WHEN applieddate IS NOT NULL
             AND issue_date IS NOT NULL
             AND issue_date >= applieddate
            THEN DATE_DIFF(issue_date, applieddate, DAY)
            ELSE NULL
        END AS approval_latency_days,
        COALESCE(
            applieddate IS NOT NULL
            AND issue_date IS NOT NULL
            AND issue_date < applieddate,
            FALSE
        ) AS has_inverted_review_dates,
        socrata_updated_at,
        _ingested_at,
        _batch_id,
        _load_mode
    FROM deduplicated
    WHERE _row_num = 1
)

SELECT * FROM cleaned
