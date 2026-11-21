"use client";

import { BedDouble, Camera, Compass, Flower2, Mountain, Palmtree, Plane, Route, Sailboat, Sparkles, Sunrise, UtensilsCrossed, Waves, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { hashString } from "@/lib/format";

export type PhotoKind = "stay" | "flight" | "route" | "food" | "discovery" | "place" | "beach" | "nature" | "trip";

const ICONS: Record<PhotoKind, LucideIcon> = {
  stay: BedDouble, flight: Plane, route: Route, food: UtensilsCrossed, discovery: Sparkles,
  place: Camera, beach: Palmtree, nature: Mountain, trip: Compass,
};

/** Curated two-stop washes. Chosen by a hash of the seed so the same thing always gets the same look. */
const WASHES: [string, string, string][] = [
  ["#f29b5c", "#c8402a", "#5b1d2e"], // lantern dusk
  ["#7fd0c4", "#1f8a8a", "#0d3b4f"], // lagoon
  ["#f5c96a", "#e07b39", "#7a2e2e"], // golden hour
  ["#a8c66c", "#3f8f5f", "#12403a"], // paddy
  ["#f3a6a0", "#b65a86", "#3c2157"], // bougainvillea
  ["#9cc4f0", "#4a78c4", "#1d2b63"], // open sky
  ["#e8d5a6", "#b98b4e", "#4d3622"], // sandstone
];

const KEYWORDS: [RegExp, PhotoKind, number][] = [
  [/beach|bungalow|coast|island|sea|sand|bay/i, "beach", 1],
  [/lantern|old town|night|temple|pagoda|heritage/i, "discovery", 0],
  [/food|street|noodle|market|tasting|chef|dinner|cafe|coffee|banh|pho|cao lau/i, "food", 2],
  [/hike|mountain|sunrise|trek|forest|waterfall|rice|paddy|garden/i, "nature", 3],
  [/flight|air|plane/i, "flight", 5],
  [/river|boat|cruise/i, "discovery", 1],
  [/slow|morning|spa|pool/i, "stay", 4],
];

function lookFor(seed: string, kind: PhotoKind | undefined): { kind: PhotoKind; wash: [string, string, string] } {
  const h = hashString(seed || "trip");
  let k: PhotoKind = kind ?? "place";
  let washIndex = h % WASHES.length;
  for (const [re, kk, w] of KEYWORDS) {
    if (re.test(seed)) { if (!kind) k = kk; washIndex = w; break; }
  }
  return { kind: k, wash: WASHES[washIndex] ?? WASHES[0]! };
}

const EXTRA_ICONS: LucideIcon[] = [Sunrise, Waves, Sailboat, Flower2];

export interface PhotoProps {
  src: string | null | undefined;
  alt: string;
  /** Text the fallback is seeded from (usually the title). */
  seed?: string;
  kind?: PhotoKind;
  className?: string;
  /** Darkens the bottom for overlaid text. */
  scrim?: boolean;
  eager?: boolean;
  iconSize?: number;
  /** Wash and contour lines only, for when something else is drawn on top. */
  bare?: boolean;
}

/**
 * Photo with a designed fallback: a seeded wash with contour lines and an icon. The wash also serves as the
 * placeholder while a real image loads, so nothing ever flashes empty.
 */
export function Photo({ src, alt, seed, kind, className, scrim, eager, iconSize = 30, bare }: PhotoProps) {
  const [state, setState] = useState<"idle" | "loaded" | "failed">("idle");
  const ref = useRef<HTMLImageElement>(null);
  const look = lookFor(seed ?? alt, kind);
  const Icon = ICONS[look.kind];
  const h = hashString(seed ?? alt);
  const Extra = EXTRA_ICONS[h % EXTRA_ICONS.length] ?? Sunrise;
  const angle = 120 + (h % 60);

  useEffect(() => {
    setState("idle");
    const img = ref.current;
    if (img && img.complete) setState(img.naturalWidth > 0 ? "loaded" : "failed");
  }, [src]);

  const showImage = Boolean(src) && state !== "failed";
  return (
    <div className={cn("isolate overflow-hidden bg-sunken", className?.includes("absolute") ? null : "relative", className)} data-photo={showImage && state === "loaded" ? "image" : "fallback"}>
      <div
        aria-hidden
        className="absolute inset-0"
        style={{ backgroundImage: `radial-gradient(120% 90% at 18% 12%, ${look.wash[0]} 0%, transparent 58%), linear-gradient(${angle}deg, ${look.wash[1]} 0%, ${look.wash[2]} 100%)` }}
      />
      <svg aria-hidden className="absolute inset-0 size-full opacity-[0.22] mix-blend-soft-light" viewBox="0 0 200 150" preserveAspectRatio="xMidYMid slice">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <path key={i} d={`M-10 ${118 - i * 17 + (h % 9)} C 40 ${92 - i * 18}, 90 ${140 - i * 15}, 130 ${104 - i * 17} S 190 ${84 - i * 14}, 215 ${100 - i * 18}`} fill="none" stroke="#fff" strokeWidth="1.1" />
        ))}
      </svg>
      {!bare && (!showImage || state !== "loaded") ? (
        <div aria-hidden className="absolute inset-0 grid place-items-center text-white/85">
          <div className="relative">
            <Icon size={iconSize} strokeWidth={1.4} />
            <Extra size={Math.round(iconSize * 0.42)} strokeWidth={1.6} className="absolute -right-3 -top-2 opacity-70" />
          </div>
        </div>
      ) : null}
      {showImage ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          ref={ref}
          src={src ?? undefined}
          alt={alt}
          loading={eager ? "eager" : "lazy"}
          decoding="async"
          draggable={false}
          onLoad={() => setState("loaded")}
          onError={() => setState("failed")}
          // Lazy, and it arrives out of a blur over the wash: no pop, no empty box.
          className={cn("absolute inset-0 size-full object-cover transition-[opacity,filter,transform] duration-500 ease-out", state === "loaded" ? "opacity-100 blur-0 scale-100" : "opacity-0 blur-lg scale-105")}
        />
      ) : (
        <span className="sr-only">{alt}</span>
      )}
      {scrim ? <div aria-hidden className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/15 to-transparent" /> : null}
    </div>
  );
}
