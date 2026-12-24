import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Info } from "lucide-react";

interface InfoTooltipProps {
  label: string;
  description: string;
  className?: string;
}

/**
 * Renders a metric or column label paired with an accessible hover/focus tooltip.
 * Uses a fixed-position React portal so tooltips never clip inside scrollable tables.
 */
export function InfoTooltip({ label, description, className = "" }: InfoTooltipProps) {
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number; placeBelow: boolean } | null>(null);

  function show() {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const clampedLeft = Math.max(12, Math.min(window.innerWidth - 272, rect.left + rect.width / 2 - 130));
    const placeBelow = rect.top < 120;
    setCoords({
      top: placeBelow ? rect.bottom + 8 : rect.top,
      left: clampedLeft,
      placeBelow,
    });
  }

  function hide() {
    setCoords(null);
  }

  return (
    <span
      ref={triggerRef}
      tabIndex={0}
      role="button"
      aria-label={`${label}: ${description}`}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
      onClick={(e) => e.stopPropagation()}
      className={`inline-flex items-center gap-1 cursor-help border-b border-dotted border-slate-300 hover:border-slate-500 focus:outline-none ${className}`}
    >
      <span>{label}</span>
      <Info className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
      {coords &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            role="tooltip"
            style={{
              position: "fixed",
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              transform: coords.placeBelow ? "none" : "translateY(calc(-100% - 8px))",
              width: "260px",
              zIndex: 9999,
            }}
            className="pointer-events-none rounded-lg bg-slate-900 px-3 py-2 text-xs font-normal leading-relaxed text-white shadow-xl whitespace-normal"
          >
            <div className="font-semibold text-emerald-300 mb-0.5">{label}</div>
            <div>{description}</div>
          </div>,
          document.body
        )}
    </span>
  );
}
