import { Bike, Bus, Car, CarFront, Footprints, Plane, Ship, TrainFront, TramFront, type LucideIcon } from "lucide-react";
import type { DayItem } from "@trip/protocol";
import type { TravelMode } from "@/lib/travel";

/** One icon per way of getting there. Always shown beside the word, never instead of it. */
export const MODE_ICON: Record<TravelMode, LucideIcon> = { flight: Plane, train: TrainFront, coach: Bus, drive: Car, ferry: Ship };

export function ModeIcon({ mode, size = 14, className }: { mode: TravelMode; size?: number; className?: string }) {
  const Icon = MODE_ICON[mode];
  return <Icon size={size} className={className} aria-hidden />;
}

/** How a stop is reached from the one before it. */
export type LocalMode = NonNullable<DayItem["travelMode"]>;
export const LOCAL_ICON: Record<LocalMode, LucideIcon> = { walk: Footprints, transit: TramFront, ride: CarFront, bike: Bike };
export const LOCAL_WORD: Record<LocalMode, string> = { walk: "walk", transit: "by transit", ride: "by car", bike: "by bike" };
