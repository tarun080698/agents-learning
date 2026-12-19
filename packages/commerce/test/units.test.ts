import "./setup";
import { describe, expect, it } from "vitest";
import {
  activityLink, authorPriceFor, bookingMode, commerceConfig, compareItems, creatorShare, esimLink, formatMoney, hotelLink, insuranceLink, kooleeEligibility, kooleeLink,
  kooleePrice, linkSpecs, matchCredit, mockBookingProvider, mockPrice, modeFor, partnerIds, planItems, providerKey, snapshotOf, toMinor, withSub, zonedInstant,
  type BookableItem, type Snapshot, type StayDetails,
} from "../src/index";
import { dossier } from "./helpers";

const NO_IDS = partnerIds({});
const IDS = partnerIds({ GYG_PARTNER_ID: "GYG123", VIATOR_PID: "P00999", AIRALO_REF: "https://airalo.pxf.io/c/1/2/3", AWIN_ID: "111", AWIN_BOOKING_MID: "6776", INSURANCE_AFF_URL: "https://safetywing.com/?referenceID=ts" });

describe("partner links", () => {
  it("uses our partner ids when they are set, and the plain search marked affiliate:false when not", () => {
    const a = activityLink("Pena Palace Sintra", IDS);
    expect(a).toMatchObject({ partner: "getyourguide", affiliate: true, subParam: "cmp" });
    expect(new URL(a.dest).searchParams.get("partner_id")).toBe("GYG123");
    expect(new URL(a.dest).searchParams.get("q")).toBe("Pena Palace Sintra");

    const viator = activityLink("Pena Palace", partnerIds({ VIATOR_PID: "P00999" }));
    expect(viator).toMatchObject({ partner: "viator", affiliate: true, subParam: "campaign" });
    expect(new URL(viator.dest).searchParams.get("pid")).toBe("P00999");
    expect(new URL(viator.dest).searchParams.get("mcid")).toBe("42383");

    const plain = activityLink("Pena Palace", NO_IDS);
    expect(plain).toMatchObject({ partner: "getyourguide", affiliate: false, subParam: null });
    expect(plain.dest).not.toContain("partner_id");
  });

  it("wraps Booking.com in an Awin deep link with the search inside", () => {
    const q = { name: "Memmo Alfama", place: "Lisbon", checkIn: "2027-05-10", checkOut: "2027-05-13", adults: 2, children: 0, rooms: 1 };
    const l = hotelLink(q, IDS);
    expect(l).toMatchObject({ partner: "booking", affiliate: true, subParam: "clickref" });
    const u = new URL(l.dest);
    expect(u.hostname).toBe("www.awin1.com");
    expect(u.searchParams.get("awinmid")).toBe("6776");
    expect(u.searchParams.get("awinaffid")).toBe("111");
    const inner = new URL(u.searchParams.get("ued")!);
    expect(inner.hostname).toBe("www.booking.com");
    expect(inner.searchParams.get("checkin")).toBe("2027-05-10");
    expect(inner.searchParams.get("group_adults")).toBe("2");
    // Awin needs both ids: one alone gives the plain search.
    expect(hotelLink(q, partnerIds({ AWIN_ID: "111" }))).toMatchObject({ affiliate: false });
  });

  it("builds eSIM and insurance links, and ignores a non-https partner value", () => {
    const e = esimLink("PT", IDS);
    expect(e).toMatchObject({ partner: "airalo", affiliate: true, subParam: "subId1" });
    expect(new URL(e.dest).searchParams.get("u")).toBe("https://www.airalo.com/portugal-esim");
    expect(esimLink("PT", NO_IDS).dest).toBe("https://www.airalo.com/portugal-esim");
    expect(esimLink(null, NO_IDS).dest).toBe("https://www.airalo.com/");
    expect(insuranceLink(IDS)).toMatchObject({ affiliate: true, dest: "https://safetywing.com/?referenceID=ts" });
    expect(insuranceLink(NO_IDS).affiliate).toBe(false);
    expect(partnerIds({ AIRALO_REF: "javascript:alert(1)" }).airaloRef).toBeNull();
  });

  it("puts the click id in the partner's sub-id parameter", () => {
    expect(new URL(withSub("https://www.getyourguide.com/s/?q=x&partner_id=1", "cmp", "CLICK123")).searchParams.get("cmp")).toBe("CLICK123");
    expect(withSub("https://www.worldnomads.com/travel-insurance", null, "CLICK123")).toBe("https://www.worldnomads.com/travel-insurance");
  });

  it("makes links for every activity and stay, plus eSIM and insurance for a trip abroad only", () => {
    const abroad = linkSpecs(dossier(), NO_IDS);
    expect(abroad.map((l) => l.itemRef)).toEqual(["activity:act-tram", "activity:act-walk", "activity:act-pena", "stay:alfama", "stay:cascais", "esim", "insurance"]);
    const home = linkSpecs(dossier({ origin: "JFK", entry: "ORD" }), NO_IDS);
    expect(home.some((l) => l.itemRef === "esim" || l.itemRef === "insurance")).toBe(false);
  });
});

