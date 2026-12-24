import { useCallback, useEffect, useMemo, useState } from "react";
import type { GeoJsonObject } from "geojson";
import {
  AreaChart,
  Badge,
  Card,
  Flex,
  Grid,
  Metric,
  Select,
  SelectItem,
  Tab,
  TabGroup,
  TabList,
  TabPanel,
  TabPanels,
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
import { MapPin, RotateCcw, Search, Zap, Building2, History, Compass } from "lucide-react";
import { AuditLogTab } from "./components/AuditLogTab";
import { AustinMap, MapMarkerPoint } from "./components/AustinMap";
import { InfoTooltip } from "./components/InfoTooltip";
import { PermitLocationTab } from "./components/PermitLocationTab";
import type {
  AuditChangeRow,
  EvParkSite,
  ExportMetadata,
  PermitLocationRow,
  PermitZipChangeRow,
  SiteTier,
  SnapshotHealthRow,
  ZipBusinessGrowth,
  ZipPermitVelocity,
} from "./types";

const TIER_COLOR: Record<SiteTier, string> = {
  "Prime EV Park Candidate": "#059669",
  "High Potential": "#0284c7",
  "Emerging Corridor": "#d97706",
  Monitor: "#64748b",
};

const TIER_BADGE: Record<SiteTier, "emerald" | "sky" | "amber" | "slate"> = {
  "Prime EV Park Candidate": "emerald",
  "High Potential": "sky",
  "Emerging Corridor": "amber",
  Monitor: "slate",
};

function fmtNum(val: number | null | undefined): string {
  if (val === null || val === undefined || Number.isNaN(val)) return "—";
  return Math.round(val).toLocaleString();
}

function fmtCurrencyCompact(val: number | null | undefined): string {
  if (val === null || val === undefined || Number.isNaN(val)) return "—";
  if (val >= 1_000_000_000) return `$${(val / 1_000_000_000).toFixed(2)}B`;
  if (val >= 1_000_000) return `$${(val / 1_000_000).toFixed(1)}M`;
  if (val >= 1_000) return `$${(val / 1_000).toFixed(0)}K`;
  return `$${Math.round(val).toLocaleString()}`;
}

export function App() {
  const [evSites, setEvSites] = useState<EvParkSite[]>([]);
  const [zipGrowth, setZipGrowth] = useState<ZipBusinessGrowth[]>([]);
  const [velocity, setVelocity] = useState<ZipPermitVelocity[]>([]);
  const [auditRows, setAuditRows] = useState<AuditChangeRow[]>([]);
  const [snapshotHealth, setSnapshotHealth] = useState<SnapshotHealthRow[]>([]);
  const [permitLocationRows, setPermitLocationRows] = useState<PermitLocationRow[]>([]);
  const [permitZipChanges, setPermitZipChanges] = useState<PermitZipChangeRow[]>([]);
  const [zipBoundaries, setZipBoundaries] = useState<GeoJsonObject | null>(null);
  const [metadata, setMetadata] = useState<ExportMetadata | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<number>(0);

  // Cross-filter state for EV Park view
  const [selectedZip, setSelectedZip] = useState<string | null>(null);
  const [selectedGridId, setSelectedGridId] = useState<string | null>(null);
  const [selectedTier, setSelectedTier] = useState<string>("ALL");
  const [sweetSpotOnly, setSweetSpotOnly] = useState<boolean>(false);
  const [evSearch, setEvSearch] = useState<string>("");

  // Cross-filter state for Bottleneck & Growth view
  const [selectedDistrict, setSelectedDistrict] = useState<string | null>(null);
  const [permitClassFilter, setPermitClassFilter] = useState<string>("ALL");
  const [zipSearch, setZipSearch] = useState<string>("");

  useEffect(() => {
    async function loadData() {
      try {
        const [evRes, growthRes, velRes, metaRes, geoRes, auditRes, healthRes, locRes, zipChgRes] =
          await Promise.all([
            fetch("./data/ev_park_sites.json"),
            fetch("./data/zip_business_growth.json"),
            fetch("./data/zip_permit_velocity.json"),
            fetch("./data/metadata.json"),
            fetch("./data/austin_zip_boundaries.geojson").catch(() => null),
            fetch("./data/audit_log_14d.json").catch(() => null),
            fetch("./data/snapshot_health.json").catch(() => null),
            fetch("./data/permit_location_summary.json").catch(() => null),
            fetch("./data/permit_zip_changes.json").catch(() => null),
          ]);
        const [evJson, growthJson, velJson, metaJson, geoJson, auditJson, healthJson, locJson, zipChgJson] =
          await Promise.all([
            evRes.json(),
            growthRes.json(),
            velRes.json(),
            metaRes.json(),
            geoRes && geoRes.ok ? geoRes.json() : Promise.resolve(null),
            auditRes && auditRes.ok ? auditRes.json() : Promise.resolve([]),
            healthRes && healthRes.ok ? healthRes.json() : Promise.resolve([]),
            locRes && locRes.ok ? locRes.json() : Promise.resolve([]),
            zipChgRes && zipChgRes.ok ? zipChgRes.json() : Promise.resolve([]),
          ]);
        setEvSites(evJson);
        setZipGrowth(growthJson);
        setVelocity(velJson);
        setMetadata(metaJson);
        setZipBoundaries(geoJson);
        setAuditRows(Array.isArray(auditJson) ? auditJson : []);
        setSnapshotHealth(Array.isArray(healthJson) ? healthJson : []);
        setPermitLocationRows(Array.isArray(locJson) ? locJson : []);
        setPermitZipChanges(Array.isArray(zipChgJson) ? zipChgJson : []);
      } catch (err) {
        console.error("Failed loading dashboard JSON files:", err);
      } finally {
        setLoading(false);
      }
    }
    loadData();
  }, []);

  // Filtered EV Park sites (driven by Tier, Sweet-Spot toggle, ZIP table click, Map click, and Search)
  const filteredEvSites = useMemo(() => {
    const q = evSearch.trim().toLowerCase();
    return evSites.filter((s) => {
      if (selectedTier !== "ALL" && s.site_tier !== selectedTier) return false;
      if (sweetSpotOnly && !s.is_off_highway_stretch_sweet_spot) return false;
      if (selectedZip && s.primary_zip !== selectedZip) return false;
      if (selectedGridId && s.grid_id !== selectedGridId) return false;
      if (q) {
        const hay = `${s.grid_id} ${s.primary_zip} ${s.council_district_label} ${
          s.nearest_major_corridor_route ?? ""
        } ${s.nearest_corridor_route ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [evSites, selectedTier, sweetSpotOnly, selectedZip, selectedGridId, evSearch]);

  // Summary table by ZIP for cross-filtering EV Park map + KPIs + detail table
  const evZipSummary = useMemo(() => {
    const base = evSites.filter((s) => {
      if (selectedTier !== "ALL" && s.site_tier !== selectedTier) return false;
      if (sweetSpotOnly && !s.is_off_highway_stretch_sweet_spot) return false;
      return true;
    });

    const grouped = new Map<
      string,
      {
        zip: string;
        district: string;
        cells: number;
        primeCells: number;
        topScore: number;
        maxAadt: number;
        amenities: number;
      }
    >();

    for (const s of base) {
      const cur = grouped.get(s.primary_zip) ?? {
        zip: s.primary_zip,
        district: s.council_district_label,
        cells: 0,
        primeCells: 0,
        topScore: 0,
        maxAadt: 0,
        amenities: s.zip_stretch_and_dine_amenities_est,
      };
      cur.cells += 1;
      if (s.site_tier === "Prime EV Park Candidate") cur.primeCells += 1;
      cur.topScore = Math.max(cur.topScore, s.ev_park_opportunity_score);
      cur.maxAadt = Math.max(cur.maxAadt, s.max_aadt_within_2km);
      grouped.set(s.primary_zip, cur);
    }

    return Array.from(grouped.values()).sort((a, b) => b.topScore - a.topScore);
  }, [evSites, selectedTier, sweetSpotOnly]);

  const evMapPoints: MapMarkerPoint[] = useMemo(() => {
    const mapSubset = evSites.filter((s) => {
      if (selectedTier !== "ALL" && s.site_tier !== selectedTier) return false;
      if (sweetSpotOnly && !s.is_off_highway_stretch_sweet_spot) return false;
      if (selectedZip && s.primary_zip !== selectedZip) return false;
      return true;
    });
    return mapSubset.map((s) => ({
      id: s.grid_id,
      lat: s.grid_latitude,
      lon: s.grid_longitude,
      radius: Math.max(6, Math.min(14, Math.round(s.ev_park_opportunity_score / 7))),
      color: TIER_COLOR[s.site_tier],
      title: `${s.primary_zip} • Score ${s.ev_park_opportunity_score.toFixed(1)}`,
      subtitle: `${s.site_tier} (${s.council_district_label})`,
      details: [
        `Peak AADT (2km): ${fmtNum(s.max_aadt_within_2km)} veh/day`,
        `Major corridor: ${s.nearest_major_corridor_route ?? "—"} (${fmtNum(
          s.distance_to_major_corridor_meters
        )}m away)`,
        `Commercial permits (24m): ${fmtNum(s.commercial_permits_24m)} | Rezonings: ${fmtNum(
          s.commercial_mixed_use_rezonings_within_1500m
        )}`,
        (s.ev_charger_permits_24m ?? 0) > 0
          ? `Existing EV charger permits: ${fmtNum(s.ev_charger_permits_24m)} (-${(
              s.ev_charger_saturation_penalty ?? 0
            ).toFixed(1)} pt penalty)`
          : "Existing EV charger permits: 0 (no saturation penalty)",
      ],
    }));
  }, [evSites, selectedTier, sweetSpotOnly, selectedZip]);

  const evKpis = useMemo(() => {
    const count = filteredEvSites.length;
    const prime = filteredEvSites.filter((s) => s.site_tier === "Prime EV Park Candidate").length;
    const sweet = filteredEvSites.filter((s) => s.is_off_highway_stretch_sweet_spot).length;
    const avgScore =
      count > 0
        ? filteredEvSites.reduce((acc, s) => acc + s.ev_park_opportunity_score, 0) / count
        : 0;
    const peakAadt =
      count > 0 ? Math.max(...filteredEvSites.map((s) => s.max_aadt_within_2km)) : 0;
    const totalValuation = filteredEvSites.reduce((acc, s) => acc + s.commercial_valuation_24m, 0);
    return { count, prime, sweet, avgScore, peakAadt, totalValuation };
  }, [filteredEvSites]);

  // View 2: Permitting Bottlenecks & Business Growth
  const filteredZipGrowth = useMemo(() => {
    const q = zipSearch.trim().toLowerCase();
    return zipGrowth.filter((z) => {
      if (selectedDistrict && z.council_district_label !== selectedDistrict) return false;
      if (q) {
        const hay = `${z.zip_code} ${z.city} ${z.council_district_label}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [zipGrowth, selectedDistrict, zipSearch]);

  const districtSummary = useMemo(() => {
    const grouped = new Map<
      string,
      {
        district: string;
        zips: number;
        permits12m: number;
        commercialValuation: number;
        housingUnits: number;
        latencySum: number;
        latencyCount: number;
      }
    >();
    for (const z of zipGrowth) {
      const cur = grouped.get(z.council_district_label) ?? {
        district: z.council_district_label,
        zips: 0,
        permits12m: 0,
        commercialValuation: 0,
        housingUnits: 0,
        latencySum: 0,
        latencyCount: 0,
      };
      cur.zips += 1;
      cur.permits12m += z.permits_12m;
      cur.commercialValuation += z.commercial_valuation_24m;
      cur.housingUnits += z.new_housing_units_24m;
      if (z.median_commercial_latency_days !== null) {
        cur.latencySum += z.median_commercial_latency_days;
        cur.latencyCount += 1;
      }
      grouped.set(z.council_district_label, cur);
    }
    return Array.from(grouped.values()).sort((a, b) => b.permits12m - a.permits12m);
  }, [zipGrowth]);

  const velocityTrend = useMemo(() => {
    const monthly = new Map<
      string,
      { month: string; Permits: number; latencyWeightedSum: number; latencyWeight: number }
    >();
    for (const v of velocity) {
      if (selectedDistrict && v.council_district_label !== selectedDistrict) continue;
      if (permitClassFilter !== "ALL" && v.permit_class_mapped !== permitClassFilter) continue;
      const key = v.issue_month.slice(0, 7);
      const cur = monthly.get(key) ?? {
        month: key,
        Permits: 0,
        latencyWeightedSum: 0,
        latencyWeight: 0,
      };
      cur.Permits += v.permits_issued;
      if (v.avg_approval_latency_days !== null) {
        cur.latencyWeightedSum += v.avg_approval_latency_days * v.permits_issued;
        cur.latencyWeight += v.permits_issued;
      }
      monthly.set(key, cur);
    }
    return Array.from(monthly.values())
      .sort((a, b) => a.month.localeCompare(b.month))
      .map((m) => ({
        month: m.month,
        Permits: m.Permits,
        "Avg Latency (Days)":
          m.latencyWeight > 0 ? Math.round((m.latencyWeightedSum / m.latencyWeight) * 10) / 10 : 0,
      }));
  }, [velocity, selectedDistrict, permitClassFilter]);

  const growthMapPoints: MapMarkerPoint[] = useMemo(() => {
    return filteredZipGrowth
      .filter((z) => z.centroid_latitude !== null && z.centroid_longitude !== null)
      .map((z) => ({
        id: z.zip_code,
        lat: z.centroid_latitude as number,
        lon: z.centroid_longitude as number,
        radius: Math.max(6, Math.min(15, Math.round(Math.sqrt(z.permits_12m) / 4))),
        color:
          (z.median_commercial_latency_days ?? 0) >= 35
            ? "#dc2626"
            : (z.median_commercial_latency_days ?? 0) >= 20
            ? "#d97706"
            : "#059669",
        title: `ZIP ${z.zip_code} (${z.council_district_label})`,
        subtitle: `Median Comm. Latency: ${z.median_commercial_latency_days ?? "—"} days`,
        details: [
          `Permits (12m): ${fmtNum(z.permits_12m)}`,
          `Commercial Valuation (24m): ${fmtCurrencyCompact(z.commercial_valuation_24m)}`,
          `New Housing Units (24m): ${fmtNum(z.new_housing_units_24m)}`,
        ],
      }));
  }, [filteredZipGrowth]);

  const growthKpis = useMemo(() => {
    const permits12m = filteredZipGrowth.reduce((acc, z) => acc + z.permits_12m, 0);
    const valuation24m = filteredZipGrowth.reduce((acc, z) => acc + z.commercial_valuation_24m, 0);
    const housing24m = filteredZipGrowth.reduce((acc, z) => acc + z.new_housing_units_24m, 0);
    const latValues = filteredZipGrowth
      .map((z) => z.median_commercial_latency_days)
      .filter((v): v is number => v !== null);
    const avgMedianLatency =
      latValues.length > 0 ? latValues.reduce((a, b) => a + b, 0) / latValues.length : 0;
    return { permits12m, valuation24m, housing24m, avgMedianLatency };
  }, [filteredZipGrowth]);

  const zipGrowthByCode = useMemo(() => {
    const map = new Map<string, ZipBusinessGrowth>();
    for (const z of zipGrowth) {
      map.set(z.zip_code, z);
    }
    return map;
  }, [zipGrowth]);

  const evZipByCode = useMemo(() => {
    const map = new Map<string, (typeof evZipSummary)[number]>();
    for (const r of evZipSummary) {
      map.set(r.zip, r);
    }
    return map;
  }, [evZipSummary]);

  const handleSelectEvZip = useCallback((zip: string) => {
    setSelectedGridId(null);
    setSelectedZip((cur) => (cur === zip ? null : zip));
  }, []);

  const getEvZipStyle = useCallback(
    (zip: string, isSelected: boolean) => {
      const z = evZipByCode.get(zip);
      const topScore = z?.topScore;
      const fillColor =
        topScore === undefined
          ? "#94a3b8"
          : topScore >= 75
          ? "#059669"
          : topScore >= 55
          ? "#0284c7"
          : topScore >= 35
          ? "#d97706"
          : "#64748b";
      const isDimmed = (selectedZip && !isSelected) || topScore === undefined;
      return {
        color: isSelected ? "#0f172a" : "#475569",
        weight: isSelected ? 2.5 : 1.25,
        fillColor,
        fillOpacity: isSelected ? 0.38 : isDimmed ? 0.05 : 0.2,
      };
    },
    [evZipByCode, selectedZip]
  );

  const getEvZipTooltip = useCallback(
    (zip: string) => {
      const s = evZipByCode.get(zip);
      if (!s) return `<strong>ZIP ${zip}</strong>`;
      return `
        <div style="font-size:12px;line-height:1.4">
          <div style="font-weight:700">ZIP ${zip} (${s.district})</div>
          <div>Grid cells: ${s.cells} • Top Score: ${s.topScore.toFixed(1)}</div>
          <div>Max AADT: ${fmtNum(s.maxAadt)} • Amenities: ${fmtNum(s.amenities)}</div>
        </div>
      `;
    },
    [evZipByCode]
  );

  const handleSelectGrowthZip = useCallback((zip: string) => {
    setZipSearch((cur) => (cur === zip ? "" : zip));
  }, []);

  const getGrowthZipStyle = useCallback(
    (zip: string, isSelected: boolean) => {
      const z = zipGrowthByCode.get(zip);
      const lat = z?.median_commercial_latency_days;
      const matchesDistrict = !selectedDistrict || z?.council_district_label === selectedDistrict;
      const fillColor =
        lat === null || lat === undefined
          ? "#94a3b8"
          : lat >= 35
          ? "#dc2626"
          : lat >= 20
          ? "#d97706"
          : "#059669";
      return {
        color: isSelected ? "#0f172a" : "#475569",
        weight: isSelected ? 2.5 : 1,
        fillColor,
        fillOpacity: !matchesDistrict ? 0.05 : isSelected ? 0.45 : 0.22,
      };
    },
    [zipGrowthByCode, selectedDistrict]
  );

  const getGrowthZipTooltip = useCallback(
    (zip: string) => {
      const z = zipGrowthByCode.get(zip);
      if (!z) return `<strong>ZIP ${zip}</strong>`;
      return `
        <div style="font-size:12px;line-height:1.4">
          <div style="font-weight:700">ZIP ${zip} (${z.council_district_label})</div>
          <div>Median Comm. Latency: ${z.median_commercial_latency_days ?? "—"} days</div>
          <div>Permits (12m): ${fmtNum(z.permits_12m)} • Valuation (24m): ${fmtCurrencyCompact(
        z.commercial_valuation_24m
      )}</div>
        </div>
      `;
    },
    [zipGrowthByCode]
  );

  function resetEvFilters() {
    setSelectedZip(null);
    setSelectedGridId(null);
    setSelectedTier("ALL");
    setSweetSpotOnly(false);
    setEvSearch("");
  }

  function resetGrowthFilters() {
    setSelectedDistrict(null);
    setPermitClassFilter("ALL");
    setZipSearch("");
  }

  if (loading) {
    return (
      <main className="p-8 max-w-7xl mx-auto">
        <Text>Loading Austin permitting and enrichment marts...</Text>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-slate-50 p-4 md:p-8 max-w-7xl mx-auto space-y-6">
      <Flex flexDirection="col" alignItems="start" className="gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <Title className="text-2xl font-bold text-slate-900">
            Austin Urban Growth &amp; Site Intelligence Engine
          </Title>
          <Text className="text-slate-600">
            Monitoring incoming Austin permits to influence business expansion decisions — applied here to EV supercharger siting, bottleneck analysis, and ZIP trends
          </Text>
        </div>
        <div className="flex items-center gap-2">
          <Badge
            color={
              metadata?.source === "bigquery_live"
                ? "emerald"
                : metadata?.source === "duckdb_local"
                ? "sky"
                : "amber"
            }
          >
            {metadata?.source === "bigquery_live"
              ? `Live BigQuery (${metadata.dataset})`
              : metadata?.source === "duckdb_local"
              ? `Local DuckDB (${metadata.dataset} + Snapshots)`
              : "Sample Preview — run export_marts.py for live data"}
          </Badge>
        </div>
      </Flex>

      <TabGroup index={activeTab} onIndexChange={setActiveTab}>
        <TabList variant="solid" color="emerald">
          <Tab icon={Zap}>EV Park Site Finder</Tab>
          <Tab icon={Building2}>Permitting Bottlenecks &amp; Growth</Tab>
          <Tab icon={Compass}>Permit Explorer by Location</Tab>
          <Tab icon={History}>Snapshot Audit Log (14d)</Tab>
        </TabList>

        <TabPanels>
          {/* VIEW 1: EV PARK SITE FINDER */}
          <TabPanel className="space-y-6 mt-4">
            <Card className="p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="w-56">
                    <Select value={selectedTier} onValueChange={setSelectedTier} placeholder="Filter Site Tier">
                      <SelectItem value="ALL">All Site Tiers</SelectItem>
                      <SelectItem value="Prime EV Park Candidate">Prime EV Park Candidate</SelectItem>
                      <SelectItem value="High Potential">High Potential</SelectItem>
                      <SelectItem value="Emerging Corridor">Emerging Corridor</SelectItem>
                      <SelectItem value="Monitor">Monitor</SelectItem>
                    </Select>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSweetSpotOnly((v) => !v)}
                    className={`px-3 py-2 text-sm font-medium rounded-md border transition ${
                      sweetSpotOnly
                        ? "bg-emerald-600 text-white border-emerald-600"
                        : "bg-white text-slate-700 border-slate-300 hover:bg-slate-50"
                    }`}
                  >
                    Off-Highway Stretch Sweet Spot (250m–1.8km)
                  </button>
                  {selectedZip && (
                    <Badge color="sky">ZIP Filter: {selectedZip}</Badge>
                  )}
                  {selectedGridId && (
                    <Badge color="emerald">Map Pin: {selectedGridId}</Badge>
                  )}
                </div>
                <button
                  type="button"
                  onClick={resetEvFilters}
                  className="inline-flex items-center gap-1.5 text-sm text-slate-600 hover:text-slate-900 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Reset Cross-Filters
                </button>
              </div>
            </Card>

            <Grid numItemsSm={2} numItemsLg={5} className="gap-4">
              <Card decoration="top" decorationColor="emerald">
                <Text>
                  <InfoTooltip
                    label="Candidate Grid Cells"
                    description="Count of ~1.1 km Austin spatial grid cells (lat/lon rounded to 0.01°) with at least 5 issued permits over the trailing 24 months."
                  />
                </Text>
                <Metric>{fmtNum(evKpis.count)}</Metric>
              </Card>
              <Card decoration="top" decorationColor="emerald">
                <Text>
                  <InfoTooltip
                    label="Prime EV Park Sites"
                    description="Top-ranked grid cells scoring >= 75.0 / 100 across corridor traffic, off-highway pull-off buffer, permit growth, rezonings, and amenities."
                  />
                </Text>
                <Metric>{fmtNum(evKpis.prime)}</Metric>
              </Card>
              <Card decoration="top" decorationColor="sky">
                <Text>
                  <InfoTooltip
                    label="Off-Highway Sweet Spots"
                    description="Sites near a >=25,000 AADT corridor located 250m–1,800m off the highway so drivers can easily exit, charge, and stretch away from congestion."
                  />
                </Text>
                <Metric>{fmtNum(evKpis.sweet)}</Metric>
              </Card>
              <Card decoration="top" decorationColor="amber">
                <Text>
                  <InfoTooltip
                    label="Peak Corridor AADT"
                    description="Highest TxDOT Annual Average Daily Traffic (vehicles/day) within 2 km across the currently filtered candidate sites."
                  />
                </Text>
                <Metric>{fmtNum(evKpis.peakAadt)}</Metric>
              </Card>
              <Card decoration="top" decorationColor="indigo">
                <Text>
                  <InfoTooltip
                    label="Commercial Valuation (24m)"
                    description="Total declared USD job valuation across commercial construction permits issued over the trailing 24 months in filtered cells."
                  />
                </Text>
                <Metric>{fmtCurrencyCompact(evKpis.totalValuation)}</Metric>
              </Card>
            </Grid>

            <Grid numItemsLg={12} className="gap-6">
              <Card className="lg:col-span-7">
                <Flex justifyContent="between" alignItems="center" className="mb-3">
                  <div>
                    <Title>Candidate EV Park Map (~1.1 km Grid &amp; ZIP Borders)</Title>
                    <Text>
                      ZIP borders &amp; pins colored by tier (Green &ge;75 Prime, Blue 55–74 High, Amber 35–54 Emerging). Click a ZIP or pin to cross-filter.
                    </Text>
                  </div>
                  <MapPin className="w-5 h-5 text-emerald-600" />
                </Flex>
                <AustinMap
                  points={evMapPoints}
                  selectedId={selectedGridId}
                  onSelect={(id) => setSelectedGridId((cur) => (cur === id ? null : id))}
                  zipBoundaries={zipBoundaries}
                  selectedZip={selectedZip}
                  onSelectZip={handleSelectEvZip}
                  getZipStyle={getEvZipStyle}
                  getZipTooltip={getEvZipTooltip}
                  isVisible={activeTab === 0}
                />
              </Card>

              <Card className="lg:col-span-5">
                <Title>ZIP Cross-Filter Summary</Title>
                <Text className="mb-3">Click a ZIP row to isolate corridors in that area.</Text>
                <div className="max-h-[380px] overflow-y-auto">
                  <Table>
                    <TableHead>
                      <TableRow>
                        <TableHeaderCell>ZIP</TableHeaderCell>
                        <TableHeaderCell>
                          <InfoTooltip
                            label="Cells"
                            description="Number of ~1.1 km candidate grid cells inside this ZIP code."
                          />
                        </TableHeaderCell>
                        <TableHeaderCell>
                          <InfoTooltip
                            label="Top Score"
                            description="Highest EV Park Opportunity Score (0–100) among candidate grid cells in this ZIP."
                          />
                        </TableHeaderCell>
                        <TableHeaderCell>
                          <InfoTooltip
                            label="Max AADT"
                            description="Highest TxDOT Annual Average Daily Traffic (vehicles/day) within 2 km of any cell in this ZIP."
                          />
                        </TableHeaderCell>
                        <TableHeaderCell>
                          <InfoTooltip
                            label="Amenities"
                            description="Combined restaurants/cafes, grocery/convenience stores, and fitness/recreation establishments (US Census ZBP) in this ZIP."
                          />
                        </TableHeaderCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {evZipSummary.map((row) => {
                        const active = selectedZip === row.zip;
                        return (
                          <TableRow
                            key={row.zip}
                            onClick={() => {
                              setSelectedGridId(null);
                              setSelectedZip((cur) => (cur === row.zip ? null : row.zip));
                            }}
                            className={`cursor-pointer transition ${
                              active ? "bg-emerald-50 font-semibold" : "hover:bg-slate-50"
                            }`}
                          >
                            <TableCell>{row.zip}</TableCell>
                            <TableCell>{row.cells}</TableCell>
                            <TableCell>{row.topScore.toFixed(1)}</TableCell>
                            <TableCell>{fmtNum(row.maxAadt)}</TableCell>
                            <TableCell>{fmtNum(row.amenities)}</TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              </Card>
            </Grid>

            <Card>
              <Flex justifyContent="between" alignItems="center" className="mb-4 gap-4 flex-wrap">
                <div>
                  <Title>Site-Level EV Park Detail Table</Title>
                  <Text>Showing {filteredEvSites.length} candidate locations ordered by opportunity score.</Text>
                </div>
                <div className="w-72">
                  <TextInput
                    icon={Search}
                    placeholder="Search ZIP, district, or route..."
                    value={evSearch}
                    onValueChange={setEvSearch}
                  />
                </div>
              </Flex>
              <div className="overflow-x-auto">
                <Table>
                  <TableHead>
                    <TableRow>
                      <TableHeaderCell>
                        <InfoTooltip
                          label="Grid ID"
                          description="~1.1 km spatial grid cell identifier formed by rounding permit coordinates to 2 decimal places (lat|lon)."
                        />
                      </TableHeaderCell>
                      <TableHeaderCell>ZIP</TableHeaderCell>
                      <TableHeaderCell>District</TableHeaderCell>
                      <TableHeaderCell>
                        <InfoTooltip
                          label="Tier"
                          description="Priority band from Score: Prime (>=75), High Potential (55–74), Emerging (35–54), Monitor (<35)."
                        />
                      </TableHeaderCell>
                      <TableHeaderCell>
                        <InfoTooltip
                          label="Score"
                          description="Weighted 0–100 EV Supercharger Opportunity Score: 30% traffic (2km), 20% off-highway buffer (250m–1.8km), 25% permit growth, 15% rezonings (1.5km), 10% amenities — minus 2.0 pts per existing EV charger permit (capped at -10.0 pts)."
                        />
                      </TableHeaderCell>
                      <TableHeaderCell>
                        <InfoTooltip
                          label="Nearest Major Route"
                          description="Closest TxDOT highway or arterial carrying >= 25,000 AADT (or nearest road if none within 2.5 km)."
                        />
                      </TableHeaderCell>
                      <TableHeaderCell>
                        <InfoTooltip
                          label="Max AADT (2km)"
                          description="Peak TxDOT Annual Average Daily Traffic (vehicles/day) on any road segment within 2 km of the grid cell."
                        />
                      </TableHeaderCell>
                      <TableHeaderCell>
                        <InfoTooltip
                          label="Buffer (m)"
                          description="Straight-line distance in meters from the grid cell center to the nearest >=25,000 AADT corridor. Sweet spot is 250m–1,800m off the highway."
                        />
                      </TableHeaderCell>
                      <TableHeaderCell>
                        <InfoTooltip
                          label="Comm. Permits"
                          description="Commercial construction permits issued inside this grid cell over the trailing 24 months."
                        />
                      </TableHeaderCell>
                      <TableHeaderCell>
                        <InfoTooltip
                          label="EV Permits (Penalty)"
                          description="Existing EV charger/supercharger permits detected in this cell (24m). Each deducts -2.0 pts (up to -10.0 pts) so new superchargers target underserved areas."
                        />
                      </TableHeaderCell>
                      <TableHeaderCell>
                        <InfoTooltip
                          label="Mixed-Use Rezonings"
                          description="Commercial or mixed-use zoning cases (CS, GR, MU, VMU, TOD, etc.) located within 1.5 km of this cell."
                        />
                      </TableHeaderCell>
                      <TableHeaderCell>
                        <InfoTooltip
                          label="Stretch/Dine Est."
                          description="Total restaurants/cafes, grocery/convenience stores, and fitness/recreation venues (Census ZBP) in the primary ZIP."
                        />
                      </TableHeaderCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {filteredEvSites.slice(0, 50).map((s) => (
                      <TableRow
                        key={s.grid_id}
                        onClick={() => setSelectedGridId((cur) => (cur === s.grid_id ? null : s.grid_id))}
                        className={`cursor-pointer ${
                          selectedGridId === s.grid_id ? "bg-emerald-50" : "hover:bg-slate-50"
                        }`}
                      >
                        <TableCell className="font-mono text-xs">{s.grid_id}</TableCell>
                        <TableCell>{s.primary_zip}</TableCell>
                        <TableCell>{s.council_district_label}</TableCell>
                        <TableCell>
                          <Badge color={TIER_BADGE[s.site_tier]}>{s.site_tier}</Badge>
                        </TableCell>
                        <TableCell className="font-semibold">{s.ev_park_opportunity_score.toFixed(1)}</TableCell>
                        <TableCell>{s.nearest_major_corridor_route ?? s.nearest_corridor_route ?? "—"}</TableCell>
                        <TableCell>{fmtNum(s.max_aadt_within_2km)}</TableCell>
                        <TableCell>{fmtNum(s.distance_to_major_corridor_meters)}</TableCell>
                        <TableCell>{fmtNum(s.commercial_permits_24m)}</TableCell>
                        <TableCell>
                          {(s.ev_charger_permits_24m ?? 0) > 0 ? (
                            <Badge color="amber">
                              {fmtNum(s.ev_charger_permits_24m)} (-
                              {(s.ev_charger_saturation_penalty ?? 0).toFixed(0)} pts)
                            </Badge>
                          ) : (
                            <span className="text-xs text-slate-400">0</span>
                          )}
                        </TableCell>
                        <TableCell>{fmtNum(s.commercial_mixed_use_rezonings_within_1500m)}</TableCell>
                        <TableCell>{fmtNum(s.zip_stretch_and_dine_amenities_est)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </Card>
          </TabPanel>

          {/* VIEW 2: PERMITTING BOTTLENECKS & BUSINESS GROWTH */}
          <TabPanel className="space-y-6 mt-4">
            <Card className="p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="w-52">
                    <Select value={permitClassFilter} onValueChange={setPermitClassFilter}>
                      <SelectItem value="ALL">All Permit Classes</SelectItem>
                      <SelectItem value="Commercial">Commercial</SelectItem>
                      <SelectItem value="Residential">Residential</SelectItem>
                    </Select>
                  </div>
                  {selectedDistrict && <Badge color="sky">{selectedDistrict}</Badge>}
                </div>
                <button
                  type="button"
                  onClick={resetGrowthFilters}
                  className="inline-flex items-center gap-1.5 text-sm text-slate-600 hover:text-slate-900 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Reset Cross-Filters
                </button>
              </div>
            </Card>

            <Grid numItemsSm={2} numItemsLg={4} className="gap-4">
              <Card decoration="top" decorationColor="sky">
                <Text>
                  <InfoTooltip
                    label="Permits Issued (12m)"
                    description="Total construction permits issued over the trailing 12 months across the filtered Austin ZIP codes or Council District."
                  />
                </Text>
                <Metric>{fmtNum(growthKpis.permits12m)}</Metric>
              </Card>
              <Card decoration="top" decorationColor="amber">
                <Text>
                  <InfoTooltip
                    label="Avg ZIP Median Comm. Latency"
                    description="Average across filtered ZIPs of each ZIP's median calendar days from application (applied_date) to issuance (issue_date) for Commercial permits."
                  />
                </Text>
                <Metric>{growthKpis.avgMedianLatency.toFixed(1)} days</Metric>
              </Card>
              <Card decoration="top" decorationColor="emerald">
                <Text>
                  <InfoTooltip
                    label="Commercial Valuation (24m)"
                    description="Declared total USD valuation across commercial permits issued in the trailing 24 months."
                  />
                </Text>
                <Metric>{fmtCurrencyCompact(growthKpis.valuation24m)}</Metric>
              </Card>
              <Card decoration="top" decorationColor="indigo">
                <Text>
                  <InfoTooltip
                    label="New Housing Units (24m)"
                    description="Total permitted residential housing units added across filtered ZIP codes over the trailing 24 months."
                  />
                </Text>
                <Metric>{fmtNum(growthKpis.housing24m)}</Metric>
              </Card>
            </Grid>

            <Grid numItemsLg={12} className="gap-6">
              <Card className="lg:col-span-7">
                <Title>Monthly Permit Volume &amp; Review Latency</Title>
                <Text className="mb-3">Filtered by Council District and Permit Class.</Text>
                <AreaChart
                  className="h-72"
                  data={velocityTrend}
                  index="month"
                  categories={["Permits", "Avg Latency (Days)"]}
                  colors={["emerald", "amber"]}
                  valueFormatter={(n) => n.toLocaleString()}
                />
              </Card>

              <Card className="lg:col-span-5">
                <Title>Council District Cross-Filter Table</Title>
                <Text className="mb-3">Click a district row to filter charts, map, and ZIP details.</Text>
                <div className="max-h-72 overflow-y-auto">
                  <Table>
                    <TableHead>
                      <TableRow>
                        <TableHeaderCell>District</TableHeaderCell>
                        <TableHeaderCell>ZIPs</TableHeaderCell>
                        <TableHeaderCell>Permits (12m)</TableHeaderCell>
                        <TableHeaderCell>Valuation (24m)</TableHeaderCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {districtSummary.map((d) => {
                        const active = selectedDistrict === d.district;
                        return (
                          <TableRow
                            key={d.district}
                            onClick={() =>
                              setSelectedDistrict((cur) => (cur === d.district ? null : d.district))
                            }
                            className={`cursor-pointer ${
                              active ? "bg-sky-50 font-semibold" : "hover:bg-slate-50"
                            }`}
                          >
                            <TableCell>{d.district}</TableCell>
                            <TableCell>{d.zips}</TableCell>
                            <TableCell>{fmtNum(d.permits12m)}</TableCell>
                            <TableCell>{fmtCurrencyCompact(d.commercialValuation)}</TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              </Card>
            </Grid>

            <Card>
              <Title>Austin ZIP Latency &amp; Growth Map</Title>
              <Text className="mb-3">Green &lt;20d, Amber 20–34d, Red 35d+ median commercial approval latency.</Text>
              <AustinMap
                points={growthMapPoints}
                selectedId={zipSearch.trim() || null}
                onSelect={handleSelectGrowthZip}
                zipBoundaries={zipBoundaries}
                selectedZip={zipSearch.trim() || null}
                onSelectZip={handleSelectGrowthZip}
                getZipStyle={getGrowthZipStyle}
                getZipTooltip={getGrowthZipTooltip}
                heightClass="h-[360px]"
                isVisible={activeTab === 1}
              />
            </Card>

            <Card>
              <Flex justifyContent="between" alignItems="center" className="mb-4 gap-4 flex-wrap">
                <div>
                  <Title>ZIP Code Business Expansion Detail Table</Title>
                  <Text>Showing {filteredZipGrowth.length} ZIP codes.</Text>
                </div>
                <div className="w-72">
                  <TextInput
                    icon={Search}
                    placeholder="Filter ZIP or district..."
                    value={zipSearch}
                    onValueChange={setZipSearch}
                  />
                </div>
              </Flex>
              <div className="overflow-x-auto">
                <Table>
                  <TableHead>
                    <TableRow>
                      <TableHeaderCell>ZIP</TableHeaderCell>
                      <TableHeaderCell>District</TableHeaderCell>
                      <TableHeaderCell>
                        <InfoTooltip
                          label="Permits (12m)"
                          description="Total construction permits issued in this ZIP code over the trailing 12 months."
                        />
                      </TableHeaderCell>
                      <TableHeaderCell>
                        <InfoTooltip
                          label="Median Comm. Latency"
                          description="Median calendar days between permit application and issuance for Commercial permits in this ZIP (excluding inverted source dates)."
                        />
                      </TableHeaderCell>
                      <TableHeaderCell>
                        <InfoTooltip
                          label="Comm. Valuation (24m)"
                          description="Total declared commercial construction valuation (USD) in this ZIP over the trailing 24 months."
                        />
                      </TableHeaderCell>
                      <TableHeaderCell>
                        <InfoTooltip
                          label="Mixed-Use Rezonings"
                          description="Commercial or mixed-use rezoning cases mapped to this ZIP code."
                        />
                      </TableHeaderCell>
                      <TableHeaderCell>
                        <InfoTooltip
                          label="Max AADT (5km)"
                          description="Peak TxDOT Annual Average Daily Traffic (vehicles/day) on any road segment within 5 km of the ZIP centroid."
                        />
                      </TableHeaderCell>
                      <TableHeaderCell>
                        <InfoTooltip
                          label="Businesses (ZBP)"
                          description="Total business establishments across all NAICS sectors from US Census 2022 ZIP Code Business Patterns."
                        />
                      </TableHeaderCell>
                      <TableHeaderCell>
                        <InfoTooltip
                          label="Units / 100 Biz"
                          description="New housing units permitted (24m) per 100 existing ZBP businesses — signals fast-growing residential areas needing retail/EV services."
                        />
                      </TableHeaderCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {filteredZipGrowth.map((z) => (
                      <TableRow key={z.zip_code} className="hover:bg-slate-50">
                        <TableCell className="font-semibold">{z.zip_code}</TableCell>
                        <TableCell>{z.council_district_label}</TableCell>
                        <TableCell>{fmtNum(z.permits_12m)}</TableCell>
                        <TableCell>
                          {z.median_commercial_latency_days !== null
                            ? `${z.median_commercial_latency_days} d`
                            : "—"}
                        </TableCell>
                        <TableCell>{fmtCurrencyCompact(z.commercial_valuation_24m)}</TableCell>
                        <TableCell>{fmtNum(z.commercial_mixed_use_rezonings)}</TableCell>
                        <TableCell>{fmtNum(z.max_aadt_within_5km)}</TableCell>
                        <TableCell>{fmtNum(z.total_establishments)}</TableCell>
                        <TableCell>{z.housing_units_per_100_businesses ?? "—"}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </Card>
          </TabPanel>

          {/* VIEW 3: PERMIT EXPLORER BY LOCATION / ZIP */}
          <TabPanel>
            <PermitLocationTab
              locationRows={permitLocationRows}
              zipChangeRows={permitZipChanges}
              zipBoundaries={zipBoundaries}
              isVisible={activeTab === 2}
            />
          </TabPanel>

          {/* VIEW 4: SNAPSHOT AUDIT LOG (14D) */}
          <TabPanel>
            <AuditLogTab
              auditRows={auditRows}
              snapshotHealth={snapshotHealth}
              dataSource={metadata?.source}
            />
          </TabPanel>
        </TabPanels>
      </TabGroup>
    </main>
  );
}

export default App;
