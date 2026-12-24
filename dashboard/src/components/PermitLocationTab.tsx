import { useCallback, useMemo, useState } from "react";
import {
  Badge,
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
import { Layers, RotateCcw, Search } from "lucide-react";
import type { GeoJsonObject } from "geojson";
import { AustinMap, MapMarkerPoint } from "./AustinMap";
import { InfoTooltip } from "./InfoTooltip";
import type { PermitLocationRow, PermitZipChangeRow } from "../types";

interface PermitLocationTabProps {
  locationRows: PermitLocationRow[];
  zipChangeRows: PermitZipChangeRow[];
  zipBoundaries: GeoJsonObject | null;
  isVisible: boolean;
}

function fmtUsd(value: number | null | undefined): string {
  const num = Number(value ?? 0);
  const abs = Math.abs(num);
  const sign = num < 0 ? "-" : "";
  if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(0)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

interface ConsolidatedZipRow {
  zip: string;
  districtsLabel: string;
  lat: number | null;
  lon: number | null;
  permits24m: number;
  permits90d: number;
  activePermits: number;
  finalPermits: number;
  expiredOrHoldPermits: number;
  valuation24m: number;
  housingUnits24m: number;
  distinctDescriptionsCount: number;
  consolidatedDescriptions: string[];
  evSolarCount: number;
  remodelCount: number;
  newBuildCount: number;
  mechPlumbCount: number;
  changeEvents: number;
  uniquePermitsChanged: number;
  changes14d: number;
  statusChanges: number;
  valuationChanges: number;
  expirationChanges: number;
  housingChanges: number;
  netValuationDelta: number;
  topStatusTransitions: string[];
  consolidatedChangeSnippets: string[];
}

export function PermitLocationTab({
  locationRows,
  zipChangeRows,
  zipBoundaries,
  isVisible,
}: PermitLocationTabProps) {
  const [selectedZip, setSelectedZip] = useState<string>("ALL");
  const [selectedDistrict, setSelectedDistrict] = useState<string>("ALL");
  const [selectedClass, setSelectedClass] = useState<string>("ALL");
  const [selectedPermitType, setSelectedPermitType] = useState<string>("ALL");
  const [selectedWorkClass, setSelectedWorkClass] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [mapMode, setMapMode] = useState<"volume" | "changes">("volume");

  const filterOptions = useMemo(() => {
    const zips = new Set<string>();
    const districts = new Set<string>();
    const classes = new Set<string>();
    const types = new Set<string>();
    const works = new Set<string>();

    for (const r of locationRows) {
      if (r.original_zip) zips.add(r.original_zip);
      if (r.council_district_label) districts.add(r.council_district_label);
      if (r.permit_class_mapped) classes.add(r.permit_class_mapped);
      if (r.permit_type) types.add(r.permit_type);
      if (r.work_class) works.add(r.work_class);
    }

    return {
      zips: Array.from(zips).sort(),
      districts: Array.from(districts).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
      classes: Array.from(classes).sort(),
      types: Array.from(types).sort(),
      works: Array.from(works).sort(),
    };
  }, [locationRows]);

  const filteredLocationRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return locationRows.filter((r) => {
      if (selectedZip !== "ALL" && r.original_zip !== selectedZip) return false;
      if (selectedDistrict !== "ALL" && r.council_district_label !== selectedDistrict) return false;
      if (selectedClass !== "ALL" && r.permit_class_mapped !== selectedClass) return false;
      if (selectedPermitType !== "ALL" && r.permit_type !== selectedPermitType) return false;
      if (selectedWorkClass !== "ALL" && r.work_class !== selectedWorkClass) return false;
      if (q) {
        const hay = `${r.original_zip} ${r.council_district_label} ${r.permit_type} ${r.permit_type_desc ?? ""} ${r.work_class} ${r.consolidated_descriptions ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [locationRows, selectedZip, selectedDistrict, selectedClass, selectedPermitType, selectedWorkClass, searchQuery]);

  const filteredChangeRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return zipChangeRows.filter((c) => {
      if (selectedZip !== "ALL" && c.original_zip !== selectedZip) return false;
      if (selectedDistrict !== "ALL" && c.council_district_label !== selectedDistrict) return false;
      if (selectedClass !== "ALL" && c.permit_class_mapped !== selectedClass) return false;
      if (q) {
        const hay = `${c.original_zip} ${c.council_district_label} ${c.permit_class_mapped} ${c.top_status_transitions ?? ""} ${c.consolidated_change_summary ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [zipChangeRows, selectedZip, selectedDistrict, selectedClass, searchQuery]);

  const consolidatedByZip = useMemo(() => {
    const map = new Map<
      string,
      {
        zip: string;
        districtSet: Set<string>;
        latSum: number;
        lonSum: number;
        coordWeight: number;
        permits24m: number;
        permits90d: number;
        activePermits: number;
        finalPermits: number;
        expiredOrHoldPermits: number;
        valuation24m: number;
        housingUnits24m: number;
        distinctDescriptionsCount: number;
        descCandidates: Array<{ text: string; val: number }>;
        evSolarCount: number;
        remodelCount: number;
        newBuildCount: number;
        mechPlumbCount: number;
        changeEvents: number;
        uniquePermitsChanged: number;
        changes14d: number;
        statusChanges: number;
        valuationChanges: number;
        expirationChanges: number;
        housingChanges: number;
        netValuationDelta: number;
        transitionSet: Set<string>;
        changeSnippetSet: Set<string>;
      }
    >();

    const getOrCreate = (zip: string) => {
      let entry = map.get(zip);
      if (!entry) {
        entry = {
          zip,
          districtSet: new Set<string>(),
          latSum: 0,
          lonSum: 0,
          coordWeight: 0,
          permits24m: 0,
          permits90d: 0,
          activePermits: 0,
          finalPermits: 0,
          expiredOrHoldPermits: 0,
          valuation24m: 0,
          housingUnits24m: 0,
          distinctDescriptionsCount: 0,
          descCandidates: [],
          evSolarCount: 0,
          remodelCount: 0,
          newBuildCount: 0,
          mechPlumbCount: 0,
          changeEvents: 0,
          uniquePermitsChanged: 0,
          changes14d: 0,
          statusChanges: 0,
          valuationChanges: 0,
          expirationChanges: 0,
          housingChanges: 0,
          netValuationDelta: 0,
          transitionSet: new Set<string>(),
          changeSnippetSet: new Set<string>(),
        };
        map.set(zip, entry);
      }
      return entry;
    };

    for (const r of filteredLocationRows) {
      const entry = getOrCreate(r.original_zip);
      if (r.council_district_label) entry.districtSet.add(r.council_district_label);
      if (r.centroid_latitude != null && r.centroid_longitude != null && r.permits_24m > 0) {
        entry.latSum += r.centroid_latitude * r.permits_24m;
        entry.lonSum += r.centroid_longitude * r.permits_24m;
        entry.coordWeight += r.permits_24m;
      }
      entry.permits24m += r.permits_24m;
      entry.permits90d += r.permits_90d;
      entry.activePermits += r.active_permits;
      entry.finalPermits += r.final_permits;
      entry.expiredOrHoldPermits += r.expired_or_hold_permits;
      entry.valuation24m += r.total_job_valuation_24m ?? 0;
      entry.housingUnits24m += r.total_housing_units_24m ?? 0;
      entry.distinctDescriptionsCount += r.distinct_descriptions_count ?? 0;
      entry.evSolarCount += r.ev_solar_electrical_count ?? 0;
      entry.remodelCount += r.remodel_finish_out_count ?? 0;
      entry.newBuildCount += r.new_build_addition_count ?? 0;
      entry.mechPlumbCount += r.mechanical_plumbing_count ?? 0;

      if (r.consolidated_descriptions) {
        for (const snippet of r.consolidated_descriptions.split(" | ")) {
          const clean = snippet.trim();
          if (clean) {
            entry.descCandidates.push({ text: clean, val: r.total_job_valuation_24m ?? 0 });
          }
        }
      }
    }

    for (const c of filteredChangeRows) {
      const entry = map.get(c.original_zip) ?? (filteredLocationRows.length === 0 ? getOrCreate(c.original_zip) : null);
      if (!entry) continue;
      if (c.council_district_label) entry.districtSet.add(c.council_district_label);
      entry.changeEvents += c.total_change_events ?? 0;
      entry.uniquePermitsChanged += c.unique_permits_changed ?? 0;
      entry.changes14d += c.changes_last_14d ?? 0;
      entry.statusChanges += c.status_changes_count ?? 0;
      entry.valuationChanges += c.valuation_changes_count ?? 0;
      entry.expirationChanges += c.expiration_changes_count ?? 0;
      entry.housingChanges += c.housing_unit_changes_count ?? 0;
      entry.netValuationDelta += c.net_valuation_delta_usd ?? 0;

      if (c.top_status_transitions) {
        for (const tr of c.top_status_transitions.split(" | ")) {
          const clean = tr.trim();
          if (clean) entry.transitionSet.add(clean);
        }
      }
      if (c.consolidated_change_summary) {
        for (const diff of c.consolidated_change_summary.split(" || ")) {
          const clean = diff.trim();
          if (clean) entry.changeSnippetSet.add(clean);
        }
      }
    }

    const result: ConsolidatedZipRow[] = Array.from(map.values()).map((entry) => {
      const seenDescs = new Set<string>();
      const topDescs: string[] = [];
      for (const item of entry.descCandidates.sort((a, b) => b.val - a.val)) {
        if (!seenDescs.has(item.text)) {
          seenDescs.add(item.text);
          topDescs.push(item.text);
          if (topDescs.length >= 3) break;
        }
      }
      return {
        zip: entry.zip,
        districtsLabel: Array.from(entry.districtSet)
          .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
          .join(", "),
        lat: entry.coordWeight > 0 ? entry.latSum / entry.coordWeight : null,
        lon: entry.coordWeight > 0 ? entry.lonSum / entry.coordWeight : null,
        permits24m: entry.permits24m,
        permits90d: entry.permits90d,
        activePermits: entry.activePermits,
        finalPermits: entry.finalPermits,
        expiredOrHoldPermits: entry.expiredOrHoldPermits,
        valuation24m: entry.valuation24m,
        housingUnits24m: entry.housingUnits24m,
        distinctDescriptionsCount: entry.distinctDescriptionsCount,
        consolidatedDescriptions: topDescs,
        evSolarCount: entry.evSolarCount,
        remodelCount: entry.remodelCount,
        newBuildCount: entry.newBuildCount,
        mechPlumbCount: entry.mechPlumbCount,
        changeEvents: entry.changeEvents,
        uniquePermitsChanged: entry.uniquePermitsChanged,
        changes14d: entry.changes14d,
        statusChanges: entry.statusChanges,
        valuationChanges: entry.valuationChanges,
        expirationChanges: entry.expirationChanges,
        housingChanges: entry.housingChanges,
        netValuationDelta: entry.netValuationDelta,
        topStatusTransitions: Array.from(entry.transitionSet).slice(0, 3),
        consolidatedChangeSnippets: Array.from(entry.changeSnippetSet).slice(0, 3),
      };
    });

    return result.sort((a, b) =>
      mapMode === "changes"
        ? b.changeEvents - a.changeEvents || b.permits24m - a.permits24m
        : b.permits24m - a.permits24m || b.changeEvents - a.changeEvents
    );
  }, [filteredLocationRows, filteredChangeRows, mapMode]);

  const kpis = useMemo(() => {
    let permits24m = 0;
    let permits90d = 0;
    let activePermits = 0;
    let expiredOrHold = 0;
    let valuation24m = 0;
    let changeEvents = 0;
    let uniqueChanged = 0;
    let changes14d = 0;
    let evSolar = 0;
    let remodel = 0;
    let newBuild = 0;
    let mechPlumb = 0;
    let statusChanges = 0;
    let valuationChanges = 0;
    let expirationChanges = 0;
    let housingChanges = 0;

    for (const z of consolidatedByZip) {
      permits24m += z.permits24m;
      permits90d += z.permits90d;
      activePermits += z.activePermits;
      expiredOrHold += z.expiredOrHoldPermits;
      valuation24m += z.valuation24m;
      changeEvents += z.changeEvents;
      uniqueChanged += z.uniquePermitsChanged;
      changes14d += z.changes14d;
      evSolar += z.evSolarCount;
      remodel += z.remodelCount;
      newBuild += z.newBuildCount;
      mechPlumb += z.mechPlumbCount;
      statusChanges += z.statusChanges;
      valuationChanges += z.valuationChanges;
      expirationChanges += z.expirationChanges;
      housingChanges += z.housingChanges;
    }

    return {
      permits24m,
      permits90d,
      activePermits,
      expiredOrHold,
      valuation24m,
      changeEvents,
      uniqueChanged,
      changes14d,
      scopeThemes: [
        { name: "Remodel / Finish-Out", value: remodel },
        { name: "New Build / Addition / ADU", value: newBuild },
        { name: "Mechanical / Plumbing / HVAC", value: mechPlumb },
        { name: "EV / Solar / Service Upgrade", value: evSolar },
      ].filter((d) => d.value > 0),
      changeBreakdown: [
        { name: "Status Transitions (status_current)", value: statusChanges },
        { name: "Expiration Extensions (expires_date)", value: expirationChanges },
        { name: "Valuation Edits (total_job_valuation)", value: valuationChanges },
        { name: "Housing Unit Updates (housing_units)", value: housingChanges },
      ].filter((d) => d.value > 0),
    };
  }, [consolidatedByZip]);

  const zipLookup = useMemo(() => new Map(consolidatedByZip.map((z) => [z.zip, z])), [consolidatedByZip]);

  const mapPoints: MapMarkerPoint[] = useMemo(() => {
    return consolidatedByZip
      .filter((z) => z.lat != null && z.lon != null)
      .map((z) => {
        const metricVal = mapMode === "changes" ? z.changeEvents : z.permits24m;
        const radius =
          mapMode === "changes"
            ? Math.max(5, Math.min(18, 4 + Math.sqrt(Math.max(1, metricVal)) * 1.1))
            : Math.max(5, Math.min(18, 4 + Math.sqrt(Math.max(1, metricVal)) * 0.2));
        return {
          id: z.zip,
          lat: z.lat as number,
          lon: z.lon as number,
          radius,
          color:
            mapMode === "changes"
              ? z.changeEvents >= 25
                ? "#f59e0b"
                : "#0284c7"
              : z.permits24m >= 500
              ? "#059669"
              : "#0284c7",
          title: `ZIP ${z.zip} (${z.districtsLabel || "Austin"})`,
          subtitle: `${z.permits24m.toLocaleString()} permits (24m) • ${z.changeEvents.toLocaleString()} tracked changes`,
          details: [
            `Active: ${z.activePermits.toLocaleString()} • 90d: ${z.permits90d.toLocaleString()}`,
            `Valuation (24m): ${fmtUsd(z.valuation24m)}`,
            z.topStatusTransitions.length > 0 ? `Transitions: ${z.topStatusTransitions[0]}` : "No status transitions logged",
            z.consolidatedDescriptions.length > 0
              ? `Top Scope: ${z.consolidatedDescriptions[0].slice(0, 90)}`
              : "No consolidated scope text",
          ],
        };
      });
  }, [consolidatedByZip, mapMode]);

  const getZipStyle = useCallback(
    (zip: string, isSel: boolean) => {
      const row = zipLookup.get(zip);
      if (!row) {
        return { color: "#cbd5e1", weight: 1, fillColor: "#e2e8f0", fillOpacity: 0.08 };
      }
      let fillColor = "#bae6fd";
      if (mapMode === "changes") {
        fillColor =
          row.changeEvents >= 100
            ? "#d97706"
            : row.changeEvents >= 25
            ? "#f59e0b"
            : row.changeEvents > 0
            ? "#fde68a"
            : "#e2e8f0";
      } else {
        fillColor =
          row.permits24m >= 1000
            ? "#059669"
            : row.permits24m >= 250
            ? "#10b981"
            : row.permits24m >= 50
            ? "#6ee7b7"
            : "#e0f2fe";
      }
      return {
        color: isSel ? "#0f172a" : "#475569",
        weight: isSel ? 3 : 1.2,
        fillColor,
        fillOpacity: isSel ? 0.45 : 0.25,
      };
    },
    [zipLookup, mapMode]
  );

  const getZipTooltip = useCallback(
    (zip: string) => {
      const row = zipLookup.get(zip);
      if (!row) return `<strong>ZIP ${zip}</strong><br/>No permits match active filters`;
      return `<strong>ZIP ${zip}</strong> (${row.districtsLabel || "Austin"})<br/>Permits (24m): ${row.permits24m.toLocaleString()} (Active: ${row.activePermits.toLocaleString()})<br/>Change Events: ${row.changeEvents.toLocaleString()} (${row.uniquePermitsChanged.toLocaleString()} permits)<br/>Valuation: ${fmtUsd(row.valuation24m)}`;
    },
    [zipLookup]
  );

  function resetFilters() {
    setSelectedZip("ALL");
    setSelectedDistrict("ALL");
    setSelectedClass("ALL");
    setSelectedPermitType("ALL");
    setSelectedWorkClass("ALL");
    setSearchQuery("");
  }

  return (
    <div className="space-y-6 mt-4">
      {locationRows.length === 0 && zipChangeRows.length === 0 && (
        <Card className="p-4 border-l-4 border-amber-500 bg-amber-50/50">
          <Title className="text-base">Permit Location Summary Not Exported Yet</Title>
          <Text className="text-slate-600 mt-1">
            Run dbt build and `dashboard/scripts/export_marts.py` to populate `mart_permit_location_summary` and `mart_zip_permit_change_summary`.
          </Text>
        </Card>
      )}

      {/* Filter Bar */}
      <Card className="p-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-36">
              <Text className="text-xs font-medium text-slate-600 mb-1">
                <InfoTooltip
                  label="ZIP Code"
                  description="Filter permit counts, consolidated descriptions, and change summaries to a single 5-digit Austin ZIP."
                />
              </Text>
              <Select value={selectedZip} onValueChange={setSelectedZip}>
                <SelectItem value="ALL">All ZIPs</SelectItem>
                {filterOptions.zips.map((z) => (
                  <SelectItem key={z} value={z}>
                    {z}
                  </SelectItem>
                ))}
              </Select>
            </div>

            <div className="w-44">
              <Text className="text-xs font-medium text-slate-600 mb-1">
                <InfoTooltip
                  label="Council District"
                  description="Austin City Council District (1–10) or Unassigned / ETJ."
                />
              </Text>
              <Select value={selectedDistrict} onValueChange={setSelectedDistrict}>
                <SelectItem value="ALL">All Districts</SelectItem>
                {filterOptions.districts.map((d) => (
                  <SelectItem key={d} value={d}>
                    {d}
                  </SelectItem>
                ))}
              </Select>
            </div>

            <div className="w-40">
              <Text className="text-xs font-medium text-slate-600 mb-1">
                <InfoTooltip
                  label="Permit Class"
                  description="Standardized category (Commercial, Residential, or Other)."
                />
              </Text>
              <Select value={selectedClass} onValueChange={setSelectedClass}>
                <SelectItem value="ALL">All Classes</SelectItem>
                {filterOptions.classes.map((c) => (
                  <SelectItem key={c} value={c}>
                    {c}
                  </SelectItem>
                ))}
              </Select>
            </div>

            <div className="w-36">
              <Text className="text-xs font-medium text-slate-600 mb-1">
                <InfoTooltip
                  label="Permit Type"
                  description="Permit discipline code (BP Building, EP Electrical, MP Mechanical, PP Plumbing, DS Driveway)."
                />
              </Text>
              <Select value={selectedPermitType} onValueChange={setSelectedPermitType}>
                <SelectItem value="ALL">All Types</SelectItem>
                {filterOptions.types.map((t) => (
                  <SelectItem key={t} value={t}>
                    {t}
                  </SelectItem>
                ))}
              </Select>
            </div>

            <div className="w-44">
              <Text className="text-xs font-medium text-slate-600 mb-1">
                <InfoTooltip
                  label="Work Class"
                  description="Municipal scope of work category (e.g., New, Remodel, Repair, Addition)."
                />
              </Text>
              <Select value={selectedWorkClass} onValueChange={setSelectedWorkClass}>
                <SelectItem value="ALL">All Work Classes</SelectItem>
                {filterOptions.works.map((w) => (
                  <SelectItem key={w} value={w}>
                    {w}
                  </SelectItem>
                ))}
              </Select>
            </div>

            <div className="w-60">
              <Text className="text-xs font-medium text-slate-600 mb-1">
                <InfoTooltip
                  label="Search Scope / Changes"
                  description="Searches ZIP codes, work descriptions, status transitions, and consolidated diff summaries."
                />
              </Text>
              <TextInput
                icon={Search}
                placeholder="Search EV, remodel, Active -> Final..."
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
              label="Permits Issued (24m)"
              description="Total construction permits matching current location and category filters over the trailing 24 months."
            />
          </Text>
          <Metric>{kpis.permits24m.toLocaleString()}</Metric>
          <Text className="mt-1 text-xs text-slate-500">
            {kpis.permits90d.toLocaleString()} issued in trailing 90 days
          </Text>
        </Card>

        <Card decoration="top" decorationColor="sky">
          <Text>
            <InfoTooltip
              label="Active / Stalled Load"
              description="Current open Active permits paired with Expired/Hold/Pending count across filtered location slices."
            />
          </Text>
          <Metric>{kpis.activePermits.toLocaleString()}</Metric>
          <Text className="mt-1 text-xs text-slate-500">
            {kpis.expiredOrHold.toLocaleString()} Expired / On Hold / Pending
          </Text>
        </Card>

        <Card decoration="top" decorationColor="amber">
          <Text>
            <InfoTooltip
              label="Permit Change Frequency"
              description="Total post-baseline SCD Type 2 snapshot transitions from mart_zip_permit_change_summary across filtered ZIPs and districts."
            />
          </Text>
          <Metric>{kpis.changeEvents.toLocaleString()}</Metric>
          <Text className="mt-1 text-xs text-slate-500">
            {kpis.uniqueChanged.toLocaleString()} unique permits ({kpis.changes14d.toLocaleString()} in 14d)
          </Text>
        </Card>

        <Card decoration="top" decorationColor="slate">
          <Text>
            <InfoTooltip
              label="Declared Valuation (24m)"
              description="Sum of declared construction valuation (USD) across filtered permits over the trailing 24 months."
            />
          </Text>
          <Metric>{fmtUsd(kpis.valuation24m)}</Metric>
          <Text className="mt-1 text-xs text-slate-500">
            Across {consolidatedByZip.length.toLocaleString()} ZIP code(s)
          </Text>
        </Card>
      </Grid>

      {/* Map + Consolidated Theme & Change Frequency Breakdown */}
      <Grid numItems={1} numItemsLg={12} className="gap-6">
        <Card className="lg:col-span-7">
          <Flex justifyContent="between" alignItems="center" className="mb-3 flex-wrap gap-2">
            <div>
              <Title>
                <InfoTooltip
                  label="Austin Permit & Change Map by ZIP"
                  description="Click any ZIP boundary polygon or centroid marker to filter the consolidated summary and slice tables below."
                />
              </Title>
              <Text>
                {mapMode === "volume"
                  ? "Shaded by trailing 24-month permit volume."
                  : "Shaded by tracked snapshot change event frequency."}
              </Text>
            </div>
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setMapMode("volume")}
                className={`px-2.5 py-1 rounded-md font-medium ${
                  mapMode === "volume" ? "bg-white text-emerald-700 shadow-sm" : "text-slate-600"
                }`}
              >
                Permit Volume
              </button>
              <button
                type="button"
                onClick={() => setMapMode("changes")}
                className={`px-2.5 py-1 rounded-md font-medium ${
                  mapMode === "changes" ? "bg-white text-amber-700 shadow-sm" : "text-slate-600"
                }`}
              >
                Change Frequency
              </button>
            </div>
          </Flex>
          <AustinMap
            points={mapPoints}
            selectedId={selectedZip === "ALL" ? null : selectedZip}
            onSelect={(zip) => setSelectedZip((cur) => (cur === zip ? "ALL" : zip))}
            zipBoundaries={zipBoundaries}
            selectedZip={selectedZip === "ALL" ? null : selectedZip}
            onSelectZip={(zip) => setSelectedZip((cur) => (cur === zip ? "ALL" : zip))}
            getZipStyle={getZipStyle}
            getZipTooltip={getZipTooltip}
            isVisible={isVisible}
          />
        </Card>

        <div className="lg:col-span-5 space-y-6">
          <Card>
            <Title>
              <InfoTooltip
                label="Consolidated Work Scope Themes"
                description="Frequency counts extracted from raw permit free-text `description` fields across the filtered location slices."
              />
            </Title>
            <Text className="mb-3">Keyword frequency rolled up from permit scope descriptions.</Text>
            {kpis.scopeThemes.length === 0 ? (
              <Text className="text-slate-500 py-4">No scope keyword matches in current filter.</Text>
            ) : (
              <BarList data={kpis.scopeThemes} color="emerald" />
            )}
          </Card>

          <Card>
            <Title>
              <InfoTooltip
                label="Consolidated Change Type Frequency"
                description="Frequency breakdown of which tracked permit fields changed across snapshot updates for the selected ZIP or District."
              />
            </Title>
            <Text className="mb-3">Field transitions aggregated from `mart_zip_permit_change_summary`.</Text>
            {kpis.changeBreakdown.length === 0 ? (
              <Text className="text-slate-500 py-4">
                No post-baseline permit snapshot changes recorded for this selection yet.
              </Text>
            ) : (
              <BarList data={kpis.changeBreakdown} color="amber" />
            )}
          </Card>
        </div>
      </Grid>

      {/* Consolidated ZIP Summary Table */}
      <Card>
        <Flex justifyContent="between" alignItems="center" className="mb-4 flex-wrap gap-2">
          <div>
            <Title>
              <InfoTooltip
                label="ZIP Summary: Consolidated Descriptions & Change Frequencies"
                description="Pre-aggregated per-ZIP rollup combining permit counts, consolidated high-value work scope descriptions, change event frequencies, and rolled-up diff summaries."
              />
            </Title>
            <Text>
              Click any ZIP row to filter. Showing {consolidatedByZip.length} ZIP code(s).
            </Text>
          </div>
          {selectedZip !== "ALL" && <Badge color="emerald">Filtered ZIP: {selectedZip}</Badge>}
        </Flex>
        <div className="overflow-x-auto">
          <Table>
            <TableHead>
              <TableRow>
                <TableHeaderCell>ZIP / Districts</TableHeaderCell>
                <TableHeaderCell>
                  <InfoTooltip
                    label="Permits (24m / Active)"
                    description="Trailing 24-month permit count and currently Active permits in this ZIP."
                  />
                </TableHeaderCell>
                <TableHeaderCell>Valuation (24m)</TableHeaderCell>
                <TableHeaderCell>
                  <InfoTooltip
                    label="Change Freq"
                    description="Total SCD Type 2 permit changes and distinct updated permits logged in this ZIP (with trailing 14d count)."
                  />
                </TableHeaderCell>
                <TableHeaderCell>
                  <InfoTooltip
                    label="Consolidated Change Summary"
                    description="Rolled-up status transitions with frequency counts (e.g., Active -> Final (14x)) and recent permit diff highlights."
                  />
                </TableHeaderCell>
                <TableHeaderCell>
                  <InfoTooltip
                    label="Consolidated Work Descriptions"
                    description="Top distinct highest-valuation permit `description` highlights rolled up across this ZIP code."
                  />
                </TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {consolidatedByZip.map((z) => {
                const isSel = selectedZip === z.zip;
                return (
                  <TableRow
                    key={z.zip}
                    onClick={() => setSelectedZip((cur) => (cur === z.zip ? "ALL" : z.zip))}
                    className={`cursor-pointer ${isSel ? "bg-emerald-50" : "hover:bg-slate-50"}`}
                  >
                    <TableCell className="align-top whitespace-nowrap">
                      <div className="font-semibold text-slate-900">ZIP {z.zip}</div>
                      <div className="text-xs text-slate-500 whitespace-normal max-w-[140px]">
                        {z.districtsLabel || "Austin"}
                      </div>
                    </TableCell>
                    <TableCell className="align-top whitespace-nowrap">
                      <div className="font-semibold">{z.permits24m.toLocaleString()}</div>
                      <div className="text-xs text-slate-500">
                        {z.activePermits.toLocaleString()} active • {z.permits90d.toLocaleString()} (90d)
                      </div>
                    </TableCell>
                    <TableCell className="align-top whitespace-nowrap">{fmtUsd(z.valuation24m)}</TableCell>
                    <TableCell className="align-top whitespace-nowrap">
                      {z.changeEvents > 0 ? (
                        <div>
                          <Badge color="amber">{z.changeEvents.toLocaleString()} changes</Badge>
                          <div className="text-xs text-slate-500 mt-1">
                            {z.uniquePermitsChanged.toLocaleString()} permits ({z.changes14d} in 14d)
                          </div>
                        </div>
                      ) : (
                        <Text className="text-xs text-slate-400">0 changes</Text>
                      )}
                    </TableCell>
                    <TableCell className="align-top text-xs whitespace-normal min-w-[260px] max-w-sm">
                      {z.topStatusTransitions.length > 0 && (
                        <div className="flex flex-wrap gap-1 mb-1">
                          {z.topStatusTransitions.map((tr) => (
                            <Badge key={tr} color="sky">
                              {tr}
                            </Badge>
                          ))}
                        </div>
                      )}
                      {z.consolidatedChangeSnippets.length > 0 ? (
                        <div className="font-mono text-[11px] text-slate-700 leading-relaxed">
                          {z.consolidatedChangeSnippets.join(" | ")}
                        </div>
                      ) : (
                        <span className="text-slate-400">Baseline tracked (no post-baseline diffs yet)</span>
                      )}
                    </TableCell>
                    <TableCell className="align-top text-xs whitespace-normal min-w-[280px] max-w-md">
                      {z.consolidatedDescriptions.length > 0 ? (
                        <div className="space-y-1">
                          <div className="text-slate-700 leading-relaxed">
                            {z.consolidatedDescriptions.join(" • ")}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            Consolidated from {z.distinctDescriptionsCount.toLocaleString()} unique permit descriptions
                          </div>
                        </div>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </Card>

      {/* Granular Category Drilldown Table */}
      <Card>
        <Flex justifyContent="between" alignItems="center" className="mb-4 flex-wrap gap-2">
          <div>
            <Title className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-emerald-600" />
              <InfoTooltip
                label="Permit Breakdown by Location, Type & Work Class"
                description="Detail table showing exact frequency counts, median approval latency, and top consolidated scope descriptions per ZIP, district, permit type, and work class."
              />
            </Title>
            <Text>
              Showing top {Math.min(100, filteredLocationRows.length)} of {filteredLocationRows.length.toLocaleString()} slices.
            </Text>
          </div>
        </Flex>
        <div className="overflow-x-auto">
          <Table>
            <TableHead>
              <TableRow>
                <TableHeaderCell>ZIP</TableHeaderCell>
                <TableHeaderCell>District</TableHeaderCell>
                <TableHeaderCell>Class</TableHeaderCell>
                <TableHeaderCell>Permit Type</TableHeaderCell>
                <TableHeaderCell>Work Class</TableHeaderCell>
                <TableHeaderCell>Permits (24m)</TableHeaderCell>
                <TableHeaderCell>Active / Final</TableHeaderCell>
                <TableHeaderCell>
                  <InfoTooltip
                    label="Med. Latency"
                    description="Median calendar days from applied_date to issue_date in this slice."
                  />
                </TableHeaderCell>
                <TableHeaderCell>Valuation (24m)</TableHeaderCell>
                <TableHeaderCell>Consolidated Scope Descriptions</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {filteredLocationRows.slice(0, 100).map((r) => (
                <TableRow key={r.location_slice_id} className="hover:bg-slate-50">
                  <TableCell className="font-semibold whitespace-nowrap">{r.original_zip}</TableCell>
                  <TableCell className="text-xs whitespace-nowrap">{r.council_district_label}</TableCell>
                  <TableCell>
                    <Badge color={r.permit_class_mapped === "Commercial" ? "emerald" : "sky"}>
                      {r.permit_class_mapped}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-xs whitespace-nowrap">
                    <span className="font-mono font-semibold">{r.permit_type}</span>
                    {r.permit_type_desc && r.permit_type_desc !== r.permit_type ? (
                      <span className="text-slate-500 block max-w-[140px] truncate">{r.permit_type_desc}</span>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-xs whitespace-nowrap">{r.work_class}</TableCell>
                  <TableCell className="font-semibold">{r.permits_24m.toLocaleString()}</TableCell>
                  <TableCell className="text-xs whitespace-nowrap">
                    {r.active_permits.toLocaleString()} / {r.final_permits.toLocaleString()}
                  </TableCell>
                  <TableCell className="text-xs whitespace-nowrap">
                    {r.median_approval_latency_days != null ? `${r.median_approval_latency_days} d` : "—"}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{fmtUsd(r.total_job_valuation_24m)}</TableCell>
                  <TableCell className="text-xs text-slate-700 whitespace-normal min-w-[260px] max-w-md">
                    {r.consolidated_descriptions || "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </Card>
    </div>
  );
}
