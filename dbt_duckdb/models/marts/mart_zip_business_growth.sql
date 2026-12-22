{{ config(materialized = "table") }}

/*
  DuckDB Mart: Austin ZIP Code Business Expansion Scorecard.
  - Pure DuckDB SQL using Haversine great-circle distance (meters) for 5 km traffic joins.
*/

WITH max_permit_date AS (
    SELECT MAX(issue_date) AS max_issue_date
    FROM {{ ref('stg_austin_permits') }}
),

zip_permits AS (
    SELECT
        p.original_zip AS zip_code,
        MODE(p.council_district) AS primary_council_district,
        ROUND(AVG(p.latitude), 5) AS centroid_latitude,
        ROUND(AVG(p.longitude), 5) AS centroid_longitude,
        COUNT(*) AS permits_24m,
        COUNT(*) FILTER (
            WHERE p.issue_date >= CAST(CAST(m.max_issue_date AS DATE) - INTERVAL '12 months' AS DATE)
        ) AS permits_12m,
        COUNT(*) FILTER (WHERE p.permit_class_mapped = 'Commercial') AS commercial_permits_24m,
        COUNT(*) FILTER (
            WHERE p.permit_class IN ('C-1001 Commercial Finish Out', 'Sign Permit', 'C-1000 Commercial Remodel')
        ) AS commercial_finish_out_and_sign_permits_24m,
        SUM(COALESCE(p.housing_units, 0)) AS new_housing_units_24m,
        ROUND(
            SUM(CASE WHEN p.permit_class_mapped = 'Commercial' THEN COALESCE(p.total_job_valuation, 0.0) ELSE 0.0 END),
            2
        ) AS commercial_valuation_24m,
        ROUND(SUM(COALESCE(p.total_new_add_sqft, 0.0)), 2) AS total_new_add_sqft_24m,
        CAST(
            ROUND(QUANTILE_CONT(CASE WHEN p.permit_class_mapped = 'Commercial' THEN p.approval_latency_days END, 0.50))
            AS BIGINT
        ) AS median_commercial_latency_days
    FROM {{ ref('stg_austin_permits') }} AS p
    CROSS JOIN max_permit_date AS m
    WHERE p.issue_date >= CAST(CAST(m.max_issue_date AS DATE) - INTERVAL '24 months' AS DATE)
      AND p.original_zip IS NOT NULL
    GROUP BY p.original_zip
),

zip_zoning AS (
    SELECT
        zip_code,
        COUNT(*) AS total_zoning_cases,
        COUNT(*) FILTER (WHERE is_commercial_or_mixed_use_rezoning) AS commercial_mixed_use_rezonings,
        COUNT(*) FILTER (WHERE is_active_zoning_case) AS active_zoning_cases
    FROM {{ ref('stg_austin_zoning_cases') }}
    WHERE zip_code IS NOT NULL
    GROUP BY zip_code
),

zip_traffic AS (
    SELECT
        zp.zip_code,
        MAX(a.aadt_current) AS max_aadt_within_5km,
        ROUND(AVG(CASE WHEN a.is_major_corridor THEN a.aadt_current END), 0) AS avg_major_corridor_aadt_within_5km
    FROM zip_permits AS zp
    LEFT JOIN {{ ref('stg_austin_txdot_aadt') }} AS a
        ON zp.centroid_latitude IS NOT NULL
       AND zp.centroid_longitude IS NOT NULL
       AND a.latitude IS NOT NULL
       AND a.longitude IS NOT NULL
       AND (
           6371000.0 * 2.0 * ASIN(
               LEAST(
                   1.0,
                   SQRT(
                       POWER(SIN(RADIANS(CAST(a.latitude AS DOUBLE) - CAST(zp.centroid_latitude AS DOUBLE)) / 2.0), 2)
                       + COS(RADIANS(CAST(zp.centroid_latitude AS DOUBLE)))
                       * COS(RADIANS(CAST(a.latitude AS DOUBLE)))
                       * POWER(SIN(RADIANS(CAST(a.longitude AS DOUBLE) - CAST(zp.centroid_longitude AS DOUBLE)) / 2.0), 2)
                   )
               )
           )
       ) <= 5000
    GROUP BY zp.zip_code
),

combined AS (
    SELECT
        zp.zip_code,
        COALESCE(zbp.city, 'AUSTIN') AS city,
        zbp.county_name,
        zp.primary_council_district,
        COALESCE(
            CONCAT('District ', CAST(zp.primary_council_district AS VARCHAR)),
            'Unassigned / ETJ'
        ) AS council_district_label,
        zp.centroid_latitude,
        zp.centroid_longitude,
        zp.permits_24m,
        zp.permits_12m,
        zp.commercial_permits_24m,
        zp.commercial_finish_out_and_sign_permits_24m,
        zp.new_housing_units_24m,
        zp.commercial_valuation_24m,
        zp.total_new_add_sqft_24m,
        zp.median_commercial_latency_days,
        COALESCE(zz.total_zoning_cases, 0) AS total_zoning_cases,
        COALESCE(zz.commercial_mixed_use_rezonings, 0) AS commercial_mixed_use_rezonings,
        COALESCE(zz.active_zoning_cases, 0) AS active_zoning_cases,
        COALESCE(zt.max_aadt_within_5km, 0) AS max_aadt_within_5km,
        zt.avg_major_corridor_aadt_within_5km,
        COALESCE(zbp.total_establishments, 0) AS total_establishments,
        COALESCE(zbp.total_employees, 0) AS total_employees,
        COALESCE(zbp.annual_payroll_usd_thousands, 0) AS annual_payroll_usd_thousands,
        COALESCE(zbp.restaurants_cafes_est, 0) AS restaurants_cafes_est,
        COALESCE(zbp.grocery_convenience_est, 0) AS grocery_convenience_est,
        COALESCE(zbp.gas_stations_est, 0) AS gas_stations_est,
        COALESCE(zbp.retail_trade_est, 0) AS retail_trade_est,
        COALESCE(zbp.fitness_recreation_est, 0) AS fitness_recreation_est,
        COALESCE(zbp.ambulatory_healthcare_est, 0) AS ambulatory_healthcare_est,
        COALESCE(zbp.stretch_and_dine_amenities_est, 0) AS stretch_and_dine_amenities_est,
        ROUND(
            (CAST(zp.new_housing_units_24m AS DOUBLE) / NULLIF(CAST(zbp.total_establishments AS DOUBLE), 0)) * 100.0,
            2
        ) AS housing_units_per_100_businesses
    FROM zip_permits AS zp
    LEFT JOIN zip_zoning AS zz
        ON zp.zip_code = zz.zip_code
    LEFT JOIN zip_traffic AS zt
        ON zp.zip_code = zt.zip_code
    LEFT JOIN {{ ref('stg_austin_census_zbp') }} AS zbp
        ON zp.zip_code = zbp.zip_code
)

SELECT * FROM combined
