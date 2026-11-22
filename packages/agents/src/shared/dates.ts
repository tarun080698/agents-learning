/** Calendar helpers on ISO dates (YYYY-MM-DD). All arithmetic is in UTC so results do not depend on the host timezone. */

export const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"] as const;
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const toDate = (iso: string): Date => new Date(`${iso.slice(0, 10)}T00:00:00Z`);
const toIso = (d: Date): string => d.toISOString().slice(0, 10);

export const isIsoDate = (s: string | null | undefined): s is string => !!s && /^\d{4}-\d{2}-\d{2}/.test(s) && !Number.isNaN(toDate(s).getTime());

export function addDays(iso: string, n: number): string {
  const d = toDate(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return toIso(d);
}

export function diffDays(startIso: string, endIso: string): number {
  return Math.round((toDate(endIso).getTime() - toDate(startIso).getTime()) / 86_400_000);
}

/** 0 = Sunday. */
export const weekday = (iso: string): number => toDate(iso).getUTCDay();
export const weekdayName = (iso: string): string => WEEKDAYS[weekday(iso)] ?? "";
/** 1..12 */
export const monthOf = (iso: string): number => toDate(iso).getUTCMonth() + 1;
export const monthName = (m: number): string => {
  const name = MONTHS[(m - 1 + 12) % 12] ?? "";
  return name.charAt(0).toUpperCase() + name.slice(1);
};
export const shortDate = (iso: string): string => `${MONTH_SHORT[monthOf(iso) - 1]} ${toDate(iso).getUTCDate()}`;

export function todayIso(now: Date = new Date()): string {
  return toIso(now);
}

function monthIndex(token: string): number | null {
  const t = token.toLowerCase().replace(/\.$/, "");
  const i = MONTHS.findIndex((m) => m === t || (t.length >= 3 && m.startsWith(t) && t.length <= 4) || (t === "sept" && m === "september"));
  return i >= 0 ? i + 1 : null;
}

/** First date with this month/day that is on or after `today`. */
function nextOccurrence(month: number, day: number, today: string): string | null {
  const year = Number(today.slice(0, 4));
  for (const y of [year, year + 1]) {
    const iso = `${y}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const d = toDate(iso);
    if (Number.isNaN(d.getTime()) || d.getUTCDate() !== day) continue;
    if (iso >= today) return iso;
  }
  return null;
}

export interface ParsedDates { start: string | null; end: string | null; hint: string | null }

const MONTH_RE = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const DAY_RE = "(\\d{1,2})(?:st|nd|rd|th)?";
const SEP_RE = "\\s*(?:-|–|—|to|through|thru|until|till)\\s*(?:the\\s+)?";

/** Deterministic free-text date parser for the mocks ("Feb 22-26", "the 22nd to the 26th of February", ISO ranges, "late Feb"). */
export function parseDates(text: string, today: string): ParsedDates {
  const t = text.toLowerCase();

  const isoRange = t.match(/(\d{4}-\d{2}-\d{2})\s*(?:to|-|–|—|until|through|\/)\s*(\d{4}-\d{2}-\d{2})/);
  if (isoRange && isIsoDate(isoRange[1]) && isIsoDate(isoRange[2])) return { start: isoRange[1]!, end: isoRange[2]!, hint: null };
  const isoOne = t.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (isoOne && isIsoDate(isoOne[1])) return { start: isoOne[1]!, end: null, hint: null };

  // "feb 26 to mar 2"
  const cross = t.match(new RegExp(`\\b${MONTH_RE}\\.?\\s+${DAY_RE}${SEP_RE}${MONTH_RE}\\.?\\s+${DAY_RE}`));
  if (cross) {
    const m1 = monthIndex(cross[1]!), m2 = monthIndex(cross[3]!);
    const start = m1 ? nextOccurrence(m1, Number(cross[2]), today) : null;
    const end = start && m2 ? nextOccurrence(m2, Number(cross[4]), start) : null;
    if (start && end) return { start, end, hint: null };
  }

  const monthMatch = t.match(new RegExp(`\\b${MONTH_RE}\\b`));
  const month = monthMatch ? monthIndex(monthMatch[1]!) : null;
  const range = t.match(new RegExp(`\\b${DAY_RE}${SEP_RE}${DAY_RE}(?!\\s*(?:nights?|days?|people|adults|kids))`));
  if (month && range) {
    const d1 = Number(range[1]), d2 = Number(range[2]);
    if (d1 >= 1 && d1 <= 31 && d2 >= 1 && d2 <= 31) {
      const start = nextOccurrence(month, d1, today);
      if (start) {
        const end = d2 >= d1 ? `${start.slice(0, 8)}${String(d2).padStart(2, "0")}` : nextOccurrence((month % 12) + 1, d2, start);
        if (end && isIsoDate(end)) return { start, end, hint: null };
      }
    }
  }
  if (month) {
    const single = t.match(new RegExp(`\\b${MONTH_RE}\\.?\\s+${DAY_RE}\\b|\\b${DAY_RE}\\s+(?:of\\s+)?${MONTH_RE}\\b`));
    const day = single ? Number(single[2] ?? single[3]) : null;
    if (day && day >= 1 && day <= 31) {
      const start = nextOccurrence(month, day, today);
      if (start) return { start, end: null, hint: null };
    }
    const part = t.match(new RegExp(`\\b(early|mid|late|end of|beginning of)[\\s-]+${MONTH_RE}`));
    return { start: null, end: null, hint: `${part ? `${part[1]} ` : ""}${monthName(month)}` };
  }
  const season = t.match(/\b(next (?:week|month|spring|summer|fall|autumn|winter)|this (?:weekend|spring|summer|fall|autumn|winter)|spring|summer|autumn|fall|winter|christmas|new year|easter)\b/);
  return { start: null, end: null, hint: season ? season[1]! : null };
}

const WEEKDAY_RE = /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/gi;
const iso = (y: number, m: number, d: number): string | null => {
  const s = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const dt = toDate(s);
  return Number.isNaN(dt.getTime()) || dt.getUTCDate() !== d ? null : s;
};

export interface NamedDates {
  /** Dates the text names that fall on the trip, in the order they appear. */
  inside: string[];
  /** Dates the text names in full that fall outside the trip. */
  outside: string[];
  /** Trip dates named only by a weekday that occurs exactly once on the trip ("on Sunday afternoon"). */
  byWeekday: string[];
}

/**
 * The calendar dates a sentence names, read against a trip's dates: ISO dates, "April 11, 2027", "Sunday 16 May 2027",
 * "13 March", and a weekday name when the trip has exactly one such day. A date without a year takes the year that
 * puts it on the trip, else the year the trip starts in. Pure.
 */
export function namedDates(text: string, trip: { start: string; end: string }): NamedDates {
  const out: NamedDates = { inside: [], outside: [], byWeekday: [] };
  if (!isIsoDate(trip.start) || !isIsoDate(trip.end)) return out;
  const start = trip.start.slice(0, 10), end = trip.end.slice(0, 10);
  const years = [...new Set([Number(start.slice(0, 4)), Number(end.slice(0, 4))])];
  const put = (d: string | null) => {
    if (!d) return;
    const list = d >= start && d <= end ? out.inside : out.outside;
    if (!list.includes(d)) list.push(d);
  };
  const resolve = (month: number | null, day: number, year: string | undefined) => {
    if (!month || day < 1 || day > 31) return;
    if (year) return put(iso(Number(year), month, day));
    const fits = years.map((y) => iso(y, month, day)).find((d) => d && d >= start && d <= end);
    put(fits ?? iso(years[0]!, month, day));
  };
  let t = text.replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (_, y: string, m: string, d: string) => { put(iso(Number(y), Number(m), Number(d))); return " "; });
  // "16 and 17 May 2027": both days belong to the month that follows.
  t = t.replace(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:and|&)\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_RE}\\b\\.?(?:,?\\s+(\\d{4}))?`, "gi"), (_, d1: string, d2: string, m: string, y?: string) => { resolve(monthIndex(m), Number(d1), y); resolve(monthIndex(m), Number(d2), y); return " "; });
  t = t.replace(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_RE}\\b\\.?(?:,?\\s+(\\d{4}))?`, "gi"), (_, d: string, m: string, y?: string) => { resolve(monthIndex(m), Number(d), y); return " "; });
  t.replace(new RegExp(`\\b${MONTH_RE}\\.?\\s+(\\d{1,2})(?!\\d)(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?`, "gi"), (_, m: string, d: string, y?: string) => { resolve(monthIndex(m), Number(d), y); return " "; });
  const span = Math.min(diffDays(start, end), 60);
  for (const m of text.matchAll(WEEKDAY_RE)) {
    const hits: string[] = [];
    for (let i = 0; i <= span; i++) if (weekdayName(addDays(start, i)).toLowerCase() === m[1]!.toLowerCase()) hits.push(addDays(start, i));
    if (hits.length === 1 && !out.byWeekday.includes(hits[0]!)) out.byWeekday.push(hits[0]!);
  }
  return out;
}
