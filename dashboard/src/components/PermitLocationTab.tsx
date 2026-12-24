import { useCallback, useEffect, useMemo, useState } from "react";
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
import { Filter, Layers, RotateCcw, Search, X } from "lucide-react";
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

function getCleanDescriptions(row: PermitLocationRow): string[] {
  if (Array.isArray(row.cleaned_descriptions) && row.cleaned_descriptions.length > 0) {
    return row.cleaned_descriptions;
  }
  if (!row.consolidated_descriptions) return [];
  return row.consolidated_descriptions
    .split(" | ")
    .map((s) => s.replace(/^\s*e-?plan\s*:\s*(?:residential\s+)?(?:expedited\s+)?(?:review\s*)?[-–:]?\s*/i, "").trim())
    .filter(Boolean);
}

function getRowTags(row: PermitLocationRow): string[] {
  if (Array.isArray(row.consolidated_tags) && row.consolidated_tags.length > 0) {
    return row.consolidated_tags;
  }
  return row.work_class && row.work_class !== "Unspecified" ? [row.work_class] : [];
}

function getPermitTypeLabel(row: PermitLocationRow): string {
  const desc = row.permit_type_desc?.trim();
  if (desc) return desc;
  return row.permit_type;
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
  tagCounts: Array<{ tag: string; permits: number }>;
  cleanedDescriptions: string[];
  sliceRows: PermitLocationRow[];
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

  const [drillZipModal, setDrillZipModal] = useState<string | null>(null);
  const [drillSliceModal, setDrillSliceModal] = useState<PermitLocationRow | null>(null);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setDrillZipModal(null);
        setDrillSliceModal(null);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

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
      const permitTypeLabel = getPermitTypeLabel(r);
      if (permitTypeLabel) types.add(permitTypeLabel);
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
      if (selectedPermitType !== "ALL" && getPermitTypeLabel(r) !== selectedPermitType) return false;
      if (selectedWorkClass !== "ALL" && r.work_class !== selectedWorkClass) return false;
      if (q) {
        const cleanDescs = getCleanDescriptions(r).join(" ");
        const tags = getRowTags(r).join(" ");
        const hay = `${r.original_zip} ${r.council_district_label} ${r.permit_type} ${r.permit_type_desc ?? ""} ${r.work_class} ${tags} ${cleanDescs}`.toLowerCase();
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
        const hay = `${c.original_zip} ${c.council_district_label} ${c.permit_class_mapped} ${c.top_status_transitions ?? ""}`.toLowerCase();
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
        tagWeights: Map<string, number>;
        descCandidates: Array<{ text: string; val: number }>;
        sliceRows: PermitLocationRow[];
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
          tagWeights: new Map<string, number>(),
          descCandidates: [],
          sliceRows: [],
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
        };
        map.set(zip, entry);
      }
      return entry;
    };

    for (const r of filteredLocationRows) {
      const entry = getOrCreate(r.original_zip);
      entry.sliceRows.push(r);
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

      for (const tag of getRowTags(r)) {
        entry.tagWeights.set(tag, (entry.tagWeights.get(tag) ?? 0) + r.permits_24m);
      }

      for (const snippet of getCleanDescriptions(r)) {
        entry.descCandidates.push({ text: snippet, val: r.total_job_valuation_24m ?? 0 });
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
    }

    const result: ConsolidatedZipRow[] = Array.from(map.values()).map((entry) => {
      const seenDescs = new Set<string>();
      const cleanedDescriptions: string[] = [];
      for (const item of entry.descCandidates.sort((a, b) => b.val - a.val)) {
        const key = item.text.toLowerCase();
        if (!seenDescs.has(key)) {
          seenDescs.add(key);
          cleanedDescriptions.push(item.text);
          if (cleanedDescriptions.length >= 12) break;
        }
      }

      const tagCounts = Array.from(entry.tagWeights.entries())
        .map(([tag, permits]) => ({ tag, permits }))
        .sort((a, b) => b.permits - a.permits);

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
        tagCounts,
        cleanedDescriptions,
        sliceRows: entry.sliceRows.sort((a, b) => b.permits_24m - a.permits_24m),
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
        topStatusTransitions: Array.from(entry.transitionSet).slice(0, 4),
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
    let statusChanges = 0;
    let valuationChanges = 0;
    let expirationChanges = 0;
    let housingChanges = 0;
    const globalTagWeights = new Map<string, number>();

    for (const z of consolidatedByZip) {
      permits24m += z.permits24m;
      permits90d += z.permits90d;
      activePermits += z.activePermits;
      expiredOrHold += z.expiredOrHoldPermits;
      valuation24m += z.valuation24m;
      changeEvents += z.changeEvents;
      uniqueChanged += z.uniquePermitsChanged;
      changes14d += z.changes14d;
      statusChanges += z.statusChanges;
      valuationChanges += z.valuationChanges;
      expirationChanges += z.expirationChanges;
      housingChanges += z.housingChanges;
      for (const tc of z.tagCounts) {
        globalTagWeights.set(tc.tag, (globalTagWeights.get(tc.tag) ?? 0) + tc.permits);
      }
    }

    const topScopeTags = Array.from(globalTagWeights.entries())
      .map(([name, value]) => ({ name, value }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 7);

    return {
      permits24m,
      permits90d,
      activePermits,
      expiredOrHold,
      valuation24m,
      changeEvents,
      uniqueChanged,
      changes14d,
      topScopeTags,
      changeBreakdown: [
        { name: "Status Transitions (status_current)", value: statusChanges },
        { name: "Expiration Extensions (expires_date)", value: expirationChanges },
        { name: "Valuation Edits (total_job_valuation)", value: valuationChanges },
        { name: "Housing Unit Updates (housing_units)", value: housingChanges },
      ].filter((d) => d.value > 0),
    };
  }, [consolidatedByZip]);

  const zipLookup = useMemo(() => new Map(consolidatedByZip.map((z) => [z.zip, z])), [consolidatedByZip]);
  const activeModalZipRow = useMemo(
    () => (drillZipModal ? zipLookup.get(drillZipModal) ?? null : null),
    [drillZipModal, zipLookup]
  );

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
            z.tagCounts.length > 0
              ? `Top Scopes: ${z.tagCounts.slice(0, 2).map((t) => t.tag).join(", ")}`
              : "No scope tags",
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
                  description="Filter permit counts, consolidated scope tags, and change flags to a single 5-digit Austin ZIP."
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

            <div className="w-48">
              <Text className="text-xs font-medium text-slate-600 mb-1">
                <InfoTooltip
                  label="Permit Type"
                  description="Filter by permit type (Building Permit, Electrical Permit, Mechanical Permit, Plumbing Permit, Driveway / Sidewalks)."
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
                  label="Search Scope / Tags"
                  description="Searches ZIP codes, consolidated scope tags (e.g. Interior Remodel, New Duplex), and cleaned permit descriptions."
                />
              </Text>
              <TextInput
                icon={Search}
                placeholder="Search Interior Remodel, 78702..."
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

      {/* Map + Consolidated Tags & Change Frequency Breakdown */}
      <Grid numItems={1} numItemsLg={12} className="gap-6">
        <Card className="lg:col-span-7">
          <Flex justifyContent="between" alignItems="center" className="mb-3 flex-wrap gap-2">
            <div>
              <Title>
                <InfoTooltip
                  label="Austin Permit & Change Map by ZIP"
                  description="Click any ZIP boundary polygon or centroid marker to filter the consolidated summary and detail tables below."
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
                label="Consolidated Work Scope Tags"
                description="Python-cleaned and chunked scope categories extracted after stripping review prefixes like `ePlan: Expedited Review -`, weighted by permit count."
              />
            </Title>
            <Text className="mb-3">Top consolidated tags weighted by 24m permit volume.</Text>
            {kpis.topScopeTags.length === 0 ? (
              <Text className="text-slate-500 py-4">No consolidated scope tags in current filter.</Text>
            ) : (
              <BarList data={kpis.topScopeTags} color="emerald" />
            )}
          </Card>

          <Card>
            <Title>
              <InfoTooltip
                label="Consolidated Change Flags"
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
                label="ZIP Summary: Change Flags & Consolidated Scope Tags"
                description="Click any ZIP row to open the drill-in modal with full cleaned permit descriptions and slice breakdown, or click the filter icon to cross-filter the dashboard."
              />
            </Title>
            <Text>
              Showing {consolidatedByZip.length} ZIP code(s). Click any row to drill in.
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
                    label="Change Flags"
                    description="Status transitions and modified-field flags recorded across permit snapshot versions in this ZIP."
                  />
                </TableHeaderCell>
                <TableHeaderCell>
                  <InfoTooltip
                    label="Consolidated Scope Tags"
                    description="Cleaned & chunked work tags extracted from permit descriptions (boilerplate stripped). Click any row to inspect full cleaned text."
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
                    onClick={() => setDrillZipModal(z.zip)}
                    className={`cursor-pointer ${isSel ? "bg-emerald-50" : "hover:bg-slate-50"}`}
                  >
                    <TableCell className="align-top whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-slate-900">ZIP {z.zip}</span>
                        <button
                          type="button"
                          title={`Filter dashboard to ZIP ${z.zip}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedZip((cur) => (cur === z.zip ? "ALL" : z.zip));
                          }}
                          className={`p-1 rounded hover:bg-slate-200 ${
                            isSel ? "text-emerald-700 bg-emerald-100" : "text-slate-400"
                          }`}
                        >
                          <Filter className="w-3.5 h-3.5" />
                        </button>
                      </div>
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
                    <TableCell className="align-top whitespace-normal min-w-[220px] max-w-sm">
                      {z.changeEvents > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {z.topStatusTransitions.map((tr) => (
                            <Badge key={tr} color="sky">
                              {tr}
                            </Badge>
                          ))}
                          {z.statusChanges > 0 && (
                            <Badge color="slate">Status ({z.statusChanges})</Badge>
                          )}
                          {z.valuationChanges > 0 && (
                            <Badge color="emerald">Valuation ({z.valuationChanges})</Badge>
                          )}
                          {z.expirationChanges > 0 && (
                            <Badge color="amber">Expiration ({z.expirationChanges})</Badge>
                          )}
                          {z.housingChanges > 0 && (
                            <Badge color="indigo">Housing Units ({z.housingChanges})</Badge>
                          )}
                        </div>
                      ) : (
                        <span className="text-xs text-slate-400">No change flags</span>
                      )}
                    </TableCell>
                    <TableCell className="align-top whitespace-normal min-w-[240px] max-w-md">
                      {z.tagCounts.length > 0 ? (
                        <div className="space-y-1">
                          <div className="flex flex-wrap gap-1">
                            {z.tagCounts.slice(0, 4).map(({ tag }) => (
                              <Badge key={tag} color="emerald">
                                {tag}
                              </Badge>
                            ))}
                            {z.tagCounts.length > 4 && (
                              <Badge color="slate">+{z.tagCounts.length - 4} more</Badge>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {z.distinctDescriptionsCount.toLocaleString()} unique descriptions • Click row to drill in
                          </div>
                        </div>
                      ) : (
                        <span className="text-xs text-slate-400">—</span>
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
                label="Permit Detail Breakdown by Location, Type & Work Class"
                description="Granular drilldown showing cleaned permit descriptions (review prefixes stripped), consolidated tags, latency, and counts. Click any row for a full modal view."
              />
            </Title>
            <Text>
              Showing top {Math.min(100, filteredLocationRows.length)} of {filteredLocationRows.length.toLocaleString()} slices. Click any row for full cleaned details.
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
                <TableHeaderCell>Scope Tags &amp; Cleaned Descriptions</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {filteredLocationRows.slice(0, 100).map((r) => {
                const cleanDescs = getCleanDescriptions(r);
                const tags = getRowTags(r);
                return (
                  <TableRow
                    key={r.location_slice_id}
                    onClick={() => setDrillSliceModal(r)}
                    className="cursor-pointer hover:bg-slate-50"
                  >
                    <TableCell className="font-semibold whitespace-nowrap">{r.original_zip}</TableCell>
                    <TableCell className="text-xs whitespace-nowrap">{r.council_district_label}</TableCell>
                    <TableCell>
                      <Badge color={r.permit_class_mapped === "Commercial" ? "emerald" : "sky"}>
                        {r.permit_class_mapped}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs whitespace-nowrap font-medium text-slate-800">
                      {getPermitTypeLabel(r)}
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
                      {tags.length > 0 && (
                        <div className="flex flex-wrap gap-1 mb-1">
                          {tags.slice(0, 3).map((tag) => (
                            <Badge key={tag} color="slate">
                              {tag}
                            </Badge>
                          ))}
                        </div>
                      )}
                      <div>{cleanDescs.join(" • ") || "—"}</div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </Card>

      {/* ZIP Drill-In Modal */}
      {activeModalZipRow && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setDrillZipModal(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-3xl max-h-[85vh] overflow-y-auto rounded-xl bg-white p-6 shadow-2xl space-y-5"
          >
            <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <Title className="text-xl font-bold text-slate-900">
                    ZIP {activeModalZipRow.zip} Drill-In
                  </Title>
                  <Badge color="emerald">{activeModalZipRow.permits24m.toLocaleString()} permits (24m)</Badge>
                  {activeModalZipRow.changeEvents > 0 && (
                    <Badge color="amber">{activeModalZipRow.changeEvents.toLocaleString()} change events</Badge>
                  )}
                </div>
                <Text className="mt-1 text-slate-500">
                  {activeModalZipRow.districtsLabel || "Austin Metro"} • {activeModalZipRow.distinctDescriptionsCount.toLocaleString()} unique permit descriptions consolidated
                </Text>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedZip((cur) => (cur === activeModalZipRow.zip ? "ALL" : activeModalZipRow.zip));
                    setDrillZipModal(null);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
                >
                  <Filter className="w-3.5 h-3.5" />
                  {selectedZip === activeModalZipRow.zip ? "Clear ZIP Filter" : `Filter Page to ${activeModalZipRow.zip}`}
                </button>
                <button
                  type="button"
                  onClick={() => setDrillZipModal(null)}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  aria-label="Close drill-in modal"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <Grid numItems={2} numItemsSm={4} className="gap-3">
              <div className="rounded-lg bg-slate-50 p-3">
                <Text className="text-xs text-slate-500">Permits (24m / 90d)</Text>
                <div className="text-lg font-bold text-slate-900">
                  {activeModalZipRow.permits24m.toLocaleString()} / {activeModalZipRow.permits90d.toLocaleString()}
                </div>
              </div>
              <div className="rounded-lg bg-slate-50 p-3">
                <Text className="text-xs text-slate-500">Active / Final</Text>
                <div className="text-lg font-bold text-slate-900">
                  {activeModalZipRow.activePermits.toLocaleString()} / {activeModalZipRow.finalPermits.toLocaleString()}
                </div>
              </div>
              <div className="rounded-lg bg-slate-50 p-3">
                <Text className="text-xs text-slate-500">Valuation (24m)</Text>
                <div className="text-lg font-bold text-slate-900">{fmtUsd(activeModalZipRow.valuation24m)}</div>
              </div>
              <div className="rounded-lg bg-slate-50 p-3">
                <Text className="text-xs text-slate-500">Housing Units (24m)</Text>
                <div className="text-lg font-bold text-slate-900">
                  {activeModalZipRow.housingUnits24m.toLocaleString()}
                </div>
              </div>
            </Grid>

            <div>
              <Title className="text-sm font-semibold text-slate-800 mb-2">Consolidated Work Scope Tags</Title>
              <div className="flex flex-wrap gap-1.5">
                {activeModalZipRow.tagCounts.map(({ tag, permits }) => (
                  <Badge key={tag} color="emerald">
                    {tag} ({permits.toLocaleString()})
                  </Badge>
                ))}
              </div>
            </div>

            <div>
              <Title className="text-sm font-semibold text-slate-800 mb-2">Change Flags</Title>
              {activeModalZipRow.changeEvents > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {activeModalZipRow.topStatusTransitions.map((tr) => (
                    <Badge key={tr} color="sky">
                      {tr}
                    </Badge>
                  ))}
                  {activeModalZipRow.statusChanges > 0 && (
                    <Badge color="slate">Status Flags: {activeModalZipRow.statusChanges}</Badge>
                  )}
                  {activeModalZipRow.valuationChanges > 0 && (
                    <Badge color="emerald">Valuation Flags: {activeModalZipRow.valuationChanges}</Badge>
                  )}
                  {activeModalZipRow.expirationChanges > 0 && (
                    <Badge color="amber">Expiration Flags: {activeModalZipRow.expirationChanges}</Badge>
                  )}
                  {activeModalZipRow.housingChanges > 0 && (
                    <Badge color="indigo">Housing Flags: {activeModalZipRow.housingChanges}</Badge>
                  )}
                </div>
              ) : (
                <Text className="text-xs text-slate-500">No post-baseline change flags recorded.</Text>
              )}
            </div>

            <div>
              <Title className="text-sm font-semibold text-slate-800 mb-2">
                Cleaned Permit Descriptions (Boilerplate Stripped)
              </Title>
              {activeModalZipRow.cleanedDescriptions.length > 0 ? (
                <ul className="space-y-1.5 text-xs text-slate-700 list-disc pl-5">
                  {activeModalZipRow.cleanedDescriptions.map((desc) => (
                    <li key={desc}>{desc}</li>
                  ))}
                </ul>
              ) : (
                <Text className="text-xs text-slate-500">No descriptions available.</Text>
              )}
            </div>

            <div>
              <Title className="text-sm font-semibold text-slate-800 mb-2">
                Top Category Slices in ZIP {activeModalZipRow.zip}
              </Title>
              <div className="overflow-x-auto border border-slate-200 rounded-lg">
                <Table>
                  <TableHead>
                    <TableRow>
                      <TableHeaderCell>Class</TableHeaderCell>
                      <TableHeaderCell>Type</TableHeaderCell>
                      <TableHeaderCell>Work Class</TableHeaderCell>
                      <TableHeaderCell>Permits</TableHeaderCell>
                      <TableHeaderCell>Valuation</TableHeaderCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {activeModalZipRow.sliceRows.slice(0, 8).map((sl) => (
                      <TableRow
                        key={sl.location_slice_id}
                        onClick={() => {
                          setDrillZipModal(null);
                          setDrillSliceModal(sl);
                        }}
                        className="cursor-pointer hover:bg-slate-50"
                      >
                        <TableCell className="text-xs">{sl.permit_class_mapped}</TableCell>
                        <TableCell className="text-xs font-medium text-slate-800">{getPermitTypeLabel(sl)}</TableCell>
                        <TableCell className="text-xs">{sl.work_class}</TableCell>
                        <TableCell className="text-xs font-semibold">{sl.permits_24m.toLocaleString()}</TableCell>
                        <TableCell className="text-xs">{fmtUsd(sl.total_job_valuation_24m)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Slice Drill-In Modal */}
      {drillSliceModal && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setDrillSliceModal(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl max-h-[85vh] overflow-y-auto rounded-xl bg-white p-6 shadow-2xl space-y-5"
          >
            <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <Title className="text-xl font-bold text-slate-900">
                    ZIP {drillSliceModal.original_zip} • {getPermitTypeLabel(drillSliceModal)} ({drillSliceModal.work_class})
                  </Title>
                  <Badge color={drillSliceModal.permit_class_mapped === "Commercial" ? "emerald" : "sky"}>
                    {drillSliceModal.permit_class_mapped}
                  </Badge>
                </div>
                <Text className="mt-1 text-slate-500">
                  {drillSliceModal.council_district_label} • Code: {drillSliceModal.permit_type}
                </Text>
              </div>
              <button
                type="button"
                onClick={() => setDrillSliceModal(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label="Close slice modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <Grid numItems={2} numItemsSm={4} className="gap-3">
              <div className="rounded-lg bg-slate-50 p-3">
                <Text className="text-xs text-slate-500">Permits (24m / 90d)</Text>
                <div className="text-lg font-bold text-slate-900">
                  {drillSliceModal.permits_24m.toLocaleString()} / {drillSliceModal.permits_90d.toLocaleString()}
                </div>
              </div>
              <div className="rounded-lg bg-slate-50 p-3">
                <Text className="text-xs text-slate-500">Active / Final</Text>
                <div className="text-lg font-bold text-slate-900">
                  {drillSliceModal.active_permits.toLocaleString()} / {drillSliceModal.final_permits.toLocaleString()}
                </div>
              </div>
              <div className="rounded-lg bg-slate-50 p-3">
                <Text className="text-xs text-slate-500">Median Latency</Text>
                <div className="text-lg font-bold text-slate-900">
                  {drillSliceModal.median_approval_latency_days != null
                    ? `${drillSliceModal.median_approval_latency_days} d`
                    : "—"}
                </div>
              </div>
              <div className="rounded-lg bg-slate-50 p-3">
                <Text className="text-xs text-slate-500">Valuation (24m)</Text>
                <div className="text-lg font-bold text-slate-900">
                  {fmtUsd(drillSliceModal.total_job_valuation_24m)}
                </div>
              </div>
            </Grid>

            <div>
              <Title className="text-sm font-semibold text-slate-800 mb-2">Consolidated Scope Tags</Title>
              <div className="flex flex-wrap gap-1.5">
                {getRowTags(drillSliceModal).map((tag) => (
                  <Badge key={tag} color="emerald">
                    {tag}
                  </Badge>
                ))}
              </div>
            </div>

            <div>
              <Title className="text-sm font-semibold text-slate-800 mb-2">
                Cleaned Work Descriptions ({drillSliceModal.distinct_descriptions_count.toLocaleString()} unique in slice)
              </Title>
              {getCleanDescriptions(drillSliceModal).length > 0 ? (
                <ul className="space-y-1.5 text-xs text-slate-700 list-disc pl-5">
                  {getCleanDescriptions(drillSliceModal).map((desc) => (
                    <li key={desc}>{desc}</li>
                  ))}
                </ul>
              ) : (
                <Text className="text-xs text-slate-500">No cleaned work descriptions available.</Text>
              )}
            </div>

            <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
              <button
                type="button"
                onClick={() => {
                  setSelectedZip(drillSliceModal.original_zip);
                  setDrillSliceModal(null);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
              >
                <Filter className="w-3.5 h-3.5" /> Filter Page to ZIP {drillSliceModal.original_zip}
              </button>
              <button
                type="button"
                onClick={() => setDrillSliceModal(null)}
                className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-100"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
