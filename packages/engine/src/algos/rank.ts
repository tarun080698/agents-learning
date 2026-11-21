import { doorToDoorOverheadHours, modeOf } from "@trip/knowledge";
import { TRAITS } from "@trip/protocol";
import type { Brief, FlightData, OptionRole, Price, RouteData, Scores, StayData, TasteProfile, Trait } from "@trip/protocol";
import type { Algos, Ranked, RankInput } from "../contracts";
import { effectiveCap, flightTotal, roomsFor, tripNights } from "./budget";
import { haversineKm, walkMinutes } from "./geo";
import { parseLocal } from "./time";

/**
 * score = fit·w1 + value·w2 + logistics·w3 + quality·w4 − risk·w5
 * fit/value/logistics/quality are 0..1 where higher is better; risk is 0..1 where higher is riskier.
 */

/** Share of the trip cap a traveller typically spends on each book-end. */
export const BUDGET_SHARE = { stays: 0.35, flights: 0.45 } as const;
export const RISK_WEIGHT = 0.15;
/** best_value must keep at least this fraction of the best quality in the set. */
export const VALUE_QUALITY_FLOOR = 0.85;
const FRESHNESS_RISK: Record<Price["freshness"], number> = { live: 0.05, recent: 0.2, estimate: 0.45 };
const TRAIT_SET: ReadonlySet<string> = new Set(TRAITS);

const clamp01 = (n: number): number => Math.max(0, Math.min(1, n));
const r4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const cmpId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

type Kind = "stay" | "flight" | "route";
interface Parts { fit: number; value: number; logistics: number; quality: number; risk: number }
interface Scored {
  id: string;
  scores: Scores;
  /** Comparable feature vector for "how different is this from the best fit". Trait keys default to 0.5, other keys to 0. */
  features: Record<string, number>;
  novelty: number | null;
  feasible: boolean;
}

function traitOf(taste: TasteProfile, t: Trait): { mean: number; uncertainty: number } {
  return taste.traits[t] ?? { mean: 0.5, uncertainty: 0.6 };
}

/** −1..1: how far the traveller leans to the high end of a trait, damped by how unsure we are. */
function lean(taste: TasteProfile, t: Trait): number {
  const v = traitOf(taste, t);
  return (1 - v.uncertainty) * (2 * v.mean - 1);
}

/**
 * Centered dot product of taste means and option tags, each trait weighted by (1 − uncertainty).
 * 0.5 = neutral (no tags, or nothing known about the traveller); 1 = strong match; 0 = strong mismatch.
 */
export function fitScore(taste: TasteProfile, tags: Partial<Record<Trait, number>>): number {
  let num = 0;
  let mass = 0;
  for (const t of TRAITS) {
    const tag = tags[t];
    if (tag === undefined) continue;
    const s = 2 * clamp01(tag) - 1;
    num += lean(taste, t) * s;
    mass += Math.abs(s);
  }
  return clamp01(0.5 + (0.5 * num) / Math.max(1, mass));
}

/**
 * Base weights. A flight says little about taste (its tags are derived from stops, price and departure time), and
 * what it does to the trip (a lost day, a long connection) matters more, so logistics outweighs fit there.
 */
const BASE_WEIGHTS: Record<Kind, { fit: number; value: number; logistics: number; quality: number }> = {
  stay: { fit: 0.35, value: 0.25, logistics: 0.2, quality: 0.2 },
  route: { fit: 0.35, value: 0.25, logistics: 0.2, quality: 0.2 },
  flight: { fit: 0.25, value: 0.25, logistics: 0.3, quality: 0.2 },
};

/** Weights shift with taste: frugal travellers weigh value more, comfort-seekers quality, walkers (stays) logistics. */
export function rankWeights(taste: TasteProfile, kind: Kind): Parts {
  const logisticsLean = kind === "stay" ? lean(taste, "walkability") : kind === "flight" ? lean(taste, "comfort") : -lean(taste, "pace");
  const base = BASE_WEIGHTS[kind];
  const raw = {
    fit: base.fit,
    value: base.value * (1 - 0.5 * lean(taste, "budget")),
    logistics: base.logistics * (1 + 0.5 * logisticsLean),
    quality: base.quality * (1 + 0.5 * lean(taste, "comfort")),
  };
  const sum = raw.fit + raw.value + raw.logistics + raw.quality;
  return { fit: raw.fit / sum, value: raw.value / sum, logistics: raw.logistics / sum, quality: raw.quality / sum, risk: RISK_WEIGHT };
}

