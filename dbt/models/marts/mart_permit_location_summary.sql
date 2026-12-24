{{
    config(
        materialized = "table",
        cluster_by = ["original_zip", "council_district", "permit_class_mapped"]
    )
}}

/*
  Mart: Austin Permit Location, Category & Consolidated Scope Summary.
  - Grain: (original_zip, council_district, permit_class_mapped, permit_type, work_class).
  - Pre-aggregated over trailing 24 months relative to MAX(issue_date) so BI tools
    never scan staging or raw permit records while surfacing consolidated scope
    descriptions and permit frequency counts by location.
*/

WITH max_permit_date AS (
    SELECT MAX(issue_date) AS max_issue_date
    FROM {{ ref('stg_austin_permits') }}
),

base_permits AS (
    SELECT
        p.original_zip,
        p.council_district,
        COALESCE(p.permit_class_mapped, 'Other') AS permit_class_mapped,
        COALESCE(p.permit_type, 'OTHER') AS permit_type,
        COALESCE(p.permit_type_desc, p.permit_type, 'Other Permit Type') AS permit_type_desc,
        COALESCE(p.work_class, 'Unspecified') AS work_class,
        p.issue_date,
        p.status_current,
        p.latitude,
        p.longitude,
        p.approval_latency_days,
        p.total_job_valuation,
        p.total_new_add_sqft,
        p.housing_units,
        p.description,
        m.max_issue_date
    FROM {{ ref('stg_austin_permits') }} AS p
    CROSS JOIN max_permit_date AS m
    WHERE p.issue_date >= DATE_SUB(m.max_issue_date, INTERVAL 24 MONTH)
      AND p.original_zip IS NOT NULL
),

dedup_descriptions AS (
    SELECT
        original_zip,
        council_district,
        permit_class_mapped,
        permit_type,
        work_class,
        SUBSTR(REGEXP_REPLACE(TRIM(description), r'\s+', ' '), 1, 120) AS short_desc,
        MAX(COALESCE(total_job_valuation, 0.0)) AS max_val,
        MAX(issue_date) AS latest_date
    FROM base_permits
    WHERE description IS NOT NULL
      AND TRIM(description) != ''
    GROUP BY 1, 2, 3, 4, 5, 6
),

top_descriptions AS (
    SELECT
        original_zip,
        council_district,
        permit_class_mapped,
        permit_type,
        work_class,
        STRING_AGG(short_desc, ' | ' ORDER BY max_val DESC, latest_date DESC) AS consolidated_descriptions
    FROM (
        SELECT
            *,
            ROW_NUMBER() OVER (
                PARTITION BY original_zip, council_district, permit_class_mapped, permit_type, work_class
                ORDER BY max_val DESC, latest_date DESC, short_desc ASC
            ) AS desc_rank
        FROM dedup_descriptions
    )
    WHERE desc_rank <= 3
    GROUP BY 1, 2, 3, 4, 5
),

location_agg AS (
    SELECT
        b.original_zip,
        b.council_district,
        COALESCE(
            CONCAT('District ', CAST(b.council_district AS STRING)),
            'Unassigned / ETJ'
        ) AS council_district_label,
        b.permit_class_mapped,
        b.permit_type,
        MAX(b.permit_type_desc) AS permit_type_desc,
        b.work_class,
        ROUND(AVG(b.latitude), 5) AS centroid_latitude,
        ROUND(AVG(b.longitude), 5) AS centroid_longitude,
        COUNT(*) AS permits_24m,
        COUNTIF(b.issue_date >= DATE_SUB(b.max_issue_date, INTERVAL 90 DAY)) AS permits_90d,
        COUNTIF(b.status_current = 'Active') AS active_permits,
        COUNTIF(b.status_current IN ('Final', 'Finaled', 'Closed')) AS final_permits,
        COUNTIF(b.status_current IN ('Expired', 'On Hold', 'Pending', 'Hold')) AS expired_or_hold_permits,
        APPROX_QUANTILES(b.approval_latency_days, 100 IGNORE NULLS)[SAFE_OFFSET(50)] AS median_approval_latency_days,
        ROUND(SUM(COALESCE(b.total_job_valuation, 0.0)), 2) AS total_job_valuation_24m,
        ROUND(SUM(COALESCE(b.total_new_add_sqft, 0.0)), 2) AS total_new_add_sqft_24m,
        SUM(COALESCE(b.housing_units, 0)) AS total_housing_units_24m,
        COUNTIF(
            REGEXP_CONTAINS(
                LOWER(COALESCE(b.description, '')),
                r'\b(ev|charging|charger|solar|photovoltaic|battery|service upgrade|subpanel)\b'
            )
        ) AS ev_solar_electrical_count,
        COUNTIF(
            REGEXP_CONTAINS(
                LOWER(COALESCE(b.description, '')),
                r'\b(remodel|finish[- ]?out|tenant|interior|renovation|alteration)\b'
            )
        ) AS remodel_finish_out_count,
        COUNTIF(
            REGEXP_CONTAINS(
                LOWER(COALESCE(b.description, '')),
                r'\b(new|addition|adu|accessory dwelling|duplex|multifamily|townhouse|shell)\b'
            )
        ) AS new_build_addition_count,
        COUNTIF(
            REGEXP_CONTAINS(
                LOWER(COALESCE(b.description, '')),
                r'\b(hvac|air conditioning|mechanical|plumbing|water heater|irrigation|sewer|gas line)\b'
            )
        ) AS mechanical_plumbing_count,
        COUNT(DISTINCT NULLIF(TRIM(b.description), '')) AS distinct_descriptions_count,
        MAX(b.issue_date) AS latest_issue_date
    FROM base_permits AS b
    GROUP BY
        b.original_zip,
        b.council_district,
        b.permit_class_mapped,
        b.permit_type,
        b.work_class
)

SELECT
    CONCAT(
        la.original_zip,
        '|',
        COALESCE(CAST(la.council_district AS STRING), 'UNASSIGNED'),
        '|',
        la.permit_class_mapped,
        '|',
        la.permit_type,
        '|',
        la.work_class
    ) AS location_slice_id,
    la.original_zip,
    la.council_district,
    la.council_district_label,
    la.centroid_latitude,
    la.centroid_longitude,
    la.permit_class_mapped,
    la.permit_type,
    la.permit_type_desc,
    la.work_class,
    la.permits_24m,
    la.permits_90d,
    la.active_permits,
    la.final_permits,
    la.expired_or_hold_permits,
    la.median_approval_latency_days,
    la.total_job_valuation_24m,
    la.total_new_add_sqft_24m,
    la.total_housing_units_24m,
    la.ev_solar_electrical_count,
    la.remodel_finish_out_count,
    la.new_build_addition_count,
    la.mechanical_plumbing_count,
    la.distinct_descriptions_count,
    td.consolidated_descriptions,
    la.latest_issue_date
FROM location_agg AS la
LEFT JOIN top_descriptions AS td
    ON la.original_zip = td.original_zip
   AND COALESCE(la.council_district, -1) = COALESCE(td.council_district, -1)
   AND la.permit_class_mapped = td.permit_class_mapped
   AND la.permit_type = td.permit_type
   AND la.work_class = td.work_class
ORDER BY la.permits_24m DESC, la.total_job_valuation_24m DESC
