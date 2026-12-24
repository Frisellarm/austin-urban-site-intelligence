import { useMemo, useState } from "react";
import {
  Badge,
  BarChart,
  BarList,
  Card,
  Flex,
  Grid,
  Metric,
  Select,
  SelectItem,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Text,
  TextInput,
  Title,
} from "@tremor/react";
import { Eye, RotateCcw, Search } from "lucide-react";
import { InfoTooltip } from "./InfoTooltip";
import type { AuditChangeRow, ExportMetadata, SnapshotHealthRow } from "../types";

interface AuditLogTabProps {
  auditRows: AuditChangeRow[];
  snapshotHealth: SnapshotHealthRow[];
  dataSource?: ExportMetadata["source"];
}

const DATASET_BADGE: Record<AuditChangeRow["dataset_name"], "emerald" | "sky" | "amber"> = {
  Permits: "emerald",
  "Zoning Cases": "sky",
  "TxDOT Traffic": "amber",
};

const DATASET_DESCRIPTIONS: Record<AuditChangeRow["dataset_name"], string> = {
  Permits:
    "City of Austin issued construction permits (3syk-w9eu). Tracks post-baseline changes in status, expiration date, issue date, declared valuation, sqft, housing units, permit class, and work class.",
  "Zoning Cases":
    "City of Austin AMANDA zoning and rezoning cases (edir-dcnf). Tracks review status progression, zoning code changes, land-use proposals, decision dates, and active/mixed-use flags.",
  "TxDOT Traffic":
    "TxDOT Austin-metro road segment traffic counts (AADT). Tracks annual updates to Annual Average Daily Traffic volume, extract date, and major-corridor classification.",
};

const TRACKED_FIELD_DESCRIPTIONS: Record<string, string> = {
  status_current: "Current City of Austin review or issuance status of the construction permit (e.g., Active, Final, Expired).",
  status_date: "Date of the latest municipal status update recorded in the City of Austin source system.",
  expires_date: "Permit expiration date; changes typically reflect permit extensions or renewals.",
  issue_date: "Calendar date when the construction permit was officially issued.",
  total_job_valuation: "Declared construction job valuation in USD reported on the permit.",
  total_new_add_sqft: "Newly constructed or modified building square footage covered by the permit.",
  housing_units: "Number of residential dwelling units added or modified by the permit.",
  permit_class_mapped: "Standardized property category grouping raw permit classes into Residential or Commercial.",
  work_class: "Permit work classification (e.g., New, Remodel, Repair, Addition).",
  detailed_status: "Current AMANDA zoning case workflow review status (e.g., Pending, Staff Review, Approved).",
  existing_zoning: "Pre-application municipal zoning district code for the parcel.",
  proposed_zoning: "Requested or approved municipal zoning district code (e.g., CS-MU-V).",
  existing_land_use: "Pre-application land use classification code for the parcel.",
  proposed_land_use: "Proposed Future Land Use Map (FLUM) or land use classification code.",
  final_date: "Final city council decision, ordinance, or case closure date.",
  is_active_zoning_case: "Boolean flag indicating whether the zoning case remains actively under review.",
  is_commercial_or_mixed_use_rezoning:
    "Boolean flag indicating whether proposed zoning or land use targets commercial, mixed-use, or transit-oriented development.",
  aadt_current: "Annual Average Daily Traffic (vehicles/day) measured on the TxDOT roadway segment.",
  extract_date: "TxDOT dataset annual extract stamp identifying the traffic count survey vintage.",
  is_major_corridor: "Boolean flag indicating a high-traffic corridor with AADT >= 15,000 vehicles/day.",
};

