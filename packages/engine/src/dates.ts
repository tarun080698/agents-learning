const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

export const todayIso = (): string => new Date().toISOString().slice(0, 10);

const toDate = (isoDate: string): Date => new Date(`${isoDate}T00:00:00Z`);
const fromDate = (d: Date): string => d.toISOString().slice(0, 10);

export function isIsoDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = toDate(v);
  return !Number.isNaN(d.getTime()) && fromDate(d) === v;
}

export function addDays(isoDate: string, n: number): string {
  const d = toDate(isoDate);
  d.setUTCDate(d.getUTCDate() + n);
  return fromDate(d);
}

export function diffDays(a: string, b: string): number {
  return Math.round((toDate(b).getTime() - toDate(a).getTime()) / 86_400_000);
}

/** "Feb 22–26" or "Feb 27 – Mar 3". */
export function fmtRange(start: string, end: string | null): string {
  const a = toDate(start);
  const am = MONTHS[a.getUTCMonth()] ?? "";
  if (!end) return `${am} ${a.getUTCDate()}`;
  const b = toDate(end);
  const bm = MONTHS[b.getUTCMonth()] ?? "";
  return am === bm && a.getUTCFullYear() === b.getUTCFullYear() ? `${am} ${a.getUTCDate()}–${b.getUTCDate()}` : `${am} ${a.getUTCDate()} – ${bm} ${b.getUTCDate()}`;
}

export function fmtDay(isoDate: string): string {
  const d = toDate(isoDate);
  return `${MONTHS[d.getUTCMonth()] ?? ""} ${d.getUTCDate()}`;
}

export const monthLabel = (ym: string): string => {
  const [y, m] = ym.split("-").map(Number);
  return `${MONTH_NAMES[(m ?? 1) - 1] ?? ""} ${y ?? ""}`.trim();
};

/** The month a free-text hint names ("late February", "March 2027", "next month"), as "YYYY-MM" on or after today. */
export function monthFromHint(hint: string | null | undefined, today: string): string | null {
  const h = (hint ?? "").toLowerCase();
  if (!h.trim()) return null;
  const t = toDate(today);
  const ym = (y: number, m0: number): string => `${y + Math.floor(m0 / 12)}-${String((m0 % 12) + 1).padStart(2, "0")}`;
  if (/\bnext month\b/.test(h)) return ym(t.getUTCFullYear(), t.getUTCMonth() + 1);
  if (/\bthis month\b/.test(h)) return ym(t.getUTCFullYear(), t.getUTCMonth());
  const idx = MONTH_NAMES.findIndex((m) => new RegExp(`\\b${m.slice(0, 3).toLowerCase()}`).test(h));
  if (idx < 0) return null;
  const year = h.match(/\b(20\d{2})\b/)?.[1];
  if (year) return ym(Number(year), idx);
  // The next time that month comes round (the current month still counts while most of it is ahead).
  const past = idx < t.getUTCMonth() || (idx === t.getUTCMonth() && t.getUTCDate() > 20);
  return ym(t.getUTCFullYear() + (past ? 1 : 0), idx);
}

