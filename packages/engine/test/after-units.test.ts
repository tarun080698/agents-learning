import { describe, expect, it } from "vitest";
import { Booking, type ChecklistItem, type FlightData } from "@trip/protocol";
import {
  FLAG_DEFAULTS, MONITOR, checkinFindings, coerceFlags, deadlineFindings, debriefProposals, departureInstant, emailText, monitorDue, nameSimilarity, statusFor,
  unbookedFindings, verifyBooking, weatherFindings, bookingFileType,
} from "../src/index";

const at = (iso: string): Date => new Date(iso);
const booking = (b: Partial<Booking>): Booking => Booking.parse({ kind: "stay", ...b });

describe("trip status after the lock", () => {
  const base = { start: "2027-02-22", end: "2027-02-26", booked: 0, total: 3, returned: false };
  it("ready until every required item is booked, then booked", () => {
    expect(statusFor({ ...base, status: "ready", today: "2027-01-10" })).toBe("ready");
    expect(statusFor({ ...base, status: "ready", booked: 2, today: "2027-01-10" })).toBe("ready");
    expect(statusFor({ ...base, status: "ready", booked: 3, today: "2027-01-10" })).toBe("booked");
    // A booking that is removed again takes the trip back to ready.
    expect(statusFor({ ...base, status: "booked", booked: 2, today: "2027-01-10" })).toBe("ready");
    // Nothing to book (flights brought from outside, no stays) is not "booked".
    expect(statusFor({ ...base, status: "ready", booked: 0, total: 0, today: "2027-01-10" })).toBe("ready");
  });
  it("traveling from the start date, completed after the end date or when the traveler says so", () => {
    expect(statusFor({ ...base, status: "booked", booked: 3, today: "2027-02-21" })).toBe("booked");
    expect(statusFor({ ...base, status: "ready", today: "2027-02-22" })).toBe("traveling");
    expect(statusFor({ ...base, status: "booked", booked: 3, today: "2027-02-26" })).toBe("traveling");
    expect(statusFor({ ...base, status: "traveling", today: "2027-02-27" })).toBe("completed");
    expect(statusFor({ ...base, status: "ready", returned: true, today: "2027-01-10" })).toBe("completed");
  });
  it("leaves drafts, plans in progress and archived trips alone", () => {
    for (const status of ["draft", "planning", "archived"] as const) expect(statusFor({ ...base, status, booked: 3, today: "2027-03-01" })).toBe(status);
  });
});

describe("checking a confirmation against the plan", () => {
  const stay = { kind: "stay" as const, plan: { start: "2027-02-22", end: "2027-02-25", from: null, to: null, name: "Riverside Boutique Hoi An" } };
  const flight = { kind: "flight" as const, plan: { start: "2027-02-21", end: "2027-02-26", from: "JFK", to: "DAD", name: "Korean Air" } };
  it("matches when dates and the property line up, whatever the wording of the name", () => {
    expect(verifyBooking(booking({ startDate: "2027-02-22", endDate: "2027-02-25", propertyName: "Riverside Boutique Hotel & Spa" }), stay)).toEqual([]);
    expect(verifyBooking(booking({ confirmationCode: "X1" }), stay)).toEqual([]); // says nothing the plan contradicts
  });
  it("says exactly which dates differ", () => {
    expect(verifyBooking(booking({ startDate: "2027-02-23", endDate: "2027-02-26", propertyName: "Riverside Boutique" }), stay)).toEqual(["Confirmation is for Feb 23–26, the plan has Feb 22–25."]);
  });
  it("notices another property and another kind of booking", () => {
    expect(verifyBooking(booking({ startDate: "2027-02-22", endDate: "2027-02-25", propertyName: "Garden Homestay" }), stay)).toEqual(['Confirmation is for "Garden Homestay", the plan has "Riverside Boutique Hoi An".']);
    expect(verifyBooking(booking({ kind: "flight", fromAirport: "JFK", toAirport: "DAD" }), stay)[0]).toContain("Confirmation is for a flight");
  });
  it("checks flight airports and each date", () => {
    expect(verifyBooking(booking({ kind: "flight", fromAirport: "jfk", toAirport: "DAD", startDate: "2027-02-21", endDate: "2027-02-26" }), flight)).toEqual([]);
    expect(verifyBooking(booking({ kind: "flight", fromAirport: "JFK", toAirport: "HAN", startDate: "2027-02-21" }), flight)).toEqual(["Confirmation is for JFK → HAN, the plan has JFK → DAD."]);
    expect(verifyBooking(booking({ kind: "flight", startDate: "2027-02-22" }), flight)).toEqual(["Confirmation departs Feb 22, the plan has Feb 21."]);
    expect(verifyBooking(booking({ kind: "flight", endDate: "2027-02-27" }), flight)).toEqual(["Confirmation returns Feb 27, the plan has Feb 26."]);
  });
  it("name similarity ignores generic hotel words and accents", () => {
    expect(nameSimilarity("Hôtel Riverside Boutique", "riverside boutique resort & spa")).toBe(1);
    expect(nameSimilarity("My Khe Beachfront", "Garden Homestay")).toBe(0);
  });
});

