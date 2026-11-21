import { Dossier } from "@trip/protocol";
import type { DiningPick, OptionData } from "@trip/protocol";
import { describe, expect, it } from "vitest";
import { computeBudget } from "./budget";
import { buildDossier, buildIcs, buildPacking, googleFlightsUrl } from "./dossier";
import { brief, centralRoute, decidedSlots, flightViaIcn, hoiAnBase, myKheBeachfront, option, riversideBoutique, slot, solveArgs, walkthroughOptions } from "./fixtures";
import { mergeDining } from "./meals";
import { solveDays } from "./solver";

const solved = solveDays(solveArgs());
const daysData: OptionData = { kind: "days", days: solved.days, unusedActivityIds: solved.unusedActivityIds };
const slots = decidedSlots();
const options = walkthroughOptions(daysData);
const budget = computeBudget({ brief: brief(), slots, options });
const build = () => buildDossier({ tripId: "trip-1", title: "Vietnam · 4 nights", version: 2, lockedAt: "2026-11-20T18:30:00Z", brief: brief(), slots, options, budget });
const d = build();

/** Minimal RFC 5545 reader: unfold lines, split events into property maps. */
function parseIcs(ics: string): { header: string[]; events: Record<string, string>[] } {
  const lines = ics.replace(/\r\n[ \t]/g, "").split("\r\n").filter((l) => l.length > 0);
  const header: string[] = [];
  const events: Record<string, string>[] = [];
  let cur: Record<string, string> | null = null;
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") cur = {};
    else if (line === "END:VEVENT") { if (cur) events.push(cur); cur = null; }
    else if (cur) cur[line.slice(0, line.indexOf(":"))] = line.slice(line.indexOf(":") + 1);
    else header.push(line);
  }
  return { header, events };
}

const diningPicks = (options.find((o) => o.data.kind === "dining")?.data as { picks: DiningPick[] } | undefined)?.picks ?? [];
const merged = mergeDining(solved.days, diningPicks);

