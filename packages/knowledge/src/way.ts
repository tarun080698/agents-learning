import type { TravelMode } from "./modes";

/**
 * What the traveler said about how they will (and will not) travel, read from their own words by rules: the request,
 * the brief's "avoid" list and anything they asked for in a refine. "No flights" is a hard rule for getting there,
 * never a preference to be weighed.
 */
export interface TravelWish { noFly: boolean; wanted: TravelMode | null }

const NO_FLY = /\b(no|not|never|without|avoid(ing)?|skip(ping)?|hate|rather not|don'?t (want to |wish to )?|do not (want to |wish to )?|won'?t|refuse to|can'?t|cannot|prefer not to|instead of) (any |a |the |taking |to take |to )?(fly(ing)?|flights?|planes?|air ?travel|airports?|flight legs?)\b|\bno[- ]fly\b|\bflight[- ]free\b|\bwithout (a )?(flight|flying|plane)\b|\b(over ?land|by (land|rail|road|train|car|bus|coach|ferry|sea)) only\b|\bno flight legs?\b/i;
/** "I hate early flights", "no red-eye flights", "no flights before 9": a wish about which flight, not about flying. */
const ABOUT_WHICH_FLIGHT = /\b(early|late|red[- ]?eye|overnight|night|morning|evening|long|connecting|indirect|budget|cheap|low[- ]cost|layover|stopover|multi[- ]stop|\d+[- ]stop)\s+(flights?|planes?)\b|\b(flights?|planes?)\s+(before|after|earlier than|later than|departing|leaving|with|longer than|over)\b/i;
const AVOID_ITEM = /^\s*(fly(ing)?|flights?|planes?|air ?travel|airports?|domestic flights?|taking (a )?(flight|plane))\s*$/i;
const WANTS: [TravelMode, RegExp][] = [
  ["train", /\b(by|take the|taking the|on the|via) (overnight |night |sleeper |fast |high[- ]speed )?(train|rail|railway)\b|\btrain (trip|journey|ride) (there|to)\b|\bwe(?:'ll| will)? take the train\b/i],
  ["coach", /\b(by|take the|taking the|on the) (overnight |night |sleeper )?(bus|coach)\b/i],
  ["drive", /\b(by car|road ?trip|we(?:'ll| will| are|'re)? (drive|driving)|i(?:'ll| will| am|'m)? (drive|driving)|driving (there|up|down|over)|self[- ]drive)\b/i],
  ["ferry", /\b(by|take the|taking the|on the) (ferry|boat)\b/i],
];

/** Reads the wish from free text (a request or a refine). */
export function travelWishOf(text: string): TravelWish {
  const t = ` ${text} `;
  let noFly = false;
  for (const clause of t.split(/[.;!?\n]+|,\s+(?:and|but)\s+/)) {
    if (NO_FLY.test(clause) && !ABOUT_WHICH_FLIGHT.test(clause)) noFly = true;
  }
  // Two ways named together ("by overnight train or bus") is "not by air", not a choice of one of them.
  const named = WANTS.filter(([, re]) => re.test(t)).map(([m]) => m);
  const either = /\b(train|rail|bus|coach|car|ferry)\s+or\s+(the\s+)?(train|rail|bus|coach|car|ferry|drive|driving)\b/i.test(t);
  return { noFly, wanted: named.length === 1 && !either ? named[0] ?? null : null };
}

/** The wish of a brief: its request, its "avoid" list, and "no car" (which rules out driving but says nothing of flying). */
export function travelWish(brief: { rawPrompt?: string; hard?: { avoid?: string[]; mustDo?: string[] } }, extra: string[] = []): TravelWish {
  const avoid = brief.hard?.avoid ?? [];
  const said = travelWishOf([brief.rawPrompt ?? "", ...extra].join(". "));
  return { noFly: said.noFly || avoid.some((x) => AVOID_ITEM.test(x)), wanted: said.wanted };
}

/** True when the traveler ruled the car out ("no car", "we don't drive"). */
export function noCar(brief: { rawPrompt?: string; hard?: { avoid?: string[] } }): boolean {
  return /\b(no car|without a car|car[- ]free|don'?t drive|do not drive|not driving|no driving|no rental car)\b/i.test(`${brief.rawPrompt ?? ""} ${(brief.hard?.avoid ?? []).join(". ")}`);
}

/** The ways that may be offered, in the same order, once the traveler's wish is applied. Never empty unless nothing is left. */
export function allowedModes(modes: TravelMode[], wish: TravelWish, o: { noCar?: boolean } = {}): TravelMode[] {
  let out = wish.noFly ? modes.filter((m) => m !== "flight") : [...modes];
  if (o.noCar) out = out.filter((m) => m !== "drive");
  // A ground wish on a pair the distance rules would only fly: the ground ways are researched anyway, the long ones first.
  if (wish.noFly && out.length === 0) out = o.noCar ? ["train", "coach"] : ["train", "coach", "drive"];
  if (wish.wanted && wish.wanted !== "flight") out = [wish.wanted, ...out.filter((m) => m !== wish.wanted)];
  return out;
}

/* ------------------------------------------------------------------ */
/* Words that belong to one way of travelling                           */
/* ------------------------------------------------------------------ */

/** Wording that is only true of a journey by air. */
const AIR_WORDS = /\b(flights?|fly(ing)?|flown|airports?|airlines?|boarding pass(es)?|check[- ]?in (desk|counter|opens|closes|online)|online check[- ]?in|TSA|security (checkpoint|screening|line)|checkpoint|gate|cabin bag(gage)?|carry[- ]on allowance|baggage allowance|checked bag(gage)?s?|hold luggage|terminal [0-9A-Z]\b|arrivals (hall|level)|departures (hall|level)|immigration hall|jet ?lag|REAL ID|in the air|land(s|ed|ing)? at)\b/i;
/** Words about a flight that are fine on any trip (a flight-free trip may still say "no flight needed"). */
const AIR_OK = /\b(no|without|instead of|rather than|not) (a |any |the )?(flights?|flying|airport)\b|\bflight[- ]free\b/i;

export interface WayFacts { modes: TravelMode[]; terminals: string[]; airports: string[] }

/** The sentences of a text that speak of flying when no leg of the journey is by air. Empty when the text is clean. */
export function airWording(text: string): string[] {
  return text.split(/(?<=[.!?;])\s+|\s+·\s+/).map((x) => x.trim()).filter((x) => x && AIR_WORDS.test(x) && !AIR_OK.test(x));
}

/**
 * What a checklist item says that does not fit the way the traveler is going: airport or flight wording on a trip
 * with no flight, a named airport on such a trip, or a station that is not one of the trip's own. Pure.
 */
export function wayMismatches(item: { title: string; detail: string }, way: WayFacts): string[] {
  const out: string[] = [];
  const text = `${item.title}. ${item.detail}`;
  const byAir = way.modes.includes("flight");
  if (!byAir) {
    for (const s of airWording(text)) out.push(`speaks of flying on a trip with no flight: "${s.slice(0, 90)}"`);
    for (const a of way.airports) if (a.trim().length >= 3 && new RegExp(`\\b${a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text) && !out.length) out.push(`names the airport ${a} on a trip with no flight`);
  }
  return out;
}

/**
 * Removes from a checklist what cannot be true of this journey: a sentence about flying on a trip with no flight goes;
 * an item that was only about that goes entirely. What is left is returned with what was taken out, so the caller can
 * say so and add the item that is true (the ride from the station). Pure.
 */
export function fitToWay<T extends { title: string; detail: string }>(items: T[], way: WayFacts): { items: T[]; removed: string[] } {
  if (way.modes.includes("flight")) return { items, removed: [] };
  const removed: string[] = [];
  const kept: T[] = [];
  for (const it of items) {
    const titleBad = airWording(it.title).length > 0 || way.airports.some((a) => a.trim().length >= 3 && new RegExp(`\\b${a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(it.title));
    const sentences = it.detail.split(/(?<=[.!?])\s+/);
    const good = sentences.filter((x) => airWording(x).length === 0 && !way.airports.some((a) => a.trim().length >= 3 && new RegExp(`\\b${a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(x)));
    if (titleBad) { removed.push(it.title); continue; }
    if (good.length === 0) { removed.push(it.title); continue; }
    if (good.length < sentences.length) removed.push(`${it.title} (part)`);
    kept.push(good.length < sentences.length ? { ...it, detail: good.join(" ") } : it);
  }
  return { items: kept, removed };
}
