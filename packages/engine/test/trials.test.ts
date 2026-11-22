import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { fitToWay, travelWish, travelWishOf, wayMismatches } from "@trip/knowledge";
import type { Activity, Brief, DayPlan, DiningCandidate, DiningPick, Finding, FlightData, RouteData, StayData } from "@trip/protocol";
import { haversineKm } from "../src/algos/geo";
import { tablesFor, unreachableMeals } from "../src/algos/meals";
import { GENTLE_ARRIVAL_CAP, PACE_MAX_STOPS, includesMeal, solveDaysWith } from "../src/algos/solver";
import { carryOut, exactFindings, findDate, findDayIndex, opFails, requestedOps, statedHops } from "../src/days";
import { faultsOf, tripFaults } from "../src/faults";
import { checkFlight, flightCheckContext, modesFor, screenFlights } from "../src/flights";
import { locateTerminal, terminalTransferMin } from "../src/journey";
import { dayNumbering, describeOps, readOps } from "../src/refine";
import { heldSeverity } from "../src/results";
import type { SolverHints } from "../src/state";

/**
 * The nine trips of the 21 November trial run, each defect reproduced from the trip's own stored data (trimmed
 * copies under fixtures/trials: the brief, the route, the journey, the stays, the activity pool, the plan the
 * traveler was shown, the Critic's findings, the request they made, the plan they got). Every test here failed
 * on the code that planned those trips.
 */
interface Trial {
  brief: Brief; route: RouteData; flights: FlightData | null; stays: StayData[]; activities: Activity[];
  accepted: { id: string; title: string; detail: string; baseId: string; suggestedDayIndex: number; bestTime: Activity["bestTime"]; durationMin: number; location: { lat: number; lng: number } | null; openHours: { open: string; close: string } | null }[];
  firstPlan: DayPlan[]; finalPlan: DayPlan[]; /** The plan as the trial handed it over (the dossier, tables named on it). */ handedOver: DayPlan[]; criticDays: Finding[][]; criticFinal: Finding[][]; refines: string[];
  logistics: { id: string; category: string; title: string; detail: string; choice: string | null }[];
  picks: DiningPick[]; pool?: DiningCandidate[]; transfers: Record<string, number>;
  flightCandidates?: { id: string; title: string; data: FlightData }[][]; strategistRoutes?: RouteData[];
}
const here = dirname(fileURLToPath(import.meta.url));
const trial = (name: string): Trial => JSON.parse(readFileSync(join(here, "fixtures", "trials", `${name}.json`), "utf8")) as Trial;
const stops = (d: DayPlan | undefined): string[] => (d ? d.items.filter((i) => i.type === "activity" || i.type === "anchor").map((i) => i.title) : []);
const min = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** The activity pool as the engine builds it: the curated pool plus the finds the traveler added. */
function poolOf(t: Trial): Activity[] {
  const extra = t.accepted.filter((d) => !t.activities.some((a) => a.id === d.id)).map((d) => ({
    id: d.id, baseId: d.baseId, placeId: null, name: d.title, blurb: d.detail, lat: d.location?.lat ?? 0, lng: d.location?.lng ?? 0, durationMin: d.durationMin, bestTime: d.bestTime, openDays: null,
    openHours: d.openHours ?? null, price: null, needsBooking: false, priority: 1, energy: 0.3, indoor: false, photos: [], traitTags: {}, sources: [],
  }));
  return [...t.activities, ...extra];
}

