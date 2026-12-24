export type SiteTier =
  | "Prime EV Park Candidate"
  | "High Potential"
  | "Emerging Corridor"
  | "Monitor";

export interface EvParkSite {
  grid_id: string;
  grid_latitude: number;
  grid_longitude: number;
  primary_zip: string;
  primary_council_district: number | null;
  council_district_label: string;
  permits_24m: number;
  permits_90d: number;
  commercial_permits_24m: number;
  commercial_finish_out_and_sign_permits_24m: number;
  ev_charger_permits_24m?: number;
  ev_charger_saturation_penalty?: number;
  new_housing_units_24m: number;
  commercial_valuation_24m: number;
  total_new_add_sqft_24m: number;
  median_commercial_latency_days: number | null;
  zoning_cases_within_1500m: number;
  commercial_mixed_use_rezonings_within_1500m: number;
  active_zoning_cases_within_1500m: number;
  nearest_corridor_route: string | null;
  nearest_corridor_aadt: number | null;
  nearest_corridor_distance_meters: number | null;
  max_aadt_within_2km: number;
  nearest_major_corridor_route: string | null;
  nearest_major_corridor_aadt: number | null;
  distance_to_major_corridor_meters: number | null;
  is_off_highway_stretch_sweet_spot: boolean;
  zip_total_establishments: number;
  zip_restaurants_cafes_est: number;
  zip_grocery_convenience_est: number;
  zip_gas_stations_est: number;
  zip_fitness_recreation_est: number;
  zip_stretch_and_dine_amenities_est: number;
  ev_park_opportunity_score: number;
  site_tier: SiteTier;
}

export interface ZipBusinessGrowth {
  zip_code: string;
  city: string;
  county_name: string | null;
  primary_council_district: number | null;
  council_district_label: string;
  centroid_latitude: number | null;
  centroid_longitude: number | null;
  permits_24m: number;
  permits_12m: number;
  commercial_permits_24m: number;
  commercial_finish_out_and_sign_permits_24m: number;
  ev_charger_permits_24m?: number;
  ev_charger_saturation_penalty?: number;
  new_housing_units_24m: number;
  commercial_valuation_24m: number;
  total_new_add_sqft_24m: number;
  median_commercial_latency_days: number | null;
  total_zoning_cases: number;
  commercial_mixed_use_rezonings: number;
  active_zoning_cases: number;
  max_aadt_within_5km: number;
  avg_major_corridor_aadt_within_5km: number | null;
  total_establishments: number;
  total_employees: number;
  restaurants_cafes_est: number;
  grocery_convenience_est: number;
  gas_stations_est: number;
  retail_trade_est: number;
  fitness_recreation_est: number;
  stretch_and_dine_amenities_est: number;
  housing_units_per_100_businesses: number | null;
}

export interface ZipPermitVelocity {
  velocity_id: string;
  issue_month: string;
  calendar_year: number;
  original_zip: string;
  council_district: number | null;
  council_district_label: string;
  permit_class_mapped: "Residential" | "Commercial";
  permits_issued: number;
  active_permits: number;
  avg_approval_latency_days: number | null;
  median_approval_latency_days: number | null;
  p90_approval_latency_days: number | null;
  total_job_valuation: number;
  total_new_add_sqft: number;
  total_housing_units: number;
  rolling_90d_permits_issued: number;
  rolling_90d_avg_approval_latency_days: number | null;
  rolling_90d_total_job_valuation: number;
  rolling_90d_total_housing_units: number;
  is_trailing_90d_period: boolean;
}

export interface AuditChangeRow {
  audit_id: string;
  dataset_name: "Permits" | "Zoning Cases" | "TxDOT Traffic";
  snapshot_table: string;
  record_key: string;
  secondary_label: string | null;
  zip_code: string | null;
  council_district: number | null;
  version_number: number;
  change_type: string;
  changed_at: string;
  changed_date: string;
  changed_fields: string;
  change_summary: string;
  is_current: boolean;
}

export interface SnapshotHealthRow {
  dataset_name: "Permits" | "Zoning Cases" | "TxDOT Traffic";
  snapshot_table: string;
  total_versions: number;
  active_records: number;
  historical_versions: number;
  changes_last_14d: number;
  latest_snapshot_at: string | null;
}

export interface PermitLocationRow {
  location_slice_id: string;
  original_zip: string;
  council_district: number | null;
  council_district_label: string;
  centroid_latitude: number | null;
  centroid_longitude: number | null;
  permit_class_mapped: string;
  permit_type: string;
  permit_type_desc: string | null;
  work_class: string;
  permits_24m: number;
  permits_90d: number;
  active_permits: number;
  final_permits: number;
  expired_or_hold_permits: number;
  median_approval_latency_days: number | null;
  total_job_valuation_24m: number;
  total_new_add_sqft_24m: number;
  total_housing_units_24m: number;
  ev_solar_electrical_count: number;
  remodel_finish_out_count: number;
  new_build_addition_count: number;
  mechanical_plumbing_count: number;
  distinct_descriptions_count: number;
  consolidated_descriptions: string | null;
  cleaned_descriptions?: string[];
  consolidated_tags?: string[];
  latest_issue_date: string | null;
}

export interface PermitZipChangeRow {
  zip_change_slice_id: string;
  original_zip: string;
  council_district: number | null;
  council_district_label: string;
  permit_class_mapped: string;
  total_change_events: number;
  unique_permits_changed: number;
  changes_last_14d: number;
  status_changes_count: number;
  valuation_changes_count: number;
  expiration_changes_count: number;
  housing_unit_changes_count: number;
  net_valuation_delta_usd: number;
  net_housing_units_delta: number;
  top_status_transitions: string | null;
  consolidated_change_summary: string | null;
  latest_changed_at: string | null;
}

export interface ExportMetadata {
  exported_at: string;
  project_id: string;
  dataset: string;
  source: "bigquery_live" | "duckdb_local" | "sample_preview";
  counts: Record<string, number>;
}
