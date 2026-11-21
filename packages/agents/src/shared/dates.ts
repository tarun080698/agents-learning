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