const SAMPLE_AUDIT_ROWS: AuditChangeRow[] = [
  {
    audit_id: "Permits|2026-148201 BP|v2",
    dataset_name: "Permits",
    snapshot_table: "snap_austin_permits",
    record_key: "2026-148201 BP",
    secondary_label: "Commercial",
    zip_code: "78702",
    council_district: 3,
    version_number: 2,
    change_type: "UPDATED",
    changed_at: "2026-12-22T07:05:12Z",
    changed_date: "2026-12-22",
    changed_fields: "status_current, total_job_valuation",
    change_summary: "status_current: Active -> Final | total_job_valuation: 420000 -> 485000",
    is_current: true,
  },
  {
    audit_id: "Zoning Cases|13489210|v2",
    dataset_name: "Zoning Cases",
    snapshot_table: "snap_austin_zoning_cases",
    record_key: "13489210",
    secondary_label: "C14-2026-0118",
    zip_code: "78704",
    council_district: 9,
    version_number: 2,
    change_type: "UPDATED",
    changed_at: "2026-12-21T07:04:40Z",
    changed_date: "2026-12-21",
    changed_fields: "detailed_status, proposed_zoning, final_date",
    change_summary: "detailed_status: Pending -> Approved | proposed_zoning: SF-3 -> CS-MU-V | final_date: NULL -> 2026-12-20",
    is_current: true,
  },
  {
    audit_id: "Permits|2026-119044 EP|v3",
    dataset_name: "Permits",
    snapshot_table: "snap_austin_permits",
    record_key: "2026-119044 EP",
    secondary_label: "Commercial",
    zip_code: "78701",
    council_district: 9,
    version_number: 3,
    change_type: "UPDATED",
    changed_at: "2026-12-19T07:02:18Z",
    changed_date: "2026-12-19",
    changed_fields: "expires_date, status_date",
    change_summary: "expires_date: 2026-12-31 -> 2027-06-30 | status_date: 2026-12-01 -> 2026-12-18",
    is_current: true,
  },
  {
    audit_id: "Zoning Cases|13471005|v2",
    dataset_name: "Zoning Cases",
    snapshot_table: "snap_austin_zoning_cases",
    record_key: "13471005",
    secondary_label: "C14-2026-0094",
    zip_code: "78758",
    council_district: 4,
    version_number: 2,
    change_type: "UPDATED",
    changed_at: "2026-12-16T07:03:55Z",
    changed_date: "2026-12-16",
    changed_fields: "detailed_status, status_date",
    change_summary: "detailed_status: Staff Review -> Council Scheduled | status_date: 2026-11-28 -> 2026-12-15",
    is_current: true,
  },
  {
    audit_id: "TxDOT Traffic|4812|v2",
    dataset_name: "TxDOT Traffic",
    snapshot_table: "snap_austin_txdot_aadt",
    record_key: "4812",
    secondary_label: "IH0035",
    zip_code: null,
    council_district: null,
    version_number: 2,
    change_type: "UPDATED",
    changed_at: "2026-12-12T07:06:05Z",
    changed_date: "2026-12-12",
    changed_fields: "aadt_current, extract_date",
    change_summary: "aadt_current: 162400 -> 171900 | extract_date: 2025 -> 2026",
    is_current: true,
  },
];

function fmtTimestamp(iso: string | null | undefined): string {
  if (!iso) return "—";
  return iso.replace("T", " ").slice(0, 19) + " UTC";
}

