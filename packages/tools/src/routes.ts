import type { LatLng } from "@trip/protocol";
import { TTL, cached } from "./cache";
import { ToolError } from "./errors";
import { estimateMinutes, isLatLng, type TravelMode } from "./geo";
import { requestJson } from "./http";
import { TOOL_PRICES, recordToolCall } from "./usage";

const URL = "https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix";
const MODES: TravelMode[] = ["DRIVE", "WALK", "BICYCLE", "TWO_WHEELER", "TRANSIT"];
const MAX_ELEMENTS = 625;

interface Element { originIndex?: number; destinationIndex?: number; duration?: string; condition?: string }

export interface MatrixResult { minutes: number[][]; source: "google" | "estimate" | "mixed" }

const round = (p: LatLng) => ({ lat: Math.round(p.lat * 1e4) / 1e4, lng: Math.round(p.lng * 1e4) / 1e4 });
const waypoint = (p: LatLng) => ({ waypoint: { location: { latLng: { latitude: p.lat, longitude: p.lng } } } });
const estimate = (origins: LatLng[], destinations: LatLng[], mode: TravelMode) => origins.map((o) => destinations.map((d) => estimateMinutes(o, d, mode)));

/** Travel times with their provenance. Falls back to a distance-based estimate on any upstream error. */
export async function matrixDetailed(origins: LatLng[], destinations: LatLng[], mode: TravelMode = "DRIVE", opts: { signal?: AbortSignal } = {}): Promise<MatrixResult> {
  const tool = "routes.matrix";
  if (!Array.isArray(origins) || !Array.isArray(destinations) || origins.length === 0 || destinations.length === 0) throw new ToolError(tool, "invalid_input", "origins and destinations must be non-empty");
  if (![...origins, ...destinations].every(isLatLng)) throw new ToolError(tool, "invalid_input", "every point must be { lat, lng }");
  if (!MODES.includes(mode)) throw new ToolError(tool, "invalid_input", `mode must be one of ${MODES.join(", ")}`);
  const o = origins.map(round);
  const d = destinations.map(round);
  if (o.length * d.length > MAX_ELEMENTS || !process.env.GOOGLE_MAPS_API_KEY) return { minutes: estimate(o, d, mode), source: "estimate" };

  try {
    return await cached(tool, { o, d, mode }, TTL.routes, async () => {
      const elements = await requestJson<Element[]>(tool, URL, {
        method: "POST", signal: opts.signal,
        headers: { "X-Goog-Api-Key": process.env.GOOGLE_MAPS_API_KEY!, "X-Goog-FieldMask": "originIndex,destinationIndex,duration,condition" },
        body: { origins: o.map(waypoint), destinations: d.map(waypoint), travelMode: mode },
      });
      recordToolCall(tool, TOOL_PRICES["routes.matrixElement"] * o.length * d.length);
      if (!Array.isArray(elements)) throw new ToolError(tool, "parse", "unexpected response shape");
      const minutes = estimate(o, d, mode);
      let filled = 0;
      for (const el of elements) {
        const i = el.originIndex ?? 0, j = el.destinationIndex ?? 0;
        const seconds = typeof el.duration === "string" ? Number.parseFloat(el.duration) : Number.NaN;
        if (el.condition === "ROUTE_EXISTS" && Number.isFinite(seconds) && minutes[i]?.[j] !== undefined) {
          minutes[i]![j] = Math.round(seconds / 60);
          filled += 1;
        }
      }
      if (filled === 0) throw new ToolError(tool, "parse", "no routes in response");
      return { minutes, source: filled === o.length * d.length ? "google" : "mixed" } satisfies MatrixResult;
    });
  } catch (error) {
    if (error instanceof ToolError && error.code === "aborted") throw error;
    return { minutes: estimate(o, d, mode), source: "estimate" };
  }
}

/** minutes[originIndex][destinationIndex] from the Routes API, with a haversine-based estimate on any error. */
export async function matrix(origins: LatLng[], destinations: LatLng[], mode: TravelMode = "DRIVE", opts: { signal?: AbortSignal } = {}): Promise<number[][]> {
  return (await matrixDetailed(origins, destinations, mode, opts)).minutes;
}