describe("trip monitor: when a trip is due", () => {
  const now = at("2027-02-10T12:00:00Z");
  const base = { status: "ready" as const, amending: false, end: "2027-02-26", now };
  it("is due when never checked, or when the last check is older than the interval", () => {
    expect(monitorDue({ ...base, lastCheckedAt: null })).toBe(true);
    expect(monitorDue({ ...base, lastCheckedAt: "2027-02-10T07:00:00Z" })).toBe(false); // 5 h ago
    expect(monitorDue({ ...base, lastCheckedAt: "2027-02-10T06:00:00Z" })).toBe(true); // 6 h ago
    expect(monitorDue({ ...base, lastCheckedAt: "2027-02-10T11:00:00Z", intervalHours: 1 })).toBe(true);
  });
  it("never for drafts, completed, archived, amending or finished trips", () => {
    for (const status of ["draft", "planning", "completed", "archived"] as const) expect(monitorDue({ ...base, status, lastCheckedAt: null })).toBe(false);
    expect(monitorDue({ ...base, amending: true, lastCheckedAt: null })).toBe(false);
    expect(monitorDue({ ...base, status: "traveling", end: "2027-02-09", lastCheckedAt: null })).toBe(false);
    expect(monitorDue({ ...base, status: "traveling", lastCheckedAt: null })).toBe(true); // the flight home still gets its reminder
  });
});