/** The solver called the way days.ts calls it, with a refine's hints on top. */
function solveTrial(t: Trial, h: Partial<SolverHints> = {}, o: { stay?: DayPlan[]; terminals?: boolean } = {}): DayPlan[] {
  const acts = poolOf(t);
  const brief = t.brief;
  const start = brief.dates.start ?? "";
  const dated = t.accepted.map((d) => ({ d, on: findDayIndex(d, brief.dates.start, brief.dates.end) })).filter((x): x is { d: Trial["accepted"][number]; on: number } => x.on !== null);
  const loose = new Set([...Object.keys(h.maxStops ?? {}), ...Object.keys(h.energyBudgetByDay ?? {})].map(Number));
  const gone = new Set(h.drop ?? []);
  const stay = (o.stay ?? []).flatMap((d) => (loose.has(d.index) ? [] : d.items.flatMap((i) => (i.activityId && !gone.has(i.activityId) && !(h.pin ?? []).some((p) => p.activityId === i.activityId) ? [{ activityId: i.activityId, dayIndex: d.index }] : []))));
  const first = t.route.bases[0], last = t.route.bases[t.route.bases.length - 1];
  const term = (leg: FlightData["outbound"] | undefined, end: "to" | "from", base: typeof first): { name: string; transferMin: number; confirmed: boolean; km: number | null } | null => {
    if (!leg || !base || (leg.mode ?? "flight") === "flight" || leg.mode === "drive") return null;
    const name = (end === "to" ? leg.toStation : leg.fromStation) ?? "";
    const at = locateTerminal(name, end === "to" ? leg.toPoint : leg.fromPoint, base, acts);
    const home = t.stays.find((x) => x.baseId === base.id) ?? base;
    return { name, transferMin: at ? terminalTransferMin(at, home) : 30, confirmed: !!at, km: at ? haversineKm(at, home) : null };
  };
  const solved = solveDaysWith({
    startDate: start, route: t.route, flights: t.flights, stays: t.stays, activities: acts,
    anchors: t.accepted.map((d) => ({ activityId: d.id, dayIndex: dated.find((x) => x.d.id === d.id)?.on ?? d.suggestedDayIndex })),
    pace: brief.pace ?? "moderate",
    energyBudgetByDay: Object.fromEntries(Object.entries(h.energyBudgetByDay ?? {}).map(([k, v]) => [Number(k), v])),
    drop: [...gone, ...(o.stay ? acts.filter((a) => !o.stay?.some((d) => d.items.some((i) => i.activityId === a.id)) && !(h.pin ?? []).some((p) => p.activityId === a.id)).map((a) => a.id) : [])],
    pin: [...stay, ...(h.pin ?? [])],
    airportTransferMin: { arrival: first ? t.transfers[`in:${(t.flights?.outbound.to ?? t.route.entryAirport).toUpperCase()}:${first.id}`] ?? null : null, departure: last ? t.transfers[`out:${(t.flights?.inbound.from ?? t.route.exitAirport).toUpperCase()}:${last.id}`] ?? null : null },
    ...({
      maxStopsByDay: Object.fromEntries(Object.entries(h.maxStops ?? {}).map(([k, v]) => [Number(k), v])),
      partySize: brief.travelers.adults + brief.travelers.children,
      ...(/slow morning/i.test(brief.rawPrompt) ? { dayStartMin: 600 } : brief.travelers.children > 0 || brief.pace === "relaxed" ? { dayStartMin: 540 } : {}),
      terminals: t.flights && o.terminals !== false ? { in: term(t.flights.outbound, "to", first), out: term(t.flights.inbound, "from", last) } : {},
      gentleArrival: brief.travelers.children > 0 || brief.pace === "relaxed",
      fixedDays: dated.map((x) => x.d.id),
      hopMinutes: statedHops(t.route),
    } as object),
  }, {});
  return solved.days.map((d) => ({ ...d, items: d.items.filter((i) => !i.activityId || !gone.has(i.activityId)) }));
}

