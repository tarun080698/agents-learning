import { Activity, DayPlan } from "@trip/protocol";
import type { DayItem } from "@trip/protocol";
import { describe, expect, it } from "vitest";
import { activities, centralRoute, DRAGON_BRIDGE_ID, flightViaIcn, hoiAnBase, LANTERN_BOAT_ID, riversideBoutique, solveArgs, START_DATE } from "./fixtures";
import { defaultTravelMinutes } from "./geo";
import { BEST_TIME_WINDOWS, FULL_DAY_ENERGY, MEALS, PACE_ENERGY, solveDays, solveDaysWith, transferMinutes } from "./solver";
import { toMin, weekdayOf } from "./time";

type Solved = ReturnType<typeof solveDays>;
const byId = new Map(activities.map((a) => [a.id, a]));
const stops = (items: DayItem[]): DayItem[] => items.filter((i) => i.type === "activity" || i.type === "anchor");
const allStops = (r: Solved): DayItem[] => r.days.flatMap((d) => stops(d.items));
const dayOf = (r: Solved, activityId: string): number | null => r.days.find((d) => d.items.some((i) => i.activityId === activityId))?.index ?? null;
/** Minutes on the move: the hops noted on each stop plus the rides that are lines of their own. */
const totalTravel = (r: Solved): number => r.days.reduce((s, d) => s + d.items.reduce((t, i) => t + (i.travelMinFromPrev ?? 0) + (i.id.includes("-ride-") ? toMin(i.end) - toMin(i.start) : 0), 0), 0);

/** Invariants every solver output must satisfy, whatever the input. */
function expectFeasible(r: Solved, pool: Activity[] = activities): void {
  const acts = new Map(pool.map((a) => [a.id, a]));
  const seen = new Set<string>();
  for (const day of r.days) {
    expect(() => DayPlan.parse(day)).not.toThrow();
    const ids = day.items.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    let prevEnd = -1;
    // A meal straight after a stop is eaten by it, so the whole journey follows the meal; a meal after a gap is
    // eaten further on, and the gap counts towards the journey.
    let gap = 0;
    let sinceStop = -1;
    for (const it of day.items) {
      const start = toMin(it.start);
      const end = toMin(it.end);
      expect(it.start).toMatch(/^\d{2}:\d{2}$/);
      expect(it.end).toMatch(/^\d{2}:\d{2}$/);
      expect(end, `${day.index}:${it.id} ends before it starts`).toBeGreaterThanOrEqual(start);
      expect(start, `${day.index}:${it.id} overlaps the previous item`).toBeGreaterThanOrEqual(prevEnd);
      if (it.travelMinFromPrev !== null && prevEnd >= 0) expect(start - prevEnd + (gap > 30 ? gap : 0), `${day.index}:${it.id} leaves no time to get there`).toBeGreaterThanOrEqual(Math.min(it.travelMinFromPrev, gap > 30 ? Number.POSITIVE_INFINITY : it.travelMinFromPrev));
      if (it.type === "meal") { if (sinceStop >= 0 && gap === 0) gap = start - sinceStop; }
      else { sinceStop = end; gap = 0; }
      prevEnd = end;

      if (it.type === "meal" && !/Breakfast|at the airport/.test(it.title)) {
        const meal = MEALS.find((m) => m.title === it.title);
        expect(meal).toBeDefined();
        if (meal) {
          expect(start).toBeGreaterThanOrEqual(meal.windowStart);
          // Lunch may run later on the day of a midday landing.
          expect(end).toBeLessThanOrEqual(day.index === 0 && meal.key === "lunch" ? toMin("16:00") : meal.windowEnd);
        }
      }
      if (it.type !== "activity" && it.type !== "anchor") continue;
      const a = acts.get(it.activityId ?? "");
      expect(a, `unknown activity ${it.activityId}`).toBeDefined();
      if (!a) continue;
      expect(seen.has(a.id), `${a.id} scheduled twice`).toBe(false);
      seen.add(a.id);
      expect(end - start).toBe(a.durationMin);
      expect(end).toBeLessThanOrEqual(toMin("21:30"));
      if (a.openDays) expect(a.openDays, `${a.id} is closed on weekday ${weekdayOf(day.date)}`).toContain(weekdayOf(day.date));
      if (a.openHours) {
        expect(start, `${a.id} starts before it opens`).toBeGreaterThanOrEqual(toMin(a.openHours.open));
        expect(end, `${a.id} ends after it closes`).toBeLessThanOrEqual(toMin(a.openHours.close));
      }
      if (a.bestTime !== "any" && !/Outside its usual|Usually best in the/.test(it.note ?? "")) {
        const [ws, we] = BEST_TIME_WINDOWS[a.bestTime];
        expect(start, `${a.id} starts before its ${a.bestTime} window`).toBeGreaterThanOrEqual(ws);
        expect(start, `${a.id} starts after its ${a.bestTime} window`).toBeLessThan(we);
      }
      expect(it.lat).toBe(a.lat);
      expect(it.lng).toBe(a.lng);
      // The listed price, plus the ride there and back when the stop is out of town (the note says how much).
      const ride = Number(/About \$(\d+) of the price/.exec(it.note ?? "")?.[1] ?? 0);
      expect(it.cost).toBe(a.price || ride ? (a.price?.amount ?? 0) + ride : null);
      // Shows, sunsets and sunrises are never moved to another time of day, whatever else gives.
      if (a.bestTime === "sunrise" || a.bestTime === "sunset" || a.bestTime === "evening") expect(it.note ?? "").not.toMatch(/Outside its usual|Usually best in the/);
    }
    expect(day.items.filter((i) => i.title === "Lunch").length).toBeLessThanOrEqual(1);
    expect(day.items.filter((i) => i.title === "Dinner").length).toBeLessThanOrEqual(1);
  }
  // Every activity is either scheduled exactly once or reported unused.
  expect([...seen, ...r.unusedActivityIds].sort()).toEqual(pool.map((a) => a.id).sort());
}

