{{
    config(
        materialized = "table",
        cluster_by = ["zip_code", "council_district", "detailed_status"]
    )
}}

/*
  Staging model for City of Austin Zoning Cases (Socrata edir-dcnf).
  - Deduplicates by folder_rsn, normalizes snake_case column names, validates Austin
    coordinates/districts, and classifies commercial or mixed-use rezonings.
*/

WITH base AS (
    SELECT
        NULLIF(TRIM(folderrsn), '') AS folder_rsn,
        NULLIF(TRIM(case_number), '') AS case_number,
        NULLIF(TRIM(permit_number), '') AS permit_number,
        NULLIF(TRIM(case_name), '') AS case_name,
        NULLIF(TRIM(case_type), '') AS case_type,
        NULLIF(TRIM(work_type), '') AS work_type,
        NULLIF(TRIM(sub_type), '') AS sub_type,
        NULLIF(TRIM(detailed_status), '') AS detailed_status,
        NULLIF(TRIM(existing_zoning), '') AS existing_zoning,
        NULLIF(TRIM(proposed_zoning), '') AS proposed_zoning,
        NULLIF(TRIM(existing_land_use), '') AS existing_land_use,
        NULLIF(TRIM(proposed_land_use), '') AS proposed_land_use,
        (
            REGEXP_CONTAINS(
                UPPER(COALESCE(proposed_zoning, '')),
                r'\b(CS|GR|LR|CBD|MU|VMU|TOD|PUD|DMU|NBG|ERC|W/LO|GO|LO)\b'
            )
            OR UPPER(COALESCE(proposed_land_use, '')) LIKE '%COMMERCIAL%'
            OR UPPER(COALESCE(proposed_land_use, '')) LIKE '%MIXED%'
        ) AS is_commercial_or_mixed_use_rezoning,
        COALESCE(
            NULLIF(TRIM(detailed_status), '') NOT IN ('Closed', 'Expired', 'Withdrawn', 'Denied', 'Void'),
            FALSE
        ) AS is_active_zoning_case,
        NULLIF(TRIM(site_address), '') AS site_address,
        REGEXP_EXTRACT(TRIM(zip_code), r'^(\d{5})') AS zip_code,
        CASE WHEN council_district BETWEEN 1 AND 10 THEN council_district ELSE NULL END AS council_district,
        CASE WHEN latitude BETWEEN 29.0 AND 31.5 THEN latitude ELSE NULL END AS latitude,
        CASE WHEN longitude BETWEEN -99.0 AND -96.5 THEN longitude ELSE NULL END AS longitude,
        NULLIF(TRIM(tcad_id), '') AS tcad_id,
        application_start_date,
        final_date,
        status_date,
        data_portal_update,
        _ingested_at,
        _batch_id,
        _load_mode
    FROM {{ source('austin_enrichments', 'austin_zoning_cases') }}
    WHERE folderrsn IS NOT NULL
      AND TRIM(folderrsn) != ''
    QUALIFY ROW_NUMBER() OVER (PARTITION BY TRIM(folderrsn) ORDER BY _ingested_at DESC) = 1
)

SELECT * FROM base