describe("trip monitor: rules", () => {
  const days = [
    { index: 0, date: "2027-02-22", place: "Hoi An", outdoor: ["Old Town walk"] },
    { index: 1, date: "2027-02-23", place: "Hoi An", outdoor: ["My Son Sanctuary", "Cam Thanh boats", "An Bang beach"] },
    { index: 2, date: "2027-02-24", place: "Da Nang", outdoor: [] },
  ];
  const wx = (date: string, o: Partial<{ highC: number; precipMm: number; precipProbability: number }>) => ({ [date]: { date, highC: o.highC ?? 28, precipMm: o.precipMm ?? 0, precipProbability: o.precipProbability ?? 10, summary: "" } });

  it("weather: heavy rain on an outdoor day, heat on any day, and only within ten days of departure", () => {
    const weather = { ...wx("2027-02-23", { precipMm: 18, precipProbability: 90 }), ...wx("2027-02-24", { precipMm: 22, highC: 36 }) };
    const found = weatherFindings({ today: "2027-02-15", start: "2027-02-22", days, weather });
    expect(found.map((f) => f.key)).toEqual(["weather:rain:2027-02-23", "weather:heat:2027-02-24"]); // the indoor day gets no rain notice
    expect(found[0]).toMatchObject({ severity: "warning", title: "Heavy rain forecast for Day 2 (Feb 23)" });
    expect(found[0]?.detail).toContain("About 18 mm is expected in Hoi An");
    expect(found[0]?.detail).toContain("My Son Sanctuary and Cam Thanh boats and 1 more");
    expect(found[1]?.title).toBe("A hot day: 36°C on Day 3 (Feb 24)");
    expect(weatherFindings({ today: "2027-02-11", start: "2027-02-22", days, weather })).toEqual([]); // 11 days out
    expect(weatherFindings({ today: "2027-02-15", start: "2027-02-22", days, weather: wx("2027-02-23", { precipMm: 4, precipProbability: 60 }) })).toEqual([]); // a shower
    expect(weatherFindings({ today: "2027-02-15", start: "2027-02-22", days, weather: wx("2027-02-23", { precipMm: 6, precipProbability: 85 }) })).toHaveLength(1); // near-certain and wet enough
    expect(MONITOR.weatherWindowDays).toBe(10);
  });

  it("deadlines: approaching within a week, passed, and silent once done or skipped", () => {
    const item = (o: Partial<ChecklistItem>): ChecklistItem => ({ id: "e-visa", category: "entry", title: "e-visa", detail: "Allow three working days.", deadline: "2027-02-15", cost: 25, choices: ["remind", "done"], choice: null, sources: [], ...o });
    expect(deadlineFindings({ today: "2027-02-01", items: [item({})] })).toEqual([]);
    expect(deadlineFindings({ today: "2027-02-12", items: [item({})] })[0]).toMatchObject({ key: "deadline:e-visa:soon", severity: "warning", title: "Due in 3 days: e-visa" });
    expect(deadlineFindings({ today: "2027-02-15", items: [item({})] })[0]?.title).toBe("Due today: e-visa");
    expect(deadlineFindings({ today: "2027-02-16", items: [item({})] })[0]).toMatchObject({ key: "deadline:e-visa:passed", severity: "critical", title: "Deadline passed: e-visa" });
    expect(deadlineFindings({ today: "2027-02-16", items: [item({ choice: "done" }), item({ id: "x", deadline: null })] })).toEqual([]);
  });

  it("check-in: one reminder per flight inside its last 24 hours, in the airport's own time", () => {
    const leg = (from: string, to: string, departLocal: string) => ({ from, to, stops: 1, via: ["ICN"], departLocal, arriveLocal: null, durationHours: 20, airline: "Korean Air" });
    const flights: FlightData = { kind: "flights", summary: "1 stop via ICN", outbound: leg("JFK", "DAD", "2027-02-21T09:15"), inbound: leg("DAD", "JFK", "2027-02-26T22:40"), price: { amount: 1120, currency: "USD", basis: "total", freshness: "estimate", checkedAt: "2027-01-01T00:00:00Z" }, baggageNote: null };
    // 09:15 at JFK (about UTC-5) is 14:15 UTC.
    expect(departureInstant("2027-02-21T09:15", "JFK")).toBe(Date.parse("2027-02-21T14:15:00Z"));
    expect(checkinFindings({ now: at("2027-02-20T13:00:00Z"), flights })).toEqual([]); // 25 h before
    const open = checkinFindings({ now: at("2027-02-20T15:00:00Z"), flights, code: "ABC123" });
    expect(open.map((f) => f.key)).toEqual(["checkin:out:2027-02-21T09:15"]);
    expect(open[0]?.title).toBe("Check in for your flight to DAD");
    expect(open[0]?.detail).toContain("your confirmation is ABC123");
    expect(checkinFindings({ now: at("2027-02-21T15:00:00Z"), flights })).toEqual([]); // already gone
    expect(checkinFindings({ now: at("2027-02-26T10:00:00Z"), flights }).map((f) => f.key)).toEqual(["checkin:back:2027-02-26T22:40"]);
    expect(checkinFindings({ now: at("2027-02-20T15:00:00Z"), flights: null })).toEqual([]);
  });

  it("unbooked: required items only, once at 21, 7 and 3 days before departure", () => {
    const items = [
      { slotId: "flights", label: "Flights", required: true, booked: false },
      { slotId: "stay:hoi-an", label: "Stay · Hoi An", required: true, booked: true },
      { slotId: "days", label: "Cooking class", required: false, booked: false },
    ];
    expect(unbookedFindings({ today: "2027-01-20", start: "2027-02-22", items })).toEqual([]); // 33 days out
    const far = unbookedFindings({ today: "2027-02-02", start: "2027-02-22", items });
    expect(far).toHaveLength(1);
    expect(far[0]).toMatchObject({ key: "unbooked:flights:21", severity: "info", title: "Flights: not booked yet, 20 days before departure" });
    expect(unbookedFindings({ today: "2027-02-16", start: "2027-02-22", items })[0]).toMatchObject({ key: "unbooked:flights:7", severity: "warning" });
    expect(unbookedFindings({ today: "2027-02-20", start: "2027-02-22", items })[0]?.key).toBe("unbooked:flights:3");
    expect(unbookedFindings({ today: "2027-02-22", start: "2027-02-22", items })[0]?.title).toContain("you leave today");
    expect(unbookedFindings({ today: "2027-02-23", start: "2027-02-22", items })).toEqual([]);
  });
});