describe("solveDays: Vietnam central route", () => {
  const r = solveDays(solveArgs());

  it("builds one day per night plus the departure day, following the bases in order", () => {
    expect(r.days.map((d) => d.index)).toEqual([0, 1, 2, 3, 4]);
    expect(r.days.map((d) => d.date)).toEqual(["2027-02-22", "2027-02-23", "2027-02-24", "2027-02-25", "2027-02-26"]);
    expect(r.days.map((d) => d.baseId)).toEqual(["hoi-an", "hoi-an", "hoi-an", "da-nang", "da-nang"]);
    for (const d of r.days) {
      expect(d.title.length).toBeGreaterThan(0);
      expect(d.summary.length).toBeGreaterThan(0);
    }
  });

  it("produces feasible days at every pace: no overlaps, opening days and hours honored, travel time respected", () => {
    for (const pace of ["relaxed", "moderate", "packed"] as const) expectFeasible(solveDays(solveArgs({ pace })));
  });

  it("starts day 0 after landing + 60 min + the drive from the airport to the stay (DAD to Hoi An: 23 km, 55 min)", () => {
    const [arrival, transfer, ...rest] = r.days[0]?.items ?? [];
    expect(arrival).toMatchObject({ type: "arrival", title: "Arrive at DAD", start: "10:40", end: "11:40" });
    expect(transfer).toMatchObject({ type: "transfer", start: "11:40", end: "12:35", lat: riversideBoutique.lat, lng: riversideBoutique.lng });
    expect(transfer?.title).toContain(riversideBoutique.name);
    for (const it of rest) expect(toMin(it.start)).toBeGreaterThanOrEqual(toMin("12:35"));
  });

  it("keeps the lantern-boat anchor on day 0 at sunset", () => {
    const anchor = r.days[0]?.items.find((i) => i.activityId === LANTERN_BOAT_ID);
    expect(anchor?.type).toBe("anchor");
    expect(toMin(anchor?.start ?? "00:00")).toBeGreaterThanOrEqual(toMin("17:00"));
    expect(toMin(anchor?.end ?? "23:59")).toBeLessThanOrEqual(toMin("18:30"));
    expect(allStops(r).filter((i) => i.type === "anchor")).toHaveLength(1);
  });

  it("keeps day 0 light: half the energy budget, less than any full day carries", () => {
    const energyOf = (items: DayItem[], type: DayItem["type"]): number => items.filter((i) => i.type === type).reduce((s, i) => s + (byId.get(i.activityId ?? "")?.energy ?? 0), 0);
    for (const pace of ["relaxed", "moderate", "packed"] as const) {
      const days = solveDays(solveArgs({ pace })).days;
      expect(energyOf(days[0]?.items ?? [], "activity") + energyOf(days[0]?.items ?? [], "anchor")).toBeLessThanOrEqual(PACE_ENERGY[pace] * 0.5 + 1e-9);
      for (const d of days) expect(energyOf(d.items, "activity")).toBeLessThanOrEqual((d.index === 0 ? 0.5 : 1) * PACE_ENERGY[pace] + 1e-9);
    }
    const fullDayEnergy = [1, 2].map((i) => energyOf(r.days[i]?.items ?? [], "activity"));
    // Lighter than the fullest ordinary day (a day spent on a far outing carries less on paper: the ride is part of its load).
    expect(energyOf(r.days[0]?.items ?? [], "activity") + energyOf(r.days[0]?.items ?? [], "anchor")).toBeLessThanOrEqual(Math.max(...fullDayEnergy));
  });

  it("moves between bases on the base-change day and schedules only that base's activities", () => {
    const day3 = r.days[3];
    expect(day3?.items[0]).toMatchObject({ type: "transfer", title: "Transfer to Da Nang", start: "08:30" });
    for (const d of r.days) for (const it of stops(d.items)) expect(byId.get(it.activityId ?? "")?.baseId).toBe(d.baseId);
    // (A ride out to a far stop and back is a line of its own; it is not a move between bases.)
    expect(r.days.slice(0, 3).flatMap((d) => d.items).filter((i) => i.type === "transfer" && i.id !== "d0-transfer" && !i.id.includes("-ride-"))).toHaveLength(0);
  });

  it("ends the last day with breakfast, check-out, the ride and three hours at the airport before a long flight (My Khe to DAD: 24 min)", () => {
    const last = r.days[4]!;
    expect(last.items.map((i) => i.id)).toEqual(["d4-breakfast", "d4-checkout", "d4-to-airport", "d4-departure"]);
    const [breakfast, checkout, ride, dep] = last.items as [typeof last.items[number], typeof last.items[number], typeof last.items[number], typeof last.items[number]];
    // 13:30 less three hours less the 24-minute ride, on the five-minute grid.
    expect(ride).toMatchObject({ type: "transfer", title: "Transfer to DAD airport", start: "10:05", end: "10:29" });
    expect(ride.note).toBe("About 24 min door to door, priced as a taxi. You are at the airport 3 h 1 min before the flight.");
    expect(ride.cost).toBeGreaterThan(0);
    expect(checkout).toMatchObject({ type: "transfer", title: "Check out and collect your bags", start: "09:50", end: "10:05" });
    expect(dep).toMatchObject({ type: "departure", title: "Depart from DAD", start: "10:29", end: "13:30" });
    expect(dep.note).toBe("Bag drop and security, then the gate. Flight leaves at 13:30.");
    // No lunch fits, so the morning has a breakfast with a name, over a quarter of an hour before check-out.
    expect(breakfast).toMatchObject({ type: "meal", title: "Breakfast", start: "08:00", end: "08:45" });
    expect(toMin(breakfast.end)).toBeLessThanOrEqual(toMin(checkout.start) - 15);
  });

  it("does not place the Dragon Bridge fire show (Sat/Sun only) on Thursday or Friday", () => {
    expect(weekdayOf("2027-02-25")).toBe(4);
    expect(dayOf(r, DRAGON_BRIDGE_ID)).toBeNull();
    expect(r.unusedActivityIds).toContain(DRAGON_BRIDGE_ID);
  });

  it("places the Dragon Bridge fire show when the Da Nang night falls on a Saturday", () => {
    const shifted = solveDays(solveArgs({ startDate: "2027-02-24", flights: null }));
    expectFeasible(shifted);
    const day = shifted.days[dayOf(shifted, DRAGON_BRIDGE_ID) ?? -1];
    expect(day?.baseId).toBe("da-nang");
    expect(weekdayOf(day?.date ?? START_DATE)).toBe(6);
    expect(day?.items.find((i) => i.activityId === DRAGON_BRIDGE_ID)).toMatchObject({ start: "21:00", end: "21:30" });
  });

  it("schedules My Son in the morning after it opens, with the drive accounted for", () => {
    const item = allStops(r).find((i) => i.activityId === "my-son");
    expect(item).toBeDefined();
    expect(toMin(item?.start ?? "00:00")).toBeGreaterThanOrEqual(toMin("08:00"));
    // The drive is a line of its own, right before it, as long as the drive really takes.
    const day = r.days.find((d) => d.items.some((i) => i.activityId === "my-son"));
    const ride = day?.items[(day?.items.findIndex((i) => i.activityId === "my-son") ?? 0) - 1];
    expect(ride).toMatchObject({ type: "transfer", title: "Ride to My Son Sanctuary", end: item?.start });
    expect(toMin(ride?.end ?? "00:00") - toMin(ride?.start ?? "00:00")).toBe(defaultTravelMinutes(riversideBoutique, byId.get("my-son") ?? riversideBoutique));
    expect(item?.travelMinFromPrev).toBe(0);
  });

  it("fits fewer stops at a relaxed pace than at a packed one", () => {
    const relaxed = solveDays(solveArgs({ pace: "relaxed" }));
    const moderate = solveDays(solveArgs({ pace: "moderate" }));
    const packed = solveDays(solveArgs({ pace: "packed" }));
    expect(allStops(relaxed).length).toBeLessThan(allStops(packed).length);
    expect(allStops(relaxed).length).toBeLessThanOrEqual(allStops(moderate).length);
    expect(relaxed.unusedActivityIds.length).toBeGreaterThan(packed.unusedActivityIds.length);
  });

  it("prefers high-priority activities when not everything fits", () => {
    const relaxed = solveDays(solveArgs({ pace: "relaxed" }));
    for (const id of ["my-son", "old-town-walk", "marble-mountains"]) expect(dayOf(relaxed, id), id).not.toBeNull();
  });

  it("is deterministic and independent of the order activities arrive in", () => {
    expect(solveDays(solveArgs())).toEqual(r);
    const reversed = solveDays(solveArgs({ activities: [...activities].reverse() }));
    expect(reversed.days).toEqual(r.days);
    expect([...reversed.unusedActivityIds].sort()).toEqual([...r.unusedActivityIds].sort());
    expect(JSON.stringify(solveDays(solveArgs({ pace: "packed" })))).toBe(JSON.stringify(solveDays(solveArgs({ pace: "packed" }))));
  });

  it("does not mutate its input", () => {
    const args = solveArgs();
    const snapshot = JSON.stringify(args);
    solveDays(args);
    expect(JSON.stringify(args)).toBe(snapshot);
  });
});

