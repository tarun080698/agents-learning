import { AIRPORTS, ROUTE_CHECK_PREFIX, candidateModes, detourLimitFor, detourRatio, distanceKm, durationBand, flightFacts, maxStopsFor, modeBand, modeOf, type TravelMode } from "@trip/knowledge";
import type { AgentInput, AgentOutput, FlightData } from "@trip/protocol";
import { z } from "zod";
import { places } from "@trip/tools";
import { agentLoop, userContent, withRunTools, type RunCtx } from "../claude";
import { AgentInputError } from "../errors";
import { addDays, diffDays, isIsoDate, weekdayName } from "../shared/dates";
import { slug } from "../shared/text";
import { fxRateTool } from "../shared/tools";
import { SourceLedger, WireSource } from "../shared/wire";
import { SYSTEM } from "./prompt";
import { applyPoints, modesAllowed, unlocated, vagueStation, withPoints } from "./stations";

const Leg = z.object({
  mode: z.enum(["flight", "train", "coach", "drive", "ferry"]).describe("How this direction is travelled."),
  via: z.array(z.string()), departLocal: z.string(), arriveLocal: z.string(), durationHours: z.number(),
  airline: z.string().describe("The airline for a flight; for a train, coach or ferry the operator and service (\"Amtrak Acela\", \"Eurostar\", \"FlixBus\"); \"\" for a drive."),
  fromStation: z.string().describe("Station, terminal or pier it leaves from, by its full name; \"\" for a flight or a drive."),
  toStation: z.string().describe("Station, terminal or pier it arrives at; \"\" for a flight or a drive."),
});
const Wire = z.object({
  originAirport: z.string().describe("IATA code of the origin airport you priced from: the one given in the input, or the main airport of the origin city when only a city was given."),
  candidates: z.array(z.object({ title: z.string(), summary: z.string(), outbound: Leg, inbound: Leg, priceTotalUsd: z.number(), baggageNote: z.string(), frequencyNote: z.string().describe("For a train, coach or ferry: how often it runs (\"hourly from 06:00 to 21:00\"); \"\" otherwise."), sources: z.array(WireSource) })),
});
type Candidate = AgentOutput<"flight_scout">["candidates"][number];

const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const iata = (codes: string[]) => codes.map((c) => c.trim().toUpperCase()).filter((c) => /^[A-Z]{3}$/.test(c));

/**
 * The carrier as a plain name ("IndiGo 6E-261 (nonstop from Mopa GOX, not GOI)" is "IndiGo"), and the airports the
 * leg really uses: when the remark names another airport within reach of the one planned for and says it is not
 * that one (or says the flight is from or into it), the leg takes the named airport.
 */
