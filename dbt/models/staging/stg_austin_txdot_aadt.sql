{{
    config(
        materialized = "table",
        cluster_by = ["route_prefix", "route_name"]
    )
}}

/*
  Staging model for TxDOT Annual Average Daily Traffic (AADT) segments in Austin Metro.
  - Deduplicates by object_id, validates Austin bounding box coordinates, and flags major
    high-traffic highway/arterial corridors (>= 25,000 vehicles/day).
*/

WITH base AS (
    SELECT
        object_id,
        gid,
        NULLIF(TRIM(route_name), '') AS route_name,
        NULLIF(TRIM(route_prefix), '') AS route_prefix,
        NULLIF(TRIM(route_number), '') AS route_number,
        NULLIF(TRIM(roadbed_type), '') AS roadbed_type,
        CASE WHEN aadt_cur >= 0 THEN aadt_cur ELSE NULL END AS aadt_current,
        NULLIF(TRIM(system_class), '') AS system_class,
        NULLIF(TRIM(ext_date), '') AS extract_date,
        CASE WHEN shape_length >= 0 THEN shape_length ELSE NULL END AS shape_length_meters,
        CASE WHEN latitude BETWEEN 29.0 AND 31.5 THEN latitude ELSE NULL END AS latitude,
        CASE WHEN longitude BETWEEN -99.0 AND -96.5 THEN longitude ELSE NULL END AS longitude,
        COALESCE(aadt_cur >= 25000, FALSE) AS is_major_corridor,
        COALESCE(TRIM(route_prefix) IN ('IH', 'US', 'SH', 'LP', 'SL'), FALSE) AS is_highway_system,
        _ingested_at,
        _batch_id,
        _load_mode
    FROM {{ source('austin_enrichments', 'austin_txdot_aadt') }}
    WHERE object_id IS NOT NULL
    QUALIFY ROW_NUMBER() OVER (PARTITION BY object_id ORDER BY _ingested_at DESC) = 1
)

SELECT * FROM base