function toScores(p: Parts, w: Parts): Scores {
  const s = { fit: r4(clamp01(p.fit)), value: r4(clamp01(p.value)), logistics: r4(clamp01(p.logistics)), quality: r4(clamp01(p.quality)), risk: r4(clamp01(p.risk)) };
  const total = r4(s.fit * w.fit + s.value * w.value + s.logistics * w.logistics + s.quality * w.quality - s.risk * w.risk);
  return { ...s, total };
}

/** 1 when free, 0.75 at the target, 0 at twice the target. Neutral 0.5 when there is no target. */
function priceBandScore(price: number, target: number | null): number {
  if (target === null || target <= 0) return 0.5;
  if (price <= target) return 1 - 0.25 * (Math.max(0, price) / target);
  return 0.75 * Math.max(0, 1 - (price - target) / target);
}

/**
 * Position inside the candidate set: cheapest 1, dearest 0, neutral 0.5 when they all cost the same.
 * `minSpreadShare` keeps a tight set honest: with 0.5, fares within 50% of the cheapest are spread over part of the
 * range only, so a $20 difference between three near-identical fares does not read as "best value" against "worst".
 */
function setScore(price: number, min: number, max: number, minSpreadShare = 0): number {
  if (max - min < 1e-9) return 0.5;
  return 1 - (price - min) / Math.max(max - min, minSpreadShare * Math.max(0, min));
}
/** Fares are compared on a spread of at least half the cheapest fare. */
const FLIGHT_MIN_SPREAD = 0.5;

function featureDistance(a: Record<string, number>, b: Record<string, number>): number {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  if (keys.length === 0) return 0;
  let sum = 0;
  for (const k of keys) {
    const dflt = TRAIT_SET.has(k) ? 0.5 : 0;
    sum += Math.abs((a[k] ?? dflt) - (b[k] ?? dflt));
  }
  return sum / keys.length;
}

/**
 * Sorts best-first and hands out roles on distinct ids:
 * best_fit = top total; best_value = best value among the rest that keeps quality within the floor;
 * wildcard = most novel / most different from best_fit among what is left and still feasible.
 */
function finish(scored: Scored[]): Ranked[] {
  const sorted = [...scored].sort((a, b) => b.scores.total - a.scores.total || cmpId(a.id, b.id));
  const roles = new Map<string, OptionRole>();
  const top = sorted[0];
  if (top) {
    roles.set(top.id, "best_fit");
    let rest = sorted.slice(1);
    if (rest.length > 0) {
      const floor = VALUE_QUALITY_FLOOR * Math.max(...sorted.map((s) => s.scores.quality));
      const eligible = rest.filter((s) => s.scores.quality >= floor - 1e-9);
      const pool = eligible.length > 0 ? eligible : rest;
      const value = [...pool].sort((a, b) => b.scores.value - a.scores.value || b.scores.total - a.scores.total || cmpId(a.id, b.id))[0];
      if (value) {
        roles.set(value.id, "best_value");
        rest = rest.filter((s) => s.id !== value.id);
      }
    }
    if (rest.length > 0) {
      const feasible = rest.filter((s) => s.feasible);
      const pool = feasible.length > 0 ? feasible : rest;
      const wild = (s: Scored): number => {
        const d = featureDistance(s.features, top.features);
        return r4(s.novelty === null ? d : 0.5 * s.novelty + 0.5 * d);
      };
      const pick = [...pool].sort((a, b) => wild(b) - wild(a) || b.scores.total - a.scores.total || cmpId(a.id, b.id))[0];
      if (pick) roles.set(pick.id, "wildcard");
    }
  }
  return sorted.map((s) => ({ id: s.id, scores: s.scores, role: roles.get(s.id) ?? null }));
}

function dedupe<D>(c: RankInput<D>[]): RankInput<D>[] {
  const seen = new Set<string>();
  return c.filter((x) => (seen.has(x.id) ? false : (seen.add(x.id), true)));
}

