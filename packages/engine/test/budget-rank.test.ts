import { describe, expect, it } from "vitest";
import { Brief, FlightData } from "@trip/protocol";
import type { Activity, DayPlan, OptionData, Price } from "@trip/protocol";
import { computeBudget, rankFlights } from "../src/algos";
import { activities, brief, decidedSlots, diningData, flightViaIcn, logisticsData, myKheBeachfront, option, riversideBoutique, centralRoute, solveArgs } from "../src/algos/fixtures";
import { arrivalWeight } from "../src/algos/rank";
import { solveDays } from "../src/algos/solver";
import { initialTaste, applyTasteEvidence } from "../src/algos/taste";
import { mergeBrief, normalizeBrief } from "../src/brief";
import { groupCost, withGroupCosts } from "../src/days";

const AT = "2026-11-20T14:02:00.000Z";
const usd = (amount: number, basis: Price["basis"]): Price => ({ amount, currency: "USD", basis, freshness: "estimate", checkedAt: AT });

/* ------------------------------------------------------------------ */
/* Budget: 1 and 4 travelers                                            */
/* ------------------------------------------------------------------ */

describe("budget for 1 and for 4 travelers", () => {
  const priced: Activity[] = activities.slice(0, 6);
  const schedule = (travelers: number): DayPlan[] => withGroupCosts(solveDays(solveArgs()).days, activities, travelers);
  const tripOptions = (flight: FlightData, days: DayPlan[]) => [
    option("opt-route", "route", centralRoute),
    option("opt-flights", "flights", flight),
    option("opt-stay-hoi-an", "stay:hoi-an", riversideBoutique),
    option("opt-stay-da-nang", "stay:da-nang", myKheBeachfront),
    option("opt-days", "days", { kind: "days", days, unusedActivityIds: [] } satisfies OptionData),
    option("opt-dining", "dining", diningData),
    option("opt-logistics", "logistics", logisticsData),
  ];
  const line = (b: ReturnType<typeof computeBudget>, slotId: string): number => b.lines.find((l) => l.slotId === slotId)?.amount ?? 0;
  const perPerson = FlightData.parse({ ...flightViaIcn, price: usd(1120, "per_person") });
  const total = FlightData.parse({ ...flightViaIcn, price: usd(1120, "total") });

  it("multiplies a per-person activity price by the party and leaves group prices alone", () => {
    expect(groupCost(usd(35, "per_person"), 1)).toBe(35);
    expect(groupCost(usd(35, "per_person"), 4)).toBe(140);
    expect(groupCost(usd(60, "total"), 4)).toBe(60);
    expect(groupCost(null, 4)).toBeNull();
    expect(groupCost(usd(12.335, "per_person"), 3)).toBe(37.01);
    expect(priced.some((a) => a.price?.basis === "per_person")).toBe(true);

    const solo = schedule(1).flatMap((d) => d.items);
    const four = schedule(4).flatMap((d) => d.items);
    let checked = 0;
    for (const it of solo) {
      const a = activities.find((x) => x.id === it.activityId);
      const other = four.find((x) => x.id === it.id);
      if (!a) {
        expect(other?.cost ?? null).toBe(it.cost ?? null); // transfers, meals and arrivals carry no per-head price
        continue;
      }
      // Tickets scale with the party; the ride to a stop out of town is priced per car (or per seat) and kept as it is.
      const rideIn = (note: string | null | undefined): number => Number(/About \$(\d+) of the price/.exec(note ?? "")?.[1] ?? 0);
      expect(it.cost).toBe(a.price || rideIn(it.note) ? (a.price?.amount ?? 0) + rideIn(it.note) : null);
      expect(other?.cost).toBe(a.price || rideIn(other?.note) ? (a.price ? (a.price.basis === "per_person" ? a.price.amount * 4 : a.price.amount) : 0) + rideIn(other?.note) : null);
      if (a.price) checked += 1;
    }
    expect(checked).toBeGreaterThanOrEqual(3);
  });

  it("one traveler: one fare, one room, activities once", () => {
    const one = brief({ travelers: { adults: 1, children: 0 } });
    const b = computeBudget({ brief: one, slots: decidedSlots(), options: tripOptions(perPerson, schedule(1)) });
    const dayCosts = schedule(1).flatMap((d) => d.items).reduce((s, i) => s + (i.cost ?? 0), 0);
    expect(line(b, "flights")).toBe(1120);
    expect(line(b, "stay:hoi-an")).toBe(riversideBoutique.price.amount * 3);
    expect(line(b, "stay:da-nang")).toBe(myKheBeachfront.price.amount);
    expect(line(b, "days")).toBeCloseTo(dayCosts, 2);
    expect(b.total).toBeCloseTo(b.lines.reduce((s, l) => s + l.amount, 0), 2);
  });

  it("four travelers (2 adults + 2 children): four fares, one room per two adults, activities four times, dining as estimated for the group", () => {
    const family = brief({ travelers: { adults: 2, children: 2 } });
    const solo = computeBudget({ brief: brief(), slots: decidedSlots(), options: tripOptions(perPerson, schedule(1)) });
    const b = computeBudget({ brief: family, slots: decidedSlots(), options: tripOptions(perPerson, schedule(4)) });
    expect(line(b, "flights")).toBe(1120 * 4); // children fly on a fare too
    expect(line(b, "stay:hoi-an")).toBe(riversideBoutique.price.amount * 3); // one room for two adults
    // Per-person prices count four times; the few prices quoted per group (a private boat) count once.
    const expectedDays = schedule(1).flatMap((d) => d.items).reduce((s, i) => {
      const a = activities.find((x) => x.id === i.activityId);
      return s + (a?.price ? (a.price.basis === "per_person" ? a.price.amount * 4 : a.price.amount) : 0);
    }, 0);
    // Transfers (airport rides, the move between bases) are priced per car and counted once, whatever the party.
    // So is the car to a stop out of town, which is carried in that stop's price and named in its note.
    const rides = schedule(4).flatMap((d) => d.items).reduce((s, i) => s + (i.activityId ? Number(/About \$(\d+) of the price/.exec(i.note ?? "")?.[1] ?? 0) : i.cost ?? 0), 0);
    expect(rides).toBeGreaterThan(0);
    expect(line(b, "days")).toBeCloseTo(expectedDays + rides, 2);
    expect(line(b, "days") - rides).toBeGreaterThan((line(solo, "days") - rides) * 3);
    expect(line(b, "dining")).toBe(line(solo, "dining")); // estCost is already for the group
    // A fare quoted for the whole party is not multiplied again.
    expect(line(computeBudget({ brief: family, slots: decidedSlots(), options: tripOptions(total, schedule(4)) }), "flights")).toBe(1120);

    const fourAdults = brief({ travelers: { adults: 4, children: 0 } });
    const c = computeBudget({ brief: fourAdults, slots: decidedSlots(), options: tripOptions(perPerson, schedule(4)) });
    expect(line(c, "flights")).toBe(4480);
    expect(line(c, "stay:hoi-an")).toBe(riversideBoutique.price.amount * 3 * 2); // two rooms
    expect(line(c, "stay:da-nang")).toBe(myKheBeachfront.price.amount * 2);
    expect(c.cap).toBe(8000);
  });
});