describe("1. a change asked of the days is carried out, at its first choice or an alternative, or it is said", () => {
  it("chicago: 'remove Willis Tower from day 2 or move it to day 1' removes it when day 1 has no room (it stayed on day 2)", () => {
    const t = trial("chicago");
    const acts = poolOf(t);
    const text = t.refines[0] ?? "";
    expect(text).toContain("Remove the Willis Tower visit from day 2 or move it to day 1");
    // The words become operations with the alternative kept in order.
    const ops = requestedOps(text, t.firstPlan, acts);
    expect(describeOps(ops, acts)).toContain("Remove Willis Tower from day 2, or move it to day 1");
    const willis = ops.find((o) => o.op === "remove");
    expect(willis?.or?.[0]).toMatchObject({ op: "move", toDayIndex: 0 });
    // The plan the trial ended with still had it on day 2: both alternatives fail on it.
    expect(stops(t.finalPlan[1])).toContain("Willis Tower");
    expect([willis as NonNullable<typeof willis>, ...(willis?.or ?? [])].map((a) => opFails(a, t.firstPlan, t.finalPlan, acts)).every((r) => r !== null)).toBe(true);
    // Carried out now: the first alternative that holds is taken, and Willis Tower is not on day 2.
    const run = carryOut(ops, t.firstPlan, acts, (h) => solveTrial(t, h, { stay: t.firstPlan }));
    expect(run.unmet).toEqual([]);
    expect(stops(run.days[1])).not.toContain("Willis Tower");
    const on = run.days.find((d) => stops(d).includes("Willis Tower"));
    expect(on === undefined || on.index === 0).toBe(true);
  });

  it("chicago: the Critic's prose fix becomes one exact, canonical instruction with its operations", () => {
    const t = trial("chicago");
    const exact = exactFindings(t.criticDays[0] ?? [], t.firstPlan, poolOf(t));
    const fix = exact.find((f) => /Willis/.test(f.fix?.instruction ?? ""))?.fix;
    expect(fix?.instruction).toBe("Remove Willis Tower from day 2, or move it to day 1");
    expect(fix?.ops?.[0]).toMatchObject({ op: "remove", dayIndex: 1 });
    // Reading the canonical sentence back gives the same operations: what the button says is what it does.
    expect(describeOps(readOps(fix?.instruction ?? "", t.firstPlan, poolOf(t)), poolOf(t))).toBe(fix?.instruction);
  });

  it("awkward and bali: a Critic that counted days from zero is read as it meant (day 1 was the second day)", () => {
    const awk = trial("awkward");
    const all = (f: Finding[]): string => f.map((x) => `${x.title}. ${x.detail}. ${x.fix?.instruction ?? ""}`).join("\n");
    expect(dayNumbering(all(awk.criticDays[0] ?? []), awk.firstPlan, poolOf(awk))).toBe(0);
    const exact = exactFindings(awk.criticDays[0] ?? [], awk.firstPlan, poolOf(awk));
    // "Make day 1 lighter ... to day 0 or day 2" was about 12 December, the second day: every button now says day 2.
    const fixes = exact.flatMap((f) => (f.fix ? [f.fix.instruction] : []));
    expect(fixes.join("; ")).toContain("Make day 2 lighter");
    expect(fixes.join("; ")).not.toMatch(/day 0\b/);
    expect(exact.flatMap((f) => f.fix?.ops ?? []).filter((o) => o.op === "lighten").every((o) => o.dayIndex === 1)).toBe(true);
    expect(exact.map((f) => f.title).join(" ")).not.toMatch(/\bDay 0\b/);
    const bali = trial("bali");
    expect(dayNumbering(all(bali.criticDays[0] ?? []), bali.firstPlan, poolOf(bali))).toBe(0);
    expect(exactFindings(bali.criticDays[0] ?? [], bali.firstPlan, poolOf(bali)).flatMap((f) => (f.fix ? [f.fix.instruction] : []))).toEqual(["Make day 3 lighter", "Make day 7 lighter", "Make day 5 lighter"]);
    // Chicago and Goa counted from one, and are left as they are.
    for (const name of ["chicago", "goa"]) { const t = trial(name); expect(dayNumbering(all(t.criticDays[0] ?? []), t.firstPlan, poolOf(t)), name).toBe(1); }
  });

  it("awkward: the day that was meant gets lighter, and nothing unasked lands on it", () => {
    const t = trial("awkward");
    const acts = poolOf(t);
    const exact = exactFindings(t.criticDays[0] ?? [], t.firstPlan, acts);
    const ops = requestedOps("", t.firstPlan, acts, null, exact.flatMap((f) => f.fix?.ops ?? []));
    const before = stops(t.firstPlan[1]).length;
    const run = carryOut(ops, t.firstPlan, acts, (h) => solveTrial(t, h, { stay: t.firstPlan }));
    expect(run.unmet).toEqual([]);
    expect(stops(run.days[1]).length).toBeLessThan(before);
    // The plan the trial ended with had four major stops plus Gràcia on that day.
    expect(stops(t.finalPlan[1]).length).toBeGreaterThanOrEqual(4);
  });

  it("goa: 'make day 2 lighter' does not pile its stops onto day 3 (which ended with six)", () => {
    const t = trial("goa");
    const acts = poolOf(t);
    expect(stops(t.finalPlan[2]).length).toBe(6); // what the trial handed over
    const ops = requestedOps(t.refines[0] ?? "", t.firstPlan, acts);
    expect(describeOps(ops, acts)).toBe("Make day 2 lighter; Remove Vagator Beach Sunset Point from day 3");
    const run = carryOut(ops, t.firstPlan, acts, (h) => solveTrial(t, h, { stay: t.firstPlan }));
    expect(run.unmet).toEqual([]);
    expect(stops(run.days[1]).length).toBeLessThan(stops(t.firstPlan[1]).length);
    expect(run.days.flatMap((d) => stops(d))).not.toContain("Vagator Beach Sunset Point");
    for (const d of run.days) expect(stops(d).length, `day ${d.index + 1}`).toBeLessThanOrEqual(PACE_MAX_STOPS.moderate);
    // Stops that were not touched stay on the day they were on.
    for (const name of stops(t.firstPlan[2]).filter((n) => n !== "Vagator Beach Sunset Point")) expect(stops(run.days[2])).toContain(name);
  });

  it("what cannot be done is kept with its reason instead of being passed over", () => {
    const t = trial("chicago");
    const acts = poolOf(t);
    // Without the alternative: day 1 is the day of landing and is full, so the move is not made and says why.
    const run = carryOut(readOps("Move Willis Tower to day 1", t.firstPlan, acts), t.firstPlan, acts, (h) => solveTrial(t, h, { stay: t.firstPlan }));
    if (stops(run.days[0]).includes("Willis Tower")) expect(run.unmet).toEqual([]);
    else {
      expect(run.unmet).toHaveLength(1);
      expect(run.unmet[0]?.asked).toBe("Move Willis Tower to day 1");
      expect(run.unmet[0]?.reason).toMatch(/Willis Tower could not go on day 1/);
      // And the plan is as it was for that stop: never half-applied.
      expect(stops(run.days[1])).toContain("Willis Tower");
    }
  });
});

