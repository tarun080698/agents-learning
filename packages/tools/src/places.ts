import type { LatLng } from "@trip/protocol";
import { TTL, cached } from "./cache";
import { ToolError } from "./errors";
import { isLatLng } from "./geo";
import { request, requestJson } from "./http";
import { TOOL_PRICES, recordToolCall } from "./usage";

const BASE = "https://places.googleapis.com/v1";

/** Compact place record: what an agent needs to judge and cite a venue, without the full Places payload. */
export interface PlaceLite {
  placeId: string;
  name: string;
  address: string | null;
  lat: number;
  lng: number;
  rating: number | null;
  reviewCount: number | null;
  /** 0 (free) .. 4 (very expensive); null when Google has no price level. */
  priceLevel: number | null;
  types: string[];
  /** Photo resource names ("places/{id}/photos/{ref}"); pass one to photoUrl(). */
  photoRefs: string[];
  businessStatus: string | null;
  googleMapsUri: string | null;
  /** The venue's own website, when Google lists one. */
  websiteUri?: string | null;
  editorialSummary?: string;
  regularOpeningHours?: { weekdayDescriptions: string[]; periods: { day: number; open: string; close: string | null }[] };
}

export interface SearchTextArgs {
  query: string;
  near?: LatLng;
  radiusM?: number;
  includedType?: string;
  maxResults?: number;
  minRating?: number;
}

const FIELDS = [
  "id", "displayName", "formattedAddress", "location", "rating", "userRatingCount", "priceLevel", "types", "photos.name",
  "businessStatus", "googleMapsUri", "editorialSummary", "websiteUri",
];
const HOURS = ["regularOpeningHours.weekdayDescriptions", "regularOpeningHours.periods"];
// Opening hours ride along on searches too (same billing tier as rating and price level), so schedules can be checked in code.
const SEARCH_MASK = [...FIELDS, ...HOURS].map((f) => `places.${f}`).join(",");
const DETAILS_MASK = [...FIELDS, ...HOURS].join(",");

const PRICE_LEVELS: Record<string, number> = {
  PRICE_LEVEL_FREE: 0, PRICE_LEVEL_INEXPENSIVE: 1, PRICE_LEVEL_MODERATE: 2, PRICE_LEVEL_EXPENSIVE: 3, PRICE_LEVEL_VERY_EXPENSIVE: 4,
};

interface RawPlace {
  id?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  location?: { latitude?: number; longitude?: number };
  rating?: number;
  userRatingCount?: number;
  priceLevel?: string;
  types?: string[];
  photos?: { name?: string }[];
  businessStatus?: string;
  googleMapsUri?: string;
  websiteUri?: string;
  editorialSummary?: { text?: string };
  regularOpeningHours?: {
    weekdayDescriptions?: string[];
    periods?: { open?: { day?: number; hour?: number; minute?: number }; close?: { day?: number; hour?: number; minute?: number } }[];
  };
}

const hhmm = (p?: { hour?: number; minute?: number }): string | null =>
  p && typeof p.hour === "number" ? `${String(p.hour).padStart(2, "0")}:${String(p.minute ?? 0).padStart(2, "0")}` : null;