describe("money", () => {
  it("converts to minor units per currency", () => {
    expect(toMinor(12.345, "USD")).toBe(1235);
    expect(toMinor(1200, "JPY")).toBe(1200);
    expect(toMinor(1.2345, "KWD")).toBe(1235);
    expect(formatMoney(2900, "USD")).toBe("$29");
    expect(formatMoney(418, "USD")).toBe("$4.18");
  });

  it("gives the author 11% of our commission, rounded down", () => {
    expect(creatorShare(3800)).toBe(418);
    expect(creatorShare(9)).toBe(0);
    expect(creatorShare(10_000)).toBe(1100);
    expect(creatorShare(0)).toBe(0);
  });

  it("caps match credit at the lower of $25 and half our commission", () => {
    // Gap $40, commission $90 -> half is $45 -> the $25 cap wins.
    expect(matchCredit({ paidMinor: 104_000, authorMinor: 100_000, commissionMinor: 9_000, capMinor: 2_500 })).toBe(2_500);
    // Gap $40, commission $30 -> half our commission ($15) wins.
    expect(matchCredit({ paidMinor: 104_000, authorMinor: 100_000, commissionMinor: 3_000, capMinor: 2_500 })).toBe(1_500);
    // Gap $8 is below both caps.
    expect(matchCredit({ paidMinor: 100_800, authorMinor: 100_000, commissionMinor: 9_000, capMinor: 2_500 })).toBe(800);
    // Same price or cheaper, or no author price: nothing.
    expect(matchCredit({ paidMinor: 100_000, authorMinor: 100_000, commissionMinor: 9_000, capMinor: 2_500 })).toBe(0);
    expect(matchCredit({ paidMinor: 90_000, authorMinor: 100_000, commissionMinor: 9_000, capMinor: 2_500 })).toBe(0);
    expect(matchCredit({ paidMinor: 104_000, authorMinor: null, commissionMinor: 9_000, capMinor: 2_500 })).toBe(0);
    expect(matchCredit({ paidMinor: 104_000, authorMinor: 100_000, commissionMinor: 0, capMinor: 2_500 })).toBe(0);
  });
});

describe("modes and keys", () => {
  it("defaults to mock and refuses live unless enabled", () => {
    expect(bookingMode({})).toBe("mock");
    expect(bookingMode({ BOOKING_MODE: "sandbox" })).toBe("sandbox");
    expect(() => bookingMode({ BOOKING_MODE: "live" })).toThrow(/switched off/);
    expect(bookingMode({ BOOKING_MODE: "live", COMMERCE_LIVE: "1" })).toBe("live");
    expect(modeFor("stripe", { BOOKING_MODE: "sandbox", BOOKING_MODE_STRIPE: "mock" })).toBe("mock");
  });

  it("refuses a live Stripe key outside live mode and a test key in live mode, never echoing the key", () => {
    expect(providerKey("stripe", "sandbox", { STRIPE_SECRET_KEY: "sk_test_abc" })).toBe("sk_test_abc");
    expect(() => providerKey("stripe", "sandbox", { STRIPE_SECRET_KEY: "sk_live_abc" })).toThrow(/live key/);
    expect(() => providerKey("stripe", "sandbox", { STRIPE_SECRET_KEY: "sk_live_abc" })).not.toThrow(/sk_live_abc/);
    expect(() => providerKey("stripe", "live", { STRIPE_SECRET_KEY: "sk_test_abc", COMMERCE_LIVE: "1" })).toThrow(/test key/);
    expect(() => providerKey("stripe", "sandbox", {})).toThrow(/STRIPE_SECRET_KEY is not set/);
    expect(() => providerKey("duffel", "sandbox", { DUFFEL_TOKEN: "duffel_live_x" })).toThrow(/live key/);
    expect(providerKey("duffel", "sandbox", { DUFFEL_TOKEN: "duffel_test_x" })).toBe("duffel_test_x");
  });

  it("tells the UI what to label, without any secret", () => {
    const c = commerceConfig({ GYG_PARTNER_ID: "GYG123", STRIPE_SECRET_KEY: "sk_test_secret" });
    expect(c).toMatchObject({ mode: "mock", demo: true, payments: "mock", flightsInCheckout: false, creatorShareBps: 1100 });
    expect(c.partners.getyourguide.affiliate).toBe(true);
    expect(c.partners.booking.affiliate).toBe(false);
    expect(JSON.stringify(c)).not.toContain("GYG123");
    expect(JSON.stringify(c)).not.toContain("sk_test_secret");
  });
});