/** Quick-pick chips: `n` months starting with the month that is three weeks out, or with the month the traveler named. */
export function monthChips(today: string, n = 6, hint: string | null = null): { value: string; label: string }[] {
  const hinted = monthFromHint(hint, today);
  const first = hinted && hinted >= today.slice(0, 7) ? toDate(`${hinted}-01`) : toDate(addDays(today, 21));
  const out: { value: string; label: string }[] = [];
  for (let i = 0; i < n; i++) {
    const d = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + i, 1));
    out.push({ value: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`, label: MONTHS[d.getUTCMonth()] ?? "" });
  }
  return out;
}

/**
 * Default start for a month chip, at least three weeks out (two when the whole month is closer than that):
 * a short break starts on a Friday (a weekend is Friday to Sunday, a long weekend Friday to Monday), anything
 * longer on a Monday. "early", "mid" and "late" in the hint choose the part of the month.
 */
export function defaultStartForMonth(ym: string, today: string, nights: number | null = null, hint: string | null = null): string {
  const h = (hint ?? "").toLowerCase();
  const part = /\b(late|end of)\b/.test(h) ? 20 : /\bmid\b/.test(h) ? 10 : 1;
  const lastOfMonth = addDays(`${ym}-01`, 31).slice(0, 7) === ym ? `${ym}-31` : addDays(`${addDays(`${ym}-01`, 31).slice(0, 7)}-01`, -1);
  let earliest = addDays(today, 21);
  if (earliest > addDays(lastOfMonth, -7)) earliest = addDays(today, 14);
  let d = `${ym}-${String(part).padStart(2, "0")}`;
  if (d < earliest) d = earliest;
  const want = nights != null && nights <= 3 ? 5 : 1; // Friday for a short break, Monday otherwise
  const dow = toDate(d).getUTCDay(); // 0 = Sunday
  const start = addDays(d, (want - dow + 7) % 7);
  // Stay inside the month the traveler picked when a start in it still exists.
  if (start.slice(0, 7) !== ym) {
    const back = addDays(start, -7);
    if (back.slice(0, 7) === ym && back >= addDays(today, 7)) return back;
  }
  return start;
}

/**
 * When the traveler named a month, three concrete ranges in it to tap instead of the month alone: early, mid and
 * late, each starting on the weekday a trip of that length starts on, never sooner than the usual lead time.
 */
export function rangeChips(ym: string, today: string, nights: number | null): { value: string; label: string }[] {
  const n = nights != null && nights > 0 ? nights : 4;
  const out: { value: string; label: string }[] = [];
  for (const part of ["early", "mid", "late"] as const) {
    const start = defaultStartForMonth(ym, today, n, part);
    const end = addDays(start, n);
    if (out.some((c) => c.value.startsWith(start))) continue;
    out.push({ value: `${start}..${end}`, label: `${fmtRange(start, end)} (${part})` });
  }
  return out;
}

export type DatesAnswer = { kind: "range"; start: string; end: string } | { kind: "start"; start: string } | { kind: "month"; month: string };

/** Accepts "2027-02-22..2027-02-26", "2027-02-22..26", "2027-02-22", "2027-02" and month names ("Feb", "late February"). */
export function parseDatesAnswer(raw: string, today: string): DatesAnswer | null {
  const v = raw.trim();
  const range = v.match(/^(\d{4}-\d{2}-\d{2})\s*(?:\.\.|\/|,|\bto\b|–|—|\s-\s)\s*(\d{4}-\d{2}-\d{2})$/i);
  if (range?.[1] && range[2] && isIsoDate(range[1]) && isIsoDate(range[2]) && range[2] > range[1]) return { kind: "range", start: range[1], end: range[2] };
  const short = v.match(/^(\d{4}-\d{2})-(\d{2})\s*(?:\.\.|–|—|-)\s*(\d{1,2})$/);
  if (short?.[1] && short[2] && short[3]) {
    const start = `${short[1]}-${short[2]}`;
    const end = `${short[1]}-${short[3].padStart(2, "0")}`;
    if (isIsoDate(start) && isIsoDate(end) && end > start) return { kind: "range", start, end };
  }
  if (isIsoDate(v)) return { kind: "start", start: v };
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(v)) return { kind: "month", month: v };
  const lower = v.toLowerCase();
  const idx = MONTH_NAMES.findIndex((m) => new RegExp(`\\b${m.slice(0, 3).toLowerCase()}`).test(lower));
  if (idx >= 0) {
    const t = toDate(addDays(today, 21));
    const year = idx >= t.getUTCMonth() ? t.getUTCFullYear() : t.getUTCFullYear() + 1;
    return { kind: "month", month: `${year}-${String(idx + 1).padStart(2, "0")}` };
  }
  return null;
}