function toLite(p: RawPlace): PlaceLite | null {
  const lat = p.location?.latitude;
  const lng = p.location?.longitude;
  if (!p.id || typeof lat !== "number" || typeof lng !== "number") return null;
  const lite: PlaceLite = {
    placeId: p.id,
    name: p.displayName?.text ?? "",
    address: p.formattedAddress ?? null,
    lat,
    lng,
    rating: typeof p.rating === "number" ? p.rating : null,
    reviewCount: typeof p.userRatingCount === "number" ? p.userRatingCount : null,
    priceLevel: p.priceLevel && p.priceLevel in PRICE_LEVELS ? PRICE_LEVELS[p.priceLevel]! : null,
    types: (p.types ?? []).slice(0, 6),
    photoRefs: (p.photos ?? []).map((ph) => ph.name).filter((n): n is string => typeof n === "string" && PHOTO_REF.test(n)).slice(0, 3),
    businessStatus: p.businessStatus ?? null,
    googleMapsUri: p.googleMapsUri ?? null,
  };
  if (p.websiteUri && /^https?:\/\//.test(p.websiteUri)) lite.websiteUri = p.websiteUri;
  if (p.editorialSummary?.text) lite.editorialSummary = p.editorialSummary.text;
  if (p.regularOpeningHours?.weekdayDescriptions?.length) {
    lite.regularOpeningHours = {
      weekdayDescriptions: p.regularOpeningHours.weekdayDescriptions,
      periods: (p.regularOpeningHours.periods ?? [])
        .map((per) => ({ day: per.open?.day ?? -1, open: hhmm(per.open) ?? "", close: hhmm(per.close) }))
        .filter((per) => per.day >= 0 && per.open !== ""),
    };
  }
  return lite;
}

function apiKey(tool: string): string {
  const key = process.env.GOOGLE_MAPS_API_KEY;
  if (!key) throw new ToolError(tool, "config", "GOOGLE_MAPS_API_KEY is not set");
  return key;
}

const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;

/** Text search on Google Places API (New). Results are cached for 7 days per normalized argument set. */
export async function searchText(args: SearchTextArgs, opts: { signal?: AbortSignal } = {}): Promise<PlaceLite[]> {
  const tool = "places.searchText";
  const query = args.query?.trim();
  if (!query) throw new ToolError(tool, "invalid_input", "query is required");
  if (args.near && !isLatLng(args.near)) throw new ToolError(tool, "invalid_input", "near must be { lat, lng }");
  const maxResults = Math.min(20, Math.max(1, Math.round(args.maxResults ?? 8)));
  const normalized = {
    v: 3, // bump when the field mask changes, so cached results without the new fields are not served
    query: query.toLowerCase(),
    near: args.near ? { lat: round(args.near.lat, 3), lng: round(args.near.lng, 3) } : null,
    radiusM: args.near ? Math.min(50_000, Math.max(100, Math.round(args.radiusM ?? 5_000))) : null,
    includedType: args.includedType?.trim() || null,
    maxResults,
    minRating: typeof args.minRating === "number" ? Math.min(5, Math.max(0, Math.round(args.minRating * 2) / 2)) : null,
  };
  return cached(tool, normalized, TTL.places, async () => {
    const body: Record<string, unknown> = { textQuery: query, pageSize: maxResults, languageCode: "en" };
    if (normalized.near) body.locationBias = { circle: { center: { latitude: normalized.near.lat, longitude: normalized.near.lng }, radius: normalized.radiusM } };
    if (normalized.includedType) body.includedType = normalized.includedType;
    if (normalized.minRating !== null) body.minRating = normalized.minRating;
    const json = await requestJson<{ places?: RawPlace[] }>(tool, `${BASE}/places:searchText`, {
      method: "POST", body, signal: opts.signal,
      headers: { "X-Goog-Api-Key": apiKey(tool), "X-Goog-FieldMask": SEARCH_MASK },
    });
    recordToolCall(tool, TOOL_PRICES[tool]);
    return (json.places ?? []).map(toLite).filter((p): p is PlaceLite => p !== null);
  });
}

const PLACE_ID = /^[A-Za-z0-9_-]{10,200}$/;

/** Place details, including opening hours. Cached for 7 days. */
export async function details(placeId: string, opts: { signal?: AbortSignal } = {}): Promise<PlaceLite> {
  const tool = "places.details";
  const id = placeId?.replace(/^places\//, "").trim();
  if (!id || !PLACE_ID.test(id)) throw new ToolError(tool, "invalid_input", "placeId is not a valid Google place id");
  return cached(tool, { placeId: id, v: 2 }, TTL.places, async () => {
    const json = await requestJson<RawPlace>(tool, `${BASE}/places/${id}?languageCode=en`, {
      signal: opts.signal, headers: { "X-Goog-Api-Key": apiKey(tool), "X-Goog-FieldMask": DETAILS_MASK },
    });
    recordToolCall(tool, TOOL_PRICES[tool]);
    const lite = toLite(json);
    if (!lite) throw new ToolError(tool, "parse", "place details had no id or location");
    return lite;
  });
}

/** A Places photo resource name: "places/{placeId}/photos/{photoReference}". */
export const PHOTO_REF = /^places\/[A-Za-z0-9_-]{5,300}\/photos\/[A-Za-z0-9_-]{5,2000}$/;

const clampWidth = (w: number) => Math.min(1600, Math.max(64, Math.round(Number.isFinite(w) ? w : 800)));

/** URL the web app can load directly; the /api/photo route proxies it through fetchPlacePhoto. */
export function photoUrl(ref: string, w = 800): string {
  return `/api/photo?ref=${encodeURIComponent(ref)}&w=${clampWidth(w)}`;
}

/** Downloads a place photo. The API key never leaves Google's Places endpoint (the image itself is fetched without it). */
export async function fetchPlacePhoto(ref: string, w = 800, opts: { signal?: AbortSignal } = {}): Promise<{ bytes: Uint8Array; contentType: string }> {
  const tool = "places.photo";
  if (typeof ref !== "string" || !PHOTO_REF.test(ref)) throw new ToolError(tool, "invalid_input", "ref is not a Places photo resource name");
  const meta = await requestJson<{ photoUri?: string }>(tool, `${BASE}/${ref}/media?maxWidthPx=${clampWidth(w)}&skipHttpRedirect=true`, {
    signal: opts.signal, headers: { "X-Goog-Api-Key": apiKey(tool) },
  });
  recordToolCall(tool, TOOL_PRICES[tool]);
  if (!meta.photoUri || !/^https:\/\//.test(meta.photoUri)) throw new ToolError(tool, "parse", "photo lookup returned no image URL");
  const image = await request(tool, meta.photoUri, { signal: opts.signal });
  const contentType = image.headers.get("content-type") ?? "image/jpeg";
  if (!contentType.startsWith("image/")) throw new ToolError(tool, "parse", `unexpected content type ${contentType}`);
  return { bytes: new Uint8Array(await image.arrayBuffer()), contentType };
}


const toMinutes = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const fromMinutes = (m: number): string => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

export interface OpeningSummary {
  /** Weekdays (0 = Sunday) with any opening; null = every day. */
  openDays: number[] | null;
  /** The hours that hold on every open day (latest opening, earliest closing); null = always open or no common window. */
  openHours: { open: string; close: string } | null;
  /** Per weekday: the opening spans in minutes from midnight (a close past midnight exceeds 1440). */
  byDay: Record<number, { open: number; close: number }[]>;
}

/**
 * Reduces Google's opening periods to what a day planner needs. Returns null when the place lists no hours
 * (parks, streets, viewpoints): nothing can be said then. A place open around the clock has no restrictions.
 */
export function summarizeOpening(place: Pick<PlaceLite, "regularOpeningHours">): OpeningSummary | null {
  const periods = place.regularOpeningHours?.periods ?? [];
  if (periods.length === 0) return null;
  const byDay: Record<number, { open: number; close: number }[]> = {};
  for (const p of periods) {
    if (p.day < 0 || p.day > 6 || !/^\d{2}:\d{2}$/.test(p.open)) continue;
    const open = toMinutes(p.open);
    // No close = open 24 hours from that point (Google's "always open" is one period starting Sunday 00:00).
    if (p.close === null) {
      if (periods.length === 1) return { openDays: null, openHours: null, byDay: {} };
      (byDay[p.day] ??= []).push({ open, close: 1440 });
      continue;
    }
    let close = toMinutes(p.close);
    if (close <= open) close += 1440;
    (byDay[p.day] ??= []).push({ open, close });
  }
  const days = Object.keys(byDay).map(Number).sort((a, b) => a - b);
  if (days.length === 0) return null;
  // One window that is true on every open day: from the first opening to the last closing of each day, intersected.
  let open = 0;
  let close = Number.POSITIVE_INFINITY;
  for (const d of days) {
    const spans = byDay[d] ?? [];
    open = Math.max(open, Math.min(...spans.map((s) => s.open)));
    close = Math.min(close, Math.max(...spans.map((s) => s.close)));
  }
  const allDay = open <= 0 && close >= 1440;
  const openHours = allDay || close - open < 30 ? null : { open: fromMinutes(open), close: fromMinutes(Math.min(close, 1440 + open - 1)) };
  return { openDays: days.length === 7 ? null : days, openHours, byDay };
}

/** True when the place is open for the whole span on that weekday; null when its hours are unknown. */
export function isOpenAt(place: Pick<PlaceLite, "regularOpeningHours">, weekday: number, startMin: number, endMin: number): boolean | null {
  const summary = summarizeOpening(place);
  if (!summary) return null;
  if (summary.openDays === null && summary.openHours === null && Object.keys(summary.byDay).length === 0) return true;
  const spans = [...(summary.byDay[weekday] ?? []), ...(summary.byDay[(weekday + 6) % 7] ?? []).map((s) => ({ open: s.open - 1440, close: s.close - 1440 }))];
  return spans.some((s) => startMin >= s.open && endMin <= s.close);
}