/* ------------------------------------------------------------------ */
/* Flight ranking: a lost first day against a modest saving             */
/* ------------------------------------------------------------------ */

describe("flight ranking: arrival time against price", () => {
  const leg = (from: string, to: string, depart: string, arrive: string, hours: number, via: string[], airline: string) => ({ from, to, stops: via.length, via, departLocal: depart, arriveLocal: arrive, durationHours: hours, airline });
  const itinerary = (id: string, fare: number, out: [string, string, number, string[]], back: [string, string, number, string[]], airline: string) => ({
    id, title: id,
    data: FlightData.parse({
      kind: "flights", summary: id, outbound: leg("JFK", "DAD", out[0], out[1], out[2], out[3], airline), inbound: leg("DAD", "JFK", back[0], back[1], back[2], back[3], airline),
      price: usd(fare, "total"), baggageNote: "Two checked bags included",
    }),
  });
  // The walkthrough's three: Seoul lands 10:40 for $1,120, Taipei lands 22:15 for $940, Hong Kong lands 19:35 for $1,290.
  const icn = itinerary("icn", 1120, ["2027-02-21T00:50", "2027-02-22T10:40", 21.8, ["ICN"]], ["2027-02-26T12:10", "2027-02-26T20:50", 20.7, ["ICN"]], "Korean Air");
  const tpe = itinerary("tpe", 940, ["2027-02-21T12:20", "2027-02-22T22:15", 21.9, ["TPE"]], ["2027-02-26T19:05", "2027-02-27T05:15", 22.2, ["TPE"]], "EVA Air");
  const hkg = itinerary("hkg", 1290, ["2027-02-21T09:25", "2027-02-22T19:35", 22.2, ["HKG"]], ["2027-02-26T15:10", "2027-02-27T00:40", 21.5, ["HKG"]], "Cathay Pacific");
  const neutral = initialTaste([]);
  const roles = (b: Brief, taste = neutral) => Object.fromEntries(rankFlights([tpe, icn, hkg], { taste, brief: b }).map((r) => [r.id, r.role]));

  it("on a four-night trip the morning arrival is the best fit and the cheaper late-night arrival is the value pick", () => {
    const four = brief({ budget: { level: "mid", cap: 2000, currency: "USD" } });
    expect(roles(four)).toEqual({ icn: "best_fit", tpe: "best_value", hkg: "wildcard" });
    // The same holds after the walkthrough's duels (old town, street food, slow mornings) and for a comfort-seeker.
    let story = neutral;
    for (const [trait, delta] of [["beach", -0.3], ["food_adventure", 0.3], ["early_bird", -0.3]] as const) story = applyTasteEvidence(story, { trait, delta, why: "duel", seq: 1 });
    expect(roles(four, story)).toMatchObject({ icn: "best_fit", tpe: "best_value" });
    expect(roles(four, applyTasteEvidence(neutral, { trait: "comfort", delta: 0.3, why: "duel", seq: 1 }))).toMatchObject({ icn: "best_fit", tpe: "best_value" });
    const ranked = rankFlights([tpe, icn, hkg], { taste: neutral, brief: four });
    const score = (id: string) => ranked.find((r) => r.id === id)!.scores;
    expect(score("tpe").value).toBeGreaterThan(score("icn").value); // it is still the better price
    expect(score("icn").logistics).toBeGreaterThan(score("tpe").logistics + 0.3); // and it still costs a day
    expect(score("icn").total - score("tpe").total).toBeGreaterThan(0.03);
  });

  it("weighs the arrival less as the trip gets longer: on two weeks the saving wins", () => {
    expect(arrivalWeight(2)).toBe(0.5);
    expect(arrivalWeight(4)).toBe(0.5);
    expect(arrivalWeight(5)).toBe(0.5);
    expect(arrivalWeight(7)).toBeCloseTo(0.42, 6);
    expect(arrivalWeight(10)).toBeCloseTo(0.3, 6);
    expect(arrivalWeight(21)).toBeCloseTo(0.3, 6);
    expect(arrivalWeight(null)).toBe(0.5);
    const twoWeeks = brief({ nights: 14, dates: { start: "2027-02-22", end: "2027-03-08", hint: null }, budget: { level: "mid", cap: 2000, currency: "USD" } });
    expect(roles(twoWeeks).tpe).toBe("best_fit");
  });

  it("does not treat a departure just after midnight as an early start, or a long-haul night flight as a red-eye", () => {
    const sleepy = applyTasteEvidence(applyTasteEvidence(neutral, { trait: "early_bird", delta: -0.3, why: "duel", seq: 1 }), { trait: "early_bird", delta: -0.2, why: "duel", seq: 2 });
    const b = brief({ budget: { level: "mid", cap: 2000, currency: "USD" } });
    const dawn = itinerary("dawn", 1120, ["2027-02-21T06:30", "2027-02-22T16:20", 21.8, ["ICN"]], ["2027-02-26T12:10", "2027-02-26T20:50", 20.7, ["ICN"]], "Korean Air");
    const midnight = itinerary("midnight", 1120, ["2027-02-21T00:50", "2027-02-22T10:40", 21.8, ["ICN"]], ["2027-02-26T12:10", "2027-02-26T20:50", 20.7, ["ICN"]], "Korean Air");
    const ranked = rankFlights([dawn, midnight], { taste: sleepy, brief: b });
    const fit = (id: string) => ranked.find((r) => r.id === id)!.scores.fit;
    expect(fit("midnight")).toBeGreaterThan(fit("dawn")); // someone who likes slow mornings is not put off by a 00:50 departure

    // Short hop at 23:00 is a red-eye; a 14-hour leg leaving at 23:00 is simply an overnight flight.
    const hop = (id: string, depart: string, hours: number) => ({
      id, title: id,
      data: FlightData.parse({ kind: "flights", summary: id, outbound: leg("JFK", "ORD", depart, null as unknown as string, hours, [], "Any"), inbound: leg("ORD", "JFK", "2027-02-26T12:00", null as unknown as string, hours, [], "Any"), price: usd(300, "total"), baggageNote: null }),
    });
    const short = rankFlights([hop("night", "2027-02-22T23:00", 2.5), hop("day", "2027-02-22T10:00", 2.5)], { taste: neutral, brief: b });
    expect(short.find((r) => r.id === "day")!.scores.logistics - short.find((r) => r.id === "night")!.scores.logistics).toBeCloseTo(0.1, 6);
    const long = rankFlights([hop("night", "2027-02-22T23:00", 14), hop("day", "2027-02-22T10:00", 14)], { taste: neutral, brief: b });
    expect(long.find((r) => r.id === "day")!.scores.logistics).toBe(long.find((r) => r.id === "night")!.scores.logistics);
  });

  it("does not stretch three near-identical fares into best and worst value", () => {
    const b = brief({ nights: 2, dates: { start: "2027-03-12", end: "2027-03-14", hint: null }, budget: { level: "mid", cap: 1500, currency: "USD" } });
    const nonstop = (id: string, fare: number, depart: string, arrive: string) => ({
      id, title: id,
      data: FlightData.parse({ kind: "flights", summary: id, outbound: leg("JFK", "ORD", depart, arrive, 2.5, [], "Any"), inbound: leg("ORD", "JFK", "2027-03-14T17:30", "2027-03-14T20:50", 2.4, [], "Any"), price: usd(fare, "total"), baggageNote: null }),
    });
    // $15 cheaper but it lands at 19:45 on a two-night trip: the morning flight is the pick.
    const ranked = rankFlights([nonstop("evening", 205, "2027-03-12T18:15", "2027-03-12T19:45"), nonstop("morning", 220, "2027-03-12T08:00", "2027-03-12T09:30"), nonstop("noon", 235, "2027-03-12T12:30", "2027-03-12T14:00")], { taste: neutral, brief: b });
    expect(ranked[0]).toMatchObject({ id: "morning", role: "best_fit" });
    const value = (id: string) => ranked.find((r) => r.id === id)!.scores.value;
    expect(value("evening") - value("noon")).toBeLessThan(0.2);
  });
});

