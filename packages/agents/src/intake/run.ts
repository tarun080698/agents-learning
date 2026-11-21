import type { AgentInput, AgentOutput, Assumption, Blocker } from "@trip/protocol";
import { z } from "zod";
import { structuredCall, userContent, type RunCtx } from "../claude";
import { defaultCap } from "../shared/brief";
import { addDays, diffDays, isIsoDate } from "../shared/dates";
import { AIRPORTS, distanceKm, locatePlace, reconcileOrigin } from "@trip/knowledge";
import { destinationFor } from "./places";
import { SYSTEM } from "./prompt";

/**
 * Kept small on purpose: this call gates the first reply, and its latency is almost entirely output tokens. Short keys,
 * and nothing the code can work out for itself (see `expand`).
 */
const Wire = z.object({
  // First on purpose: it is shown to the traveler the moment it is written, while the rest follows.
  ack: z.string(),
  dest: z.string(), country: z.string(), destAirport: z.string(), city: z.string(), airport: z.string(), start: z.string(), end: z.string(), hint: z.string(), nights: z.number(),
  adults: z.number(), kids: z.number(), level: z.enum(["low", "mid", "high"]), cap: z.number(), pace: z.enum(["relaxed", "moderate", "packed", "unknown"]),
  interests: z.array(z.string()), diet: z.array(z.string()), access: z.array(z.string()), avoid: z.array(z.string()), must: z.array(z.string()), passport: z.string(),
});

