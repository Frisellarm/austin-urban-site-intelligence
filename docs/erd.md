# Entity Relationship Diagram (ERD) & Data Lineage

This document maps the **Bronze (`raw`) → Silver (`staging`) → Gold (`marts`)** data model in BigQuery (`atx-permits-dw-prod`), including primary keys, join keys, and spatial relationships.

## 1. Layer Lineage (`raw` → `staging` → `marts`)

```mermaid
flowchart LR
    subgraph RAW["Bronze: raw.* (Parquet Batch Loads)"]
        R1["raw.austin_issued_permits"]
        R2["raw.austin_txdot_aadt"]
        R3["raw.austin_zoning_cases"]
        R4["raw.austin_census_zbp"]
    end

    subgraph STG["Silver: staging.* (snake_case, Cleaned)"]
        S1["stg_austin_permits"]
        S2["stg_austin_txdot_aadt"]
        S3["stg_austin_zoning_cases"]
        S4["stg_austin_census_zbp"]
    end

    subgraph MARTS["Gold: marts.* (BI-Ready <10 MB)"]
        M1["mart_zip_permit_velocity"]
        M2["mart_zip_business_growth"]
        M3["mart_ev_park_site_opportunities"]
    end

    R1 --> S1
    R2 --> S2
    R3 --> S3
    R4 --> S4

    S1 --> M1
    S1 --> M2
    S2 --> M2
    S3 --> M2
    S4 --> M2

    S1 --> M3
    S2 --> M3
    S3 --> M3
    S4 --> M3
```

---

## 2. Silver & Gold Entity Relationship Diagram (`erDiagram`)

