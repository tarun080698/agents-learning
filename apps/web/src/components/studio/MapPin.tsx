"use client";

import { BedDouble, Plane, UtensilsCrossed } from "lucide-react";
import { cn } from "@/lib/cn";
import { dayColor } from "@/lib/format";
import { groundModeOf, type LabelSide, type PinFeature } from "@/lib/map";
import { MODE_ICON } from "../ui/Travel";

/** One pin, drawn in HTML so the static map and the Google overlay share it. Anchored at its centre. */
export function MapPinView({ pin, highlighted, dimmed, labelSide = "right" }: { pin: PinFeature; highlighted: boolean; dimmed: boolean; labelSide?: LabelSide }) {
  const major = pin.role === "base" || pin.role === "airport" || pin.role === "stay" || pin.role === "candidate";
  const showLabel = highlighted || (major && labelSide !== "hidden");
  const side = labelSide === "hidden" ? "right" : labelSide;
  const color = pin.dayIndex != null ? dayColor(pin.dayIndex) : "var(--ink)";
  // Where the journey arrives: an airport for a flight, a station, coach stop or pier for anything else.
  const ground = pin.role === "airport" ? groundModeOf(pin.id) : null;
  const ArriveIcon = ground ? MODE_ICON[ground] : Plane;
  return (
    <div
      className={cn("group/pin pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 transition-opacity duration-200", dimmed && "opacity-35", highlighted ? "z-30" : pin.role === "activity" || pin.role === "dining" ? "z-10" : "z-20")}
      data-pin={pin.id} data-role={pin.role} data-ground={ground ?? undefined} data-highlighted={highlighted || undefined} title={pin.label}
    >
      <div className={cn("anim-pin transition-transform duration-200 ease-out", highlighted && "scale-[1.3]")}>
        {pin.role === "base" ? (
          <span className="block size-[15px] rounded-full border-[3px] border-surface bg-ink shadow-[0_1px_4px_rgb(0_0_0/0.35)]" />
        ) : pin.role === "stay" ? (
          <span className="grid size-[26px] place-items-center rounded-[9px] border-2 border-surface bg-accent text-accent-ink shadow-[0_2px_6px_rgb(0_0_0/0.3)]"><BedDouble size={13} strokeWidth={2.4} /></span>
        ) : pin.role === "airport" ? (
          <span className="grid size-[22px] place-items-center rounded-full border-2 border-surface bg-ink text-paper shadow-[0_1px_4px_rgb(0_0_0/0.35)]"><ArriveIcon size={11} strokeWidth={2.4} /></span>
        ) : pin.role === "candidate" ? (
          <span className={cn("grid size-[22px] place-items-center rounded-full border-2 shadow-[0_1px_4px_rgb(0_0_0/0.25)] transition-colors duration-150", highlighted ? "border-surface bg-accent" : "border-ink bg-surface")}>
            <span className={cn("size-[7px] rounded-full", highlighted ? "bg-accent-ink" : "bg-ink")} />
          </span>
        ) : pin.role === "dining" ? (
          <span className="grid size-[18px] place-items-center rounded-full border-2 border-surface text-day-ink shadow-[0_1px_3px_rgb(0_0_0/0.3)]" style={{ background: color }}><UtensilsCrossed size={9} strokeWidth={2.6} /></span>
        ) : (
          <span className="block size-[13px] rounded-full border-2 border-surface shadow-[0_1px_3px_rgb(0_0_0/0.3)]" style={{ background: color }} />
        )}
      </div>
      <span
        className={cn(
          "pointer-events-none absolute max-w-[150px] truncate whitespace-nowrap rounded-md bg-surface/95 px-1.5 py-0.5 text-[11px] font-semibold leading-tight text-ink shadow-[0_1px_3px_rgb(0_0_0/0.18)] transition-opacity duration-150",
          side === "right" && "left-[calc(100%+5px)] top-1/2 -translate-y-1/2",
          side === "left" && "right-[calc(100%+5px)] top-1/2 -translate-y-1/2",
          side === "bottom" && "left-1/2 top-[calc(100%+4px)] -translate-x-1/2",
          side === "top" && "bottom-[calc(100%+4px)] left-1/2 -translate-x-1/2",
          highlighted && "z-40",
          showLabel ? "opacity-100" : "opacity-0 group-hover/pin:opacity-100",
          pin.role === "airport" && !ground && "font-mono tracking-wide",
        )}
      >
        {pin.label}
      </span>
    </div>
  );
}