export function readCarrier(raw: string, from: string, to: string): { airline: string; from: string; to: string } {
  const remark = [...raw.matchAll(/\(([^)]*)\)/g)].map((m) => m[1] ?? "").join(" ");
  const airline = raw.replace(/\([^)]*\)/g, " ").replace(/\s*[,;:]\s.*$/, " ").replace(/\s+\b(non-?stop|direct|one-?stop|\d\s*stops?|via|from|to|operated by)\b.*$/i, " ")
    .replace(/\s+\b[A-Z0-9]{2}[- ]?\d{2,4}\b/g, " ").replace(/\s+\b[A-Z]{3}\s*[-–>]+\s*[A-Z]{3}\b.*$/, " ").replace(/\s+/g, " ").replace(/[\s,;:·-]+$/, "").trim();
  const near = (a: string, b: string): boolean => { const x = AIRPORTS[a], y = AIRPORTS[b]; return !!x && !!y && a !== b && distanceKm(x, y) <= 120; };
  const named = [...new Set([...remark.matchAll(/\b([A-Z]{3})\b/g)].map((m) => m[1] ?? ""))].filter((c) => AIRPORTS[c]);
  const swap = (planned: string): string => {
    const sibling = named.find((c) => near(c, planned));
    if (!sibling) return planned;
    const denies = new RegExp(`\\bnot\\s+(?:from\\s+|into\\s+|via\\s+)?${planned}\\b`, "i").test(remark);
    const says = new RegExp(`\\b(?:from|into|to|out of|at|via)\\b[^,;)]*\\b${sibling}\\b`, "i").test(remark);
    return denies || says ? sibling : planned;
  };
  return { airline, from: swap(from), to: swap(to) };
}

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
    const mode = modeOf(l);
    if (mode !== "flight") {
      // Train, coach, car or ferry: the mode must be one that serves this pair, and its time believable for it.
      if (!ways.includes(mode)) return `${label}: ${mode} is not a way people travel this route (research ${ways.join(", ")})`;
      const band = modeBand(mode, km, AIRPORTS[entry]?.country ?? null);
      if (l.durationHours !== null && (l.durationHours < band.minHours * 0.9 || l.durationHours > band.maxHours * 1.1)) return `${label}: ${l.durationHours} h by ${mode} is outside ${band.minHours}-${band.maxHours} h for ${Math.round(km)} km`;
      // "Boarding point varies by operator" is not a place a traveler can go to, and nothing can be timed from it.
      if (mode !== "drive" && [l.fromStation, l.toStation].some(vagueStation)) return `${label}: name the real station, terminal or boarding point of this ${mode} (the main one this operator uses), not "varies"`;
      if (mode !== "drive" && (!l.airline || !l.fromStation || !l.toStation)) return `${label}: a ${mode} needs its operator (in "airline") and both station or terminal names`;
      return null;
    }
    if (l.stops > maxStopsFor(km)) return `${label}: ${l.stops} stops on a ${Math.round(km)} km route (at most ${maxStopsFor(km)})`;
    for (const code of l.via) {
      const hub = AIRPORTS[code];
      if (hub && detourRatio(a, hub, b) > detourLimitFor(km)) return `${label}: connecting in ${code} is a detour of ${detourRatio(a, hub, b).toFixed(1)}x the direct distance (limit ${detourLimitFor(km)}x)`;
    }
    const band = durationBand(km, l.stops);
    if (l.durationHours !== null && (l.durationHours > band.max || l.durationHours < band.min)) return `${label}: ${l.durationHours} h is outside ${band.min.toFixed(1)}-${band.max.toFixed(1)} h for ${Math.round(km)} km with ${l.stops} stop(s)`;
    return null;
  };
  const tzOf = (code: string, p: { lat: number; lng: number } | null): number | null => AIRPORTS[code]?.tz ?? (p ? Math.round(p.lng / 15) : null);
  const ms = (local: string): number => Date.parse(`${local}:00Z`);
  /** When both times are given, the duration is what they say (time difference counted), as long as that is believable. */
  const settle = (l: FlightData["outbound"], a: { lat: number; lng: number } | null, b: { lat: number; lng: number } | null): FlightData["outbound"] => {
    const tzA = tzOf(l.from, a), tzB = tzOf(l.to, b);
    if (modeOf(l) !== "flight" || !l.departLocal || !l.arriveLocal || tzA === null || tzB === null || !a || !b) return l;
    const elapsed = (ms(l.arriveLocal) - ms(l.departLocal)) / 3_600_000 - (tzB - tzA);
    const band = durationBand(distanceKm(a, b), l.stops);
    if (elapsed >= band.min - 1 && elapsed <= band.max + 1 && (l.durationHours === null || Math.abs(elapsed - l.durationHours) > 0.15)) return { ...l, durationHours: Math.round(Math.min(band.max, Math.max(band.min, elapsed)) * 10) / 10 };
    return l;
  };
  /** Same date rules as the engine: land on the first day, leave on the last, with times on both directions. */
  const dateProblem = (o: FlightData["outbound"], i: FlightData["outbound"]): string | null => {
    if (!start || !end) return null;
    // A drive leaves when the traveler likes; when it gives no times the day plan assumes a morning start.
    if (modeOf(o) === "drive" && modeOf(i) === "drive" && (!o.departLocal || !i.departLocal)) return null;
    if (!o.departLocal || !o.arriveLocal || !i.departLocal || !i.arriveLocal) return "departLocal and arriveLocal are required for both directions (YYYY-MM-DDTHH:MM, local time)";
    const landed = diffDays(start, o.arriveLocal.slice(0, 10));
    if (landed !== 0 && !(landed === 1 && o.arriveLocal.slice(11, 16) <= "02:00")) return `outbound lands on ${o.arriveLocal.slice(0, 10)} but must land on ${start}; move the departure by ${-landed} day(s)`;
    const left = diffDays(end, i.departLocal.slice(0, 10));
    if (left !== 0 && !(left === 1 && i.departLocal.slice(11, 16) <= "03:00")) return `return departs on ${i.departLocal.slice(0, 10)} but must depart on ${end}`;
    if (o.departLocal > o.arriveLocal && diffDays(o.departLocal.slice(0, 10), o.arriveLocal.slice(0, 10)) < 0) return "outbound arrives before it departs";
    return null;
  };
  // The ways worth researching for this pair, most sensible first (a flight alone when the distance or the sea says so).
  const researched: TravelMode[] = here && there ? candidateModes({ km: distanceKm(here, there), originCountry: AIRPORTS[origin]?.country ?? null, destCountry: AIRPORTS[entry]?.country ?? null, originAirport: origin, destAirport: entry }) : ["flight"];
  // A list from the engine is the traveler's own rule ("we would rather not fly"): only those ways, in that order.
  const only: TravelMode[] | null = input.modes && input.modes.length > 0 ? input.modes : null;
  const ways: TravelMode[] = only ?? researched;
  let varietyAsked = false;
  const cabinOnly = /carry[- ]?on|cabin bag|hand (luggage|baggage)|no checked/i.test(`${brief.rawPrompt} ${brief.hard.mustDo.join(" ")} ${brief.hard.avoid.join(" ")} ${wishes.join(" ")}`);
  ctx.note(`searching ${origin || brief.origin?.city || "home"} to ${entry}${start ? ` around ${start}` : ""}`);

  const leg = (l: z.infer<typeof Leg>, nominalFrom: string, nominalTo: string, frequency = ""): FlightData["outbound"] => {
    if (l.mode !== "flight") {
      // The codes stand for the two cities whatever the mode; the stations say where the journey really starts and ends.
      const depart = LOCAL.test(l.departLocal) ? l.departLocal.slice(0, 16) : null, arrive = LOCAL.test(l.arriveLocal) ? l.arriveLocal.slice(0, 16) : null;
      const operator = l.mode === "drive" ? null : l.airline.replace(/\s+/g, " ").trim() || null;
      return {
        from: nominalFrom, to: nominalTo, stops: 0, via: [], departLocal: depart, arriveLocal: arrive, durationHours: l.durationHours > 0 && l.durationHours < 80 ? Math.round(l.durationHours * 10) / 10 : null,
        airline: operator, mode: l.mode, operator, fromStation: l.fromStation.trim() || null, toStation: l.toStation.trim() || null, frequencyNote: frequency.trim() || null,
        overnight: !!depart && !!arrive && depart.slice(0, 10) < arrive.slice(0, 10) && l.durationHours >= 6,
      };
    }
    // A remark such as "(nonstop from Mopa GOX, not GOI)" says which airport the flight really uses: the leg carries
    // that airport, and the carrier's name is left as a name.
    const { airline, from, to } = readCarrier(l.airline, nominalFrom, nominalTo);
    l = { ...l, airline };
    const via = iata(l.via).filter((c) => c !== from && c !== to);
    return {
      from, to, stops: via.length, via, departLocal: LOCAL.test(l.departLocal) ? l.departLocal.slice(0, 16) : null, arriveLocal: LOCAL.test(l.arriveLocal) ? l.arriveLocal.slice(0, 16) : null,
      durationHours: l.durationHours > 0 && l.durationHours < 80 ? Math.round(l.durationHours * 10) / 10 : null, airline: l.airline.trim() || null,
    };
  };

  const out = await agentLoop({
    agent: "flight_scout", run: ctx, system: SYSTEM, wire: Wire, maxTurns: 5, tools: [fxRateTool], onUrls: (urls) => ledger.addWeb(urls),
    content: userContent({
      originAirport: origin || null, originCity: brief.origin?.city ?? null, arrivalAirport: entry, departureAirport: exit, waysToGetThere: ways, onlyTheseWays: only,
      destination: brief.destination?.query ?? null, firstBase: route.bases[0]?.name ?? null, lastBase: route.bases[route.bases.length - 1]?.name ?? null,
      landOn: start, returnOn: end, landOnWeekday: start ? weekdayName(start) : null, returnOnWeekday: end ? weekdayName(end) : null, nights: brief.nights, travelers: brief.travelers, budgetLevel: brief.budget.level,
      request: brief.rawPrompt, avoid: brief.hard.avoid, mustDo: brief.hard.mustDo,
      utcOffsets: Object.fromEntries([origin, entry, exit].filter((c) => AIRPORTS[c]).map((c) => [c, AIRPORTS[c]!.tz])),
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
        // A train, coach or ferry leg carries where its stations are, so the ride to the stay starts from the real terminal.
        const outbound = withPoints(settle(leg(c.outbound, from, entry, c.frequencyNote), home, there), home, there), inbound = withPoints(settle(leg(c.inbound, exit, from, c.frequencyNote), back, home), back, home);
        const mode: TravelMode = modeOf(outbound);
        const ground = mode !== "flight" || modeOf(inbound) !== "flight";
        if (!modesAllowed(only, outbound, inbound)) {
          problems.push(`"${c.title.trim() || c.summary.trim()}" travels by ${[...new Set([mode, modeOf(inbound)])].join(" and ")}, which may not be offered on this trip: only ${ways.join(", ")}, both directions`);
          continue;
        }
        const problem = legProblem(outbound, home, there, "outbound") ?? legProblem(inbound, back, home, "return") ?? dateProblem(outbound, inbound);
        if (problem) {
          problems.push(`"${c.title.trim() || c.summary.trim()}" ${problem}`);
          continue;
        }
        const vague = mode === "drive" && modeOf(inbound) === "drive" ? undefined : [outbound.airline, inbound.airline].find((a) => !a || /^(varies|various|mixed|multiple|several|any|unknown|cheapest)\b/i.test(a));
        if (vague !== undefined) {
          problems.push(`"${c.title.trim() || c.summary.trim()}" names no airline for one direction; give the carrier that flies it`);
          continue;
        }
        // "Carry-on only" is a question about the fare: an itinerary that does not say what cabin bag it includes has not answered it.
        if (cabinOnly && !ground && !c.baggageNote.trim()) {
          problems.push(`"${c.title.trim() || c.summary.trim()}" has no baggageNote: the traveler flies carry-on only, so say what cabin bag this fare on this airline includes (size or weight) and what it costs if it is extra`);
          continue;
        }
        if (outbound.durationHours === null || inbound.durationHours === null) {
          problems.push(`"${c.title.trim() || c.summary.trim()}" has no durationHours`);
          continue;
        }
        // The card line is written in code so it is short and always matches the data; the reasoning lives in the title and the fare.
        const shape = (l: FlightData["outbound"]): string => (l.stops === 0 ? "Nonstop" : `${l.stops} stop${l.stops === 1 ? "" : "s"} via ${l.via.join(", ")}`);
        const carriers = outbound.airline === inbound.airline ? outbound.airline ?? "" : `${outbound.airline} / ${inbound.airline}`;
        // A flight that uses another airport of the same city says so where the traveler chooses it.
        const other = [outbound.to !== entry ? `into ${outbound.to}` : "", inbound.from !== exit ? `back from ${inbound.from}` : ""].filter(Boolean).join(", ");
        const hrs = outbound.durationHours != null ? ` · ${outbound.durationHours} h` : "";
        const Mode = `${mode[0]?.toUpperCase()}${mode.slice(1)}`;
        const summary = (ground
          ? `${mode === modeOf(inbound) ? Mode : `${Mode} out, ${modeOf(inbound)} back`}${mode === "drive" ? "" : ` · ${carriers}`}${hrs}${outbound.overnight ? " · overnight" : ""}`
          : `${shape(outbound) === shape(inbound) ? shape(outbound) : `${shape(outbound)} out, ${shape(inbound).toLowerCase()} back`} · ${carriers}${other ? ` · ${other}` : ""}`).slice(0, 80);
        const data: FlightData = {
          kind: "flights", summary, outbound, inbound,
          price: { amount: Math.round(c.priceTotalUsd), currency: "USD", basis: "total", freshness: "estimate", checkedAt: ctx.now },
          baggageNote: c.baggageNote.trim() || null,
        };
        let id = `${ground ? mode : "flight"}-${from}-${entry}-${slug([...outbound.via, outbound.airline ?? (ground ? "own-car" : "direct")].join("-")) || "option"}`.toLowerCase();
        for (let n = 2; ids.has(id); n++) id = `${id.replace(/-\d+$/, "")}-${n}`;
        ids.add(id);
        // The label says when it leaves each way, read off the times themselves so it can never contradict them.
        const tod = (local: string | null): string => {
          const h = local ? Number(local.slice(11, 13)) : Number.NaN;
          return Number.isNaN(h) ? "" : h < 5 ? "overnight" : h < 12 ? "morning" : h < 17 ? "afternoon" : h < 21 ? "evening" : "late evening";
        };
        const when = outbound.departLocal && inbound.departLocal ? `, ${tod(outbound.departLocal)} out, ${tod(inbound.departLocal)} back` : "";
        candidates.push({ id, title: `${data.summary}${when}`.slice(0, 90), data, sources });
      }
      const carriers = new Set(candidates.map((c) => `${c.data.outbound.airline}|${c.data.outbound.via.join(",")}`));
      const allLate = candidates.length > 0 && candidates.every((c) => (c.data.outbound.arriveLocal ?? "").slice(11, 16) >= "20:00" || (c.data.outbound.arriveLocal ?? "").slice(11, 16) < "05:00");
      if (!varietyAsked && candidates.length > 0 && (candidates.length < 3 || carriers.size < 2 || allLate) && wishes.length === 0) {
        varietyAsked = true;
        throw new Error(`${candidates.length} usable ${candidates.length === 1 ? "itinerary" : "itineraries"}${carriers.size < 2 ? ", all on one airline and routing" : ""}${allLate ? ", all landing late at night (the traveler loses the first evening and has to check in after dark)" : ""}. Return 3 to 5 that give a real choice: at least two different airlines or connection points${allLate ? ", and at least one that lands before 18:00 local time on the landing day if any airline flies it (leave home earlier if needed)" : ""}. Keep the good ones you already have. If no such alternative really exists on this route, return the same list again.`);
      }
      if (candidates.length === 0 && problems.length > 0) throw new Error(`Every candidate breaks the rules for this route:\n- ${problems.slice(0, 6).join("\n- ")}\nReturn ${only && !only.includes("flight") ? `journeys by ${ways.join(" or ")} only (no flights: the traveler does not fly), with real operators and stations,` : "itineraries a person would actually fly (see routeCheck in the input): the real nonstop or one-stop options"} with their true total duration, local departure and arrival times, landing on ${start ?? "the trip's first day"} and leaving on ${end ?? "its last day"}.`);
      if (candidates.length === 0) throw new Error("No usable candidates: each needs a positive priceTotalUsd and at least one source URL that web_search or web_fetch returned in this run.");
      return { candidates: candidates.slice(0, 6) };
    },
  });
  // Stations the table does not know are looked up once each; a result far from that end of the journey is not taken.
  const missing = unlocated(out.candidates, here, there, back).slice(0, 4);
  if (missing.length === 0) return out;
  const found = new Map<string, { lat: number; lng: number }>();
  await withRunTools(ctx, () => Promise.all(missing.map(async ({ name, near }) => {
    try {
      const spot = (await places.searchText({ query: name, near, radiusM: 50_000, maxResults: 1 }, { signal: ctx.signal }))[0];
      if (spot && distanceKm(near, spot) <= 150) found.set(name, { lat: spot.lat, lng: spot.lng });
    } catch {
      // No position: the transfer from this station is then marked as not confirmed downstream.
    }
  })));
  return { candidates: applyPoints(out.candidates, found) };
}