describe("2. one way in and out, and everything written for it", () => {
  it("goa-family: 'we would rather not fly' removes flights from what may be offered, and a train both ways passes", () => {
    const t = trial("goa-family-ground");
    expect(travelWish(t.brief).noFly).toBe(true);
    expect(travelWishOf("Mumbai to Goa by overnight train or bus, with no flight legs")).toMatchObject({ noFly: true });
    expect(travelWishOf("I hate early flights and I only want carry-on").noFly).toBe(false);
    expect(travelWishOf("New York to Boston for a weekend in April, the two of us, no car").noFly).toBe(false);
    // The strategist's route as stored: exit "MAO" is a station code, not an airport the engine knows.
    const stored = (t.strategistRoutes ?? []).find((r) => r.exitAirport === "MAO") ?? t.route;
    const ctx = flightCheckContext(t.brief, stored);
    expect(modesFor(ctx)).not.toContain("flight");
    expect(modesFor(ctx)).toContain("train");
    // Six rounds of the Flight Scout were thrown out whole ("Return is by train, which is not a way anyone travels
    // the 409 km between BOM and MAO"); the same answers now pass, first time.
    const rounds = t.flightCandidates ?? [];
    expect(rounds.length).toBe(6);
    const first = screenFlights(rounds[0] ?? [], { ...ctx, requireTimes: true });
    expect(first.kept.map((c) => c.data.outbound.mode)).toContain("train");
    expect(first.rejected.flatMap((r) => r.reasons).join(" ")).not.toMatch(/not a way anyone travels/);
    // A flight is never offered to this traveler, however sound.
    const plane: FlightData = { kind: "flights", summary: "Nonstop", outbound: { from: "BOM", to: "GOI", stops: 0, via: [], departLocal: "2027-01-15T08:00", arriveLocal: "2027-01-15T09:15", durationHours: 1.25, airline: "IndiGo" }, inbound: { from: "GOI", to: "BOM", stops: 0, via: [], departLocal: "2027-01-19T18:00", arriveLocal: "2027-01-19T19:15", durationHours: 1.25, airline: "IndiGo" }, price: { amount: 320, currency: "USD", basis: "total", freshness: "estimate", checkedAt: "2026-11-21T00:00:00Z" }, baggageNote: null };
    expect(checkFlight(plane, ctx)).toEqual({ ok: false, reasons: ["You asked not to fly, and this option is a flight."] });
  });

  it("goa: Thivim station is 20 km from Candolim, and the transfer says so (it said 13 minutes)", () => {
    const t = trial("goa");
    const stayAt = t.stays[0] as StayData;
    expect(t.finalPlan[0]?.items.find((i) => i.id === "d0-transfer")?.note).toMatch(/About 13 min from Thivim railway station/);
    const at = locateTerminal("Thivim railway station", null, t.route.bases[0] ?? null);
    expect(at).not.toBeNull();
    expect(haversineKm(at as { lat: number; lng: number }, stayAt)).toBeGreaterThan(12);
    const days = solveTrial(t);
    const inbound = days[0]?.items.find((i) => i.id === "d0-transfer");
    expect(min(inbound?.end ?? "00:00") - min(inbound?.start ?? "00:00")).toBeGreaterThanOrEqual(35);
    expect(inbound?.note).toMatch(/from Thivim railway station by taxi or a pre-booked car/);
    const out = days[days.length - 1]?.items.find((i) => i.id.endsWith("-to-airport"));
    expect(out?.title).toBe("Go to Thivim railway station");
    expect(min(out?.end ?? "00:00") - min(out?.start ?? "00:00")).toBeGreaterThanOrEqual(35);
    // The train leaves at 10:08: the traveler is at the station in time, with the real ride behind them.
    expect(min(out?.end ?? "23:59")).toBeLessThanOrEqual(10 * 60 + 8 - 20);
    // A station nobody can locate is said to be unconfirmed, never given a confident number.
    const unknown = solveDaysWith({ startDate: t.brief.dates.start ?? "", route: t.route, flights: t.flights, stays: t.stays, activities: [], anchors: [], pace: "moderate", ...({ terminals: { in: { name: "Some halt", transferMin: 30, confirmed: false, km: null }, out: null } } as object) }, {});
    expect(unknown.days[0]?.items.find((i) => i.id === "d0-transfer")?.note).toMatch(/Transfer time from Some halt not confirmed/);
  });

  it("boston and goa: a checklist written for a flight is caught on a journey by train, and fitted to it", () => {
    for (const name of ["boston-train", "goa", "goa-family-ground"]) {
      const t = trial(name);
      const facts = { modes: ["train" as const], terminals: [t.flights?.outbound.toStation ?? "Madgaon Junction"], airports: [t.route.entryAirport, t.route.exitAirport] };
      const wrong = t.logistics.flatMap((i) => wayMismatches(i, facts));
      expect(wrong.length, name).toBeGreaterThan(0);
      const fit = fitToWay(t.logistics, facts);
      expect(fit.removed.length, name).toBeGreaterThan(0);
      expect(fit.items.flatMap((i) => wayMismatches(i, facts)), name).toEqual([]);
    }
    // A flight trip's checklist is left alone.
    const chi = trial("chicago");
    expect(fitToWay(chi.logistics, { modes: ["flight"], terminals: [], airports: [] }).removed).toEqual([]);
  });

  it("the day plan names the station of the journey that was chosen, and the fault check holds it to that", () => {
    const t = trial("boston-train");
    const days = solveTrial(t);
    expect(days[0]?.items[0]?.title).toBe("Arrive at Boston South Station");
    expect(faultsOf(days, t.flights, { start: t.brief.dates.start, end: t.brief.dates.end }, false)).toEqual([]);
    const wrong = days.map((d) => ({ ...d, items: d.items.map((i) => (i.type === "arrival" ? { ...i, title: "Arrive at BOS" } : i)) }));
    expect(faultsOf(wrong, t.flights, { start: t.brief.dates.start, end: t.brief.dates.end }, false).map((f) => f.id)).toEqual(["code:airports"]);
  });

  it("with nothing chosen and no flying allowed, the plan names no airport", () => {
    const t = trial("goa-family-ground");
    const days = solveDaysWith({ startDate: t.brief.dates.start ?? "", route: t.route, flights: null, stays: t.stays, activities: poolOf(t), anchors: [], pace: "moderate", ...({ wayOpen: true, gentleArrival: true } as object) }, {}).days;
    expect(days[0]?.items[0]?.title).toBe("Arrive in Candolim");
    expect(days[days.length - 1]?.items.map((i) => i.title).join(" | ")).not.toMatch(/airport|GOI|MAO/);
    // The plan the trial handed over flew in and out of airports for a family that asked not to fly.
    expect(t.finalPlan[0]?.items[0]?.title).toBe("Arrive at GOI");
  });
});

