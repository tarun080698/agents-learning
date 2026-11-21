import type { AgentInput, AgentOutput, Assumption, Blocker } from "@trip/protocol";
import { z } from "zod";
import { structuredCall, userContent, type RunCtx } from "../claude";
import { defaultCap } from "../shared/brief";
import { addDays, diffDays, isIsoDate } from "../shared/dates";
import { AIRPORTS, distanceKm, locatePlace, reconcileOrigin } from "@trip/knowledge";
import { destinationFor } from "./places";
import { SYSTEM } from "./prompt";

/** Kept small on purpose: this call gates the first reply, and its latency is mostly output tokens. */
const Wire = z.object({
  destination: z.string(), country: z.string(), destinationAirport: z.string(), originCity: z.string(), originAirport: z.string(), originFrom: z.enum(["message", "memory", "none"]),
  startDate: z.string(), endDate: z.string(), dateHint: z.string(), nights: z.number(),
  adults: z.number(), children: z.number(), travelersStated: z.boolean(),
  budgetLevel: z.enum(["low", "mid", "high"]), budgetCapUsd: z.number(), budgetStated: z.boolean(),
  pace: z.enum(["relaxed", "moderate", "packed", "unknown"]),
  interests: z.array(z.string()), dietary: z.array(z.string()), accessibility: z.array(z.string()), avoid: z.array(z.string()), mustDo: z.array(z.string()),
  passportCountry: z.string(), title: z.string(), ack: z.string(),
});

const clean = (s: string) => s.trim();
const list = (items: string[]) => [...new Set(items.map((s) => s.trim().toLowerCase()).filter(Boolean))];
const dollars = (n: number) => "$" + n.toLocaleString("en-US");

function partyLabel(adults: number, children: number): string {
  if (children === 0) return adults === 1 ? "Solo" : adults === 2 ? "Two travelers" : adults + " adults";
  return adults + (adults === 1 ? " adult, " : " adults, ") + children + (children === 1 ? " child" : " children");
}

export async function run(input: AgentInput<"intake">, ctx: RunCtx): Promise<AgentOutput<"intake">> {
  ctx.note("reading your request");
  return structuredCall({
    agent: "intake", run: ctx, system: SYSTEM, wire: Wire, maxTokens: 4_000,
    content: userContent({ message: input.prompt, today: input.today, memories: input.memories }),
    toOutput: (w) => {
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

      const adults = Math.max(1, Math.round(w.adults) || 1), children = Math.max(0, Math.round(w.children) || 0);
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

      return { briefPatch: patch, assumptions, blockers: blockers.slice(0, 2), title: clean(w.title) || (destination ? destination + " trip" : "New trip"), ack: clean(w.ack) };
    },
  });
}