export function AuditLogTab({ auditRows, snapshotHealth, dataSource }: AuditLogTabProps) {
  const [selectedDataset, setSelectedDataset] = useState<string>("ALL");
  const [selectedField, setSelectedField] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [showSamplePreview, setShowSamplePreview] = useState<boolean>(false);

  const isShowingSample = auditRows.length === 0 && showSamplePreview;
  const activeRows = isShowingSample ? SAMPLE_AUDIT_ROWS : auditRows;

  const availableFields = useMemo(() => {
    const fieldSet = new Set<string>();
    for (const row of activeRows) {
      for (const f of row.changed_fields.split(",")) {
        const trimmed = f.trim();
        if (trimmed) fieldSet.add(trimmed);
      }
    }
    return Array.from(fieldSet).sort();
  }, [activeRows]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return activeRows.filter((r) => {
      if (selectedDataset !== "ALL" && r.dataset_name !== selectedDataset) return false;
      if (selectedField !== "ALL") {
        const fields = r.changed_fields.split(",").map((f) => f.trim());
        if (!fields.includes(selectedField)) return false;
      }
      if (q) {
        const hay = `${r.record_key} ${r.secondary_label ?? ""} ${r.zip_code ?? ""} ${r.changed_fields} ${r.change_summary}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [activeRows, selectedDataset, selectedField, searchQuery]);

  const kpis = useMemo(() => {
    const total14d = filteredRows.length;
    const permits14d = filteredRows.filter((r) => r.dataset_name === "Permits").length;
    const zoning14d = filteredRows.filter((r) => r.dataset_name === "Zoning Cases").length;
    const activeTracked = snapshotHealth.reduce((acc, s) => acc + s.active_records, 0);
    return { total14d, permits14d, zoning14d, activeTracked };
  }, [filteredRows, snapshotHealth]);

  const dailyTrendData = useMemo(() => {
    const byDate = new Map<
      string,
      { date: string; Permits: number; "Zoning Cases": number; "TxDOT Traffic": number }
    >();
    for (const r of filteredRows) {
      const key = r.changed_date || r.changed_at.slice(0, 10);
      const cur = byDate.get(key) ?? {
        date: key,
        Permits: 0,
        "Zoning Cases": 0,
        "TxDOT Traffic": 0,
      };
      cur[r.dataset_name] += 1;
      byDate.set(key, cur);
    }
    return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
  }, [filteredRows]);

  const fieldFrequencyData = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of filteredRows) {
      for (const f of r.changed_fields.split(",")) {
        const trimmed = f.trim();
        if (!trimmed) continue;
        counts.set(trimmed, (counts.get(trimmed) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([name, value]) => ({ name, value }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 8);
  }, [filteredRows]);

  function resetFilters() {
    setSelectedDataset("ALL");
    setSelectedField("ALL");
    setSearchQuery("");
  }

  return (
    <div className="space-y-6 mt-4">
      {auditRows.length === 0 && (
        <Card className="p-4 border-l-4 border-amber-500 bg-amber-50/50">
          <Flex flexDirection="col" alignItems="start" className="gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <Flex alignItems="center" className="gap-2">
                <Title className="text-base">
                  {snapshotHealth.length > 0
                    ? "Active Snapshot Baseline Captured (0 Post-Baseline Changes Yet)"
                    : "Snapshot Audit Log Not Synced Yet"}
                </Title>
                {snapshotHealth.length > 0 && !isShowingSample && (
                  <Badge color="emerald">
                    {dataSource === "duckdb_local" ? "Active in DuckDB" : "Synced to BigQuery"}
                  </Badge>
                )}
                {isShowingSample && <Badge color="amber">Sample Diff Preview</Badge>}
              </Flex>
              <Text className="text-slate-600 mt-1">
                {snapshotHealth.length > 0
                  ? "SCD Type 2 snapshot tables are active and synced into BigQuery via zero-DML Parquet batch loads. Future nightly status, valuation, or zoning transitions will appear here automatically."
                  : "Run `scripts/sync_duckdb_to_bigquery.py push --include-snapshots` or the nightly pipeline to publish DuckDB snapshot & 14-day audit tables to BigQuery."}
              </Text>
            </div>
            <button
              type="button"
              onClick={() => setShowSamplePreview((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium rounded-lg border border-amber-300 bg-white text-amber-800 hover:bg-amber-50 shrink-0"
            >
              <Eye className="w-4 h-4" />
              {showSamplePreview ? "Hide Sample Preview" : "Preview Sample 14d Diffs"}
            </button>
          </Flex>
        </Card>
      )}

      {/* Filter Bar */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-52">
              <Text className="text-xs font-medium text-slate-600 mb-1">
                <InfoTooltip
                  label="Dataset"
                  description="Filter audit history by snapshotted source domain (Permits, Zoning Cases, or TxDOT Traffic)."
                />
              </Text>
              <Select value={selectedDataset} onValueChange={setSelectedDataset} placeholder="Filter Dataset">
                <SelectItem value="ALL">All Snapshotted Datasets</SelectItem>
                <SelectItem value="Permits">Permits</SelectItem>
                <SelectItem value="Zoning Cases">Zoning Cases</SelectItem>
                <SelectItem value="TxDOT Traffic">TxDOT Traffic</SelectItem>
              </Select>
            </div>
            <div className="w-56">
              <Text className="text-xs font-medium text-slate-600 mb-1">
                <InfoTooltip
                  label="Changed Field"
                  description="Filter to records where a specific tracked column (`check_cols`) modified between versions."
                />
              </Text>
              <Select value={selectedField} onValueChange={setSelectedField} placeholder="Filter Changed Field">
                <SelectItem value="ALL">All Changed Fields</SelectItem>
                {availableFields.map((field) => (
                  <SelectItem key={field} value={field}>
                    {field}
                  </SelectItem>
                ))}
              </Select>
            </div>
            <div className="w-64">
              <Text className="text-xs font-medium text-slate-600 mb-1">
                <InfoTooltip
                  label="Keyword Search"
                  description="Matches record keys (permit #, folder RSN, corridor ID), ZIP codes, changed column names, and `prev -> new` diff values."
                />
              </Text>
              <TextInput
                icon={Search}
                placeholder="Search ID, ZIP, or field diff..."
                value={searchQuery}
                onValueChange={setSearchQuery}
              />
            </div>
          </div>
          <button
            type="button"
            onClick={resetFilters}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-100"
          >
            <RotateCcw className="w-4 h-4" /> Reset Filters
          </button>
        </div>
      </Card>

      {/* KPI Strip */}
      <Grid numItems={1} numItemsSm={2} numItemsLg={4} className="gap-4">
        <Card decoration="top" decorationColor="emerald">
          <Text>
            <InfoTooltip
              label="Rows Changed (Last 14d)"
              description="Total post-baseline SCD Type 2 record updates detected over the trailing 14 days from `mart_snapshot_audit_log_14d` (excludes initial v1 load baselines)."
            />
          </Text>
          <Metric>{kpis.total14d.toLocaleString()}</Metric>
          <Text className="mt-1 text-xs text-slate-500">
            {isShowingSample ? "Simulated sample transitions" : "Post-baseline SCD Type 2 updates"}
          </Text>
        </Card>
        <Card decoration="top" decorationColor="sky">
          <Text>
            <InfoTooltip
              label="Permits Updated (14d)"
              description="Issued construction permits (`snap_austin_permits`) whose status, status/issue/expiration dates, valuation, sqft, units, or class changed in the last 14 days."
            />
          </Text>
          <Metric>{kpis.permits14d.toLocaleString()}</Metric>
          <Text className="mt-1 text-xs text-slate-500">Status, expiration, valuation, units</Text>
        </Card>
        <Card decoration="top" decorationColor="amber">
          <Text>
            <InfoTooltip
              label="Zoning Cases Updated (14d)"
              description="Austin AMANDA zoning/rezoning cases (`snap_austin_zoning_cases`) whose review status, zoning/land-use codes, decision date, or flags changed in the last 14 days."
            />
          </Text>
          <Metric>{kpis.zoning14d.toLocaleString()}</Metric>
          <Text className="mt-1 text-xs text-slate-500">Review status &amp; proposed zoning</Text>
        </Card>
        <Card decoration="top" decorationColor="slate">
          <Text>
            <InfoTooltip
              label="Active Tracked Entities"
              description="Current open records (`dbt_valid_to IS NULL`) summarized in `mart_snapshot_health` across Permits, Zoning Cases, and TxDOT Traffic snapshots."
            />
          </Text>
          <Metric>{kpis.activeTracked.toLocaleString()}</Metric>
          <Text className="mt-1 text-xs text-slate-500">Current rows across 3 DuckDB snapshots</Text>
        </Card>
      </Grid>

      {/* Coverage + Charts */}
      <Grid numItems={1} numItemsLg={2} className="gap-6">
        <Card>
          <Flex justifyContent="between" alignItems="center" className="mb-3">
            <div>
              <Title>
                <InfoTooltip
                  label="Snapshot Coverage & 14-Day Summary"
                  description="Health summary from `mart_snapshot_health` showing active entities, closed historical versions, and trailing 14-day transitions per snapshot table."
                />
              </Title>
              <Text>Click a dataset row to filter the change log; hover headers or names for details.</Text>
            </div>
            <Flex alignItems="center" className="gap-2">
              {snapshotHealth.length > 0 && (
                <Badge color="emerald">
                  {dataSource === "duckdb_local" ? "DuckDB Active" : "Batch-Synced to BigQuery"}
                </Badge>
              )}
              {selectedDataset !== "ALL" && (
                <Badge color="sky">Filtered: {selectedDataset}</Badge>
              )}
            </Flex>
          </Flex>
          {snapshotHealth.length === 0 ? (
            <Text className="text-slate-500 py-8 text-center">
              No local DuckDB snapshot coverage loaded yet (`export_marts.py --target local`).
            </Text>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHead>
                  <TableRow>
                    <TableHeaderCell>
                      <InfoTooltip
                        label="Dataset"
                        description="Friendly pipeline domain monitored by dbt SCD Type 2 snapshots."
                      />
                    </TableHeaderCell>
                    <TableHeaderCell>
                      <InfoTooltip
                        label="Snapshot Table"
                        description="Physical table in the `snapshots` schema storing versioned rows (`dbt_scd_id`, `dbt_valid_from`, `dbt_valid_to`)."
                      />
                    </TableHeaderCell>
                    <TableHeaderCell>
                      <InfoTooltip
                        label="Active Rows"
                        description="Current active entities (`dbt_valid_to IS NULL`) monitored in this snapshot table."
                      />
                    </TableHeaderCell>
                    <TableHeaderCell>
                      <InfoTooltip
                        label="History Versions"
                        description="Superseded row versions closed out (`dbt_valid_to IS NOT NULL`) when tracked attributes changed."
                      />
                    </TableHeaderCell>
                    <TableHeaderCell>
                      <InfoTooltip
                        label="14d Updates"
                        description="Post-baseline updates recorded in this snapshot over the trailing 14 days."
                      />
                    </TableHeaderCell>
                    <TableHeaderCell>
                      <InfoTooltip
                        label="Latest Run"
                        description="Most recent `dbt_updated_at` timestamp (UTC) evaluated for this snapshot table."
                      />
                    </TableHeaderCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {snapshotHealth.map((h) => {
                    const active = selectedDataset === h.dataset_name;
                    return (
                      <TableRow
                        key={h.snapshot_table}
                        onClick={() =>
                          setSelectedDataset((cur) => (cur === h.dataset_name ? "ALL" : h.dataset_name))
                        }
                        className={`cursor-pointer ${
                          active ? "bg-emerald-50 font-semibold" : "hover:bg-slate-50"
                        }`}
                      >
                        <TableCell>
                          <Badge color={DATASET_BADGE[h.dataset_name]}>
                            <InfoTooltip
                              label={h.dataset_name}
                              description={DATASET_DESCRIPTIONS[h.dataset_name]}
                              className="border-none"
                            />
                          </Badge>
                        </TableCell>
                        <TableCell className="font-mono text-xs">{h.snapshot_table}</TableCell>
                        <TableCell>{h.active_records.toLocaleString()}</TableCell>
                        <TableCell>{h.historical_versions.toLocaleString()}</TableCell>
                        <TableCell>{h.changes_last_14d.toLocaleString()}</TableCell>
                        <TableCell className="text-xs text-slate-500 whitespace-nowrap">
                          {fmtTimestamp(h.latest_snapshot_at)}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </Card>

        <Card>
          <Title>
            <InfoTooltip
              label="Most Frequently Changed Fields (14d)"
              description="Frequency of tracked columns (`check_cols`) that changed between snapshot versions over the trailing 14 days via the `snapshot_changes` macro."
            />
          </Title>
          <Text className="mb-4">
            Columns triggering new SCD Type 2 versions via `snapshot_changes`. Hover a field pill below to view its definition.
          </Text>
          {fieldFrequencyData.length === 0 ? (
            <Text className="text-slate-500 py-8 text-center">
              No field transitions recorded in the current filter window.
            </Text>
          ) : (
            <div className="space-y-4">
              <BarList data={fieldFrequencyData} color="emerald" />
              <div className="pt-2 border-t border-slate-100 flex flex-wrap gap-2">
                {fieldFrequencyData.map(({ name }) => (
                  <span
                    key={name}
                    className="inline-flex items-center rounded-md bg-slate-100 px-2 py-1 text-xs font-mono text-slate-700"
                  >
                    <InfoTooltip
                      label={name}
                      description={
                        TRACKED_FIELD_DESCRIPTIONS[name] ??
                        "Tracked snapshot attribute monitored for SCD Type 2 transitions."
                      }
                      className="border-none"
                    />
                  </span>
                ))}
              </div>
            </div>
          )}
        </Card>
      </Grid>

      {/* Daily Change Timeline */}
      {dailyTrendData.length > 0 && (
        <Card>
          <Title>
            <InfoTooltip
              label="Daily Snapshot Updates (Last 14 Days)"
              description="Daily count of post-baseline attribute changes grouped by UTC change date (`changed_date`) and snapshotted dataset."
            />
          </Title>
          <Text className="mb-2">Post-baseline attribute changes grouped by dataset and run date.</Text>
          <BarChart
            className="h-56"
            data={dailyTrendData}
            index="date"
            categories={["Permits", "Zoning Cases", "TxDOT Traffic"]}
            colors={["emerald", "sky", "amber"]}
            stack
            showAnimation
          />
        </Card>
      )}

      {/* Detailed Audit Table */}
      <Card>
        <Flex justifyContent="between" alignItems="center" className="mb-4 flex-wrap gap-2">
          <div>
            <Title>
              <InfoTooltip
                label="14-Day Record Change Audit Log"
                description="Version-over-version diff log from `mart_snapshot_audit_log_14d` generated by the `snapshot_changes` dbt macro using SQL LAG window functions."
              />
            </Title>
            <Text>
              Showing {filteredRows.length} changed versions with exact `prev -&gt; new` field diffs. Hover column headers or field badges for definitions.
            </Text>
          </div>
          {isShowingSample && <Badge color="amber">Sample Preview</Badge>}
        </Flex>
        <div className="overflow-x-auto">
          <Table>
            <TableHead>
              <TableRow>
                <TableHeaderCell>
                  <InfoTooltip
                    label="Changed At"
                    description="UTC timestamp (`dbt_valid_from`) when the updated snapshot version became effective."
                  />
                </TableHeaderCell>
                <TableHeaderCell>
                  <InfoTooltip
                    label="Dataset"
                    description="Source dataset domain (`Permits`, `Zoning Cases`, or `TxDOT Traffic`) that recorded the change."
                  />
                </TableHeaderCell>
                <TableHeaderCell>
                  <InfoTooltip
                    label="Record Key"
                    description="Primary business key: `permit_number` (Permits), `folder_rsn` AMANDA ID (Zoning Cases), or `object_id` corridor ID (TxDOT Traffic)."
                  />
                </TableHeaderCell>
                <TableHeaderCell>
                  <InfoTooltip
                    label="Context / ZIP"
                    description="Entity descriptor (`permit_class_mapped`, `case_number`, or `route_name`), 5-digit Austin ZIP code, and Council District when mapped."
                  />
                </TableHeaderCell>
                <TableHeaderCell>
                  <InfoTooltip
                    label="Version"
                    description="Sequential SCD Type 2 version per entity (`v2+` indicates post-baseline transitions; `v1` baseline rows are excluded)."
                  />
                </TableHeaderCell>
                <TableHeaderCell>
                  <InfoTooltip
                    label="Fields Changed"
                    description="Tracked `check_cols` whose values differed from the previous version. Hover any field badge to read its column definition."
                  />
                </TableHeaderCell>
                <TableHeaderCell>
                  <InfoTooltip
                    label="Diff Summary (Prev -> New)"
                    description="Attribute-level comparison generated by the dbt `snapshot_changes` macro showing old vs. new values for every modified column."
                  />
                </TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {filteredRows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-slate-500 py-6">
                    No post-baseline changes matched your current filters.
                  </TableCell>
                </TableRow>
              ) : (
                filteredRows.slice(0, 100).map((row) => (
                  <TableRow key={row.audit_id} className="hover:bg-slate-50">
                    <TableCell className="text-xs whitespace-nowrap">{fmtTimestamp(row.changed_at)}</TableCell>
                    <TableCell>
                      <Badge color={DATASET_BADGE[row.dataset_name]}>
                        <InfoTooltip
                          label={row.dataset_name}
                          description={DATASET_DESCRIPTIONS[row.dataset_name]}
                          className="border-none"
                        />
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono text-xs font-semibold">{row.record_key}</TableCell>
                    <TableCell className="text-xs">
                      {[
                        row.secondary_label,
                        row.zip_code ? `ZIP ${row.zip_code}` : null,
                        row.council_district != null ? `Dist. ${row.council_district}` : null,
                      ]
                        .filter(Boolean)
                        .join(" • ") || "—"}
                    </TableCell>
                    <TableCell>
                      <Badge color="slate">v{row.version_number}</Badge>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {row.changed_fields
                          .split(",")
                          .map((f) => f.trim())
                          .filter(Boolean)
                          .map((field) => (
                            <Badge key={field} color="sky">
                              <InfoTooltip
                                label={field}
                                description={
                                  TRACKED_FIELD_DESCRIPTIONS[field] ??
                                  "Tracked snapshot attribute monitored for SCD Type 2 changes."
                                }
                                className="border-none"
                              />
                            </Badge>
                          ))}
                      </div>
                    </TableCell>
                    <TableCell className="text-xs font-mono text-slate-700 whitespace-normal max-w-md">
                      {row.change_summary}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </Card>
    </div>
  );
}
