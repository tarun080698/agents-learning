import type { TripStatus } from "@trip/protocol";
import { formatMoney } from "./money";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** Parses "YYYY-MM-DD" (or a full ISO string) as a UTC calendar date so that it never shifts with the viewer's zone. */
export function parseDay(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number.isNaN(d.getTime()) ? null : d;
}

export function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDays(iso: string, n: number): string {
  const d = parseDay(iso);
  if (!d) return iso;
  d.setUTCDate(d.getUTCDate() + n);
  return isoDay(d);
}

export function diffDays(a: string, b: string): number {
  const da = parseDay(a);
  const db = parseDay(b);
  if (!da || !db) return 0;
  return Math.round((db.getTime() - da.getTime()) / 86_400_000);
}

export function monthName(m: number): string {
  return MONTHS[((m % 12) + 12) % 12] ?? "";
}

export function shortDate(iso: string | null | undefined): string {
  const d = parseDay(iso);
  if (!d) return "";
  return `${monthName(d.getUTCMonth())} ${d.getUTCDate()}`;
}

export function weekday(iso: string | null | undefined): string {
  const d = parseDay(iso);
  if (!d) return "";
  return WEEKDAYS[d.getUTCDay()] ?? "";
}

/** "Feb 22–26", "Feb 27 – Mar 3", "Feb 22" or "" */
export function dateRange(start: string | null | undefined, end: string | null | undefined): string {
  const s = parseDay(start);
  const e = parseDay(end);
  if (!s && !e) return "";
  if (s && !e) return shortDate(start);
  if (!s && e) return shortDate(end);
  if (!s || !e) return "";
  if (s.getUTCMonth() === e.getUTCMonth() && s.getUTCFullYear() === e.getUTCFullYear()) {
    return `${monthName(s.getUTCMonth())} ${s.getUTCDate()}–${e.getUTCDate()}`;
  }
  return `${shortDate(start)} – ${shortDate(end)}`;
}

export function money(amount: number, currency = "USD", opts: { cents?: boolean } = {}): string {
  return formatMoney(amount, currency, opts);
}

/** Seconds -> "3:52" */
export function clock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  return `${m}:${String(sec).padStart(2, "0")}`;
}

/** Decimal hours -> "21h 25m" */
export function hours(h: number | null | undefined): string {
  if (h == null || !Number.isFinite(h)) return "";
  const total = Math.round(h * 60);
  const hh = Math.floor(total / 60);
  const mm = total % 60;
  if (hh === 0) return `${mm}m`;
  return mm === 0 ? `${hh}h` : `${hh}h ${mm}m`;
}

export function minutes(min: number | null | undefined): string {
  if (min == null || !Number.isFinite(min)) return "";
  const m = Math.round(min);
  if (m < 60) return `${m} min`;
  const hh = Math.floor(m / 60);
  const mm = m % 60;
  return mm === 0 ? `${hh} h` : `${hh} h ${mm}`;
}

/** "2027-02-21T09:15" -> "09:15" ; passes "09:15" through */
export function localTime(value: string | null | undefined): string {
  if (!value) return "";
  const m = /T(\d{2}:\d{2})/.exec(value);
  if (m?.[1]) return m[1];
  return /^\d{1,2}:\d{2}$/.test(value) ? value : "";
}

/** Day offset between two local date-times, for the "+1" marker on long-haul arrivals. */
export function dayOffset(depart: string | null | undefined, arrive: string | null | undefined): number {
  if (!depart || !arrive) return 0;
  return diffDays(depart.slice(0, 10), arrive.slice(0, 10));
}

export function checkedAt(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = Date.now();
  const sameDay = Math.abs(now - d.getTime()) < 20 * 3600_000;
  if (sameDay) return `checked ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return `checked ${monthName(d.getMonth())} ${d.getDate()}`;
}

export function relativeTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const s = Math.max(0, (Date.now() - d.getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  const days = Math.floor(s / 86_400);
  if (days < 14) return `${days} d ago`;
  return `${monthName(d.getMonth())} ${d.getDate()}`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function titleCase(s: string): string {
  return s.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/** "maxWalkMinToCenter" / "max_walk" -> "Max walk min to center" */
export function sentenceCase(s: string): string {
  const spaced = s.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Stable small hash for seeded visuals. */
export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function dayColor(index: number | null | undefined): string {
  const i = (((index ?? 0) % 7) + 7) % 7;
  return `var(--d${i})`;
}

export function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "trip";
}

/** "Central Vietnam · Feb 22–26" reads as "Central Vietnam" wherever the dates are shown right beside it. */
export function shortTitle(title: string, dates: string | null | undefined): string {
  if (!dates) return title;
  const suffix = ` · ${dates}`;
  return title.length > suffix.length && title.endsWith(suffix) ? title.slice(0, -suffix.length) : title;
}

/** "smooth" unless the visitor asked for reduced motion: script-driven scrolling is not covered by the CSS rule. */
export function scrollBehavior(): ScrollBehavior {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "auto";
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
}

/* ------------------------------------------------------------------ trip status */

export type StatusTone = "neutral" | "accent" | "ok" | "info";

const TRIP_STATUS: Record<TripStatus, { label: string; tone: StatusTone }> = {
  draft: { label: "Draft", tone: "neutral" },
  planning: { label: "Planning", tone: "accent" },
  ready: { label: "Ready", tone: "ok" },
  booked: { label: "Booked", tone: "ok" },
  traveling: { label: "Traveling", tone: "info" },
  completed: { label: "Completed", tone: "neutral" },
  archived: { label: "Archived", tone: "neutral" },
};

const LOCKED: ReadonlySet<TripStatus> = new Set<TripStatus>(["ready", "booked", "traveling", "completed"]);

/** A locked plan: ready, and everything that follows it (booked, traveling, completed). Archived and unfinished trips are not. */
export function isLockedStatus(status: TripStatus): boolean {
  return LOCKED.has(status);
}

/** The one word every screen uses for a trip's status, and the colour that goes with it (status is always text plus colour). */
export function tripStatus(status: TripStatus): { label: string; tone: StatusTone } {
  return TRIP_STATUS[status] ?? { label: titleCase(status), tone: "neutral" };
}

/** "Booked · v2" for a locked plan, the bare word otherwise. */
export function statusLabel(status: TripStatus, version?: number | null): string {
  const { label } = tripStatus(status);
  return isLockedStatus(status) && version != null && version > 0 ? `${label} · v${version}` : label;
}

/** "2 of 3 booked", or null when the plan has nothing that needs booking. */
export function bookingLine(progress: { booked: number; total: number } | null | undefined): string | null {
  if (!progress || progress.total <= 0) return null;
  return `${Math.min(progress.booked, progress.total)} of ${progress.total} booked`;
}