function tagFeatures(tags: Partial<Record<Trait, number>>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of TRAITS) {
    const v = tags[t];
    if (v !== undefined) out[t] = clamp01(v);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Stays                                                                */
/* ------------------------------------------------------------------ */

const RATING_PRIOR = 4.0;
const RATING_PRIOR_WEIGHT = 50;

/** Rating pulled toward 4.0 when there are few reviews, mapped from 3.0..5.0 to 0..1. Ratings above 5 are read as out of 10. */
export function shrunkQuality(rating: number | null, reviewCount: number | null): number {
  if (rating === null) return clamp01((RATING_PRIOR - 3) / 2);
  const r5 = rating > 5 ? rating / 2 : rating;
  const n = Math.max(0, reviewCount ?? 20);
  const shrunk = (r5 * n + RATING_PRIOR * RATING_PRIOR_WEIGHT) / (n + RATING_PRIOR_WEIGHT);
  return clamp01((shrunk - 3) / 2);
}

function stayPerNight(d: StayData, brief: Brief, nights: number): number {
  if (d.price.basis === "total") return d.price.amount / Math.max(1, nights);
  if (d.price.basis === "per_person") return (d.price.amount * Math.max(1, brief.travelers.adults)) / roomsFor(brief);
  return d.price.amount;
}

export const rankStays: Algos["rankStays"] = (c, ctx) => {
  const cands = dedupe(c);
  const nights = tripNights(ctx.brief) ?? 4;
  const target = (effectiveCap(ctx.brief) * BUDGET_SHARE.stays) / nights / roomsFor(ctx.brief);
  const prices = cands.map((x) => stayPerNight(x.data, ctx.brief, nights));
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const w = rankWeights(ctx.taste, "stay");

  return finish(cands.map((x, i): Scored => {
    const d = x.data;
    const price = prices[i] ?? d.price.amount;
    const walk = d.walkMinToCenter ?? walkMinutes(d, ctx.center);
    const missing =
      (d.rating === null ? 0.1 : 0) + (d.reviewCount === null ? 0.08 : 0) + (d.walkMinToCenter === null ? 0.05 : 0) +
      (d.bookingUrl === null ? 0.04 : 0) + (d.photos.length === 0 ? 0.04 : 0) + (d.placeId === null ? 0.04 : 0);
    const parts: Parts = {
      fit: fitScore(ctx.taste, d.traitTags),
      value: 0.5 * priceBandScore(price, target) + 0.5 * setScore(price, min, max),
      logistics: 1 - (walk - 5) / 40, // 5 min or less is perfect, 45 min is useless on foot
      quality: shrunkQuality(d.rating, d.reviewCount),
      risk: FRESHNESS_RISK[d.price.freshness] + missing,
    };
    return {
      id: x.id,
      scores: toScores(parts, w),
      features: tagFeatures(d.traitTags),
      novelty: d.traitTags.novelty ?? 0,
      feasible: price <= target * 1.6,
    };
  }));
};

/* ------------------------------------------------------------------ */
/* Flights                                                              */
/* ------------------------------------------------------------------ */

const STOP_SCORE = [1, 0.7, 0.35] as const;
const stopScore = (stops: number): number => STOP_SCORE[Math.max(0, stops)] ?? 0.1;
const timeOfDay = (local: string | null): number | null => parseLocal(local)?.min ?? null;
const isRedEye = (min: number | null): boolean => min !== null && (min >= 22 * 60 || min < 5 * 60);
/** A night departure costs a night's sleep on a short flight. On a long-haul leg there is a night on board whenever it leaves. */
const LONG_HAUL_HOURS = 9;
const redEyeLeg = (dep: number | null, hours: number | null): boolean => isRedEye(dep) && (hours === null || hours < LONG_HAUL_HOURS);

/**
 * How much of the logistics score is the arrival time. Landing late in the evening loses day one: on a four-night
 * trip that is a fifth of the holiday, on a two-week trip it hardly matters. 0.5 up to 5 nights, 0.3 from 10 nights.
 */
export function arrivalWeight(nights: number | null): number {
  const n = nights ?? 5;
  return Math.max(0.3, Math.min(0.5, 0.3 + (0.2 * (10 - n)) / 5));
}

/** Leaving at dawn is an early start; leaving after midnight is a late night, not an early morning. */
function earlyStartTag(dep: number): number {
  if (dep < 5 * 60) return 0.2;
  return dep < 8 * 60 ? 0.9 : dep < 12 * 60 ? 0.6 : dep < 17 * 60 ? 0.4 : 0.2;
}

/** 1 when the outbound lands between 05:00 and 14:00 (day 1 is usable), fading to 0.3 by 22:00. */
function arrivalScore(min: number | null): number {
  if (min === null) return 0.5;
  if (min < 5 * 60) return 0.6; // lands before dawn: the day is intact but there is no room to check into
  if (min <= 14 * 60) return 1;
  return Math.max(0.3, 1 - (0.7 * (min - 14 * 60)) / (8 * 60));
}

export const rankFlights: Algos["rankFlights"] = (c, ctx) => {
  const cands = dedupe(c);
  const target = effectiveCap(ctx.brief) * BUDGET_SHARE.flights;
  const prices = cands.map((x) => flightTotal(x.data.price, ctx.brief));
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  // When the candidates are not all the same way of travelling, time is compared door to door: a flight's hours at
  // the airport and the ride into town count, a car's do not.
  const mixed = new Set(cands.flatMap((x) => [modeOf(x.data.outbound), modeOf(x.data.inbound)])).size > 1;
  const ends = (x: (typeof cands)[number]): number => (mixed ? doorToDoorOverheadHours(modeOf(x.data.outbound)) + doorToDoorOverheadHours(modeOf(x.data.inbound)) : 0);
  const durations = cands.map((x) => (x.data.outbound.durationHours !== null && x.data.inbound.durationHours !== null ? x.data.outbound.durationHours + x.data.inbound.durationHours + ends(x) : null));
  const known = durations.filter((d): d is number => d !== null && d > 0);
  const minDur = known.length > 0 ? Math.min(...known) : null;
  const w = rankWeights(ctx.taste, "flight");
  const wArrival = arrivalWeight(tripNights(ctx.brief));
  const wStops = (1 - wArrival) * 0.55;
  const wDuration = (1 - wArrival) * 0.45;

  return finish(cands.map((x, i): Scored => {
    const d = x.data;
    const price = prices[i] ?? d.price.amount;
    const dur = durations[i] ?? null;
    const outDep = timeOfDay(d.outbound.departLocal);
    const outArr = timeOfDay(d.outbound.arriveLocal);
    const inDep = timeOfDay(d.inbound.departLocal);
    const stops = (stopScore(d.outbound.stops) + stopScore(d.inbound.stops)) / 2;
    const durScore = dur !== null && dur > 0 && minDur !== null ? clamp01(1 - (dur - minDur) / minDur) : 0.5;
    const penalties = (redEyeLeg(outDep, d.outbound.durationHours) ? 0.1 : 0) + (redEyeLeg(inDep, d.inbound.durationHours) ? 0.08 : 0) + (inDep !== null && inDep >= 5 * 60 && inDep < 7 * 60 ? 0.05 : 0);

    // Flights carry no trait tags, so derive what they express: comfort (few stops), spend, and early starts.
    const priceSpot = 1 - setScore(price, min, max, FLIGHT_MIN_SPREAD); // 0 cheapest .. 1 dearest
    const tags: Partial<Record<Trait, number>> = { comfort: stops, budget: priceSpot };
    if (outDep !== null) tags.early_bird = earlyStartTag(outDep);

    const bag = (d.baggageNote ?? "").toLowerCase();
    const bagIncluded = /includ|checked|free|\d\s*(x\s*)?(bag|pc|piece|kg)/.test(bag) && !/not includ|no checked|carry-?on only|hand (bag|luggage) only|extra/.test(bag);
    const airlines = [d.outbound.airline, d.inbound.airline];
    const nonstopLegs = (d.outbound.stops === 0 ? 1 : 0) + (d.inbound.stops === 0 ? 1 : 0);
    const quality = 0.4 + (airlines.every((a) => a !== null) ? 0.2 : 0) + (airlines[0] !== null && airlines[0] === airlines[1] ? 0.1 : 0) + (bagIncluded ? 0.15 : 0) + 0.075 * nonstopLegs;

    const missing =
      [d.outbound.departLocal, d.outbound.arriveLocal, d.inbound.departLocal, d.inbound.arriveLocal].filter((t) => t === null).length * 0.04 +
      [d.outbound.durationHours, d.inbound.durationHours].filter((t) => t === null).length * 0.05 +
      airlines.filter((a) => a === null).length * 0.03;
    const misconnect = Math.max(d.outbound.stops, d.inbound.stops) >= 2 ? 0.1 : 0;

    const features: Record<string, number> = { ...tagFeatures(tags), duration: durScore };
    for (const v of [...d.outbound.via, ...d.inbound.via]) features[`via:${v}`] = 1;
    for (const a of airlines) if (a !== null) features[`airline:${a}`] = 1;

    const parts: Parts = {
      fit: fitScore(ctx.taste, tags),
      value: 0.5 * priceBandScore(price, target) + 0.5 * setScore(price, min, max, FLIGHT_MIN_SPREAD),
      logistics: wStops * stops + wDuration * durScore + wArrival * arrivalScore(outArr) - penalties,
      quality,
      risk: FRESHNESS_RISK[d.price.freshness] + missing + misconnect,
    };
    return { id: x.id, scores: toScores(parts, w), features, novelty: null, feasible: price <= target * 1.6 };
  }));
};

/* ------------------------------------------------------------------ */
/* Routes                                                               */
/* ------------------------------------------------------------------ */

const BUDGET_LEVEL_TAG = { low: 0.25, mid: 0.5, high: 0.8 } as const;
const SEASON_RISK_WORDS = ["rain", "wet", "monsoon", "typhoon", "storm", "flood", "mist", "fog", "cold", "chilly", "cyclone", "hurricane", "smog", "haze", "closed", "rough seas"] as const;

export const rankRoutes: Algos["rankRoutes"] = (c, ctx) => {
  const cands = dedupe(c);
  const briefNights = tripNights(ctx.brief);
  const spend = cands.map((x) => x.data.traitTags.budget ?? 0.5);
  const min = Math.min(...spend);
  const max = Math.max(...spend);
  const w = rankWeights(ctx.taste, "route");

  return finish(cands.map((x, i): Scored => {
    const d = x.data;
    const nights = d.bases.reduce((s, b) => s + Math.max(0, b.nights), 0);
    let hopKm = 0;
    let longestHop = 0;
    for (let k = 1; k < d.bases.length; k++) {
      const a = d.bases[k - 1];
      const b = d.bases[k];
      if (!a || !b) continue;
      const km = haversineKm(a, b);
      hopKm += km;
      longestHop = Math.max(longestHop, km);
    }
    const nightsMatch = briefNights !== null ? 1 - Math.min(1, Math.abs(nights - briefNights) / briefNights) : 1;
    const hopScore = 1 - Math.min(1, hopKm / (Math.max(1, nights) * 150));
    const churn = 1 - Math.min(1, ((d.bases.length - 1) / Math.max(1, nights)) * 2); // 2 bases in 4 nights is the comfortable limit

    const season = d.seasonNote.toLowerCase();
    const seasonHits = SEASON_RISK_WORDS.filter((word) => season.includes(word)).length;
    const tagged = Object.keys(d.traitTags).length > 0;
    const tagSpend = spend[i] ?? 0.5;

    const parts: Parts = {
      fit: fitScore(ctx.taste, d.traitTags),
      value: 0.5 * priceBandScore(tagSpend, BUDGET_LEVEL_TAG[ctx.brief.budget.level]) + 0.5 * setScore(tagSpend, min, max),
      logistics: 0.4 * nightsMatch + 0.3 * hopScore + 0.3 * churn,
      quality: 0.4 + 0.08 * Math.min(5, d.highlights.length) + 0.06 * Math.max(-3, Math.min(3, d.tradeoffs.pros.length - d.tradeoffs.cons.length)),
      risk: 0.1 + Math.min(0.36, 0.12 * seasonHits) + Math.min(0.2, 0.04 * d.tradeoffs.cons.length) + (d.highlights.length === 0 ? 0.1 : 0) + (tagged ? 0 : 0.1) + (longestHop > 400 ? 0.1 : 0),
    };
    return {
      id: x.id,
      scores: toScores(parts, w),
      features: tagFeatures(d.traitTags),
      novelty: d.traitTags.novelty ?? 0,
      feasible: nightsMatch >= 0.6,
    };
  }));
};