describe("3. meals in the order a person eats them", () => {
  it("bali: after the ride back to the stay, dinner is near the stay (it was at the far sight)", () => {
    const t = trial("bali");
    const before = unreachableMeals(t.handedOver);
    expect(before.map((m) => `${m.dayIndex}:${m.title}`)).toEqual(["4:Dinner · Natys Restaurant Tanah Lot", "5:Dinner · Tsavo Lion Restaurant"]);
    expect(before.every((m) => /^Ride back to /.test(m.from))).toBe(true);
    // Read today, the same stored plan and the same stored tables: the far tables are dropped and the meals matched again near the stay.
    const bare = t.finalPlan.map((d) => ({ ...d, items: d.items.map((i) => (i.type === "meal" ? { ...i, title: i.title.split("·")[0]?.trim() ?? i.title, placeId: null, lat: null, lng: null } : i)) }));
    const tables = tablesFor(bare, t.picks, { pool: t.pool ?? [], budget: "mid", dietary: [], people: 4, tier: "low", now: "2026-11-21T00:00:00Z" });
    const stayAt = t.stays[0] as StayData;
    for (const day of [4, 5]) {
      const dinner = tables.find((p) => p.dayIndex === day && p.meal === "dinner");
      expect(dinner, `day ${day + 1}`).toBeDefined();
      expect(haversineKm({ lat: dinner?.lat ?? 0, lng: dinner?.lng ?? 0 }, stayAt), `day ${day + 1} ${dinner?.name}`).toBeLessThan(6);
    }
    expect(tables.map((p) => p.name)).not.toContain("Natys Restaurant Tanah Lot");
  });

  it("the solver's ride back ends at the stay, so the meal after it is matched from there", () => {
    const t = trial("bali");
    const days = solveTrial(t);
    const back = days.flatMap((d) => d.items).filter((i) => /^Ride back to /.test(i.title));
    expect(back.length).toBeGreaterThan(0);
    const stayAt = t.stays[0] as StayData;
    for (const r of back) expect(haversineKm({ lat: r.lat ?? 0, lng: r.lng ?? 0 }, stayAt)).toBeLessThan(0.05);
  });

  it("vietnam: a cooking class whose own words say you cook lunch is the lunch, and the plan says so", () => {
    const t = trial("vietnam");
    const cls = t.activities.find((a) => /cooking class/i.test(a.name)) as Activity;
    expect(cls.description ?? cls.blurb).toMatch(/cook a lunch/);
    expect(includesMeal(cls)).toBe(true);
    // A class that says nothing of eating is not a meal: lunch is planned after it.
    expect(includesMeal({ name: "Tra Que cooking class", blurb: "Learn knife skills with a village family.", description: null })).toBe(false);
    const days = solveTrial(t);
    const day = days.find((d) => d.items.some((i) => i.activityId === cls.id));
    const item = day?.items.find((i) => i.activityId === cls.id);
    if (!day?.items.some((i) => i.type === "meal" && /^Lunch/.test(i.title))) expect(item?.note).toContain("Lunch is part of the class.");
    // The plan the trial handed over had neither a lunch nor a word about it.
    const was = t.finalPlan.find((d) => d.items.some((i) => i.activityId === cls.id));
    expect(was?.items.some((i) => i.type === "meal" && /^Lunch/.test(i.title))).toBe(false);
    expect(was?.items.find((i) => i.activityId === cls.id)?.note ?? "").not.toMatch(/Lunch is part of/);
  });

  it("japan: a four-hour ride to the airport through lunch has lunch on the way", () => {
    const t = trial("japan");
    const lastWas = t.finalPlan[t.finalPlan.length - 1] as DayPlan;
    expect(lastWas.items.filter((i) => i.type === "meal").map((i) => i.title)).toEqual(["Breakfast"]);
    const days = solveTrial(t);
    const last = days[days.length - 1] as DayPlan;
    const ride = last.items.find((i) => i.id.endsWith("-to-airport"));
    const lunch = last.items.find((i) => i.type === "meal" && /^Lunch/.test(i.title));
    expect(min(ride?.end ?? "0:0") - min(ride?.start ?? "0:0")).toBeGreaterThanOrEqual(180);
    expect(lunch?.title).toBe("Lunch on the way");
    expect(min(lunch?.start ?? "00:00")).toBeGreaterThanOrEqual(12 * 60);
    // It sits inside the ride it is eaten on: that is not an overlap.
    expect(faultsOf(days, t.flights, { start: t.brief.dates.start, end: t.brief.dates.end }, false).map((f) => f.id)).not.toContain("code:overlap");
  });

  it("one meal in ten left as 'your pick' is a fault of the plan until dining has been looked at again", () => {
    const t = trial("goa");
    const fl = t.flights;
    const dates = { start: t.brief.dates.start, end: t.brief.dates.end };
    expect(t.handedOver.flatMap((d) => d.items).filter((i) => /your pick/.test(i.title)).map((i) => i.title)).toEqual(["Dinner near Vagator Beach: your pick"]);
    const open = faultsOf(t.handedOver, fl, dates, true).find((f) => f.id === "code:open-meal");
    expect(open?.severity).toBe("blocker");
    expect(open?.fix?.instruction).toMatch(/Find a table for the day 2 dinner/);
    expect(faultsOf(t.handedOver, fl, dates, true, { lookedAgain: true }).find((f) => f.id === "code:open-meal")?.severity).toBe("warning");
  });
});

