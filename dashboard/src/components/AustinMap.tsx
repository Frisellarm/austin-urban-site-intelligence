import { useEffect, useRef } from "react";
import L from "leaflet";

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
  heightClass?: string;
  isVisible?: boolean;
}

export function AustinMap({
  points,
  selectedId,
  onSelect,
  heightClass = "h-[380px]",
  isVisible = true,
}: AustinMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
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
  }, [isVisible, points]);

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
