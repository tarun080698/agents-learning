import { fx, places, routes, summarizeOpening, weather, type PlaceLite, type TravelMode } from "@trip/tools";
import type { LocalTool } from "../claude";

/** Every place a run has seen through the Places tools. Agents may only return venues that are in here. */
export class PlaceRegistry {
  private readonly byId = new Map<string, PlaceLite>();
  add(list: PlaceLite[]): void {
    for (const p of list) if (p.placeId) this.byId.set(p.placeId, { ...this.byId.get(p.placeId), ...p });
  }
  get(placeId: string | null | undefined): PlaceLite | null {
    if (!placeId) return null;
    return this.byId.get(placeId.replace(/^places\//, "")) ?? null;
  }
  get size(): number {
    return this.byId.size;
  }
  /** Every place seen in this run. */
  all(): PlaceLite[] {
    return [...this.byId.values()];
  }
}

const obj = (properties: Record<string, unknown>): LocalTool["inputSchema"] => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const str = (description: string) => ({ type: "string", description });
const num = (description: string) => ({ type: "number", description });
const int = (description: string) => ({ type: "integer", description });
const point = { type: "object", properties: { lat: { type: "number" }, lng: { type: "number" } }, required: ["lat", "lng"], additionalProperties: false };

const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const clock = (m: number): string => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** Opening hours in one short line ("Mon,Wed-Sun 11:00-17:00", "daily 12:00-15:00 + 18:00-23:00"), or null when Google lists none. */
export function hoursLine(p: PlaceLite): string | null {
  if (p.types.includes("lodging")) return null;
  const o = summarizeOpening(p);
  if (!o) return null;
  const days = Object.keys(o.byDay).map(Number).sort((a, b) => a - b);
  if (days.length === 0) return "open 24 hours";
  const spansOf = (d: number): string => (o.byDay[d] ?? []).slice().sort((a, b) => a.open - b.open).map((s) => `${clock(s.open)}-${clock(s.close)}`).join(" + ");
  const groups = new Map<string, number[]>();
  for (const d of days) groups.set(spansOf(d), [...(groups.get(spansOf(d)) ?? []), d]);
  const closed = [0, 1, 2, 3, 4, 5, 6].filter((d) => !days.includes(d));
  const parts = [...groups].map(([spans, ds]) => `${ds.length === 7 ? "daily" : ds.map((d) => DAY[d]).join(",")} ${spans}`);
  return `${parts.join("; ")}${closed.length ? `; closed ${closed.map((d) => DAY[d]).join(",")}` : ""}`;
}

/** What the model sees for a place: enough to judge and cite it, nothing it should copy verbatim except placeId. */
export function placeForModel(p: PlaceLite): Record<string, unknown> {
  return {
    placeId: p.placeId, name: p.name, address: p.address, lat: Math.round(p.lat * 1e5) / 1e5, lng: Math.round(p.lng * 1e5) / 1e5, rating: p.rating, reviewCount: p.reviewCount,
    priceLevel: p.priceLevel, types: p.types.slice(0, 4), status: p.businessStatus, hasPhoto: p.photoRefs.length > 0, summary: p.editorialSummary ?? null,
    ...(hoursLine(p) ? { hours: hoursLine(p) } : {}),
  };
}

function parseNear(value: unknown): { lat: number; lng: number } | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const [lat, lng] = value.split(",").map((s) => Number(s.trim()));
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat!) <= 90 && Math.abs(lng!) <= 180 ? { lat: lat!, lng: lng! } : undefined;
}

/**
 * `maxCalls` is how many searches the model may make in one run (each is a paid Google request; the candidates the
 * code fetched up front are free to it). Past the budget the tool answers with what to do instead, and no request is made.
 */