const PARTY = /\b(solo|alone|myself|just me|for me|couple|we|we're|us|our|wife|husband|partner|girlfriend|boyfriend|friends?|family|kids?|children|child|adults?|two|three|four|five|six|\d+\s*(people|travell?ers|adults|of us))\b/i;
const BUDGET = /\b(budget|cheap|afford|shoestring|backpack|mid-?range|luxur|splurge|high-?end|five-?star|5-?star|upscale|premium)|[$\u00a3\u20ac\u20b9]\s?\d|\b\d+\s?(usd|dollars|k)\b/i;

/** The compact answer in full words, with what code can tell for itself: where the origin came from and what was stated. */
function expand(c: z.infer<typeof Wire>, prompt: string) {
  const text = prompt.toLowerCase();
  const named = (v: string): boolean => v.trim().length >= 3 && text.includes(v.trim().toLowerCase());
  const hasOrigin = Boolean(c.city.trim() || c.airport.trim());
  const originFrom: "message" | "memory" | "none" = !hasOrigin ? "none" : named(c.city) || named(c.airport) || /\bfrom\b|\bout of\b|\bleaving\b|\bdeparting\b/.test(text) ? "message" : "memory";
  // A month is not a date: when the message names no day of the month, whatever days came back are a guess and are dropped.
  const namesDay = /\b\d{1,2}(st|nd|rd|th)?\b\s*(of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b|\d{4}-\d{2}-\d{2}|\b\d{1,2}\/\d{1,2}\b|\b(today|tomorrow|tonight|this (weekend|friday|saturday|sunday|monday|tuesday|wednesday|thursday)|next (week|weekend|friday|saturday|sunday|monday|tuesday|wednesday|thursday)|christmas|new year|easter|thanksgiving)\b/i.test(prompt);
  const guessed = !namesDay && Boolean(c.start.trim());
  const month = guessed ? new Date(`${c.start.slice(0, 10)}T00:00:00Z`) : null;
  const monthHint = month && !Number.isNaN(month.getTime()) ? `${month.toLocaleString("en-US", { month: "long", timeZone: "UTC" })} ${month.getUTCFullYear()}` : "";
  return {
    destination: c.dest, country: c.country, destinationAirport: c.destAirport, originCity: c.city, originAirport: c.airport, originFrom,
    startDate: guessed ? "" : c.start, endDate: guessed ? "" : c.end, dateHint: guessed ? c.hint.trim() || monthHint : c.hint, nights: c.nights, adults: c.adults, children: c.kids, travelersStated: PARTY.test(prompt),
    budgetLevel: c.level, budgetCapUsd: c.cap, budgetStated: c.cap > 0 || BUDGET.test(prompt), pace: c.pace,
    interests: c.interests, dietary: c.diet, accessibility: c.access, avoid: c.avoid, mustDo: c.must, passportCountry: c.passport, ack: c.ack,
  };
}

const clean = (s: string) => s.trim();
const list = (items: string[]) => [...new Set(items.map((s) => s.trim().toLowerCase()).filter(Boolean))];
const dollars = (n: number) => "$" + n.toLocaleString("en-US");

/**
 * "We like trains", "our honeymoon", "my wife and I": the party is at least two adults even when the model counted
 * one (a blocker in a live run: a couple's twelve days in Japan were planned and priced for one).
 */
export function partyOf(prompt: string, counted: number): number {
  if (counted >= 2) return counted;
  const plural = /\b(we|we're|we've|we'd|we'll|us|our|ours|couple|honeymoon|my (wife|husband|partner|girlfriend|boyfriend|fianc[eé]e?|friend|mum|mom|dad|sister|brother) and (i|me)|(wife|husband|partner|girlfriend|boyfriend) and (i|me)|two of us|both of us)\b/i.test(prompt);
  const alone = /\b(solo|alone|by myself|just me|on my own)\b/i.test(prompt);
  return plural && !alone ? 2 : counted;
}

function partyLabel(adults: number, children: number): string {
  if (children === 0) return adults === 1 ? "Solo" : adults === 2 ? "Two travelers" : adults + " adults";
  return adults + (adults === 1 ? " adult, " : " adults, ") + children + (children === 1 ? " child" : " children");
}

export async function run(input: AgentInput<"intake">, ctx: RunCtx): Promise<AgentOutput<"intake">> {
  ctx.note("reading your request");
  let sent = false;
  const early = ctx.early;
  return structuredCall({
    onText: early
      ? (snapshot) => {
          if (sent) return;
          const m = /"ack"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(snapshot);
          if (!m) return;
          sent = true;
          try {
            const text = JSON.parse(`"${m[1]}"`) as string;
            if (text.trim()) early(text);
          } catch {
            // the full answer follows anyway
          }
        }
      : undefined,
    agent: "intake", run: ctx, system: SYSTEM, wire: Wire, maxTokens: 1_500,
    content: userContent({ message: input.prompt, today: input.today, memories: input.memories }),
    toOutput: (compact) => {
      const w = expand(compact, input.prompt);
      const patch: Record<string, unknown> = { rawPrompt: input.prompt };
      // Chips and blockers are written in code so they always read the same way and always match the brief.
      const assumptions: Assumption[] = [];

      // Whatever the model wrote, the destination that leaves here is a clean place name, never a sentence fragment.
      const place = destinationFor(w.destination, clean(w.country) || null);
      const destination = place?.query ?? "";
      if (place) patch.destination = place;

      // Dates and trip length are reconciled here so they can never disagree.
      let start = isIsoDate(w.startDate) && w.startDate.slice(0, 10) >= input.today ? w.startDate.slice(0, 10) : null;
      let end = start && isIsoDate(w.endDate) && w.endDate.slice(0, 10) > start ? w.endDate.slice(0, 10) : null;
      let nights = Number.isFinite(w.nights) && w.nights >= 1 ? Math.min(60, Math.round(w.nights)) : null;
      if (start && end) nights = diffDays(start, end);
      else if (start && nights) end = addDays(start, nights);
      if (!start) end = null;
      const hint = clean(w.dateHint);
      if (start || hint) patch.dates = { start, end, hint: start ? null : hint || null };
      if (nights) patch.nights = nights;

      const children = Math.max(0, Math.round(w.children) || 0);
      const adults = partyOf(input.prompt, Math.max(1, Math.round(w.adults) || 1));
      patch.travelers = { adults, children };
      assumptions.push({ field: "travelers", label: partyLabel(adults, children), confidence: w.travelersStated ? 0.9 : 0.55, source: w.travelersStated ? "stated" : "default" });

      // City and airport are made to agree in code: "Boston Logan" is Boston + BOS, and a code the message never mentions loses to the city it does.
      const airportRaw = clean(w.originAirport).toUpperCase();
      const origin = reconcileOrigin({ city: clean(w.originCity) || null, airport: /^[A-Z]{3}$/.test(airportRaw) ? airportRaw : null }, w.originFrom === "memory" ? null : input.prompt);
      const { city, airport } = origin;
      const hasOrigin = Boolean(city || airport);
      if (hasOrigin) {
        patch.origin = origin;
        const fromMemory = w.originFrom === "memory";
        assumptions.push({ field: "origin", label: "From " + (airport ?? city), confidence: fromMemory ? 0.8 : 0.9, source: fromMemory ? "memory" : "stated" });
      }

      const cap = w.budgetCapUsd > 0 ? Math.round(w.budgetCapUsd) : null;
      // The default cap follows the trip: how far the flight is and what the destination costs, not one number for the world.
      const destCode = clean(w.destinationAirport).toUpperCase();
      const there = AIRPORTS[destCode] ?? (place ? AIRPORTS[locatePlace(place.query)?.airport ?? ""] : undefined) ?? null;
      const here = airport ? AIRPORTS[airport] ?? null : null;
      const where = { km: here && there ? distanceKm(here, there) : null, country: there?.country ?? null, children };
      patch.budget = { level: w.budgetLevel, cap: cap ?? (nights ? defaultCap(nights, adults, w.budgetLevel, where) : null), currency: "USD" };
      const levelLabel = (w.budgetLevel === "low" ? "Low" : w.budgetLevel === "high" ? "High" : "Mid") + " budget";
      assumptions.push(cap
        ? { field: "budget", label: "Under " + dollars(cap), confidence: 0.95, source: "stated" }
        : { field: "budget", label: levelLabel, confidence: w.budgetStated ? 0.85 : 0.5, source: w.budgetStated ? "stated" : "default" });

      if (w.pace !== "unknown") {
        patch.pace = w.pace;
        assumptions.push({ field: "pace", label: w.pace.charAt(0).toUpperCase() + w.pace.slice(1) + " pace", confidence: 0.7, source: "inferred" });
      }
      const interests = list(w.interests);
      if (interests.length) patch.interests = interests;
      const hard = { dietary: list(w.dietary), accessibility: list(w.accessibility), avoid: list(w.avoid), mustDo: list(w.mustDo) };
      if (Object.values(hard).some((v) => v.length)) patch.hard = hard;
      if (clean(w.passportCountry)) patch.passportCountry = clean(w.passportCountry);

      // Only what truly stops research, most important first, never more than two questions.
      const blockers: Blocker[] = [];
      if (!destination) blockers.push("destination");
      if (!start) blockers.push("dates");
      // Flights cannot be researched without a home airport, and nothing sensible can be assumed for it.
      if (!hasOrigin) blockers.push("origin");
      if (!nights && !start) blockers.push("nights");

      return { briefPatch: patch, assumptions, blockers: blockers.slice(0, 2), title: destination ? (nights ? destination + " \u00b7 " + nights + (nights === 1 ? " night" : " nights") : destination + " trip") : "New trip", ack: clean(w.ack) };
    },
  });
}
