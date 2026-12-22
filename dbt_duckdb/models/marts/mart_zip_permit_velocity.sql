{{ config(materialized = "table") }}

/*
  DuckDB Mart: Austin Permit Velocity, Review Latency & Growth by ZIP Code and Council District.
  - Grain: (issue_month, original_zip, council_district, permit_class_mapped).
*/

WITH base_permits AS (
    SELECT
        CAST(DATE_TRUNC('month', CAST(issue_date AS DATE)) AS DATE) AS issue_month,
        original_zip,
        council_district,
        permit_class_mapped,
        status_current,
        approval_latency_days,
        total_job_valuation,
        total_new_add_sqft,
        housing_units
    FROM {{ ref('stg_austin_permits') }}
    WHERE issue_date IS NOT NULL
      AND original_zip IS NOT NULL
),

monthly_agg AS (
    SELECT
        issue_month,
        EXTRACT(YEAR FROM issue_month) AS calendar_year,
        (EXTRACT(YEAR FROM issue_month) * 12 + EXTRACT(MONTH FROM issue_month)) AS month_index,
        original_zip,
        council_district,
        COALESCE(
            CONCAT('District ', CAST(council_district AS VARCHAR)),
            'Unassigned / ETJ'
        ) AS council_district_label,
        permit_class_mapped,
        COUNT(*) AS permits_issued,
        COUNT(*) FILTER (WHERE status_current = 'Active') AS active_permits,
        COUNT(approval_latency_days) AS permits_with_valid_latency,
        SUM(approval_latency_days) AS sum_approval_latency_days,
        AVG(approval_latency_days) AS avg_approval_latency_days,
        CAST(ROUND(QUANTILE_CONT(approval_latency_days, 0.50)) AS BIGINT) AS median_approval_latency_days,
        CAST(ROUND(QUANTILE_CONT(approval_latency_days, 0.90)) AS BIGINT) AS p90_approval_latency_days,
        SUM(COALESCE(total_job_valuation, 0.0)) AS total_job_valuation,
        SUM(COALESCE(total_new_add_sqft, 0.0)) AS total_new_add_sqft,
        SUM(COALESCE(housing_units, 0)) AS total_housing_units
    FROM base_permits
    GROUP BY
        issue_month,
        original_zip,
        council_district,
        permit_class_mapped
),

with_rolling_90d AS (
    SELECT
        CONCAT(
            STRFTIME(issue_month, '%Y-%m'),
            '|',
            original_zip,
            '|',
            COALESCE(CAST(council_district AS VARCHAR), 'UNASSIGNED'),
            '|',
            COALESCE(permit_class_mapped, 'UNKNOWN')
        ) AS velocity_id,
        issue_month,
        calendar_year,
        original_zip,
        council_district,
        council_district_label,
        permit_class_mapped,
        permits_issued,
        active_permits,
        permits_with_valid_latency,
        ROUND(avg_approval_latency_days, 2) AS avg_approval_latency_days,
        median_approval_latency_days,
        p90_approval_latency_days,
        ROUND(total_job_valuation, 2) AS total_job_valuation,
        ROUND(total_new_add_sqft, 2) AS total_new_add_sqft,
        total_housing_units,
        SUM(permits_issued) OVER w_90d AS rolling_90d_permits_issued,
        ROUND(
            CAST(SUM(sum_approval_latency_days) OVER w_90d AS DOUBLE)
            / NULLIF(CAST(SUM(permits_with_valid_latency) OVER w_90d AS DOUBLE), 0),
            2
        ) AS rolling_90d_avg_approval_latency_days,
        ROUND(SUM(total_job_valuation) OVER w_90d, 2) AS rolling_90d_total_job_valuation,
        ROUND(SUM(total_new_add_sqft) OVER w_90d, 2) AS rolling_90d_total_new_add_sqft,
        SUM(total_housing_units) OVER w_90d AS rolling_90d_total_housing_units,
        issue_month >= CAST(
            DATE_TRUNC('month', CAST(MAX(issue_month) OVER () AS DATE) - INTERVAL '2 months') AS DATE
        ) AS is_trailing_90d_period
    FROM monthly_agg
    WINDOW w_90d AS (
        PARTITION BY original_zip, council_district, permit_class_mapped
        ORDER BY month_index
        RANGE BETWEEN 2 PRECEDING AND CURRENT ROW
    )
)

SELECT * FROM with_rolling_90d
