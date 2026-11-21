import { AIRPORTS, ROUTE_CHECK_PREFIX, detourLimitFor, detourRatio, distanceKm, durationBand, flightFacts, maxStopsFor } from "@trip/knowledge";
import type { AgentInput, AgentOutput, FlightData } from "@trip/protocol";
import { z } from "zod";
import { agentLoop, userContent, type RunCtx } from "../claude";
import { AgentInputError } from "../errors";
import { addDays, isIsoDate } from "../shared/dates";
import { slug } from "../shared/text";
import { fxRateTool } from "../shared/tools";
import { SourceLedger, WireSource } from "../shared/wire";
import { SYSTEM } from "./prompt";

const Leg = z.object({ via: z.array(z.string()), departLocal: z.string(), arriveLocal: z.string(), durationHours: z.number(), airline: z.string() });
const Wire = z.object({
  originAirport: z.string().describe("IATA code of the origin airport you priced from: the one given in the input, or the main airport of the origin city when only a city was given."),
  candidates: z.array(z.object({ title: z.string(), summary: z.string(), outbound: Leg, inbound: Leg, priceTotalUsd: z.number(), baggageNote: z.string(), sources: z.array(WireSource) })),
});
type Candidate = AgentOutput<"flight_scout">["candidates"][number];

const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const iata = (codes: string[]) => codes.map((c) => c.trim().toUpperCase()).filter((c) => /^[A-Z]{3}$/.test(c));

