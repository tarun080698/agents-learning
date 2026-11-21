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

/** Quick-pick chips: `n` months starting with the month that is three weeks out. */
export function monthChips(today: string, n = 6): { value: string; label: string }[] {
  const first = toDate(addDays(today, 21));
  const out: { value: string; label: string }[] = [];
  for (let i = 0; i < n; i++) {
    const d = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + i, 1));
    out.push({ value: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`, label: MONTHS[d.getUTCMonth()] ?? "" });
  }
  return out;
}

/** Default start for a month chip: the first Monday in that month that is at least three weeks out. */
export function defaultStartForMonth(ym: string, today: string): string {
  const earliest = addDays(today, 21);
  let d = `${ym}-01`;
  if (d < earliest) d = earliest;
  const dow = toDate(d).getUTCDay(); // 0 = Sunday
  return addDays(d, (8 - dow) % 7);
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