describe("debrief answers become preferences to confirm", () => {
  const none = new Set<string>();
  it("pace, issues and the best part each suggest one memory, three at most", () => {
    expect(debriefProposals({ pace: "right", issues: [], bestTags: null, known: none })).toEqual([]);
    expect(debriefProposals({ pace: "too_packed", issues: [], bestTags: null, known: none }).map((p) => p.key)).toEqual(["pace.relaxed"]);
    expect(debriefProposals({ pace: "too_slow", issues: ["rushed"], bestTags: null, known: none }).map((p) => p.key)).toEqual(["pace.packed"]); // the pace answer wins
    const all = debriefProposals({ pace: "too_packed", issues: ["early", "far", "crowds"], bestTags: { culture: 0.9, food_adventure: 0.7 }, known: none });
    expect(all.map((p) => p.key)).toEqual(["pace.relaxed", "mornings.slow", "stay.walkable"]);
    expect(debriefProposals({ pace: "right", issues: [], bestTags: { culture: 0.9, beach: 0.4 }, known: none }).map((p) => p.key)).toEqual(["likes.culture"]);
    expect(debriefProposals({ pace: "right", issues: [], bestTags: { culture: 0.5 }, known: none })).toEqual([]); // not a strong enough signal
  });
  it("never proposes what is already known", () => {
    expect(debriefProposals({ pace: "too_packed", issues: ["far"], bestTags: null, known: new Set(["pace.relaxed"]) }).map((p) => p.key)).toEqual(["stay.walkable"]);
  });
});

describe("feature flags", () => {
  it("every flag has a safe default, and bad values fall back to it", () => {
    expect(FLAG_DEFAULTS).toMatchObject({ "duels.enabled": true, "duels.max": 4, "duels.style": "duel", "speculation.enabled": true, "monitor.enabled": true, "monitor.price_recheck": false, "critic.final_review": true, "express.offer_after_delegations": 2, "discoveries.enabled": true });
    expect(coerceFlags({ "duels.max": 9, "duels.style": "carousel", "duels.enabled": "false", "monitor.price_recheck": "yes", unknown: 1 })).toEqual({ ...FLAG_DEFAULTS, "duels.max": 5, "duels.enabled": false });
    expect(coerceFlags({ "duels.max": -3, "duels.style": "vibe_board" })).toMatchObject({ "duels.max": 0, "duels.style": "vibe_board" });
    expect(coerceFlags(null)).toEqual(FLAG_DEFAULTS);
  });
});

describe("uploaded confirmations", () => {
  it("accepts PDFs, images, emails and text by extension", () => {
    expect(bookingFileType("Booking.PDF")).toBe("application/pdf");
    expect(bookingFileType("shot.jpeg")).toBe("image/jpeg");
    expect(bookingFileType("mail.eml")).toBe("message/rfc822");
    expect(bookingFileType("virus.exe")).toBeNull();
  });
  it("reads the text of an email, with quoted-printable undone and markup removed", () => {
    const eml = ["From: Riverside <stay@example.com>", "Subject: Your booking HX12 is confirmed", "Content-Type: multipart/alternative; boundary=\"b1\"", "", "--b1", "Content-Type: text/html; charset=utf-8", "Content-Transfer-Encoding: quoted-printable", "", "<p>Check-in: 22 Feb 2027<br>Total: =E2=82=AC210</p>", "--b1--"].join("\r\n");
    const text = emailText(eml);
    expect(text).toContain("Subject: Your booking HX12 is confirmed");
    expect(text).toContain("Check-in: 22 Feb 2027");
    expect(text).toContain("Total: €210");
    expect(text).not.toContain("<p>");
  });
});