describe("4. the day of arriving", () => {
  it("bali: a family that asked for easy gets check-in, a meal and one short easy stop at most", () => {
    const t = trial("bali");
    const was = t.finalPlan[0] as DayPlan;
    expect(stops(was)).toEqual(["Escape Room SOS from the Deep", "Taman Inspirasi Mertasari"]);
    const asked = new Set<string>();
    const fault = tripFaults(t.finalPlan, { bases: t.route.bases, gentle: true, journeyHours: t.flights?.outbound.durationHours ?? null, slowMornings: false, asked, dated: [], hops: {} }).find((f) => f.id === "code:arrival-day");
    expect(fault?.severity).toBe("blocker");
    expect(fault?.fix?.ops).toEqual([{ op: "lighten", target: null, with: null, dayIndex: 0 }]);
    const days = solveTrial(t);
    const first = days[0] as DayPlan;
    const mine = first.items.filter((i) => i.type === "activity" || i.type === "anchor");
    expect(mine.length).toBeLessThanOrEqual(GENTLE_ARRIVAL_CAP.stops);
    for (const i of mine) expect(min(i.end) - min(i.start)).toBeLessThanOrEqual(GENTLE_ARRIVAL_CAP.minutes);
    expect(first.items.some((i) => i.type === "meal")).toBe(true);
    expect(tripFaults(days, { bases: t.route.bases, gentle: true, journeyHours: t.flights?.outbound.durationHours ?? null, slowMornings: false, asked, dated: [], hops: {} }).map((f) => f.id)).not.toContain("code:arrival-day");
  });

  it("lisbon: landing at dawn with slow mornings asked for, the morning is said to be for bags, breakfast and rest", () => {
    const t = trial("lisbon");
    const days = solveTrial(t);
    const first = days[0] as DayPlan;
    const arrival = first.items.find((i) => i.type === "arrival");
    expect(arrival?.start).toBe("05:35");
    const settle = first.items.find((i) => i.id === "d0-settle");
    expect(settle?.type).toBe("free");
    expect(settle?.title).toBe("Bags down, breakfast and a slow start");
    const optional = first.items.filter((i) => i.type === "activity");
    for (const i of optional) expect(min(i.start)).toBeGreaterThanOrEqual(Math.max(600, min(arrival?.start ?? "00:00") + 150));
    expect(tripFaults(days, { bases: t.route.bases, gentle: true, journeyHours: 6.5, slowMornings: true, asked: new Set(), dated: [], hops: {} }).map((f) => f.id)).not.toContain("code:arrival-day");
  });
});

