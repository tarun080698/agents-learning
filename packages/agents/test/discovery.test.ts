import { describe, expect, it } from "vitest";
import { dayIndexOf, eventDate } from "../src/discovery_scout/dated";
import { namedDates } from "../src/shared/dates";
import stored from "./fixtures/discoveries.json";

type Trip = { dates: { start: string; end: string }; discoveries: { id: string; title: string; detail: string; suggestedDayIndex: number }[] };
const trips = stored as unknown as Record<"awkward" | "boston" | "chicago" | "goa" | "japan" | "lisbon" | "vietnam", Trip>;
const dated = (k: keyof typeof trips) => Object.fromEntries(trips[k].discoveries.map((d) => [d.id, eventDate(d, trips[k].dates).date]));

describe("discovery scout: a dated event carries its date", () => {
  it("Boston: the Mahler concert on Sunday afternoon, April 11, 2027", () => {
    const d = trips.boston.discoveries.find((x) => x.id === "discovery-boston-philharmonic-britten-mahler")!;
    expect(d.detail).toContain("on Sunday afternoon, April 11, 2027");
    expect(eventDate(d, trips.boston.dates)).toEqual({ date: "2027-04-11", outside: false });
    expect(dayIndexOf("2027-04-11", trips.boston.dates.start)).toBe(2);
    // The market "runs on Saturdays through April 17": the trip's one Saturday, not the end of its season.
    expect(dated("boston")["discovery-somerville-winter-farmers-market"]).toBe("2027-04-10");
  });
  it("Chicago: Saturday, March 13, 2027", () => {
    expect(dated("chicago")).toEqual({ "discovery-chicago-river-dyeing": "2027-03-13" });
  });
  it("Lisbon: Sunday 16 May 2027, and of two named days the one it was suggested for", () => {
    expect(dated("lisbon")).toEqual({ "discovery-lx-rural-farmers-market": "2027-05-16", "discovery-coopera-market-fair": "2027-05-16" });
  });
  it("Goa: the Saturday market falls on December 19; a sunset has no date", () => {
    expect(dated("goa")).toEqual({ "discovery-arpora-saturday-night-market": "2026-12-19", "discovery-candolim-beach-sunset-shacks": null });
  });
  it("nightly and all-season things have no date", () => {
    expect(Object.values(dated("vietnam"))).toEqual([null, null, null]);
    expect(dated("japan")).toEqual({ "discovery-miyako-odori-geiko-dance": null });
    expect(dated("awkward")).toEqual({ "discovery-santa-llucia-christmas-fair": null });
  });
  it("the date decides the day, whatever day the model suggested", () => {
    for (const k of Object.keys(trips) as (keyof typeof trips)[]) {
      for (const d of trips[k].discoveries) {
        const { date } = eventDate(d, trips[k].dates);
        if (date) {
          expect(date >= trips[k].dates.start && date <= trips[k].dates.end).toBe(true);
          expect(dayIndexOf(date, trips[k].dates.start)).toBe(d.suggestedDayIndex);
        }
      }
    }
    const wrongDay = { ...trips.boston.discoveries[0]!, suggestedDayIndex: 0 };
    expect(dayIndexOf(eventDate(wrongDay, trips.boston.dates).date!, trips.boston.dates.start)).toBe(2);
  });
  it("the model's own date wins when it is a day of the trip, and one outside the trip rules the find out", () => {
    const trip = { start: "2027-04-09", end: "2027-04-11" };
    expect(eventDate({ title: "Concert", detail: "A concert.", date: "2027-04-10" }, trip)).toEqual({ date: "2027-04-10", outside: false });
    expect(eventDate({ title: "Marathon", detail: "The marathon is on April 19, 2027.", date: "2027-04-19" }, trip)).toEqual({ date: null, outside: true });
    expect(eventDate({ title: "Marathon", detail: "The marathon is on April 19, 2027.", date: "" }, trip)).toEqual({ date: null, outside: false });
    expect(eventDate({ title: "Jazz", detail: "Live jazz every Friday and Saturday.", date: "" }, { start: "2027-04-02", end: "2027-04-11" }).date).toBeNull();
  });
  it("reads dates the ways people write them", () => {
    const trip = { start: "2027-03-12", end: "2027-03-14" };
    expect(namedDates("on 2027-03-13, doors at 19:00", trip).inside).toEqual(["2027-03-13"]);
    expect(namedDates("the 13th of March", trip).inside).toEqual(["2027-03-13"]);
    expect(namedDates("Mar 14", trip).inside).toEqual(["2027-03-14"]);
    expect(namedDates("March 2027 is cold", trip)).toEqual({ inside: [], outside: [], byWeekday: [] });
    expect(namedDates("on April 2, 2027", trip).outside).toEqual(["2027-04-02"]);
    expect(namedDates("on Sunday", trip).byWeekday).toEqual(["2027-03-14"]);
    expect(namedDates("on Sunday", { start: "2027-03-07", end: "2027-03-14" }).byWeekday).toEqual([]);
  });
});