describe("solveDays: hints and edge cases", () => {
  it("drops activities on request and reports them unused", () => {
    const r = solveDays(solveArgs({ drop: ["cooking-class", LANTERN_BOAT_ID] }));
    expectFeasible(r);
    expect(dayOf(r, "cooking-class")).toBeNull();
    expect(dayOf(r, LANTERN_BOAT_ID)).toBeNull(); // drop wins over the anchor
    expect(r.unusedActivityIds).toEqual(expect.arrayContaining(["cooking-class", LANTERN_BOAT_ID]));
  });

  it("pins an activity to a day", () => {
    for (const dayIndex of [1, 2]) {
      const r = solveDays(solveArgs({ pin: [{ activityId: "an-bang", dayIndex }] }));
      expectFeasible(r);
      expect(dayOf(r, "an-bang")).toBe(dayIndex);
      expect(r.days[dayIndex]?.items.find((i) => i.activityId === "an-bang")?.type).toBe("activity");
    }
  });

  it("never pins onto a day the place is closed", () => {
    const r = solveDays(solveArgs({ pin: [{ activityId: DRAGON_BRIDGE_ID, dayIndex: 3 }] }));
    expectFeasible(r);
    expect(dayOf(r, DRAGON_BRIDGE_ID)).toBeNull();
  });

  it("honors per-day energy overrides (0..1 = share of a fully packed day, above 1 = absolute)", () => {
    const energyOn = (r: Solved, day: number): number => stops(r.days[day]?.items ?? []).reduce((s, i) => s + (byId.get(i.activityId ?? "")?.energy ?? 0), 0);
    const normal = solveDays(solveArgs());
    const slower = solveDays(solveArgs({ energyBudgetByDay: { 1: 0.35 } }));
    const fuller = solveDays(solveArgs({ energyBudgetByDay: { 1: 0.9 } }));
    expectFeasible(slower);
    expectFeasible(fuller);
    expect(energyOn(slower, 1)).toBeLessThanOrEqual(FULL_DAY_ENERGY * 0.35 + 1e-9);
    expect(energyOn(slower, 1)).toBeLessThanOrEqual(Math.max(energyOn(normal, 1), FULL_DAY_ENERGY * 0.35));
    expect(energyOn(fuller, 1)).toBeLessThanOrEqual(FULL_DAY_ENERGY * 0.9 + 1e-9);
    // A day asked to be fuller holds at least what the same day holds when asked to be slower. (It is no longer compared
    // with the untouched plan: there, stops are spread so that no full day is left thin, which can fill this day more.)
    expect(energyOn(fuller, 1)).toBeGreaterThanOrEqual(energyOn(slower, 1));
    // JSON records arrive with string keys.
    expect(solveDays(solveArgs({ energyBudgetByDay: { "1": 0.35 } }))).toEqual(slower);

    const rest = solveDays(solveArgs({ energyBudgetByDay: { 2: 0 } }));
    expectFeasible(rest);
    expect(stops(rest.days[2]?.items ?? [])).toHaveLength(0);
    // A day with nothing on it reads as a day off, not as a blank.
    expect(rest.days[2]?.items.map((i) => i.title)).toEqual(["Lunch", "Free afternoon", "Dinner"]);

    const light = solveDays(solveArgs({ pace: "packed", energyBudgetByDay: { 1: 0.3 } }));
    const energy = stops(light.days[1]?.items ?? []).reduce((s, i) => s + (byId.get(i.activityId ?? "")?.energy ?? 0), 0);
    expect(energy).toBeLessThanOrEqual(PACE_ENERGY.packed * 0.3 + 1e-9);

    const big = solveDays(solveArgs({ pace: "relaxed", energyBudgetByDay: { 0: 2.5 } }));
    expect(stops(big.days[0]?.items ?? []).length).toBeGreaterThan(stops(solveDays(solveArgs({ pace: "relaxed" })).days[0]?.items ?? []).length);
  });

  it("assumes a 10:00 arrival and an 18:00 departure without flight details", () => {
    const r = solveDays(solveArgs({ flights: null }));
    expectFeasible(r);
    expect(r.days[0]?.items[0]).toMatchObject({ type: "arrival", start: "10:00", end: "11:00" });
    expect(r.days[0]?.items[1]).toMatchObject({ type: "transfer", start: "11:00", end: "11:55" });
    const last = r.days[4]?.items ?? [];
    expect(last.find((i) => i.id.endsWith("-to-airport"))).toMatchObject({ type: "transfer", start: "15:20" });
    expect(last[last.length - 1]).toMatchObject({ type: "departure", end: "18:00" });
  });

  it("uses measured airport transfers when given, and a flat 45 min when the airport is unknown", () => {
    const measured = solveDays(solveArgs({ airportTransferMin: { arrival: 48, departure: 17 } }));
    expectFeasible(measured);
    // A measured drive is kerb to kerb: 48 min becomes 70 door to door (x1.2 + 10, rounded up to 5), 17 becomes 35.
    expect(measured.days[0]?.items[1]).toMatchObject({ type: "transfer", start: "11:40", end: "12:50" });
    const lastMeasured = measured.days[4]?.items ?? [];
    // 13:30 less three hours at the airport less the 35-minute ride.
    expect(lastMeasured.find((i) => i.id.endsWith("-to-airport"))).toMatchObject({ type: "transfer", start: "09:55", end: "10:30" });
    expect(lastMeasured[lastMeasured.length - 1]).toMatchObject({ type: "departure", start: "10:30", end: "13:30" });

    const unknown = solveDays(solveArgs({ flights: null, route: { ...centralRoute, entryAirport: "ZZZ", exitAirport: "ZZZ" } }));
    expect(unknown.days[0]?.items[1]).toMatchObject({ type: "transfer", start: "11:00", end: "11:45" });
    const lastUnknown = unknown.days[4]?.items ?? [];
    expect(lastUnknown.find((i) => i.id.endsWith("-to-airport"))).toMatchObject({ type: "transfer", start: "15:00", end: "15:45" });
    expect(lastUnknown[lastUnknown.length - 1]).toMatchObject({ type: "departure", start: "15:45", end: "18:00" });

    // O'Hare to the Loop is 25 km: about an hour door to door. A stay next to the terminal still takes 20 min.
    expect(transferMinutes(null, "ORD", { lat: 41.8781, lng: -87.6298 })).toBe(58);
    expect(transferMinutes(undefined, "ord", { lat: 41.98, lng: -87.9 })).toBe(20);
    expect(transferMinutes(0, "ORD", { lat: 41.8781, lng: -87.6298 })).toBe(58);
  });

  it("uses the supplied travel-time function", () => {
    const r = solveDays(solveArgs({ travelMinutes: () => 30 }));
    expectFeasible(r);
    // Every hop takes the 30 minutes it was told; a stop reached by a ride line of its own follows that line directly.
    for (const d of r.days) d.items.forEach((it, k) => {
      if (it.type !== "activity" && it.type !== "anchor") return;
      const rode = d.items[k - 1]?.id === `d${d.index}-ride-to-${it.activityId}`;
      expect(it.travelMinFromPrev).toBe(rode ? 0 : 30);
    });
    expect(r.days[3]?.items[0]).toMatchObject({ type: "transfer", start: "08:30", end: "09:00" });
  });

  it("copes with a late-night arrival: nothing scheduled that night, and the accepted find moves to the next evening", () => {
    const late = { ...flightViaIcn, outbound: { ...flightViaIcn.outbound, arriveLocal: "2027-02-22T21:30" } };
    const r = solveDays(solveArgs({ flights: late }));
    expectFeasible(r);
    expect(r.days[0]?.items.map((i) => i.type)).toEqual(["arrival", "transfer"]);
    const moved = r.days.flatMap((d) => d.items.map((i) => ({ day: d.index, i }))).find((x) => x.i.activityId === LANTERN_BOAT_ID);
    expect(moved?.day).toBe(1);
    expect(moved?.i.type).toBe("anchor");
    expect(moved?.i.note ?? "").not.toContain("Outside its usual");
  });

  it("treats a landing just after midnight as the first night and starts the next morning late", () => {
    const overnight = { ...flightViaIcn, outbound: { ...flightViaIcn.outbound, arriveLocal: "2027-02-23T00:40" } };
    const r = solveDays(solveArgs({ flights: overnight }));
    expectFeasible(r);
    expect(r.days[0]?.items.map((i) => i.type)).toEqual(["arrival", "transfer"]);
    const firstStop = stops(r.days[1]?.items ?? [])[0];
    expect(toMin(firstStop?.start ?? "00:00")).toBeGreaterThanOrEqual(toMin("10:00"));
  });

  it("says so when the flight times are not known instead of stating them as fact", () => {
    const r = solveDays(solveArgs({ flights: null }));
    expect(r.days[0]?.items[0]?.note).toContain("Arrival time not confirmed");
    expect(r.days[r.days.length - 1]?.items.at(-1)?.note).toContain("Departure time not confirmed");
  });

  it("visits a 'morning' museum once it is open, drops the extra lunch after a cooking class and keeps sunrise off the flight-home day", () => {
    const base = activities[0]!;
    const museum = Activity.parse({ ...base, id: "late-museum", name: "Late Museum", bestTime: "morning", openHours: { open: "11:00", close: "17:00" }, openDays: null, durationMin: 120, priority: 1, energy: 0.3 });
    const klass = Activity.parse({ ...base, id: "cooking", name: "Tra Que cooking class", blurb: "Market visit and a cooking class that ends with the lunch you made.", bestTime: "morning", openHours: null, openDays: null, durationMin: 240, priority: 1, energy: 0.4 });
    const dawn = Activity.parse({ ...base, id: "dawn", name: "Beach at sunrise", bestTime: "sunrise", openHours: null, openDays: null, durationMin: 60, priority: 1, energy: 0.2 });
    const r = solveDays(solveArgs({ activities: [museum, klass, dawn], anchors: [] }));
    for (const d of r.days) expect(() => DayPlan.parse(d)).not.toThrow();
    const find = (id: string) => r.days.flatMap((d) => d.items.map((i) => ({ d, i }))).find((x) => x.i.activityId === id);
    expect(toMin(find("late-museum")?.i.start ?? "00:00")).toBeGreaterThanOrEqual(toMin("11:00"));
    const cooking = find("cooking");
    expect(cooking).toBeDefined();
    expect(cooking?.d.items.some((i) => i.id.endsWith("-lunch"))).toBe(false);
    expect(cooking?.i.note).toContain("Lunch is part of the class");
    const sunrise = find("dawn");
    if (sunrise) expect(sunrise.d.index).not.toBe(r.days.length - 1);
    if (sunrise) expect(sunrise.d.index).not.toBe(0);
  });

  it("gives a full last day when the flight leaves after midnight", () => {
    const overnight = { ...flightViaIcn, inbound: { ...flightViaIcn.inbound, departLocal: "2027-02-27T00:40" } };
    const r = solveDays(solveArgs({ flights: overnight }));
    expectFeasible(r);
    const last = r.days[4]?.items ?? [];
    // 00:40 less three hours at the airport less the 24-minute ride.
    expect(last.find((i) => i.id.endsWith("-to-airport"))).toMatchObject({ type: "transfer", start: "21:15", end: "21:39" });
    expect(last[last.length - 1]).toMatchObject({ type: "departure", start: "21:39", end: "23:59" });
    expect(last.some((i) => i.title === "Dinner")).toBe(true);
  });

  it("falls back to the base centre when a stay is not chosen yet, and handles a single-base trip", () => {
    const oneBase = { ...centralRoute, bases: centralRoute.bases.slice(0, 1) };
    const r = solveDays(solveArgs({ route: oneBase, stays: [] }));
    expectFeasible(r);
    expect(r.days.map((d) => d.baseId)).toEqual(["hoi-an", "hoi-an", "hoi-an", "hoi-an"]);
    expect(r.days[0]?.items[1]?.title).toBe("Transfer to Hoi An");
    // Unknown base ids attach to the nearest base (from Hoi An, Da Nang's sights become an outing led by the best of them).
    expect(dayOf(r, "marble-mountains")).not.toBeNull();

  });

  it("never moves a sunset or evening anchor to another time of day: it goes to the nearest day that has the slot, or is left out", () => {
    // Zero nights: the only day ends at 15:00, so a sunset slot does not exist anywhere. The boat is left out, not run at noon.
    const none = solveDays(solveArgs({ route: { ...centralRoute, bases: [{ ...hoiAnBase, nights: 0 }] }, flights: null }));
    expectFeasible(none);
    expect(none.days[0]?.items.some((i) => i.activityId === LANTERN_BOAT_ID)).toBe(false);
    expect(none.unusedActivityIds).toContain(LANTERN_BOAT_ID);
  });

  it("flags stops that need booking", () => {
    const r = solveDays(solveArgs());
    expect(allStops(r).find((i) => i.activityId === "cooking-class")?.note).toContain("Book ahead");
    // My Son needs no booking, and its ticket is priced: nothing to note. The car there is its own line.
    expect(allStops(r).find((i) => i.activityId === "my-son")?.note).toBeNull();
    expect(r.days.flatMap((d) => d.items).some((i) => i.title === "Ride to My Son Sanctuary" && (i.cost ?? 0) > 0)).toBe(true);
  });

  it("returns everything unused for an empty pool or zero nights without throwing", () => {
    expect(solveDays(solveArgs({ activities: [], anchors: [] })).unusedActivityIds).toEqual([]);
    const zero = solveDays(solveArgs({ route: { ...centralRoute, bases: [{ ...hoiAnBase, nights: 0 }] }, flights: null, anchors: [] }));
    expect(zero.days).toHaveLength(1);
    expectFeasible(zero);
  });
});