describe("plan items and snapshots", () => {
  it("prices flights, each stay for its nights and rooms, and each activity with a cost", () => {
    const items = planItems(dossier({ adults: 3 }));
    const byRef = Object.fromEntries(items.map((i) => [i.itemRef, i]));
    expect(byRef.flights?.amountMinor).toBe(144_000);
    // 3 adults -> 2 rooms: $200 x 3 nights x 2 rooms.
    expect(byRef["stay:alfama"]).toMatchObject({ amountMinor: 120_000, nights: 3 });
    expect((byRef["stay:alfama"]!.details as { checkIn: string }).checkIn).toBe("2027-05-10");
    expect((byRef["stay:cascais"]!.details as { checkIn: string; checkOut: string })).toMatchObject({ checkIn: "2027-05-13", checkOut: "2027-05-15" });
    expect(byRef["activity:act-pena"]?.amountMinor).toBe(6_000);
    expect(byRef["activity:act-walk"]).toBeUndefined();
  });

  it("compares a copy per person, counting stays and activities but never flights", () => {
    const source = dossier();
    const snap: Snapshot = { ...snapshotOf(source), capturedAt: new Date().toISOString() };
    // Same plan, flights much dearer: still "same price or better".
    const copy = dossier({ flightTotal: 3_000 });
    const same = compareItems(planItems(copy), 2, snap, 1, "USD", source.tripId);
    expect(same.status).toBe("same_or_better");
    expect(same.badge).toBe(true);
    expect(same.items.find((i) => i.itemRef === "flights")).toMatchObject({ counted: false });
    // One stay $20 a night dearer: higher.
    const dearer = dossier({ stays: [{ baseId: "alfama", name: "Memmo Alfama", perNight: 220, nights: 3 }, { baseId: "cascais", name: "Farol Hotel", perNight: 150, nights: 2 }] });
    const higher = compareItems(planItems(dearer), 2, snap, 1, "USD", source.tripId);
    expect(higher.status).toBe("higher");
    expect(higher.items.find((i) => i.itemRef === "stay:alfama")?.diff?.minor).toBe(3_000); // $60 for the room over 3 nights, per person
  });

  it("scales the author's stay price per person per night to the copier's party and nights", () => {
    const item = { kind: "stay" as const, amountMinor: 60_000, nights: 3 };
    expect(authorPriceFor(item, { party: 2 }, { party: 4, nights: 3 })).toBe(120_000);
    expect(authorPriceFor(item, { party: 2 }, { party: 2, nights: 5 })).toBe(100_000);
    expect(authorPriceFor({ kind: "activity", amountMinor: 6_000, nights: null }, { party: 2 }, { party: 3, nights: null })).toBe(9_000);
  });
});