export async function run(input: AgentInput<"flight_scout">, ctx: RunCtx): Promise<AgentOutput<"flight_scout">> {
  const { brief, route } = input;
  const origin = (brief.origin?.airport ?? "").toUpperCase();
  const entry = route.entryAirport.toUpperCase(), exit = route.exitAirport.toUpperCase();
  const start = isIsoDate(brief.dates.start) ? brief.dates.start : null;
  const end = isIsoDate(brief.dates.end) ? brief.dates.end : start && brief.nights ? addDays(start, brief.nights) : null;
  // Without a home airport or city there is nothing to research; the brief has to be completed first.
  if (!origin && !brief.origin?.city) throw new AgentInputError("flight_scout", "the brief has no origin airport or city");
  const ledger = new SourceLedger(ctx.now);
  // The engine sends route facts and earlier rejections as marked constraint lines; everything else is the traveler's.
  const routeFacts = input.constraints.filter((c) => c.startsWith(ROUTE_CHECK_PREFIX)).map((c) => c.slice(ROUTE_CHECK_PREFIX.length).trim());
  const wishes = input.constraints.filter((c) => !c.startsWith(ROUTE_CHECK_PREFIX));
  const here = AIRPORTS[origin] ?? null;
  const firstBase = route.bases[0], lastBase = route.bases[route.bases.length - 1];
  const there = AIRPORTS[entry] ?? (firstBase ? { lat: firstBase.lat, lng: firstBase.lng } : null);
  const back = AIRPORTS[exit] ?? (lastBase ? { lat: lastBase.lat, lng: lastBase.lng } : null);
  const outFacts = flightFacts(here, there), backFacts = flightFacts(back, here);

  /** The same limits the engine enforces, applied here so a bad answer gets one repair turn instead of a wasted run. */
  const legProblem = (l: FlightData["outbound"], a: { lat: number; lng: number } | null, b: { lat: number; lng: number } | null, label: string): string | null => {
    if (!a || !b) return null;
    const km = distanceKm(a, b);
    if (km < 50) return null;
    if (l.stops > maxStopsFor(km)) return `${label}: ${l.stops} stops on a ${Math.round(km)} km route (at most ${maxStopsFor(km)})`;
    for (const code of l.via) {
      const hub = AIRPORTS[code];
      if (hub && detourRatio(a, hub, b) > detourLimitFor(km)) return `${label}: connecting in ${code} is a detour of ${detourRatio(a, hub, b).toFixed(1)}x the direct distance (limit ${detourLimitFor(km)}x)`;
    }
    const band = durationBand(km, l.stops);
    if (l.durationHours !== null && (l.durationHours > band.max || l.durationHours < band.min)) return `${label}: ${l.durationHours} h is outside ${band.min.toFixed(1)}-${band.max.toFixed(1)} h for ${Math.round(km)} km with ${l.stops} stop(s)`;
    return null;
  };
  ctx.note(`searching ${origin || brief.origin?.city || "home"} to ${entry}${start ? ` around ${start}` : ""}`);

  const leg = (l: z.infer<typeof Leg>, from: string, to: string): FlightData["outbound"] => {
    const via = iata(l.via).filter((c) => c !== from && c !== to);
    return {
      from, to, stops: via.length, via, departLocal: LOCAL.test(l.departLocal) ? l.departLocal.slice(0, 16) : null, arriveLocal: LOCAL.test(l.arriveLocal) ? l.arriveLocal.slice(0, 16) : null,
      durationHours: l.durationHours > 0 && l.durationHours < 80 ? Math.round(l.durationHours * 10) / 10 : null, airline: l.airline.trim() || null,
    };
  };

  return agentLoop({
    agent: "flight_scout", run: ctx, system: SYSTEM, wire: Wire, maxTurns: 5, tools: [fxRateTool], onUrls: (urls) => ledger.addWeb(urls),
    content: userContent({
      originAirport: origin || null, originCity: brief.origin?.city ?? null, arrivalAirport: entry, departureAirport: exit,
      destination: brief.destination?.query ?? null, firstBase: route.bases[0]?.name ?? null, lastBase: route.bases[route.bases.length - 1]?.name ?? null,
      tripStart: start, tripEnd: end, dateHint: brief.dates.hint, nights: brief.nights, travelers: brief.travelers, budgetLevel: brief.budget.level,
      routeCheck: {
        outbound: outFacts ? { greatCircleKm: outFacts.km, expectedNonstopHours: outFacts.nonstopHours, minHours: outFacts.minHours, maxHoursByStops: outFacts.maxHoursByStops, maxStops: outFacts.maxStops, maxDetour: outFacts.detourLimit } : null,
        inbound: backFacts ? { greatCircleKm: backFacts.km, expectedNonstopHours: backFacts.nonstopHours, minHours: backFacts.minHours, maxHoursByStops: backFacts.maxHoursByStops, maxStops: backFacts.maxStops, maxDetour: backFacts.detourLimit } : null,
      },
      routeFacts, constraints: wishes,
    }),
    toOutput: (w) => {
      const resolved = w.originAirport.trim().toUpperCase();
      const from = origin || (/^[A-Z]{3}$/.test(resolved) ? resolved : "");
      if (!from) throw new Error("originAirport must be the IATA code of the airport you priced from.");
      const candidates: Candidate[] = [];
      const ids = new Set<string>();
      const problems: string[] = [];
      const home = AIRPORTS[from] ?? here;
      for (const c of w.candidates) {
        const sources = ledger.stamp(c.sources, { strict: ledger.sawWebResults });
        if (sources.length === 0 || !(c.priceTotalUsd > 0)) continue;
        const outbound = leg(c.outbound, from, entry), inbound = leg(c.inbound, exit, from);
        const problem = legProblem(outbound, home, there, "outbound") ?? legProblem(inbound, back, home, "return");
        if (problem) {
          problems.push(`"${c.title.trim() || c.summary.trim()}" ${problem}`);
          continue;
        }
        const data: FlightData = {
          kind: "flights", summary: c.summary.trim(), outbound, inbound,
          price: { amount: Math.round(c.priceTotalUsd), currency: "USD", basis: "total", freshness: "estimate", checkedAt: ctx.now },
          baggageNote: c.baggageNote.trim() || null,
        };
        let id = `flight-${from}-${entry}-${slug([...outbound.via, outbound.airline ?? "direct"].join("-")) || "option"}`.toLowerCase();
        for (let n = 2; ids.has(id); n++) id = `${id.replace(/-\d+$/, "")}-${n}`;
        ids.add(id);
        candidates.push({ id, title: c.title.trim() || data.summary, data, sources });
      }
      if (candidates.length === 0 && problems.length > 0) throw new Error(`Every candidate breaks the sanity rules for this route:\n- ${problems.slice(0, 6).join("\n- ")}\nReturn itineraries a person would actually fly (see routeCheck in the input): the real nonstop or one-stop options with their true total duration.`);
      if (candidates.length === 0) throw new Error("No usable candidates: each needs a positive priceTotalUsd and at least one source URL that web_search or web_fetch returned in this run.");
      return { candidates: candidates.slice(0, 6) };
    },
  });
}