describe("solveDays: local search", () => {
  // One base, two full days that hold two stops each. Cluster A lies east, cluster B west, `mid` sits by the stay.
  // Greedy puts `mid` with a1 (cheapest at that moment), which forces a2 across town with b1. One swap fixes it.
  const base = { id: "town", name: "Town", nights: 3, lat: 16, lng: 108.3, why: "" };
  const route = { ...centralRoute, bases: [base] };
  const mk = (id: string, lng: number, priority: number): Activity =>
    Activity.parse({ id, baseId: "town", name: id, blurb: "", lat: 16, lng, durationMin: 90, priority, energy: 0.6, openDays: [2, 3] }); // Tue, Wed = days 1 and 2
  const pool = [mk("a1", 108.4, 0.9), mk("b1", 108.2, 0.8), mk("mid", 108.31, 0.7), mk("a2", 108.41, 0.6)];
  const args = { startDate: START_DATE, route, flights: null, stays: [], activities: pool, anchors: [], pace: "relaxed" as const };

  it("swaps activities between days of the same base when that cuts travel", () => {
    const greedy = solveDaysWith(args, { localSearch: false });
    const improved = solveDays(args);
    expectFeasible(greedy, pool);
    expectFeasible(improved, pool);
    expect(greedy.unusedActivityIds).toEqual([]);
    expect(improved.unusedActivityIds).toEqual([]);
    expect(dayOf(greedy, "a1")).not.toBe(dayOf(greedy, "a2"));
    expect(dayOf(improved, "a1")).toBe(dayOf(improved, "a2"));
    expect(dayOf(improved, "b1")).toBe(dayOf(improved, "mid"));
    expect(totalTravel(improved)).toBeLessThan(totalTravel(greedy));
  });

  it("never makes the Vietnam plan worse", () => {
    for (const pace of ["relaxed", "moderate", "packed"] as const) {
      const greedy = solveDaysWith(solveArgs({ pace }), { localSearch: false });
      const improved = solveDays(solveArgs({ pace }));
      expect(allStops(improved).length).toBeGreaterThanOrEqual(allStops(greedy).length);
    }
  });

  it("names what is inside a long stop, and holds one that names nothing to two and a half hours", () => {
    const mySon = activities.find((a) => a.id === "my-son")!;
    const shown = solveDays(solveArgs()).days.flatMap((d) => d.items).find((i) => i.activityId === "my-son")!;
    expect(shown.waypoints?.map((w) => w.name)).toEqual(["Tower groups B, C and D", "Tower group G"]);
    expect(toMin(shown.end) - toMin(shown.start)).toBe(180);
    expect(shown.description).toBeTruthy();
    // The same stop with nothing named inside it is not given three hours; a class keeps its running time.
    const bare = solveDays(solveArgs({ activities: activities.map((a) => (a.id === "my-son" ? { ...mySon, waypoints: undefined } : a)) })).days.flatMap((d) => d.items);
    const held = bare.find((i) => i.activityId === "my-son")!;
    expect(toMin(held.end) - toMin(held.start)).toBe(150);
    expect(held.waypoints).toBeUndefined();
    const cls = bare.find((i) => i.activityId === "cooking-class");
    if (cls) expect(toMin(cls.end) - toMin(cls.start)).toBe(180);
  });
});