```mermaid
erDiagram
    stg_austin_permits {
        STRING permit_number PK
        STRING permit_type
        STRING permit_type_desc
        STRING work_class
        STRING permit_class_mapped
        STRING permit_class
        DATE applied_date
        DATE issue_date
        DATE status_date
        INT64 calendar_year_issued
        DATE expires_date
        STRING status_current
        STRING original_zip FK
        INT64 council_district
        FLOAT64 latitude
        FLOAT64 longitude
        FLOAT64 total_job_valuation
        FLOAT64 total_new_add_sqft
        INT64 housing_units
        INT64 approval_latency_days
        BOOL has_inverted_review_dates
        TIMESTAMP socrata_updated_at
        TIMESTAMP _ingested_at
        STRING _batch_id
        STRING _load_mode
    }

    stg_austin_txdot_aadt {
        INT64 object_id PK
        INT64 gid
        STRING route_name
        STRING route_prefix
        STRING route_number
        STRING roadbed_type
        INT64 aadt_current
        STRING system_class
        FLOAT64 shape_length_meters
        FLOAT64 latitude
        FLOAT64 longitude
        BOOL is_major_corridor
        BOOL is_highway_system
        TIMESTAMP _ingested_at
        STRING _batch_id
        STRING _load_mode
    }

    stg_austin_zoning_cases {
        STRING folder_rsn PK
        STRING case_number
        STRING permit_number
        STRING case_name
        STRING sub_type
        STRING detailed_status
        STRING existing_zoning
        STRING proposed_zoning
        BOOL is_commercial_or_mixed_use_rezoning
        BOOL is_active_zoning_case
        STRING site_address
        STRING zip_code FK
        INT64 council_district
        FLOAT64 latitude
        FLOAT64 longitude
        STRING tcad_id
        DATE application_start_date
        DATE final_date
        DATE status_date
        TIMESTAMP _ingested_at
        STRING _batch_id
        STRING _load_mode
    }

    stg_austin_census_zbp {
        STRING zip_code PK
        INT64 reference_year
        STRING city
        STRING state_abbr
        STRING county_name
        INT64 total_establishments
        INT64 total_employees
        INT64 annual_payroll_usd_thousands
        INT64 restaurants_cafes_est
        INT64 grocery_convenience_est
        INT64 gas_stations_est
        INT64 retail_trade_est
        INT64 fitness_recreation_est
        INT64 ambulatory_healthcare_est
        INT64 accommodation_food_est
        INT64 stretch_and_dine_amenities_est
        TIMESTAMP _ingested_at
        STRING _batch_id
        STRING _load_mode
    }

    mart_zip_permit_velocity {
        STRING velocity_id PK
        DATE issue_month
        INT64 calendar_year
        STRING original_zip FK
        INT64 council_district
        STRING council_district_label
        STRING permit_class_mapped
        INT64 permits_issued
        INT64 active_permits
        INT64 permits_with_valid_latency
        FLOAT64 avg_approval_latency_days
        INT64 median_approval_latency_days
        INT64 p90_approval_latency_days
        FLOAT64 total_job_valuation
        FLOAT64 total_new_add_sqft
        INT64 total_housing_units
        INT64 rolling_90d_permits_issued
        FLOAT64 rolling_90d_avg_approval_latency_days
        FLOAT64 rolling_90d_total_job_valuation
        FLOAT64 rolling_90d_total_new_add_sqft
        INT64 rolling_90d_total_housing_units
        BOOL is_trailing_90d_period
    }

    mart_zip_business_growth {
        STRING zip_code PK
        STRING city
        STRING county_name
        INT64 primary_council_district
        STRING council_district_label
        FLOAT64 centroid_latitude
        FLOAT64 centroid_longitude
        INT64 permits_24m
        INT64 permits_12m
        INT64 commercial_permits_24m
        INT64 commercial_finish_out_and_sign_permits_24m
        INT64 new_housing_units_24m
        FLOAT64 commercial_valuation_24m
        FLOAT64 total_new_add_sqft_24m
        INT64 median_commercial_latency_days
        INT64 total_zoning_cases
        INT64 commercial_mixed_use_rezonings
        INT64 active_zoning_cases
        INT64 max_aadt_within_5km
        FLOAT64 avg_major_corridor_aadt_within_5km
        INT64 total_establishments
        INT64 total_employees
        INT64 stretch_and_dine_amenities_est
        FLOAT64 housing_units_per_100_businesses
    }

    mart_ev_park_site_opportunities {
        STRING grid_id PK
        FLOAT64 grid_latitude
        FLOAT64 grid_longitude
        STRING primary_zip FK
        INT64 primary_council_district
        STRING council_district_label
        INT64 permits_24m
        INT64 permits_90d
        INT64 commercial_permits_24m
        INT64 commercial_finish_out_and_sign_permits_24m
        INT64 new_housing_units_24m
        FLOAT64 commercial_valuation_24m
        FLOAT64 total_new_add_sqft_24m
        INT64 median_commercial_latency_days
        INT64 zoning_cases_within_1500m
        INT64 commercial_mixed_use_rezonings_within_1500m
        INT64 active_zoning_cases_within_1500m
        STRING nearest_corridor_route
        INT64 nearest_corridor_aadt
        FLOAT64 nearest_corridor_distance_meters
        INT64 max_aadt_within_2km
        STRING nearest_major_corridor_route
        INT64 nearest_major_corridor_aadt
        FLOAT64 distance_to_major_corridor_meters
        BOOL is_off_highway_stretch_sweet_spot
        INT64 zip_stretch_and_dine_amenities_est
        FLOAT64 ev_park_opportunity_score
        STRING site_tier
    }

    stg_austin_census_zbp ||--o{ stg_austin_permits : "zip_code = original_zip"
    stg_austin_census_zbp ||--o{ stg_austin_zoning_cases : "zip_code"
    stg_austin_census_zbp ||--o| mart_zip_business_growth : "zip_code"
    stg_austin_census_zbp ||--o{ mart_ev_park_site_opportunities : "zip_code = primary_zip"

    stg_austin_permits }o--|| mart_zip_permit_velocity : "aggregated by month, zip, district, class"
    stg_austin_permits }o--|| mart_zip_business_growth : "aggregated 24m by original_zip"
    stg_austin_permits }o--|| mart_ev_park_site_opportunities : "binned ~1.1km grid_lat/lon"

    stg_austin_zoning_cases }o--o{ mart_zip_business_growth : "aggregated by zip_code"
    stg_austin_zoning_cases }o--o{ mart_ev_park_site_opportunities : "ST_DISTANCE <= 1500m"

    stg_austin_txdot_aadt }o--o{ mart_zip_business_growth : "ST_DISTANCE <= 5000m"
    stg_austin_txdot_aadt }o--o{ mart_ev_park_site_opportunities : "ST_DISTANCE <= 2500m"
```

---

## 3. Join & Grain Notes

- **Spatial Joins (`ST_GEOGPOINT` / `ST_DISTANCE`):**
  - `mart_ev_park_site_opportunities` bins trailing 24-month permits into `ROUND(latitude, 2)` × `ROUND(longitude, 2)` (~1.1 km) cells, then spatially joins TxDOT AADT segments within `2,500m` (`max_aadt_within_2km` within `2,000m`) and zoning cases within `1,500m`.
  - `mart_zip_business_growth` joins TxDOT AADT segments within `5,000m` of each ZIP's mean permitted coordinate centroid.
- **Dev vs. Prod Datasets:** All `staging.*` and `marts.*` tables route to their respective datasets in `prod`, and consolidate inside `dev_sandbox` (or any custom `DBT_DATASET`) when running `--target dev`.