describe("5. a find that happens on one date", () => {
  it("reads the date from the find's own words, and leaves a weekly thing undated", () => {
    const b = trial("boston-train");
    expect(findDate(b.accepted[0] as Trial["accepted"][number], b.brief.dates.start, b.brief.dates.end)).toBe("2027-04-11");
    const c = trial("chicago");
    expect(findDate(c.accepted[0] as Trial["accepted"][number], c.brief.dates.start, c.brief.dates.end)).toBe("2027-03-13");
    const l = trial("lisbon");
    expect(findDate(l.accepted[0] as Trial["accepted"][number], l.brief.dates.start, l.brief.dates.end)).toBe("2027-05-16");
    // A season's end is not a date ("through April 17"); a Saturday market on a trip with one Saturday is that Saturday.
    expect(findDate({ title: "Indoor farmers market", detail: "The Somerville Winter Farmers Market runs on Saturdays through April 17, 2027, with more than 75 vendors." }, "2027-04-09", "2027-04-11")).toBeNull();
    expect(findDate({ title: "Indoor farmers market on Saturday", detail: "The Somerville Winter Farmers Market runs on Saturdays through April 17, 2027." }, "2027-04-09", "2027-04-11")).toBe("2027-04-10");
    expect(findDate({ title: "Weekend market fair", detail: "A market fair on 16 and 17 May 2027." }, "2027-05-14", "2027-05-19")).toBeNull();
    expect(findDate({ title: "Lantern boats", detail: "The ritual runs every evening." }, "2027-02-22", "2027-02-26")).toBeNull();
  });

  it("boston: the Sunday concert is never moved to Saturday; on a day with a 17:00 train it is off the plan, and the wrong day is a blocker", () => {
    const t = trial("boston-train");
    const mahler = t.accepted[0] as Trial["accepted"][number];
    // What the trial handed over: Saturday.
    const was = t.finalPlan.find((d) => d.items.some((i) => i.title === mahler.title));
    expect(was?.date).toBe("2027-04-10");
    const fault = tripFaults(t.finalPlan, { bases: t.route.bases, gentle: false, journeyHours: 4.3, slowMornings: false, asked: new Set([mahler.id]), dated: [{ id: mahler.id, dayIndex: 2, title: mahler.title }], hops: {} }).find((f) => f.id === "code:find-date");
    expect(fault?.severity).toBe("blocker");
    expect(fault?.fix?.ops).toEqual([{ op: "move", target: mahler.id, with: null, dayIndex: null, toDayIndex: 2 }]);
    const days = solveTrial(t);
    const on = days.find((d) => d.items.some((i) => i.activityId === mahler.id));
    expect(on === undefined || on.date === "2027-04-11").toBe(true);
    expect(days[1]?.items.some((i) => i.activityId === mahler.id)).toBe(false);
    // With a train that leaves late enough, it is on Sunday at its hour.
    const later: Trial = { ...t, flights: t.flights ? { ...t.flights, inbound: { ...t.flights.inbound, departLocal: "2027-04-11T19:40", arriveLocal: "2027-04-11T23:55" } } : null };
    const sunday = solveTrial(later).find((d) => d.items.some((i) => i.activityId === mahler.id));
    expect(sunday?.date).toBe("2027-04-11");
    expect(sunday?.items.find((i) => i.activityId === mahler.id)?.start).toBe("15:00");
  });
});

