import { crc32, inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { HOI_AN, JAPAN, LISBON, MEXICO, summary } from "../../dev/og/fixture";
import { grainPng, speckPng } from "../grain";
import { photoSource, sniffImage } from "../source";
import { compact, firstName, homeLine, initialsOf, inviteCard, placeCard, plainBrandCard, plainInviteCard, plainShareCard, profileCard, routeOf, routeString, titleSize, tripCard } from "../text";

describe("routeOf", () => {
  it("reads like a departures board: origin, then each base with its nights", () => {
    expect(routeString(routeOf(HOI_AN.summary))).toBe("JFK → Hội An 3N → Huế 2N");
    expect(routeOf(HOI_AN.summary).stops[0]).toEqual({ code: true, label: "JFK", nights: null });
  });

  it("falls back to the destination when there are no bases, and keeps a non-code origin as written", () => {
    expect(routeString(routeOf(summary({ title: "Weekend", destination: "Montréal", origin: "Boston" })))).toBe("Boston → Montréal");
    expect(routeString(routeOf(summary({ title: "Weekend", destination: "Montréal", origin: null })))).toBe("Montréal");
  });

  it("cuts a long route to fit one line and says how many more", () => {
    const r = routeOf(JAPAN.summary);
    expect(r.stops.map((s) => s.label)).toEqual(["SFO", "Tokyo", "Hakone", "Kyoto"]);
    expect(r.more).toBe(5);
    expect(routeString(r)).toBe("SFO → Tokyo 5N → Hakone 1N → Kyoto 4N +5 more");
  });

  it("always shows the first place, however long its name", () => {
    const r = routeOf(summary({ title: "x", bases: [{ name: "Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch", nights: 2, lat: null, lng: null }, { name: "Cardiff", nights: 1, lat: null, lng: null }] }));
    expect(r.stops).toHaveLength(2);
    expect(r.more).toBe(1);
  });
});

describe("words", () => {
  it("sizes a title to its room, within bounds", () => {
    const o = { width: 760, lines: 2, max: 96, min: 58 };
    expect(titleSize("Lisbon", o)).toBe(96);
    expect(titleSize("Three weeks across Japan: Tokyo, Kyoto, Osaka, Hiroshima and the islands of the Seto Inland Sea", o)).toBe(58);
    const mid = titleSize("Central Vietnam with the kids and grandparents", o);
    expect(mid).toBeGreaterThan(58);
    expect(mid).toBeLessThan(96);
  });

  it("greets the organizer by first name, couples and families by the whole name", () => {
    expect(firstName("Maya Okafor")).toBe("Maya");
    expect(firstName("  Ana   Ribeiro ")).toBe("Ana");
    expect(firstName("Dev & Priya")).toBe("Dev & Priya");
    expect(firstName("The Lopez Four")).toBe("The Lopez Four");
    expect(firstName("")).toBeNull();
    expect(firstName(null)).toBeNull();
  });

  it("counts, home airports and initials", () => {
    expect([compact(0), compact(980), compact(1240), compact(14_400)]).toEqual(["0", "980", "1.2k", "14k"]);
    expect(homeLine("jfk")).toBe("JFK · New York");
    expect(homeLine("Lisbon")).toBeNull();
    expect(homeLine(null)).toBeNull();
    expect(initialsOf("Ana Ribeiro")).toBe("AR");
    expect(initialsOf("Dev & Priya")).toBe("DP");
    expect(initialsOf("")).toBe("·");
  });
});

describe("tripCard", () => {
  it("says the title, route, nights, party and cost per person, with the stamp and the author", () => {
    const d = tripCard(LISBON, null);
    expect(d).toMatchObject({ kind: "trip", title: "Lisbon and Porto", dates: "May 2–9", verified: "verified", demo: false, photo: null });
    expect(d.author).toEqual({ handle: "ana_on_trains", name: "Ana Ribeiro", tick: "verified_traveler" });
    expect(d.stats).toEqual([{ label: "Nights", value: "7" }, { label: "Travelers", value: "2" }, { label: "Per person", value: "$2,140" }]);
  });

  it("leaves out a cost it does not have, says Solo, and keeps the Demo label", () => {
    const d = tripCard(JAPAN, "data:image/jpeg;base64,AAAA");
    expect(d.stats).toEqual([{ label: "Nights", value: "20" }, { label: "Traveler", value: "Solo" }]);
    expect(d.demo).toBe(true);
    expect(d.photo).toBe("data:image/jpeg;base64,AAAA");
  });

  it("names children in the party", () => {
    expect(tripCard(HOI_AN, null).stats[1]).toEqual({ label: "2 adults, 1 child", value: "3" });
  });

  it("carries only what the card draws: no caption, moments, bookings or other people", () => {
    const post = { ...LISBON, caption: "private note", moments: [{ title: "x", dayIndex: 0, note: "y" }] };
    expect(Object.keys(tripCard(post, null)).sort()).toEqual(["author", "dates", "demo", "kind", "photo", "route", "stats", "title", "verified"]);
    expect(JSON.stringify(tripCard(post, null))).not.toContain("private note");
  });
});

describe("plain cards", () => {
  it("a share link without a post shows the plan's title and nothing else", () => {
    expect(plainShareCard("Lisbon and Porto")).toEqual({ kind: "plain", eyebrow: "A trip plan, shared", title: "Lisbon and Porto", line: expect.any(String) });
    expect(plainShareCard(null).title).not.toBe("");
    expect(plainBrandCard().kind).toBe("plain");
  });

  it("an expired invite names no trip and no person", () => {
    const d = plainInviteCard();
    expect(JSON.stringify(d)).not.toMatch(/Maya|Hội An/);
    expect(d.title).toBe("Plan the trip together");
  });
});

describe("profileCard", () => {
  const p = { name: "Ana Ribeiro", handle: "ana_on_trains", tick: "verified_traveler" as const, homeAirport: "JFK", demo: false, stats: { trips: 7, stars: 48, copies: 1240, bookedCopies: 61, followers: 3, following: 1 } };

  it("lists the three most-copied trips, most first", () => {
    const d = profileCard(p, [MEXICO, LISBON, HOI_AN, JAPAN]);
    expect(d.listLabel).toBe("Most copied");
    expect(d.trips).toEqual([{ title: "Lisbon and Porto", note: "27 copies" }, { title: "Hội An and Huế", note: "14 copies" }, { title: "Oaxaca for the food", note: "9 copies" }]);
    expect(d.stats).toEqual([{ label: "Trips", value: "7" }, { label: "Stars", value: "48" }, { label: "Copies", value: "1.2k" }]);
    expect(d.home).toBe("JFK · New York");
  });

  it("shows the latest trips before anyone has copied one, and nothing for a new profile", () => {
    const none = (x: typeof LISBON) => ({ ...x, stats: { ...x.stats, copies: 0, bookedCopies: 0 } });
    const d = profileCard(p, [none(MEXICO), none(LISBON)]);
    expect(d.listLabel).toBe("Latest trips");
    expect(d.trips.map((t) => t.title)).toEqual(["Oaxaca for the food", "Lisbon and Porto"]);
    expect(profileCard(p, []).trips).toEqual([]);
  });
});

describe("inviteCard", () => {
  it("is the trip, its route and the organizer's first name only", () => {
    const d = inviteCard("Hội An and Huế", "Maya Okafor", HOI_AN.summary);
    expect(d).toEqual({ kind: "invite", title: "Hội An and Huế", organizer: "Maya", route: routeOf(HOI_AN.summary), dates: "Dec 10–15" });
    expect(JSON.stringify(d)).not.toContain("Okafor");
  });

  it("works without an organizer or a route", () => {
    expect(inviteCard("Japan", null, null)).toEqual({ kind: "invite", title: "Japan", organizer: null, route: null, dates: null });
  });
});

describe("placeCard", () => {
  it("shows three trips and how many there are", () => {
    const d = placeCard("Trips to", "Hội An", [HOI_AN, LISBON, JAPAN, MEXICO], { cap: 24, where: "Vietnam" });
    expect(d.trips.map((t) => t.title)).toEqual(["Hội An and Huế", "Lisbon and Porto", "Three weeks across Japan: Tokyo, Kyoto, Osaka, Hiroshima and the islands of the Seto Inland Sea"]);
    expect(d.trips[0]).toMatchObject({ note: "5 nights · @maya_eats", verified: "booked" });
    expect(d.count).toBe("4 trips");
    expect(d.where).toBe("Vietnam");
    expect(d.demo).toBe(false);
  });

  it("says 24+ when the list was cut off, and nothing when there is none", () => {
    expect(placeCard("Trips to", "Lisbon", Array.from({ length: 24 }, () => LISBON), { cap: 24 }).count).toBe("24+ trips");
    expect(placeCard("Trips from", "JFK", [LISBON, LISBON], { cap: 24, more: true }).count).toBe("2+ trips");
    expect(placeCard("Trips to", "Ulaanbaatar", [], { cap: 24 })).toMatchObject({ count: "No trips yet", trips: [], demo: false });
  });

  it("drops a where that only repeats the place, and labels a card of sample trips Demo", () => {
    expect(placeCard("Trips to", "Vietnam", [LISBON], { cap: 24, where: "vietnam" }).where).toBeNull();
    expect(placeCard("Trips to", "Japan", [JAPAN], { cap: 24 }).demo).toBe(true);
  });
});

describe("cover photos", () => {
  it("reads only our own two photo sources", () => {
    expect(photoSource("/api/photo?ref=places%2Fabc%2Fphotos%2Fxyz&w=800")).toEqual({ kind: "place", ref: "places/abc/photos/xyz", w: 800 });
    expect(photoSource("/api/photo?ref=abc&w=99999")).toEqual({ kind: "place", ref: "abc", w: 1600 });
    expect(photoSource("/api/media/0db5a4da-29db-4ca9-8b53-44cc3f51a0eb")).toEqual({ kind: "media", id: "0db5a4da-29db-4ca9-8b53-44cc3f51a0eb" });
    expect(photoSource("https://cdn.example.com/a.jpg")).toBeNull();
    expect(photoSource("//cdn.example.com/api/photo?ref=abc")).toBeNull();
    expect(photoSource("/api/media/../../etc/passwd")).toBeNull();
    expect(photoSource("/api/photo")).toBeNull();
    expect(photoSource(null)).toBeNull();
  });

  it("knows an image by its first bytes, not its name", () => {
    expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("image/png");
    expect(sniffImage(new Uint8Array([...Buffer.from("RIFF"), 0, 0, 0, 0, ...Buffer.from("WEBP")]))).toBe("image/webp");
    expect(sniffImage(new Uint8Array([...Buffer.from("GIF89a")]))).toBeNull();
    expect(sniffImage(new Uint8Array([...Buffer.from("<svg")]))).toBeNull();
  });
});

describe("grain", () => {
  it("is a valid RGBA PNG of the size asked for", () => {
    for (const png of [grainPng(64), speckPng([244, 239, 229], 32)]) {
      expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const len = png.readUInt32BE(8);
      expect(png.toString("latin1", 12, 16)).toBe("IHDR");
      const size = png.readUInt32BE(16);
      expect(png.readUInt32BE(20)).toBe(size);
      expect(png.readUInt32BE(16 + len)).toBe(crc32(png.subarray(12, 16 + len)));
      const idatLen = png.readUInt32BE(33);
      expect(png.toString("latin1", 37, 41)).toBe("IDAT");
      expect(inflateSync(png.subarray(41, 41 + idatLen)).length).toBe((size * 4 + 1) * size);
    }
  });

  it("is the same tile every time", () => {
    expect(grainPng(32).equals(grainPng(32))).toBe(true);
  });
});
