{{
    config(
        materialized = "table",
        cluster_by = ["site_tier", "primary_zip", "primary_council_district"]
    )
}}

/*
  Mart: EV Park & Commercial Expansion Site Opportunities (~1.1 km spatial grid).
  - Applied business-siting use case on top of Austin's incoming permit stream:
    identifies locations combining high nearby corridor traffic (TxDOT AADT), an
    off-highway buffer so drivers can pull off and stretch, up-and-coming commercial
    & housing permit growth, commercial/mixed-use rezonings, and dining/fitness
    amenities, while deducting points where EV charger permits already exist so new
    superchargers prioritize underserved areas.
*/

WITH max_permit_date AS (
    SELECT MAX(issue_date) AS max_issue_date
    FROM {{ ref('stg_austin_permits') }}
),

recent_permits AS (
    SELECT
        p.permit_number,
        p.issue_date,
        p.permit_class_mapped,
        p.permit_class,
        p.original_zip,
        p.council_district,
        p.approval_latency_days,
        p.total_job_valuation,
        p.total_new_add_sqft,
        p.housing_units,
        p.description,
        ROUND(p.latitude, 2) AS grid_latitude,
        ROUND(p.longitude, 2) AS grid_longitude,
        m.max_issue_date
    FROM {{ ref('stg_austin_permits') }} AS p
    CROSS JOIN max_permit_date AS m
    WHERE p.issue_date >= DATE_SUB(m.max_issue_date, INTERVAL 24 MONTH)
      AND p.latitude IS NOT NULL
      AND p.longitude IS NOT NULL
      AND p.original_zip IS NOT NULL
),

grid_permits AS (
    SELECT
        CONCAT(FORMAT('%.2f', grid_latitude), '|', FORMAT('%.2f', grid_longitude)) AS grid_id,
        grid_latitude,
        grid_longitude,
        ST_GEOGPOINT(grid_longitude, grid_latitude) AS grid_point,
        APPROX_TOP_COUNT(original_zip, 1)[SAFE_OFFSET(0)].value AS primary_zip,
        APPROX_TOP_COUNT(council_district, 1)[SAFE_OFFSET(0)].value AS primary_council_district,
        COUNT(*) AS permits_24m,
        COUNTIF(issue_date >= DATE_SUB(max_issue_date, INTERVAL 90 DAY)) AS permits_90d,
        COUNTIF(permit_class_mapped = 'Commercial') AS commercial_permits_24m,
        COUNTIF(
            permit_class IN ('C-1001 Commercial Finish Out', 'Sign Permit', 'C-1000 Commercial Remodel')
        ) AS commercial_finish_out_and_sign_permits_24m,
        COUNTIF(
            REGEXP_CONTAINS(
                LOWER(COALESCE(description, '')),
                r'\b(?:ev\s+charg(?:er|ers|ing)|electric\s+vehicle\s+(?:\(ev\)\s+)?charg(?:er|ers|ing)|supercharger|dc\s+fast\s+charg(?:er|ing)|evse|level\s*[23]\s+(?:ev\s+)?charg(?:er|ing))\b'
            )
        ) AS ev_charger_permits_24m,
        SUM(COALESCE(housing_units, 0)) AS new_housing_units_24m,
        ROUND(
            SUM(CASE WHEN permit_class_mapped = 'Commercial' THEN COALESCE(total_job_valuation, 0.0) ELSE 0.0 END),
            2
        ) AS commercial_valuation_24m,
        ROUND(SUM(COALESCE(total_new_add_sqft, 0.0)), 2) AS total_new_add_sqft_24m,
        APPROX_QUANTILES(
            CASE WHEN permit_class_mapped = 'Commercial' THEN approval_latency_days END,
            100 IGNORE NULLS
        )[SAFE_OFFSET(50)] AS median_commercial_latency_days
    FROM recent_permits
    GROUP BY grid_latitude, grid_longitude
    HAVING COUNT(*) >= 5
),

zoning_points AS (
    SELECT
        folder_rsn,
        is_commercial_or_mixed_use_rezoning,
        is_active_zoning_case,
        ST_GEOGPOINT(longitude, latitude) AS zoning_point
    FROM {{ ref('stg_austin_zoning_cases') }}
    WHERE latitude IS NOT NULL
      AND longitude IS NOT NULL
),

grid_zoning AS (
    SELECT
        g.grid_id,
        COUNT(z.folder_rsn) AS zoning_cases_within_1500m,
        COUNTIF(z.is_commercial_or_mixed_use_rezoning) AS commercial_mixed_use_rezonings_within_1500m,
        COUNTIF(z.is_active_zoning_case) AS active_zoning_cases_within_1500m
    FROM grid_permits AS g
    LEFT JOIN zoning_points AS z
        ON ST_DISTANCE(g.grid_point, z.zoning_point) <= 1500
    GROUP BY g.grid_id
),

aadt_points AS (
    SELECT
        route_name,
        aadt_current,
        is_major_corridor,
        ST_GEOGPOINT(longitude, latitude) AS road_point
    FROM {{ ref('stg_austin_txdot_aadt') }}
    WHERE latitude IS NOT NULL
      AND longitude IS NOT NULL
      AND aadt_current IS NOT NULL
),

grid_traffic_candidates AS (
    SELECT
        g.grid_id,
        a.route_name,
        a.aadt_current,
        a.is_major_corridor,
        ROUND(ST_DISTANCE(g.grid_point, a.road_point), 1) AS dist_meters
    FROM grid_permits AS g
    INNER JOIN aadt_points AS a
        ON ST_DISTANCE(g.grid_point, a.road_point) <= 2500
),