describe("6. numbers and words that agree with each other", () => {
  it("japan: the transfer to Kinosaki takes at least what the route itself says the train takes", () => {
    const t = trial("japan");
    expect(statedHops(t.route)).toMatchObject({ "kyoto>kinosaki-onsen": 150 });
    const was = t.finalPlan.find((d) => d.items.some((i) => i.title === "Transfer to Kinosaki Onsen"))?.items.find((i) => i.title === "Transfer to Kinosaki Onsen");
    expect(min(was?.end ?? "0:0") - min(was?.start ?? "0:0")).toBe(130);
    const facts = { bases: t.route.bases, gentle: false, journeyHours: 11, slowMornings: false, asked: new Set<string>(), dated: [], hops: statedHops(t.route) };
    expect(tripFaults(t.finalPlan, facts).map((f) => f.id)).toContain("code:hop-time");
    const days = solveTrial(t);
    const now = days.flatMap((d) => d.items).find((i) => i.title === "Transfer to Kinosaki Onsen");
    expect(min(now?.end ?? "0:0") - min(now?.start ?? "0:0")).toBeGreaterThanOrEqual(180);
    expect(now?.note).toMatch(/about 3 h door to door \(the ride itself is about 2 h 30 min\)/);
    expect(tripFaults(days, facts).map((f) => f.id)).not.toContain("code:hop-time");
  });

  it("an activity on a day in another base is a blocker with 'remove it' as the fix; Goko-yu (which is in Kyoto) is not", () => {
    const t = trial("japan");
    const facts = { bases: t.route.bases, gentle: false, journeyHours: 11, slowMornings: false, asked: new Set<string>(), dated: [], hops: {} };
    expect(tripFaults(t.finalPlan, facts).map((f) => f.id)).not.toContain("code:far-stop");
    const goko = t.activities.find((a) => a.name === "Goko-yu") as Activity;
    const kyoto = t.route.bases.find((b) => b.id === "kyoto") as RouteData["bases"][number];
    expect(haversineKm(goko, kyoto)).toBeLessThan(10);
    // The same bath with Kinosaki's coordinates on a Kyoto day is caught.
    const kinosaki = t.route.bases.find((b) => b.id === "kinosaki-onsen") as RouteData["bases"][number];
    const moved = t.finalPlan.map((d) => ({ ...d, items: d.items.map((i) => (i.title === "Goko-yu" ? { ...i, lat: kinosaki.lat, lng: kinosaki.lng } : i)) }));
    const fault = tripFaults(moved, facts).find((f) => f.id === "code:far-stop");
    expect(fault?.severity).toBe("blocker");
    expect(fault?.fix?.ops?.[0]).toMatchObject({ op: "remove", target: goko.id });
  });
});

describe("7. what may stop a lock", () => {
  it("vietnam: an e-visa still to be applied for, with the deadline ahead, is a warning and never strands the lock", () => {
    const t = trial("vietnam");
    const final = t.criticFinal[t.criticFinal.length - 1] ?? [];
    const visa = final.find((f) => f.id === "evisa-deadline-open");
    expect(visa).toMatchObject({ severity: "blocker", fix: null });
    const held = heldSeverity(final, "2026-11-21T23:00:00Z");
    expect(held.find((f) => f.id === "evisa-deadline-open")?.severity).toBe("warning");
    expect(held.some((f) => f.severity === "blocker")).toBe(false);
    // Once the deadline has passed it is a blocker again.
    expect(heldSeverity(final, "2027-02-10T00:00:00Z").find((f) => f.id === "evisa-deadline-open")?.severity).toBe("blocker");
  });
});

describe("6b. a must-have the traveler stated decides the recommendation", () => {
  it("bali: the stay that confirms connecting rooms leads; the one that does not is never the best fit over it", async () => {
    const { confirmedFirst } = await import("../src/results");
    const score = (total: number) => ({ fit: total, value: total, logistics: total, quality: total, risk: 0, total });
    const stay = (name: string, unconfirmed: string[], confirmed: string[]): StayData => ({ ...(trial("bali").stays[0] as StayData), name, confirmed, unconfirmed });
    const cands = [{ id: "sari", data: stay("Sari Villa Sanur Beach", ["family room or connecting rooms"], ["pool"]) }, { id: "mercure", data: stay("Mercure Resort Sanur", [], ["pool", "family room or connecting rooms"]) }, { id: "house", data: stay("Sanur House", ["family room or connecting rooms"], ["pool"]) }];
    // Taste alone ranked the unconfirmed one first (that is what the trial chose).
    const ranked = [{ id: "sari", role: "best_fit" as const, scores: score(0.8) }, { id: "mercure", role: "best_value" as const, scores: score(0.7) }, { id: "house", role: null, scores: score(0.6) }];
    const out = confirmedFirst(ranked, cands);
    expect(out[0]).toMatchObject({ id: "mercure", role: "best_fit" });
    expect(out.find((r) => r.id === "sari")?.role).toBe("best_value");
    // With nothing confirming it, the order stands (and the review carries the warning instead).
    expect(confirmedFirst(ranked, cands.filter((c) => c.id !== "mercure"))).toEqual(ranked);
  });
});