export function placesSearchTool(registry: PlaceRegistry, opts: { maxCalls?: number } = {}): LocalTool {
  let calls = 0;
  return {
    name: "places_search",
    description:
      "Search Google Places by text. Returns real venues with placeId, coordinates, rating, review count and price level (0 free .. 4 very expensive, null when unknown). Use it to find stays, restaurants and sights; only venues returned here may appear in your answer.",
    inputSchema: obj({
      query: str('What to look for, including the town, e.g. "boutique hotel An Hoi Hoi An".'),
      near: str('Centre to bias results towards as "lat,lng", or "" for none.'),
      radius_m: int("Bias radius in metres around `near` (0 = default 5000)."),
      included_type: str('Restrict to one Google place type such as "lodging", "restaurant", "tourist_attraction", "museum", "cafe", or "" for any.'),
      min_rating: num("Minimum rating 0-5 (0 = no minimum)."),
      max_results: int("How many results, 1-20."),
    }),
    note: (i) => `searching places: ${String(i.query ?? "").slice(0, 70)}`,
    run: async (i, signal) => {
      if (opts.maxCalls != null && calls >= opts.maxCalls) return { results: [], note: `No searches left in this run (${opts.maxCalls} allowed). Choose from the places you already have.` };
      calls += 1;
      const found = await places.searchText({
        query: String(i.query ?? ""), near: parseNear(i.near), radiusM: Number(i.radius_m) > 0 ? Number(i.radius_m) : undefined,
        includedType: typeof i.included_type === "string" && i.included_type.trim() ? i.included_type.trim() : undefined,
        minRating: Number(i.min_rating) > 0 ? Number(i.min_rating) : undefined, maxResults: Number(i.max_results) > 0 ? Number(i.max_results) : 8,
      }, { signal });
      registry.add(found);
      return { results: found.filter((p) => p.businessStatus !== "CLOSED_PERMANENTLY").map(placeForModel) };
    },
  };
}

export function placesDetailsTool(registry: PlaceRegistry): LocalTool {
  return {
    name: "places_details",
    description: "Opening hours and details for one place by its placeId (from places_search). Use it when opening days or hours matter.",
    inputSchema: obj({ place_id: str("The placeId exactly as returned by places_search.") }),
    note: (i) => `checking opening hours for ${registry.get(String(i.place_id))?.name ?? "a place"}`,
    run: async (i, signal) => {
      const p = await places.details(String(i.place_id ?? ""), { signal });
      registry.add([p]);
      return placeForModel(p);
    },
  };
}

export const routeMatrixTool: LocalTool = {
  name: "route_matrix",
  description: "Travel time in minutes between points (Google Routes, with a distance-based estimate as fallback). minutes[i][j] is origin i to destination j.",
  inputSchema: obj({
    origins: { type: "array", items: point, description: "1-10 points." },
    destinations: { type: "array", items: point, description: "1-10 points." },
    mode: { type: "string", enum: ["DRIVE", "WALK", "BICYCLE", "TWO_WHEELER", "TRANSIT"] },
  }),
  note: (i) => (i.mode === "WALK" ? "measuring walking times" : "measuring travel times"),
  run: async (i, signal) => {
    const origins = (Array.isArray(i.origins) ? i.origins : []).slice(0, 10) as { lat: number; lng: number }[];
    const destinations = (Array.isArray(i.destinations) ? i.destinations : []).slice(0, 10) as { lat: number; lng: number }[];
    const result = await routes.matrixDetailed(origins, destinations, (typeof i.mode === "string" ? i.mode : "DRIVE") as TravelMode, { signal });
    return result;
  },
};

export const climateTool: LocalTool = {
  name: "climate",
  description: "Typical weather for a place and month from five years of records: average high and low in Celsius, rainy days and rainfall.",
  inputSchema: obj({ lat: num("Latitude."), lng: num("Longitude."), month: int("Month 1-12.") }),
  note: () => "checking typical weather for the month",
  run: async (i, signal) => weather.climate(Number(i.lat), Number(i.lng), Number(i.month), { signal }),
};

export const fxRateTool: LocalTool = {
  name: "fx_rate",
  description: "Current exchange rate: 1 unit of `from` in `to` (ISO 4217 codes, e.g. USD, VND).",
  inputSchema: obj({ from: str("ISO currency code."), to: str("ISO currency code.") }),
  note: (i) => `converting ${String(i.from ?? "").toUpperCase()} to ${String(i.to ?? "").toUpperCase()}`,
  run: async (i, signal) => fx.rate(String(i.from ?? ""), String(i.to ?? ""), { signal }),
};
