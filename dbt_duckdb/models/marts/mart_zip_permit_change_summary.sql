{{ config(materialized = "table") }}

/*
  DuckDB Mart: Consolidated Permit Change Frequency & Diff Summary by ZIP & District.
  - Aggregates `mart_permit_change_log` by (original_zip, council_district, permit_class_mapped)
    so dashboards can show change frequency counts, status transition breakdowns, and
    consolidated permit diff summaries without scanning row-level snapshot history.
*/

WITH base_changes AS (
    SELECT
        original_zip,
        council_district,
        COALESCE(permit_class_mapped, 'Other') AS permit_class_mapped,
        permit_number,
        changed_at,
        changed_fields,
        change_summary,
        prev_status_current,
        new_status_current,
        prev_total_job_valuation,
        new_total_job_valuation,
        prev_housing_units,
        new_housing_units
    FROM {{ ref('mart_permit_change_log') }}
    WHERE original_zip IS NOT NULL
),

status_transition_counts AS (
    SELECT
        original_zip,
        council_district,
        permit_class_mapped,
        CONCAT(
            COALESCE(prev_status_current, 'NULL'),
            ' -> ',
            COALESCE(new_status_current, 'NULL'),
            ' (',
            CAST(COUNT(*) AS VARCHAR),
            'x)'
        ) AS transition_label,
        COUNT(*) AS transition_cnt
    FROM base_changes
    WHERE prev_status_current IS DISTINCT FROM new_status_current
    GROUP BY
        original_zip,
        council_district,
        permit_class_mapped,
        prev_status_current,
        new_status_current
),

top_transitions AS (
    SELECT
        original_zip,
        council_district,
        permit_class_mapped,
        STRING_AGG(transition_label, ' | ' ORDER BY transition_cnt DESC, transition_label ASC) AS top_status_transitions
    FROM (
        SELECT
            *,
            ROW_NUMBER() OVER (
                PARTITION BY original_zip, council_district, permit_class_mapped
                ORDER BY transition_cnt DESC, transition_label ASC
            ) AS tr_rank
        FROM status_transition_counts
    )
    WHERE tr_rank <= 4
    GROUP BY 1, 2, 3
),

recent_diff_highlights AS (
    SELECT
        original_zip,
        council_district,
        permit_class_mapped,
        STRING_AGG(diff_snippet, ' || ' ORDER BY changed_at DESC, permit_number ASC) AS consolidated_change_summary
    FROM (
        SELECT
            original_zip,
            council_district,
            permit_class_mapped,
            permit_number,
            changed_at,
            CONCAT(permit_number, ': ', SUBSTR(change_summary, 1, 110)) AS diff_snippet,
            ROW_NUMBER() OVER (
                PARTITION BY original_zip, council_district, permit_class_mapped
                ORDER BY changed_at DESC, permit_number ASC
            ) AS diff_rank
        FROM base_changes
        WHERE change_summary IS NOT NULL
          AND TRIM(change_summary) != ''
    )
    WHERE diff_rank <= 4
    GROUP BY 1, 2, 3
),

agg_changes AS (
    SELECT
        original_zip,
        council_district,
        COALESCE(
            CONCAT('District ', CAST(council_district AS VARCHAR)),
            'Unassigned / ETJ'
        ) AS council_district_label,
        permit_class_mapped,
        COUNT(*) AS total_change_events,
        COUNT(DISTINCT permit_number) AS unique_permits_changed,
        COUNT(*) FILTER (
            WHERE CAST(changed_at AS TIMESTAMP) >= CAST(CURRENT_TIMESTAMP AS TIMESTAMP) - INTERVAL '14 days'
        ) AS changes_last_14d,
        COUNT(*) FILTER (WHERE changed_fields LIKE '%status_current%') AS status_changes_count,
        COUNT(*) FILTER (WHERE changed_fields LIKE '%total_job_valuation%') AS valuation_changes_count,
        COUNT(*) FILTER (WHERE changed_fields LIKE '%expires_date%') AS expiration_changes_count,
        COUNT(*) FILTER (WHERE changed_fields LIKE '%housing_units%') AS housing_unit_changes_count,
        ROUND(
            SUM(COALESCE(new_total_job_valuation, 0.0) - COALESCE(prev_total_job_valuation, 0.0)),
            2
        ) AS net_valuation_delta_usd,
        SUM(COALESCE(new_housing_units, 0) - COALESCE(prev_housing_units, 0)) AS net_housing_units_delta,
        MAX(changed_at) AS latest_changed_at
    FROM base_changes
    GROUP BY
        original_zip,
        council_district,
        permit_class_mapped
)

SELECT
    CONCAT(
        ac.original_zip,
        '|',
        COALESCE(CAST(ac.council_district AS VARCHAR), 'UNASSIGNED'),
        '|',
        ac.permit_class_mapped
    ) AS zip_change_slice_id,
    ac.original_zip,
    ac.council_district,
    ac.council_district_label,
    ac.permit_class_mapped,
    ac.total_change_events,
    ac.unique_permits_changed,
    ac.changes_last_14d,
    ac.status_changes_count,
    ac.valuation_changes_count,
    ac.expiration_changes_count,
    ac.housing_unit_changes_count,
    ac.net_valuation_delta_usd,
    ac.net_housing_units_delta,
    tt.top_status_transitions,
    rh.consolidated_change_summary,
    ac.latest_changed_at
FROM agg_changes AS ac
LEFT JOIN top_transitions AS tt
    ON ac.original_zip = tt.original_zip
   AND ac.council_district IS NOT DISTINCT FROM tt.council_district
   AND ac.permit_class_mapped = tt.permit_class_mapped
LEFT JOIN recent_diff_highlights AS rh
    ON ac.original_zip = rh.original_zip
   AND ac.council_district IS NOT DISTINCT FROM rh.council_district
   AND ac.permit_class_mapped = rh.permit_class_mapped
ORDER BY ac.total_change_events DESC, ac.changes_last_14d DESC
