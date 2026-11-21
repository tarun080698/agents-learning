/** Small clock/date helpers. Everything is "floating local time": no time zones, no Date.now(). */

export const MIN_PER_DAY = 1440;

/** "08:30" -> 510. Tolerates "8:30" and "24:00". Unparseable input -> 0. */
export function toMin(hhmm: string): number {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm.trim());
  if (!m) return 0;
  const h = Math.min(24, Number(m[1]));
  const min = h === 24 ? 0 : Math.min(59, Number(m[2]));
  return h * 60 + min;
}

/** 510 -> "08:30". Clamped to the same day (00:00..23:59). */
export function fmtMin(min: number): string {
  const c = Math.max(0, Math.min(MIN_PER_DAY - 1, Math.round(min)));
  const h = Math.floor(c / 60);
  const m = c % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function ceilTo(min: number, step: number): number {
  return Math.ceil(min / step) * step;
}

function toUtcMs(isoDate: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
  if (!m) return Number.NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function isIsoDate(s: string | null | undefined): s is string {
  return typeof s === "string" && Number.isFinite(toUtcMs(s));
}

/** addDays("2027-02-22", 3) -> "2027-02-25" */
export function addDays(isoDate: string, n: number): string {
  const ms = toUtcMs(isoDate);
  if (!Number.isFinite(ms)) return isoDate;
  return new Date(ms + n * 86_400_000).toISOString().slice(0, 10);
}

/** Whole days from `a` to `b` (b - a). 0 when either date is unparseable. */
export function diffDays(a: string, b: string): number {
  const x = toUtcMs(a);
  const y = toUtcMs(b);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return 0;
  return Math.round((y - x) / 86_400_000);
}

/** 0 = Sunday .. 6 = Saturday */
export function weekdayOf(isoDate: string): number {
  const ms = toUtcMs(isoDate);
  return Number.isFinite(ms) ? new Date(ms).getUTCDay() : 0;
}

/** 1..12, or null when unparseable */
export function monthOf(isoDate: string | null | undefined): number | null {
  if (!isIsoDate(isoDate)) return null;
  return Number(isoDate.slice(5, 7));
}

/** "2027-02-21T09:15" -> { date: "2027-02-21", min: 555 }. Time is null for date-only strings. */
export function parseLocal(s: string | null | undefined): { date: string; min: number | null } | null {
  if (!s) return null;
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{1,2}):(\d{2}))?/.exec(s.trim());
  if (!m || !m[1] || !isIsoDate(m[1])) return null;
  const min = m[2] !== undefined && m[3] !== undefined ? Math.min(23, Number(m[2])) * 60 + Math.min(59, Number(m[3])) : null;
  return { date: m[1], min };
}
