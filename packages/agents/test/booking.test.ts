import { describe, expect, it } from "vitest";
import { AGENT_META, agentConfig } from "../src/index";
import { datesIn, readConfirmation } from "../src/booking_assistant/mock";
import { TODAY, run } from "./fixtures";

const candidates = [
  { slotId: "flights", itemId: null, kind: "flight" as const, label: "Flights", summary: "JFK ⇄ DAD · Feb 21 – Feb 26" },
  { slotId: "stay:hoi-an", itemId: null, kind: "stay" as const, label: "Stay · Hoi An", summary: "Riverside Boutique Hoi An · Feb 22–25" },
  { slotId: "stay:da-nang", itemId: null, kind: "stay" as const, label: "Stay · Da Nang", summary: "My Khe Beachfront · Feb 25–26" },
  { slotId: "days", itemId: "cooking-class", kind: "activity" as const, label: "Tra Que cooking class", summary: "Day 2 · Feb 23 · 15:00" },
];
const input = (text: string | null, extra: Record<string, unknown> = {}) => ({ text, file: null, today: TODAY, hintSlotId: null, candidates, ...extra });

const FLIGHT = `Korean Air e-ticket itinerary receipt
Booking reference: ZX8K2P
Passenger: Alex Morgan
JFK → DAD
Departure: 21 Feb 2027 09:15   KE 82 / KE 461
Return: 26 Feb 2027
Total paid: USD 1,120.00
Changes permitted for a fee; non-refundable after departure.`;

const STAY = `Your reservation is confirmed
Hotel: Riverside Boutique Hoi An
Address: 12 Bach Dang, Hoi An, Quang Nam
Confirmation number: HX-20417
Guest: Alex Morgan
Check-in: Feb 22, 2027
Check-out: Feb 25, 2027
Total price: $234.00
Free cancellation until Feb 20, 2027.`;

describe("booking assistant", () => {
  it("defaults to Haiku and has a mock like every agent", () => {
    expect(AGENT_META.booking_assistant).toMatchObject({ model: "claude-haiku-5-5", effort: "low", maxSearches: 0 });
    expect(agentConfig("booking_assistant").model).toBe("claude-haiku-5-5");
  });

  it("reads dates in the forms confirmations use", () => {
    expect(datesIn("Check-in: Feb 22, 2027. Check-out 25 February 2027, booked 2027-01-05", TODAY).map((d) => d.iso)).toEqual(["2027-02-22", "2027-02-25", "2027-01-05"]);
    // No year printed: the next such date from today.
    expect(datesIn("Arriving 3 Jan", "2026-11-20")[0]?.iso).toBe("2027-01-03");
    expect(datesIn("Arriving 30 Nov", "2026-11-20")[0]?.iso).toBe("2026-11-30");
  });

  it("reads a flight confirmation and places it on the flights", async () => {
    const out = await run("booking_assistant", input(FLIGHT));
    expect(out.booking).toMatchObject({
      kind: "flight", confirmationCode: "ZX8K2P", travelerNames: ["Alex Morgan"], startDate: "2027-02-21", endDate: "2027-02-26", startTime: "09:15",
      fromAirport: "JFK", toAirport: "DAD", pricePaid: 1120, currency: "USD", propertyName: null,
    });
    expect(out.booking.flightNumbers).toEqual(expect.arrayContaining(["KE82", "KE461"]));
    expect(out.booking.provider).toBe("Korean Air");
    expect(out.booking.cancellation).toContain("non-refundable");
    expect(out).toMatchObject({ slotId: "flights", itemId: null });
    expect(out.confidence).toBeGreaterThanOrEqual(0.8);
  });

  it("reads a stay confirmation and finds the right stay by its name", async () => {
    const out = await run("booking_assistant", input(STAY));
    expect(out.booking).toMatchObject({
      kind: "stay", propertyName: "Riverside Boutique Hoi An", address: "12 Bach Dang, Hoi An, Quang Nam", confirmationCode: "HX-20417",
      startDate: "2027-02-22", endDate: "2027-02-25", pricePaid: 234, currency: "USD", travelerNames: ["Alex Morgan"],
    });
    expect(out.booking.cancellation).toBe("Free cancellation until Feb 20, 2027.");
    expect(out).toMatchObject({ slotId: "stay:hoi-an", confidence: 0.9 });
    // Dropped on the other stay: the name still decides, so the engine can say it looks misplaced.
    expect((await run("booking_assistant", input(STAY, { hintSlotId: "stay:da-nang" }))).slotId).toBe("stay:hoi-an");
    // A hotel that is not in the plan stays where the traveler dropped it; its own facts are reported unchanged.
    const other = await run("booking_assistant", input(STAY.replace("Riverside Boutique Hoi An", "Sea Light Hotel"), { hintSlotId: "stay:da-nang" }));
    expect(other).toMatchObject({ slotId: "stay:da-nang", booking: { propertyName: "Sea Light Hotel", startDate: "2027-02-22" } });
  });

  it("places an activity booking on that activity, and nothing on a message that is not a booking", async () => {
    const act = await run("booking_assistant", input("Activity: Tra Que cooking class\nBooking ref: TQ-5521\nDate: 23 Feb 2027 at 15:00\nTotal: $35"));
    expect(act).toMatchObject({ slotId: "days", itemId: "cooking-class", booking: { kind: "activity", confirmationCode: "TQ-5521", startDate: "2027-02-23" } });
    const none = await run("booking_assistant", input("Thanks for subscribing to our newsletter!"));
    expect(none).toMatchObject({ slotId: null, booking: { kind: "other", confirmationCode: null } });
    expect(none.confidence).toBeLessThan(0.4);
  });

  it("demo mode says it cannot read a PDF or an image rather than inventing a booking", async () => {
    const out = await run("booking_assistant", input(null, { file: { id: "f1", name: "ticket.pdf", mime: "application/pdf", dataBase64: null } }));
    expect(out).toMatchObject({ slotId: null, confidence: 0, booking: { kind: "other", confirmationCode: null, startDate: null } });
  });

  it("memory keeper reads the free text of a debrief", async () => {
    const base = { recentDecisions: [], existing: [] };
    expect((await run("memory_keeper", { ...base, debrief: { note: "We loved having a pool at the hotel.", best: null, issues: [], pace: "right" } })).proposals[0]).toMatchObject({ key: "stay.pool" });
    expect((await run("memory_keeper", { ...base, existing: [{ key: "stay.pool", value: true, hard: false, confidence: 0.9 }], debrief: { note: "The pool was great", best: null, issues: [], pace: null } })).proposals).toEqual([]);
    expect((await run("memory_keeper", { ...base, debrief: { note: "Lovely weather.", best: null, issues: [], pace: null } })).proposals).toEqual([]);
  });
});