nearest_any_road AS (
    SELECT
        grid_id,
        route_name AS nearest_corridor_route,
        aadt_current AS nearest_corridor_aadt,
        dist_meters AS nearest_corridor_distance_meters
    FROM grid_traffic_candidates
    QUALIFY ROW_NUMBER() OVER (PARTITION BY grid_id ORDER BY dist_meters ASC, aadt_current DESC) = 1
),

nearest_major_road AS (
    SELECT
        grid_id,
        route_name AS nearest_major_corridor_route,
        aadt_current AS nearest_major_corridor_aadt,
        dist_meters AS distance_to_major_corridor_meters
    FROM grid_traffic_candidates
    WHERE is_major_corridor
    QUALIFY ROW_NUMBER() OVER (PARTITION BY grid_id ORDER BY dist_meters ASC, aadt_current DESC) = 1
),

max_traffic_2km AS (
    SELECT
        grid_id,
        MAX(aadt_current) AS max_aadt_within_2km
    FROM grid_traffic_candidates
    WHERE dist_meters <= 2000
    GROUP BY grid_id
),

joined_metrics AS (
    SELECT
        g.grid_id,
        g.grid_latitude,
        g.grid_longitude,
        g.primary_zip,
        g.primary_council_district,
        COALESCE(
            CONCAT('District ', CAST(g.primary_council_district AS STRING)),
            'Unassigned / ETJ'
        ) AS council_district_label,
        g.permits_24m,
        g.permits_90d,
        g.commercial_permits_24m,
        g.commercial_finish_out_and_sign_permits_24m,
        g.ev_charger_permits_24m,
        LEAST(CAST(g.ev_charger_permits_24m AS FLOAT64) * 2.0, 10.0) AS ev_charger_saturation_penalty,
        g.new_housing_units_24m,
        g.commercial_valuation_24m,
        g.total_new_add_sqft_24m,
        g.median_commercial_latency_days,
        COALESCE(z.zoning_cases_within_1500m, 0) AS zoning_cases_within_1500m,
        COALESCE(z.commercial_mixed_use_rezonings_within_1500m, 0) AS commercial_mixed_use_rezonings_within_1500m,
        COALESCE(z.active_zoning_cases_within_1500m, 0) AS active_zoning_cases_within_1500m,
        nr.nearest_corridor_route,
        nr.nearest_corridor_aadt,
        nr.nearest_corridor_distance_meters,
        COALESCE(mt.max_aadt_within_2km, nr.nearest_corridor_aadt, 0) AS max_aadt_within_2km,
        nmr.nearest_major_corridor_route,
        nmr.nearest_major_corridor_aadt,
        nmr.distance_to_major_corridor_meters,
        COALESCE(
            COALESCE(mt.max_aadt_within_2km, 0) >= 25000
            AND nmr.distance_to_major_corridor_meters BETWEEN 250 AND 1800,
            FALSE
        ) AS is_off_highway_stretch_sweet_spot,
        COALESCE(zbp.total_establishments, 0) AS zip_total_establishments,
        COALESCE(zbp.restaurants_cafes_est, 0) AS zip_restaurants_cafes_est,
        COALESCE(zbp.grocery_convenience_est, 0) AS zip_grocery_convenience_est,
        COALESCE(zbp.gas_stations_est, 0) AS zip_gas_stations_est,
        COALESCE(zbp.fitness_recreation_est, 0) AS zip_fitness_recreation_est,
        COALESCE(zbp.stretch_and_dine_amenities_est, 0) AS zip_stretch_and_dine_amenities_est
    FROM grid_permits AS g
    LEFT JOIN grid_zoning AS z
        ON g.grid_id = z.grid_id
    LEFT JOIN nearest_any_road AS nr
        ON g.grid_id = nr.grid_id
    LEFT JOIN nearest_major_road AS nmr
        ON g.grid_id = nmr.grid_id
    LEFT JOIN max_traffic_2km AS mt
        ON g.grid_id = mt.grid_id
    LEFT JOIN {{ ref('stg_austin_census_zbp') }} AS zbp
        ON g.primary_zip = zbp.zip_code
),

scored AS (
    SELECT
        *,
        GREATEST(
            0.0,
            ROUND(
                (30.0 * PERCENT_RANK() OVER (ORDER BY max_aadt_within_2km))
                + (
                    CASE
                        WHEN is_off_highway_stretch_sweet_spot THEN 20.0
                        WHEN max_aadt_within_2km >= 25000
                         AND distance_to_major_corridor_meters BETWEEN 100 AND 2500 THEN 10.0
                        ELSE 0.0
                    END
                )
                + (25.0 * PERCENT_RANK() OVER (
                    ORDER BY (commercial_permits_24m * 2 + new_housing_units_24m + LOG10(GREATEST(commercial_valuation_24m, 1.0)))
                ))
                + (15.0 * PERCENT_RANK() OVER (ORDER BY commercial_mixed_use_rezonings_within_1500m))
                + (10.0 * PERCENT_RANK() OVER (ORDER BY zip_stretch_and_dine_amenities_est))
                - ev_charger_saturation_penalty,
                1
            )
        ) AS ev_park_opportunity_score
    FROM joined_metrics
)

SELECT
    *,
    CASE
        WHEN ev_park_opportunity_score >= 75.0 THEN 'Prime EV Park Candidate'
        WHEN ev_park_opportunity_score >= 55.0 THEN 'High Potential'
        WHEN ev_park_opportunity_score >= 35.0 THEN 'Emerging Corridor'
        ELSE 'Monitor'
    END AS site_tier
FROM scored
