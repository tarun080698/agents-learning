import { diffDays, isIsoDate, namedDates } from "../shared/dates";

/** Things that happen every day or night of the stay: they have no date of their own. */
const DAILY = /\b(every|each) (single )?(evening|night|day|morning|afternoon)\b|\b(nightly|daily|every day|year[- ]round|all year)\b|\b(times|shows|performances|sessions) (a|per|each) day\b|\ball (of|through) (the )?(week|month|season|january|february|march|april|may|june|july|august|september|october|november|december)\b/i;
/** "through April 17", "until 23 December": the end of a season, not the day of an event. */
const SEASON_END = /\b(through|thru|until|till|up to|to the end of|ends? on|closes? on)\s+[^.;]{0,28}/gi;

export interface EventDate {
  /** The one trip date it happens on, or null when it is not tied to a date. */
  date: string | null;
  /** True when the model itself dated it outside the trip: it does not happen while the traveler is there. */
  outside: boolean;
}

/**
 * The date of a dated find, decided in code. The model's own date is taken when it is a day of the trip; otherwise a
 * date written out in the title or detail ("on Sunday afternoon, April 11, 2027", "Saturday 13 March", an ISO date),
 * or a weekday that occurs exactly once on the trip. A nightly ritual or a market open all month has none.
 */
export function eventDate(find: { title: string; detail: string; date?: string | null; suggestedDayIndex?: number | null }, trip: { start: string | null; end: string | null }): EventDate {
  if (!isIsoDate(trip.start) || !isIsoDate(trip.end)) return { date: null, outside: false };
  const start = trip.start.slice(0, 10), end = trip.end.slice(0, 10);
  const given = isIsoDate(find.date) ? find.date.slice(0, 10) : null;
  if (given) return given >= start && given <= end ? { date: given, outside: false } : { date: null, outside: true };
  const text = `${find.title}. ${find.detail}`;
  if (DAILY.test(text)) return { date: null, outside: false };
  const named = namedDates(text.replace(SEASON_END, " "), { start, end });
  if (named.inside.length > 0) {
    // Two days named ("16 and 17 May"): the one the find was suggested for, else the first.
    const suggested = typeof find.suggestedDayIndex === "number" ? named.inside.find((d) => diffDays(start, d) === Math.round(find.suggestedDayIndex!)) : undefined;
    return { date: suggested ?? named.inside[0]!, outside: false };
  }
  if (named.byWeekday.length === 1) return { date: named.byWeekday[0]!, outside: false };
  return { date: null, outside: false };
}

/** The 0-based day of the trip a date falls on. */
export const dayIndexOf = (date: string, start: string): number => diffDays(start.slice(0, 10), date.slice(0, 10));