describe("Koolee", () => {
  const now = new Date("2027-05-01T12:00:00Z");

  it("is offered for flights out of JFK, LGA or EWR only", () => {
    expect(kooleeEligibility(dossier({ origin: "JFK" }), now)).toMatchObject({ eligible: true, airport: "JFK", flightDate: "2027-05-10", flightTime: "19:30", pickupDate: "2027-05-10" });
    expect(kooleeEligibility(dossier({ origin: "EWR" }), now).eligible).toBe(true);
    expect(kooleeEligibility(dossier({ origin: "BOS" }), now)).toMatchObject({ eligible: false, reason: expect.stringMatching(/JFK/) });
    expect(kooleeEligibility(dossier({ origin: "JFK", mode: "train" }), now).eligible).toBe(false);
    expect(kooleeEligibility(dossier({ origin: "JFK", lockedAt: null }), now).eligible).toBe(false);
    expect(kooleeEligibility(dossier({ origin: "JFK", status: "traveling" }), now).eligible).toBe(false);
    expect(kooleeEligibility(dossier({ origin: "JFK" }), new Date("2027-05-11T00:00:00Z")).reason).toMatch(/already left/);
  });

  it("picks the bags up the evening before an early flight", () => {
    expect(kooleeEligibility(dossier({ origin: "LGA", depart: "2027-05-10T07:15" }), now).pickupDate).toBe("2027-05-09");
  });

  it("reads the departure in New York time", () => {
    // 19:30 in New York in May is 23:30 UTC (daylight saving), in January 00:30 UTC the next day.
    expect(zonedInstant("2027-05-10", "19:30", "America/New_York").toISOString()).toBe("2027-05-10T23:30:00.000Z");
    expect(zonedInstant("2027-01-10", "19:30", "America/New_York").toISOString()).toBe("2027-01-11T00:30:00.000Z");
  });

  it("prices $29 + $15 a bag with 10% off from three bags", () => {
    expect(kooleePrice(2).totalMinor).toBe(5_900);
    expect(kooleePrice(1).totalMinor).toBe(4_400);
    expect(kooleePrice(3).totalMinor).toBe(6_660);
  });

  it("prefills the booking link from the one config object", () => {
    const e = kooleeEligibility(dossier({ origin: "JFK" }), now);
    const u = new URL(kooleeLink(e, { bags: 2, party: 2, env: { KOOLEE_REF: "TS2027" } }));
    expect(u.origin).toBe("https://getkoolee.com");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ airport: "JFK", flight_date: "2027-05-10", flight_time: "19:30", pickup_date: "2027-05-10", bags: "2", party: "2", ref: "TS2027", utm_source: "tripstudio" });
    expect(new URL(kooleeLink(e, { bags: 1, party: 1, env: { KOOLEE_BOOKING_URL: "https://staging.getkoolee.com/book" } })).pathname).toBe("/book");
  });
});

describe("mock provider", () => {
  const item = { itemRef: "stay:alfama", label: "Memmo Alfama", plannedMinor: 60_000 };

  it("drifts at most 8% a day, the same all day", () => {
    for (const day of ["2027-01-01", "2027-01-02", "2027-01-03", "2027-01-04"]) {
      const p = mockPrice(item, { today: day });
      expect(Math.abs(p - 60_000)).toBeLessThanOrEqual(4_800);
      expect(mockPrice(item, { today: day })).toBe(p);
    }
    expect(mockPrice(item, { drift: 0.1 })).toBe(66_000);
  });

  it("sells out, fails and confirms with TEST- codes on demand", async () => {
    const details = planItems(dossier()).find((i) => i.itemRef === "stay:alfama")!.details as StayDetails;
    const full: BookableItem = { ...item, kind: "stay", currency: "USD", details };
    const party = { adults: 2, children: 0, rooms: 1 };
    await expect(mockBookingProvider("stay", { soldOut: ["stay:alfama"] }).quote(full, party)).rejects.toMatchObject({ code: "sold_out" });
    const ok = mockBookingProvider("stay", { sellOutRate: 0, drift: 0 });
    const q = await ok.quote(full, party);
    const h = await ok.hold!(q, full);
    const c = await ok.book({ item: full, quote: q, hold: h, holder: { firstName: "A", lastName: "B", email: "a@b.co" }, payment: { provider: "mock", ref: "x" }, reference: "r" });
    expect(c.code).toMatch(/^TEST-[A-Z0-9]{6}$/);
    await expect(mockBookingProvider("stay", { sellOutRate: 0, failBook: ["*"] }).book({ item: full, quote: q, hold: h, holder: { firstName: "A", lastName: "B", email: "a@b.co" }, payment: { provider: "mock", ref: "x" }, reference: "r" })).rejects.toMatchObject({ code: "failed" });
  });
});
