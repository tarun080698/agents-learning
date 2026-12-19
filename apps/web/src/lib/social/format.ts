import type { FeedItem, PostMedia, PostSummary, TickLevel, VerifiedLevel } from "@trip/protocol";
import { airportByCode } from "@/lib/airports";
import { dateRange, isoDay, plural } from "@/lib/format";
import { formatMoney } from "@/lib/money";

/** The route as a departures board reads it: "JFK → LISBON · PORTO → JFK". Bases are names, never invented codes. */
export interface RouteLine { from: string | null; stops: string[]; more: number; back: string | null }

export function routeLine(s: Pick<PostSummary, "origin" | "bases" | "destination">, max = 3): RouteLine {
  const from = s.origin ? (/^[A-Za-z]{3}$/.test(s.origin.trim()) ? s.origin.trim().toUpperCase() : s.origin.trim()) : null;
  const names = s.bases.length > 0 ? s.bases.map((b) => b.name) : [s.destination];
  const stops = names.slice(0, max);
  return { from, stops, more: Math.max(0, names.length - max), back: from };
}

/** One line for screen readers and plain text: "From JFK to Lisbon and Porto, and back". */
export function routeText(s: Pick<PostSummary, "origin" | "bases" | "destination">): string {
  const names = s.bases.length > 0 ? s.bases.map((b) => b.name) : [s.destination];
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0] ?? "";
  return s.origin ? `From ${airportByCode(s.origin)?.city ?? s.origin} to ${list}, and back` : list;
}

export const perPerson = (s: Pick<PostSummary, "cost">): string | null => (s.cost.perPerson > 0 ? formatMoney(s.cost.perPerson, s.cost.currency) : null);
export const spentPerPerson = (s: Pick<PostSummary, "cost">): string | null => (s.cost.spentPerPerson != null && s.cost.spentPerPerson > 0 ? formatMoney(s.cost.spentPerPerson, s.cost.currency) : null);
export const party = (s: Pick<PostSummary, "travelers">): number => Math.max(1, s.travelers.adults + s.travelers.children);

export function travelersText(s: Pick<PostSummary, "travelers">): string {
  const { adults, children } = s.travelers;
  if (adults + children <= 1) return "Solo";
  return children > 0 ? `${plural(adults, "adult")}, ${plural(children, "child", "children")}` : plural(adults, "traveler");
}

export function tripMeta(s: Pick<PostSummary, "start" | "end" | "nights" | "travelers">): string {
  return [dateRange(s.start, s.end), plural(s.nights, "night"), travelersText(s)].filter(Boolean).join(" · ");
}

export const TICK: Record<TickLevel, { label: string; short: string }> = {
  verified_traveler: { label: "Verified traveler", short: "Verified" },
  trusted_guide: { label: "Trusted guide", short: "Guide" },
};

export const VERIFIED: Record<VerifiedLevel, { label: string; note: string }> = {
  planned: { label: "Planned", note: "Locked in Trip Studio. Not booked through it yet." },
  booked: { label: "Booked", note: "Every required item was booked, and each booking was checked against the plan." },
  verified: { label: "Verified", note: "Booked, checked and taken: the trip happened as planned." },
};

export const PROVIDER: Record<NonNullable<PostMedia["provider"]>, string> = { instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube", link: "Link" };

/** The picture a card leads with: the post's cover, else its first photo, else a plan photo, else an embed thumbnail. */
export function coverOf(item: Pick<FeedItem, "summary" | "media">): string | null {
  const img = item.media.find((m) => m.kind === "image" && m.src);
  return item.summary.cover ?? img?.src ?? item.summary.photos[0] ?? item.media.find((m) => m.embed?.thumbnail)?.embed?.thumbnail ?? null;
}

/** Whole-number change of spend against plan, as "+$85 · 7% over" or "−$40 · 3% under". */
export function costDelta(planned: number, spent: number, currency: string): { text: string; tone: "over" | "under" | "even" } {
  const d = spent - planned;
  if (planned <= 0 || Math.abs(d) < Math.max(1, planned * 0.01)) return { text: "Right on plan", tone: "even" };
  const pct = Math.round((Math.abs(d) / planned) * 100);
  return { text: `${d > 0 ? "+" : "−"}${formatMoney(Math.abs(d), currency)} · ${pct}% ${d > 0 ? "over" : "under"}`, tone: d > 0 ? "over" : "under" };
}

/** True when the trip's dates are already behind us: a copy then has to pick new ones. */
export function datesPassed(start: string | null | undefined, today = isoDay(new Date())): boolean {
  return Boolean(start && start.slice(0, 10) < today);
}

/** "Mar 2026" for a joined date. */
export function monthYear(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-US", { month: "short", year: "numeric" });
}

/** Compact counts: 980, 1.2k, 14k. */
export function count(n: number): string {
  if (n < 1000) return String(n);
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return `${Math.round(n / 1000)}k`;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "")).toUpperCase() || "·";
}

/* ------------------------------------------------------------------ discovery links */

/** "Lisbon, Portugal" -> "lisbon", "Hội An trip" -> "hoi-an": the same key the server matches /to/ pages by. */
export function placeSlug(text: string): string {
  const key = (t: string): string => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "d").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
  const cleaned = text.replace(/\b(trip|holiday|vacation|getaway|break|weekend)s?\b/gi, " ").split(",")[0] ?? text;
  return key(cleaned) || key(text);
}

/** A 3-letter airport code, upper case, or null for anything else ("Lisbon", "", null). */
export const airportCode = (text: string | null | undefined): string | null => {
  const t = text?.trim() ?? "";
  return /^[A-Za-z]{3}$/.test(t) ? t.toUpperCase() : null;
};

/** /to/lisbon, or /to/lisbon?from=JFK for trips there that left from one city. */
export function toHref(destination: string, from?: string | null): string | null {
  const slug = placeSlug(destination);
  if (!slug) return null;
  const code = airportCode(from);
  return code ? `/to/${slug}?from=${code}` : `/to/${slug}`;
}

export const fromHref = (code: string): string => `/from/${code.trim().toUpperCase()}`;

/** "From JFK" (a feed reason) -> "JFK"; any other reason -> null. */
export const reasonAirport = (reason: string | null | undefined): string | null => {
  const m = reason ? /^From ([A-Z]{3})$/.exec(reason) : null;
  return m ? m[1]! : null;
};
