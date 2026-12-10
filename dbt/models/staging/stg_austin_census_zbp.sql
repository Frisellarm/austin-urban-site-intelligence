{{
    config(
        materialized = "table",
        cluster_by = ["zip_code"]
    )
}}

/*
  Staging model for US Census ZIP Code Business Patterns (Austin-metro ZIPs).
  - Standardizes snake_case columns and computes combined stretch-and-dine amenity density
    (restaurants/cafes + grocery/convenience + fitness/recreation).
*/

WITH base AS (
    SELECT
        REGEXP_EXTRACT(TRIM(zip_code), r'^(\d{5})') AS zip_code,
        reference_year,
        NULLIF(TRIM(city), '') AS city,
        NULLIF(TRIM(state_abbr), '') AS state_abbr,
        NULLIF(TRIM(county_name), '') AS county_name,
        COALESCE(total_establishments, 0) AS total_establishments,
        COALESCE(total_employees, 0) AS total_employees,
        COALESCE(annual_payroll_usd_thousands, 0) AS annual_payroll_usd_thousands,
        COALESCE(restaurants_cafes_est, 0) AS restaurants_cafes_est,
        COALESCE(grocery_convenience_est, 0) AS grocery_convenience_est,
        COALESCE(gas_stations_est, 0) AS gas_stations_est,
        COALESCE(retail_trade_est, 0) AS retail_trade_est,
        COALESCE(fitness_recreation_est, 0) AS fitness_recreation_est,
        COALESCE(ambulatory_healthcare_est, 0) AS ambulatory_healthcare_est,
        COALESCE(accommodation_food_est, 0) AS accommodation_food_est,
        (
            COALESCE(restaurants_cafes_est, 0)
            + COALESCE(grocery_convenience_est, 0)
            + COALESCE(fitness_recreation_est, 0)
        ) AS stretch_and_dine_amenities_est,
        _ingested_at,
        _batch_id,
        _load_mode
    FROM {{ source('austin_enrichments', 'austin_census_zbp') }}
    WHERE zip_code IS NOT NULL
      AND TRIM(zip_code) != ''
    QUALIFY ROW_NUMBER() OVER (PARTITION BY TRIM(zip_code) ORDER BY _ingested_at DESC) = 1
)

SELECT * FROM base