/* ------------------------------------------------------------------ */
/* Brief: place names                                                   */
/* ------------------------------------------------------------------ */

describe("brief place names", () => {
  const base = Brief.parse({ destination: { query: "Vietnam" }, origin: { city: "New York", airport: "JFK" }, nights: 4 });

  it("keeps the destination a clean place name", () => {
    expect(normalizeBrief(Brief.parse({ destination: { query: "Chicago. For" } })).destination?.query).toBe("Chicago");
    expect(normalizeBrief(Brief.parse({ destination: { query: "  Lisbon, 5 nights in May " } })).destination?.query).toBe("Lisbon");
    expect(normalizeBrief(Brief.parse({ destination: { query: "hoi an" } })).destination).toMatchObject({ query: "Hoi An", packId: "vietnam" });
    expect(normalizeBrief(Brief.parse({ destination: { query: "for a weekend." } })).destination).toBeNull();
    expect(mergeBrief(base, { destination: { query: "Tokyo for cherry blossom" } }).destination?.query).toBe("Tokyo");
  });

  it("keeps the origin's city and airport in agreement, the airport winning", () => {
    expect(normalizeBrief(Brief.parse({ origin: { city: "Logan airport", airport: "JFK" } })).origin).toEqual({ city: "New York", airport: "JFK" });
    expect(normalizeBrief(Brief.parse({ origin: { city: "Boston", airport: "jfk" } })).origin).toEqual({ city: "New York", airport: "JFK" });
    expect(normalizeBrief(Brief.parse({ origin: { city: "Boston Logan" } })).origin).toEqual({ city: "Boston", airport: "BOS" });
    expect(normalizeBrief(Brief.parse({ origin: { city: "New York", airport: "LGA" } })).origin).toEqual({ city: "New York", airport: "LGA" });
    expect(normalizeBrief(Brief.parse({ origin: { airport: "ORD" } })).origin).toEqual({ city: "Chicago", airport: "ORD" });
    expect(normalizeBrief(Brief.parse({ origin: { city: "Smallville" } })).origin).toEqual({ city: "Smallville", airport: null });
    expect(normalizeBrief(Brief.parse({ origin: { city: " ", airport: "" } })).origin).toBeNull();
    // Editing one half replaces the other.
    expect(mergeBrief(base, { origin: { city: "Chicago" } }).origin).toEqual({ city: "Chicago", airport: "ORD" });
    expect(mergeBrief(base, { origin: { airport: "LHR" } }).origin).toEqual({ city: "London", airport: "LHR" });
    expect(mergeBrief(base, { origin: { city: "Mumbai", airport: "BOM" } }).origin).toEqual({ city: "Mumbai", airport: "BOM" });
  });
});