describe("buildDossier", () => {
  it("matches the Dossier schema and carries the decided options in travel order", () => {
    expect(() => Dossier.parse(d)).not.toThrow();
    expect(d).toMatchObject({ tripId: "trip-1", title: "Vietnam · 4 nights", version: 2, lockedAt: "2026-11-20T18:30:00Z", budget });
    expect(d.route).toEqual(centralRoute);
    expect(d.flights).toEqual(flightViaIcn);
    expect(d.stays).toEqual([riversideBoutique, myKheBeachfront]);
    // The days carry the chosen restaurants: each meal with a pick is named after it and nothing else changes.
    expect(d.days).toEqual(merged);
    const named = merged.flatMap((day) => day.items).filter((i) => i.type === "meal" && i.title.includes(" · "));
    expect(named.length).toBeGreaterThan(0);
    for (const m of named) expect(m).toMatchObject({ cost: null });
    // Naming the tables never moves a stop: every stop keeps its hours (a ride may be set in front of the meal eaten at its far end).
    const stops = (days: typeof merged): unknown => days.map((day) => day.items.filter((i) => i.type !== "meal" && !/^Ride /.test(i.title)).map((i) => [i.id, i.start, i.end]));
    expect(stops(merged)).toEqual(stops(solved.days));
    expect(merged.map((day) => day.items.map((i) => i.id).sort())).toEqual(solved.days.map((day) => day.items.map((i) => i.id).sort()));
    expect(d.dining).toHaveLength(3);
    expect((d.logistics as { id: string }[]).map((i) => i.id)).toEqual(["evisa", "esim", "sandals"]); // skipped insurance is gone
  });

  it("orders stays by route even when the slots arrive out of order", () => {
    const shuffled = [...slots].reverse();
    expect(buildDossier({ tripId: "t", title: "t", version: 1, lockedAt: null, brief: brief(), slots: shuffled, options, budget }).stays).toEqual([riversideBoutique, myKheBeachfront]);
  });

  it("builds booking links: Google Flights by IATA and dates, the stay's own URL or a Maps search, tickets and tables", () => {
    const byLabel = new Map(d.bookingLinks.map((l) => [l.label, l]));
    const flights = byLabel.get("Flights JFK to DAD");
    expect(flights?.slotId).toBe("flights");
    expect(flights?.url).toBe(googleFlightsUrl("JFK", "DAD", "2027-02-21", "2027-02-26"));
    expect(flights?.url.startsWith("https://www.google.com/travel/flights?q=")).toBe(true);
    expect(decodeURIComponent(flights?.url ?? "")).toContain("Flights from JFK to DAD on 2027-02-21 through 2027-02-26");

    expect(byLabel.get("Book Riverside Boutique")).toMatchObject({ slotId: "stay:hoi-an", url: "https://example.com/riverside" });
    const maps = byLabel.get("Book My Khe Beachfront Hotel");
    expect(maps?.url.startsWith("https://www.google.com/maps/search/?api=1&query=")).toBe(true);
    expect(decodeURIComponent(maps?.url ?? "")).toContain("My Khe Beachfront Hotel");
    expect(maps?.url).toContain("query_place_id=place-mykhe");

    const cookingDay = solved.days.find((day) => day.items.some((i) => i.activityId === "cooking-class"));
    const cooking = byLabel.get("Book Tra Que cooking class");
    expect(cooking).toMatchObject({ slotId: "days", deadline: cookingDay?.date });
    expect(cooking?.url.startsWith("https://www.google.com/search?q=")).toBe(true);
    expect(byLabel.has("Book An Bang beach")).toBe(false); // free, no booking
    expect(byLabel.get("Reserve Morning Glory")).toMatchObject({ slotId: "dining", deadline: "2027-02-22" });
    expect(byLabel.has("Reserve Banh Mi Phuong")).toBe(false);
    for (const l of d.bookingLinks) expect(() => new URL(l.url)).not.toThrow();
  });

  it("derives the packing list from climate, month and what is planned", () => {
    expect(d.packing).toEqual(expect.arrayContaining([
      "Swimwear", // An Bang beach
      "Clothes that cover shoulders and knees (churches, temples and other sacred sites)", // My Son Sanctuary
      "Light, breathable clothing", // tropics
      "Light layer for cooler evenings", // central Vietnam in February
      "Neck pillow and eye mask for the long-haul flight",
      "Sandals that slip off easily", // checklist packing item
    ]));
    expect(d.packing).not.toContain("Packable rain jacket"); // dry season
    expect(d.packing).not.toContain("Warm coat, hat and gloves");
    expect(new Set(d.packing).size).toBe(d.packing.length);

    const july = buildPacking({ brief: brief({ dates: { start: "2027-07-10", end: "2027-07-14" } }), route: centralRoute, flights: null, days: [], dining: [], logistics: [] });
    expect(july).toContain("Packable rain jacket");
    expect(july).toContain("Swimwear"); // "An Bang beach" is a route highlight
    expect(buildPacking({ brief: brief(), route: { ...centralRoute, highlights: [] }, flights: null, days: [], dining: [], logistics: [] })).not.toContain("Swimwear");
    const oslo = { ...centralRoute, highlights: [], bases: [{ ...hoiAnBase, lat: 59.91, lng: 10.75 }] };
    expect(buildPacking({ brief: brief(), route: oslo, flights: null, days: [], dining: [], logistics: [] })).toContain("Warm coat, hat and gloves");
  });

  it("lists every stay on the taxi sheet with its area as the address", () => {
    expect(d.taxiSheet).toEqual([
      { name: "Riverside Boutique", address: "Old Town riverside, Hoi An", localAddress: null },
      { name: "My Khe Beachfront Hotel", address: "My Khe, Da Nang", localAddress: null },
    ]);
  });

  it("writes a valid iCalendar with one floating-time VEVENT per day item", () => {
    expect(d.ics.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(d.ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(d.ics.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/); // CRLF only
    for (const line of d.ics.split("\r\n")) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);

    const { header, events } = parseIcs(d.ics);
    expect(header).toEqual(expect.arrayContaining(["BEGIN:VCALENDAR", "VERSION:2.0", "END:VCALENDAR"]));
    expect(header.some((l) => l.startsWith("PRODID:"))).toBe(true);
    const items = merged.flatMap((day) => day.items.map((item) => ({ day, item })));
    expect(events).toHaveLength(items.length);
    expect((d.ics.match(/BEGIN:VEVENT/g) ?? []).length).toBe((d.ics.match(/END:VEVENT/g) ?? []).length);
    expect(new Set(events.map((e) => e.UID)).size).toBe(events.length);

    events.forEach((e, i) => {
      const { day, item } = items[i] ?? items[0]!;
      const stamp = (hhmm: string): string => `${day.date.replace(/-/g, "")}T${hhmm.replace(":", "")}00`;
      expect(e.DTSTART).toBe(stamp(item.start)); // no Z, no TZID: floating local time
      expect(e.DTEND).toBe(stamp(item.end));
      expect(e.DTSTAMP).toBe("20261120T183000Z");
      expect(e.SUMMARY?.replace(/\\([,;])/g, "$1")).toBe(item.title);
      expect("LOCATION" in e).toBe(item.lat !== null && item.lng !== null);
    });
    const arrival = events[0];
    expect(arrival).toMatchObject({ DTSTART: "20270222T104000", DTEND: "20270222T114000", SUMMARY: "Arrive at DAD" });
  });

  it("escapes text and folds long lines in the calendar", () => {
    const ics = buildIcs({
      tripId: "t", title: "Trip; with, punctuation", version: 1, lockedAt: null,
      days: [{ index: 0, date: "2027-02-22", baseId: "b", title: "", summary: "", items: [{
        id: "x", type: "activity", title: "Phở, bún chả; and a very long walk through every lantern-lit lane of the Old Town at dusk", start: "17:00", end: "18:00",
        activityId: null, placeId: null, lat: 15.8772, lng: 108.326, travelMinFromPrev: null, note: "Line one\nLine two", cost: null,
      }] }],
    });
    for (const line of ics.split("\r\n")) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    const { header, events } = parseIcs(ics);
    const BS = String.fromCharCode(92);
    expect(header).toContain(`X-WR-CALNAME:Trip${BS}; with${BS}, punctuation`);
    expect(events[0]?.SUMMARY).toBe(`Phở${BS}, bún chả${BS}; and a very long walk through every lantern-lit lane of the Old Town at dusk`);
    expect(events[0]?.DESCRIPTION).toBe(`Line one${BS}nLine two`);
    expect(events[0]?.GEO).toBe("15.877200;108.326000");
    expect(events[0]?.DTSTAMP).toBe("20270222T000000Z"); // deterministic without a lock time
  });

  it("is deterministic and ignores options that were only proposed", () => {
    expect(build()).toEqual(d);
    const open = [slot("route", "route", "Route", [], "decided", "opt-route"), slot("flights", "flights", "Flights", ["route"], "options_ready")];
    const partial = buildDossier({
      tripId: "t", title: "t", version: 1, lockedAt: null, brief: brief(), slots: open,
      options: [option("opt-route", "route", centralRoute), option("f", "flights", flightViaIcn, "proposed", "best_fit")],
      budget: computeBudget({ brief: brief(), slots: open, options: [] }),
    });
    expect(() => Dossier.parse(partial)).not.toThrow();
    expect(partial.flights).toBeNull();
    expect(partial.stays).toEqual([]);
    expect(partial.bookingLinks).toEqual([]);
    expect(parseIcs(partial.ics).events).toEqual([]);
  });

  it("keeps bring-your-own bookings and links open-jaw flights as two one-ways", () => {
    const openJaw = { ...flightViaIcn, inbound: { ...flightViaIcn.inbound, from: "SGN" } };
    const own = [
      slot("route", "route", "Route", [], "decided", "opt-route"),
      slot("flights", "flights", "Flights", ["route"], "decided", "f"),
      { ...slot("stay:hoi-an", "stay", "Stay · Hoi An", ["route"], "decided"), decision: { optionId: null, by: "external" as const, reason: null, external: { name: "Aunt's house" }, at: "2026-11-20T10:00:00Z" } },
    ];
    const r = buildDossier({ tripId: "t", title: "t", version: 1, lockedAt: null, brief: brief(), slots: own, options: [option("opt-route", "route", centralRoute), option("f", "flights", openJaw)], budget });
    expect(r.stays).toEqual([{ kind: "external", slotId: "stay:hoi-an", label: "Stay · Hoi An", name: "Aunt's house" }]);
    expect(r.taxiSheet).toEqual([]);
    expect(r.bookingLinks.map((l) => l.label)).toEqual(["Flight JFK to DAD", "Flight SGN to JFK"]);
    expect(decodeURIComponent(r.bookingLinks[1]?.url ?? "")).toContain("Flights from SGN to JFK on 2027-02-26 one way");
  });
});
