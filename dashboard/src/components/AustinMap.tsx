import { useEffect, useRef } from "react";
import L from "leaflet";
import type { GeoJsonObject } from "geojson";

export interface MapMarkerPoint {
  id: string;
  lat: number;
  lon: number;
  radius: number;
  color: string;
  title: string;
  subtitle: string;
  details: string[];
}

interface AustinMapProps {
  points: MapMarkerPoint[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  zipBoundaries?: GeoJsonObject | null;
  selectedZip?: string | null;
  onSelectZip?: (zip: string) => void;
  getZipStyle?: (zip: string, isSelected: boolean) => L.PathOptions;
  getZipTooltip?: (zip: string) => string | null;
  heightClass?: string;
  isVisible?: boolean;
}

export function AustinMap({
  points,
  selectedId,
  onSelect,
  zipBoundaries = null,
  selectedZip = null,
  onSelectZip,
  getZipStyle,
  getZipTooltip,
  heightClass = "h-[380px]",
  isVisible = true,
}: AustinMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const polygonLayerRef = useRef<L.LayerGroup | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: [30.2672, -97.7431],
      zoom: 11,
      scrollWheelZoom: true,
    });

    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
      maxZoom: 19,
    }).addTo(map);

    // Add polygon layer first so ZIP boundaries always sit beneath point markers.
    polygonLayerRef.current = L.layerGroup().addTo(map);
    layerGroupRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    const el = containerRef.current;
    const observer = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      map.remove();
      mapRef.current = null;
      polygonLayerRef.current = null;
      layerGroupRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!isVisible || !mapRef.current) return;
    const map = mapRef.current;
    const rafId = requestAnimationFrame(() => map.invalidateSize({ animate: false }));
    const timerId = window.setTimeout(() => map.invalidateSize({ animate: false }), 120);
    return () => {
      cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
    };
  }, [isVisible, points, zipBoundaries]);

  useEffect(() => {
    const polyGroup = polygonLayerRef.current;
    if (!polyGroup) return;

    polyGroup.clearLayers();
    if (!zipBoundaries) return;

    const geoLayer = L.geoJSON(zipBoundaries, {
      style: (feature) => {
        const zip = String(feature?.properties?.ZCTA5 ?? feature?.properties?.zip_code ?? "");
        const isSel = Boolean(selectedZip && zip === selectedZip);
        if (getZipStyle) {
          return getZipStyle(zip, isSel);
        }
        return {
          color: isSel ? "#0f172a" : "#64748b",
          weight: isSel ? 2.5 : 1,
          fillColor: isSel ? "#10b981" : "#94a3b8",
          fillOpacity: isSel ? 0.18 : 0.05,
        };
      },
      onEachFeature: (feature, layer) => {
        const zip = String(feature?.properties?.ZCTA5 ?? feature?.properties?.zip_code ?? "");
        if (!zip) return;

        const customHtml = getZipTooltip ? getZipTooltip(zip) : null;
        if (customHtml) {
          layer.bindTooltip(customHtml, { sticky: true, opacity: 0.96 });
        } else {
          layer.bindTooltip(`<strong>ZIP ${zip}</strong>`, { sticky: true });
        }

        if (onSelectZip) {
          layer.on("click", () => onSelectZip(zip));
        }
      },
    });

    geoLayer.addTo(polyGroup);
  }, [zipBoundaries, selectedZip, onSelectZip, getZipStyle, getZipTooltip]);

  useEffect(() => {
    const group = layerGroupRef.current;
    if (!group) return;

    group.clearLayers();

    points.forEach((pt) => {
      const isSelected = selectedId === pt.id;
      const marker = L.circleMarker([pt.lat, pt.lon], {
        radius: isSelected ? pt.radius + 4 : pt.radius,
        color: isSelected ? "#0f172a" : pt.color,
        weight: isSelected ? 3 : 1.5,
        fillColor: pt.color,
        fillOpacity: isSelected ? 0.95 : 0.72,
      });

      const tooltipHtml = `
        <div style="font-size:12px;line-height:1.4;min-width:180px">
          <div style="font-weight:700;color:#0f172a">${pt.title}</div>
          <div style="color:#475569;margin-bottom:4px">${pt.subtitle}</div>
          ${pt.details.map((d) => `<div style="color:#334155">${d}</div>`).join("")}
        </div>
      `;

      marker.bindTooltip(tooltipHtml, { direction: "top", opacity: 0.96 });
      marker.on("click", () => onSelect(pt.id));
      marker.addTo(group);
    });
  }, [points, selectedId, onSelect]);

  return (
    <div
      ref={containerRef}
      className={`w-full ${heightClass} rounded-lg border border-slate-200 overflow-hidden bg-slate-100`}
    />
  );
}
