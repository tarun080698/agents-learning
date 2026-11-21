import { afterEach, describe, expect, it } from "vitest";
import { Dossier } from "@trip/protocol";
import { engine, monitorDueTrips, runMonitor, saveBookingFile, setFlagOverrides } from "../src/index";
import type { FixtureOptions } from "./fixtures";
import { USER, act, db, events, lastOf, newTrip, openPrimary, primary, runTasks, slotOf, tasks, toDates, toStaysDecided, types, view, type View } from "./helpers";

/** Dates answered, everything delegated in the express lane, locked. Vietnam fixtures: Feb 22–26, Hoi An 3N + Da Nang 1N. */
async function toLocked(tripId: string, fixtures: FixtureOptions = {}): Promise<View> {
  await runTasks(tripId, { only: ["intake"], fixtures });
  await act(tripId, { type: "answer", cardId: primary(await view(tripId), "ask").id, answers: { dates: "2027-02-22..2027-02-26" } });
  await act(tripId, { type: "express" });
  await runTasks(tripId);
  await act(tripId, { type: "lock" });
  const v = await view(tripId);
  expect(v.trip.status).toBe("ready");
  return v;
}

const dispatch = (tripId: string, action: Parameters<typeof engine.dispatch>[1]["action"]) => engine.dispatch(db, { tripId, userId: USER, action });
const chosen = (v: View, slotId: string) => v.options[slotOf(v, slotId).decision?.optionId ?? ""];
const openNotice = (v: View) => v.feed.find((c) => c.payload.type === "notice" && c.state === "shown" && c.payload.choices.length > 0 && c.payload.choice == null);
const messages = (v: View): string[] => v.feed.flatMap((c) => (c.payload.type === "message" ? [c.payload.text] : []));

function flightText(v: View, o: { start?: string; code?: string } = {}): string {
  const f = chosen(v, "flights")?.data;
  if (f?.kind !== "flights") throw new Error("no flights decided");
  return `kind=flight; provider=${f.outbound.airline ?? "Airline"}; code=${o.code ?? "ABC123"}; from=${f.outbound.from}; to=${f.outbound.to}; start=${o.start ?? f.outbound.departLocal?.slice(0, 10)}; end=${f.inbound.departLocal?.slice(0, 10)}; flight=KE82; traveler=Test Traveler; paid=1120`;
}
function stayText(v: View, slotId: string, o: { start?: string; end?: string; name?: string; code?: string } = {}): string {
  const s = chosen(v, slotId)?.data;
  if (s?.kind !== "stay") throw new Error("no stay decided");
  const b = v.bookables?.find((x) => x.slotId === slotId);
  void b;
  return `kind=stay; slot=${slotId}; name=${o.name ?? s.name}; code=${o.code ?? "HX12"}; start=${o.start ?? "2027-02-22"}; end=${o.end ?? "2027-02-25"}; cancel=Free cancellation until Feb 20`;
}

afterEach(() => setFlagOverrides(null));

describe("booking confirmations", () => {
  it("attaches a matching confirmation, questions a mismatch, and the trip becomes booked when every required item is", async () => {
    const tripId = await newTrip();
    let v = await toLocked(tripId);
    expect(v.bookables?.filter((b) => b.required).map((b) => b.slotId)).toEqual(["flights", "stay:hoi-an", "stay:da-nang"]);
    expect(v.bookingProgress).toEqual({ booked: 0, total: 3 });
    expect(v.bookables?.find((b) => b.slotId === "stay:hoi-an")?.detail).toContain("Feb 22–25");

    /* A pasted flight confirmation that matches: read by the Booking Assistant, checked in code, attached. */
    await act(tripId, { type: "booking_submit", text: flightText(v) });
    v = await view(tripId);
    expect(v.bookingPending).toBe(true);
    expect((await tasks(tripId, "pending")).map((t) => t.agent)).toEqual(["booking_assistant"]);
    expect(await runTasks(tripId)).toEqual(["booking_assistant"]);
    v = await view(tripId);
    expect(v.bookingPending).toBe(false);
    expect(v.bookings).toHaveLength(1);
    expect(v.bookings?.[0]).toMatchObject({ slotId: "flights", status: "attached", source: "confirmation", mismatches: [], booking: { kind: "flight", confirmationCode: "ABC123", flightNumbers: ["KE82"], pricePaid: 1120 } });
    expect(messages(v).at(-1)).toContain("attached to Flights");
    expect(v.bookingProgress).toEqual({ booked: 1, total: 3 });
    expect(v.trip.status).toBe("ready");

    /* A stay confirmation for other dates: nothing is attached; the notice says what differs and offers three ways on. */
    await act(tripId, { type: "booking_submit", text: stayText(v, "stay:hoi-an", { start: "2027-02-23", end: "2027-02-26" }), slotId: "stay:hoi-an" });
    await runTasks(tripId);
    v = await view(tripId);
    let notice = openNotice(v);
    expect(notice?.payload.type === "notice" ? notice.payload : null).toMatchObject({ severity: "warning", detail: "Confirmation is for Feb 23–26, the plan has Feb 22–25." });
    expect(notice?.payload.type === "notice" ? notice.payload.choices.map((c) => c.value) : []).toEqual(["attach", "update_plan", "discard"]);
    expect(v.bookings?.find((b) => b.slotId === "stay:hoi-an")).toMatchObject({ status: "needs_review", mismatches: ["Confirmation is for Feb 23–26, the plan has Feb 22–25."] });
    expect(v.bookingProgress).toEqual({ booked: 1, total: 3 });

    // Discard: gone.
    await act(tripId, { type: "notice_choice", cardId: notice!.id, choice: "discard" });
    v = await view(tripId);
    expect(v.bookings?.map((b) => b.slotId)).toEqual(["flights"]);

    // The same confirmation again, this time attached anyway: it counts, and the difference stays visible.
    await act(tripId, { type: "booking_submit", text: stayText(v, "stay:hoi-an", { start: "2027-02-23", end: "2027-02-26" }), slotId: "stay:hoi-an" });
    await runTasks(tripId);
    v = await view(tripId);
    notice = openNotice(v);
    await act(tripId, { type: "notice_choice", cardId: notice!.id, choice: "attach" });
    v = await view(tripId);
    expect(v.bookings?.find((b) => b.slotId === "stay:hoi-an")).toMatchObject({ status: "attached", mismatches: ["Confirmation is for Feb 23–26, the plan has Feb 22–25."] });
    expect(v.bookingProgress).toEqual({ booked: 2, total: 3 });
    expect(v.trip).toMatchObject({ status: "ready", amending: false });

    /* "Mark as booked" works without the agent, and the last required booking makes the trip Booked. */
    await act(tripId, { type: "booking_mark", slotId: "stay:da-nang", code: "DN-7781" });
    v = await view(tripId);
    expect(await tasks(tripId, "pending")).toEqual([]);
    expect(v.bookings?.find((b) => b.slotId === "stay:da-nang")).toMatchObject({ source: "manual", status: "attached", booking: { kind: "stay", confirmationCode: "DN-7781" } });
    expect(v.bookingProgress).toEqual({ booked: 3, total: 3 });
    expect(v.trip.status).toBe("booked");
    expect((await db`select status from trips where id = ${tripId}`)[0]?.status).toBe("booked");
    expect((await events(tripId)).filter((e) => e.type === "trip.status").map((e) => e.payload.to)).toEqual(["booked"]);
    const summary = (await engine.listTrips(db, { userId: USER })).find((t) => t.id === tripId);
    expect(summary).toMatchObject({ status: "booked", booking: { booked: 3, total: 3 } });

    /* The owner's dossier carries the bookings; the public share page shows what is booked but never the codes. */
    const dossier = Dossier.parse(await engine.getDossier(db, { tripId, userId: USER }));
    expect(dossier.status).toBe("booked");
    expect(dossier.bookings?.map((b) => b.booking.confirmationCode).sort()).toEqual(["ABC123", "DN-7781", "HX12"]);
    const shared = Dossier.parse(await engine.getSharedDossier(db, { shareToken: v.trip.shareToken as string }));
    expect(shared.status).toBe("booked");
    expect(shared.bookings).toHaveLength(3);
    expect(shared.bookings?.every((b) => b.booking.confirmationCode === null && b.booking.travelerNames.length === 0 && b.booking.pricePaid === null)).toBe(true);
    expect(JSON.stringify(shared)).not.toContain("ABC123");

    /* Removing a booking takes the trip back to Ready. */
    await act(tripId, { type: "booking_remove", bookingId: v.bookings!.find((b) => b.slotId === "stay:da-nang")!.id });
    v = await view(tripId);
    expect(v.trip.status).toBe("ready");
    expect(v.bookingProgress).toEqual({ booked: 2, total: 3 });

    /* "Update the plan to match": the booking wins. The stay becomes the traveler's own, in an amendment. */
    await act(tripId, { type: "booking_submit", text: stayText(v, "stay:da-nang", { name: "Sea Light Hotel", start: "2027-02-25", end: "2027-02-26", code: "SL-1" }) });
    await runTasks(tripId);
    v = await view(tripId);
    notice = openNotice(v);
    expect(notice?.payload.type === "notice" ? notice.payload.detail : "").toContain('Confirmation is for "Sea Light Hotel"');
    await act(tripId, { type: "notice_choice", cardId: notice!.id, choice: "update_plan" });
    await runTasks(tripId);
    v = await view(tripId);
    expect(v.trip.amending).toBe(true);
    expect(slotOf(v, "stay:da-nang").decision).toMatchObject({ by: "external", external: { name: "Sea Light Hotel", confirmationCode: "SL-1" } });
    expect(v.bookings?.find((b) => b.slotId === "stay:da-nang")).toMatchObject({ status: "attached", booking: { propertyName: "Sea Light Hotel" } });
    // A stay booked outside the planner no longer needs a booking from it.
    expect(v.bookables?.filter((b) => b.required).map((b) => b.slotId)).toEqual(["flights", "stay:hoi-an"]);
  });

  it("says so when a confirmation cannot be read or placed, and refuses a file from another trip", async () => {
    const tripId = await newTrip();
    let v = await toLocked(tripId);
    await act(tripId, { type: "booking_submit", text: "See you soon! Thanks for subscribing to our newsletter." });
    await runTasks(tripId);
    v = await view(tripId);
    expect(v.bookings).toEqual([]);
    expect(lastOf(v, "notice")?.payload).toMatchObject({ title: "I couldn't place that confirmation", choices: [] });

    expect((await dispatch(tripId, { type: "booking_submit" })).ok).toBe(false); // nothing given
    expect((await dispatch(tripId, { type: "booking_mark", slotId: "dining" })).ok).toBe(false); // not bookable
    expect((await dispatch(tripId, { type: "booking_submit", fileId: "00000000-0000-4000-8000-000000000000" })).ok).toBe(false);

    /* An uploaded email: stored privately, its text read in code and handed to the assistant. */
    const eml = `From: stays@example.com\r\nSubject: Booking confirmed\r\n\r\n${stayText(v, "stay:hoi-an", { code: "EML-9" })}`;
    const file = await saveBookingFile(db, { tripId, userId: USER, name: "confirmation.eml", bytes: new TextEncoder().encode(eml) });
    if ("error" in file) throw new Error(file.error);
    expect(file.mime).toBe("message/rfc822");
    expect(await saveBookingFile(db, { tripId, userId: USER, name: "tool.exe", bytes: new Uint8Array([1]) })).toHaveProperty("error");
    expect(await saveBookingFile(db, { tripId, userId: "00000000-0000-4000-8000-000000000001", name: "a.pdf", bytes: new Uint8Array([1]) })).toEqual({ error: "Trip not found." });
    const other = await newTrip();
    expect((await dispatch(other, { type: "booking_submit", fileId: file.id })).ok).toBe(false);

    await act(tripId, { type: "booking_submit", fileId: file.id });
    const [task] = await tasks(tripId, "pending");
    expect(task?.input).toMatchObject({ file: { id: file.id, name: "confirmation.eml", mime: "message/rfc822", dataBase64: null } });
    expect((task?.input as { text: string }).text).toContain("code=EML-9");
    await runTasks(tripId);
    v = await view(tripId);
    expect(v.bookings?.[0]).toMatchObject({ slotId: "stay:hoi-an", status: "attached", fileId: file.id, fileName: "confirmation.eml", booking: { confirmationCode: "EML-9" } });
  });
});

describe("trip status lifecycle", () => {
  it("derives traveling and completed on read, persists them on the next tick, and offers the debrief", async () => {
    const tripId = await newTrip();
    await toLocked(tripId);
    const day = (n: number): string => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    const move = async (start: string, end: string): Promise<void> => {
      await db`update trips set brief = jsonb_set(jsonb_set(brief, '{dates,start}', to_jsonb(${start}::text)), '{dates,end}', to_jsonb(${end}::text)) where id = ${tripId}`;
    };

    await move(day(-1), day(3));
    let v = await view(tripId);
    expect(v.trip.status).toBe("traveling"); // derived: nothing has ticked yet
    expect((await db`select status from trips where id = ${tripId}`)[0]?.status).toBe("ready");
    expect((await engine.listTrips(db, { userId: USER })).find((t) => t.id === tripId)?.status).toBe("traveling");

    await move(day(-6), day(-2));
    v = await view(tripId);
    expect(v.trip.status).toBe("completed");
    expect(types(v)).not.toContain("debrief");
    await act(tripId, { type: "explain", slotId: "flights" }); // any tick writes it down
    v = await view(tripId);
    expect((await db`select status from trips where id = ${tripId}`)[0]?.status).toBe("completed");
    expect(lastOf(v, "debrief")?.state).toBe("shown");
    expect(v.monitor?.enabled).toBe(false);
  });

  it("archives and restores by user action", async () => {
    const tripId = await newTrip();
    await toLocked(tripId);
    await act(tripId, { type: "archive", archived: true });
    let v = await view(tripId);
    expect(v.trip.status).toBe("archived");
    expect((await engine.listTrips(db, { userId: USER })).some((t) => t.id === tripId)).toBe(false);
    const refused = await dispatch(tripId, { type: "booking_mark", slotId: "flights" });
    expect(refused).toMatchObject({ ok: false, error: "This trip is archived. Restore it to make changes." });
    await act(tripId, { type: "archive", archived: false });
    v = await view(tripId);
    expect(v.trip.status).toBe("ready");
    expect((await engine.listTrips(db, { userId: USER })).some((t) => t.id === tripId)).toBe(true);
  });
});

describe("trip monitor", () => {
  it("checks a due trip once, records what it finds as notices and updates, and never repeats itself", async () => {
    const tripId = await newTrip();
    let v = await toLocked(tripId);
    expect(v.monitor).toEqual({ enabled: true, lastCheckedAt: null });
    expect(await monitorDueTrips(db, { mock: false, limit: 200, idleSeconds: 0 })).toContain(tripId);
    expect(await monitorDueTrips(db, { mock: false, limit: 200 })).not.toContain(tripId); // in use a moment ago: left to its own session
    expect(await monitorDueTrips(db, { mock: true, limit: 200, idleSeconds: 0 })).not.toContain(tripId); // a demo worker leaves real trips alone

    // Seven weeks out: nothing to say, but the check is recorded.
    const early = new Date("2027-01-04T09:00:00Z");
    expect(await runMonitor(db, { tripId, now: early })).toMatchObject({ ran: true, added: 0 });
    expect(await runMonitor(db, { tripId, now: new Date("2027-01-04T10:00:00Z") })).toMatchObject({ ran: false, reason: "not_due" });
    expect(await monitorDueTrips(db, { mock: false, now: new Date("2027-01-04T10:00:00Z"), limit: 200, idleSeconds: 0 })).not.toContain(tripId);
    v = await view(tripId);
    expect(v.updates).toEqual([]);
    expect(v.monitor?.lastCheckedAt).toBe(early.toISOString());

    // Six days out, with a forecast: unbooked flights and stays, the e-visa deadline (Feb 15) has passed, rain on day 2.
    const now = new Date("2027-02-16T15:00:00Z");
    const weather = { "2027-02-23": { date: "2027-02-23", highC: 27, precipProbability: 90, precipMm: 21, summary: "rain" } };
    const first = await runMonitor(db, { tripId, userId: USER, force: true, now, weather });
    expect(first.ran).toBe(true);
    v = await view(tripId);
    const kinds = (v.updates ?? []).map((u) => u.kind).sort();
    expect(kinds).toEqual(["deadline", "unbooked", "unbooked", "unbooked", "weather"]);
    expect(first.added).toBe(5);
    expect(v.updates?.find((u) => u.kind === "deadline")).toMatchObject({ severity: "critical", title: "Deadline passed: e-visa" });
    expect(v.updates?.find((u) => u.kind === "weather")?.title).toBe("Heavy rain forecast for Day 2 (Feb 23)");
    expect(v.updates?.find((u) => u.kind === "unbooked" && u.slotId === "flights")?.title).toBe("Flights: not booked yet, 6 days before departure");
    const notices = v.feed.filter((c) => c.payload.type === "notice" && c.state === "shown").map((c) => (c.payload.type === "notice" ? c.payload.title : ""));
    expect(notices).toContain("Deadline passed: e-visa");
    expect(notices).toContain("Heavy rain forecast for Day 2 (Feb 23)");
    expect((await events(tripId)).filter((e) => e.type === "monitor.checked")).toHaveLength(2);

    // "Check now" again: nothing new, one all-clear line, no duplicate notices.
    const again = await runMonitor(db, { tripId, userId: USER, force: true, now: new Date("2027-02-16T15:05:00Z"), weather });
    expect(again).toMatchObject({ ran: true, added: 0 });
    v = await view(tripId);
    expect(v.updates?.[0]).toMatchObject({ kind: "all_clear", title: "All clear" });
    expect(v.updates).toHaveLength(6);
    await runMonitor(db, { tripId, userId: USER, force: true, now: new Date("2027-02-16T15:06:00Z"), weather });
    expect((await view(tripId)).updates).toHaveLength(6); // the all-clear line is replaced, not stacked

    // Flights booked: the day before departure the check-in reminder appears, with the confirmation code.
    await act(tripId, { type: "booking_submit", text: flightText(v, { code: "KE-555" }) });
    await runTasks(tripId);
    const depart = (chosen(await view(tripId), "flights")?.data as { outbound: { departLocal: string } }).outbound.departLocal;
    const eve = new Date(Date.parse(`${depart}:00Z`) - 3 * 3_600_000);
    const checkin = await runMonitor(db, { tripId, userId: USER, force: true, now: eve, weather: {} });
    v = await view(tripId);
    expect(checkin.added).toBeGreaterThanOrEqual(1);
    const reminder = v.updates?.find((u) => u.kind === "checkin");
    expect(reminder?.title).toMatch(/^Check in for your flight to /);
    expect(reminder?.detail).toContain("KE-555");
    expect(v.updates?.some((u) => u.kind === "unbooked" && u.slotId === "flights" && u.title.includes("leave today"))).toBe(false);

    // Someone else's trip is not theirs to check.
    expect(await runMonitor(db, { tripId, userId: "00000000-0000-4000-8000-000000000001", force: true })).toMatchObject({ ran: false, reason: "not_found" });
  });

  it("does nothing when switched off, or before the plan is locked", async () => {
    const tripId = await newTrip();
    await toDates(tripId);
    expect(await runMonitor(db, { tripId, userId: USER, force: true })).toMatchObject({ ran: false, reason: "not_locked" });
    const locked = await newTrip();
    await toLocked(locked);
    setFlagOverrides({ "monitor.enabled": false });
    expect(await runMonitor(db, { tripId: locked, userId: USER, force: true })).toMatchObject({ ran: false, reason: "disabled" });
    expect((await view(locked)).monitor?.enabled).toBe(false);
  });

  it("re-checks prices of unbooked flights and stays only behind the flag, and reports a move of more than five percent", async () => {
    const tripId = await newTrip();
    let v = await toLocked(tripId);
    const now = new Date("2027-01-04T09:00:00Z");
    // Off by default: a check starts no agent.
    await runMonitor(db, { tripId, userId: USER, force: true, now });
    expect(await tasks(tripId, "pending")).toEqual([]);

    const mode = process.env.MOCK_AGENTS;
    process.env.MOCK_AGENTS = "false"; // these fixture trips count as real research; a re-check never mixes the two
    try {
      setFlagOverrides({ "monitor.price_recheck": true });
      await act(tripId, { type: "booking_mark", slotId: "stay:da-nang" }); // booked items are left alone
      await runMonitor(db, { tripId, userId: USER, force: true, now: new Date("2027-01-04T09:10:00Z") });
      expect((await tasks(tripId, "pending")).map((t) => `${t.agent}:${t.slotId}`)).toEqual(["flight_scout:flights", "stay_scout:stay:hoi-an"]);
      const before = { flights: chosen(v, "flights")?.title, stay: chosen(v, "stay:hoi-an")?.title };
      await runTasks(tripId, { fixtures: { priceFactor: 1.2 } });
      v = await view(tripId);
      const moved = (v.updates ?? []).filter((u) => u.kind === "price");
      expect(moved.map((u) => u.slotId).sort()).toEqual(["flights", "stay:hoi-an"]);
      expect(moved.every((u) => u.severity === "warning" && / now .* \(was /.test(u.title))).toBe(true);
      // The plan itself is untouched: same picks, still locked.
      expect({ flights: chosen(v, "flights")?.title, stay: chosen(v, "stay:hoi-an")?.title }).toEqual(before);
      expect(v.trip).toMatchObject({ status: "ready", amending: false });
      expect(slotOf(v, "flights").status).toBe("locked");
      // The same day again: nothing new is started.
      await runMonitor(db, { tripId, userId: USER, force: true, now: new Date("2027-01-04T12:00:00Z") });
      expect(await tasks(tripId, "pending")).toEqual([]);
    } finally {
      if (mode === undefined) delete process.env.MOCK_AGENTS; else process.env.MOCK_AGENTS = mode;
    }
  });
});

describe("debrief and traveler memory", () => {
  const KEYS = ["pace.relaxed", "pace.packed", "pace.slow", "mornings.slow", "mornings.early", "stay.pool"];

  it("turns three answers into memories confirmed one tap each, and the next trip starts from them", async () => {
    const kept = await db`select key, value, hard, source, confidence, evidence from memories where user_id = ${USER} and key in ${db(KEYS)}`;
    await db`delete from memories where user_id = ${USER} and key in ${db(KEYS)}`;
    try {
      const tripId = await newTrip();
      let v = await toLocked(tripId, { noPace: true }); // the message names no pace
      const paceBefore = v.taste.traits.pace?.mean;
      expect(v.trip.brief.pace).toBeNull();
      expect(v.debrief).toEqual({ available: true, done: false });

      /* "I'm back": the trip is completed and the debrief card appears, once. */
      await act(tripId, { type: "debrief_start" });
      await act(tripId, { type: "debrief_start" });
      v = await view(tripId);
      expect(v.trip.status).toBe("completed");
      expect(v.feed.filter((c) => c.payload.type === "debrief")).toHaveLength(1);
      const card = lastOf(v, "debrief")!;
      expect(card.payload.activities.length).toBeGreaterThan(2);
      expect(card.payload.issueChips.map((c) => c.value)).toEqual(["rushed", "early", "far", "crowds", "cost"]);
      expect((await dispatch(tripId, { type: "debrief_answer", cardId: card.id, bestId: "not-on-this-trip", issues: [], pace: "right" })).ok).toBe(false);

      await act(tripId, { type: "debrief_answer", cardId: card.id, bestId: card.payload.activities[0]!.id, issues: ["early"], note: "We loved having a pool at the hotel.", pace: "too_packed" });
      v = await view(tripId);
      expect(lastOf(v, "debrief")).toMatchObject({ state: "answered", payload: { answered: true, pace: "too_packed", issues: ["early"], note: "We loved having a pool at the hotel." } });
      expect(v.debrief).toEqual({ available: true, done: true });
      const prompts = () => v.feed.filter((c) => c.payload.type === "memory_prompt" && c.state === "shown").map((c) => ({ id: c.id, key: c.payload.type === "memory_prompt" ? c.payload.key : "" }));
      expect(prompts().map((p) => p.key)).toEqual(expect.arrayContaining(["pace.relaxed", "mornings.slow"]));

      // The free text is the only part a model reads: the Memory Keeper proposes one more.
      expect((await tasks(tripId, "pending")).map((t) => t.agent)).toEqual(["memory_keeper"]);
      expect(((await tasks(tripId, "pending"))[0]?.input as { debrief: { note: string } }).debrief.note).toBe("We loved having a pool at the hotel.");
      await runTasks(tripId, { fixtures: { keeper: { key: "stay.pool", label: "Remember that you like a hotel with a pool?" } } });
      v = await view(tripId);
      expect(prompts().map((p) => p.key)).toContain("stay.pool");

      // Nothing is saved until it is confirmed; "Just this trip" saves nothing.
      expect((await engine.listMemories(db, { userId: USER })).some((m) => KEYS.includes(m.key))).toBe(false);
      await act(tripId, { type: "memory_answer", cardId: prompts().find((p) => p.key === "pace.relaxed")!.id, choice: "remember" });
      await act(tripId, { type: "memory_answer", cardId: prompts().find((p) => p.key === "mornings.slow")!.id, choice: "trip_only" });
      const saved = await db`select key, source, confidence, evidence from memories where user_id = ${USER} and key in ${db(KEYS)}`;
      expect(saved.map((m) => m.key)).toEqual(["pace.relaxed"]);
      expect(saved[0]).toMatchObject({ source: "confirmed" });
      expect((saved[0]?.evidence as { tripId: string; from: string; label: string }[])[0]).toMatchObject({ tripId, from: "debrief", label: "Remember that you prefer a slower pace, with fewer stops a day?" });

      /* The next trip: the intake is told, the taste profile starts slower, and the brief assumes a relaxed pace. */
      const next = await newTrip();
      expect(((await tasks(next, "pending"))[0]?.input as { memories: { key: string }[] }).memories.map((m) => m.key)).toContain("pace.relaxed");
      await runTasks(next, { only: ["intake"], fixtures: { noPace: true } });
      const n = await view(next);
      expect(n.taste.traits.pace?.mean).toBe(0.2);
      expect(n.taste.traits.pace?.mean).toBeLessThan(paceBefore as number);
      expect(n.taste.traits.pace?.uncertainty).toBeLessThan(v.taste.traits.pace?.uncertainty as number);
      expect(n.trip.brief.pace).toBe("relaxed");
      const assumed = primary(n, "ask").payload.assumptions;
      expect(assumed.find((a) => a.field === "pace")).toMatchObject({ label: "Relaxed pace", source: "memory" });
      expect(lastOf(v, "ask")?.payload.assumptions.some((a) => a.field === "pace")).toBe(false); // the first trip had no such assumption
    } finally {
      await db`delete from memories where user_id = ${USER} and key in ${db(KEYS)}`;
      for (const m of kept) {
        await db`insert into memories (user_id, key, value, hard, source, confidence, evidence) values (${USER}, ${m.key as string}, ${db.json(m.value as never)}, ${m.hard as boolean}, ${m.source as string}, ${m.confidence as number}, ${db.json(m.evidence as never)})`;
      }
    }
  });

  it("needs a locked trip", async () => {
    const tripId = await newTrip();
    await toDates(tripId);
    expect(await dispatch(tripId, { type: "debrief_start" })).toMatchObject({ ok: false });
  });
});

describe("engagement signals", () => {
  it("a long pause on a card gets one helpful line, once; \"compare\" lines the options up without a model call", async () => {
    const tripId = await newTrip();
    await toDates(tripId);
    await runTasks(tripId);
    let v = await view(tripId);
    const card = primary(v, "options");
    const before = messages(v).length;
    await act(tripId, { type: "hesitate", cardId: card.id });
    v = await view(tripId);
    const line = messages(v).at(-1) as string;
    expect(messages(v)).toHaveLength(before + 1);
    expect(line).toMatch(/^No rush: my pick is /);
    expect(line).toContain(v.options[card.payload.pickId]!.title);
    expect(line).toContain('Say "compare"');
    expect(primary(v, "options").id).toBe(card.id); // the card is still the one thing to answer
    await act(tripId, { type: "hesitate", cardId: card.id });
    expect(messages(await view(tripId))).toHaveLength(before + 1);
    expect((await events(tripId)).filter((e) => e.type === "engagement.hesitate")).toHaveLength(1);

    await act(tripId, { type: "say", text: "compare" });
    v = await view(tripId);
    expect(messages(v).at(-1)).toMatch(/^Side by side: /);
    expect((await tasks(tripId)).some((t) => t.agent === "concierge")).toBe(false);
    // A hesitate for a card that is gone is ignored quietly.
    expect((await dispatch(tripId, { type: "hesitate", cardId: "00000000-0000-4000-8000-000000000000" })).ok).toBe(true);
  });

  it("the third refine on one slot widens the search and asks one sharper question", async () => {
    const tripId = await newTrip();
    await toDates(tripId);
    let v = await view(tripId);
    const longHaul = openNotice(v);
    if (longHaul) await act(tripId, { type: "notice_choice", cardId: longHaul.id, choice: "keep" });
    await runTasks(tripId);
    v = await view(tripId);
    await act(tripId, { type: "choose", slotId: "route", optionId: primary(v, "options").payload.pickId });
    await runTasks(tripId);
    v = await view(tripId);
    await act(tripId, { type: "choose", slotId: "flights", optionId: primary(v, "options").payload.pickId });
    await runTasks(tripId);
    const slotId = primary(await view(tripId), "options").payload.slotId;
    expect(slotId.startsWith("stay:")).toBe(true);

    for (const text of ["Cheaper", "Closer to the center"]) {
      await act(tripId, { type: "refine", slotId, text });
      await runTasks(tripId);
      expect(openNotice(await view(tripId))).toBeUndefined();
    }
    await act(tripId, { type: "refine", slotId, text: "More local" });
    v = await view(tripId);
    const ask = openNotice(v);
    expect(ask?.payload.type === "notice" ? ask.payload : null).toMatchObject({ title: "What matters most for this stay?", choices: [{ value: "price" }, { value: "location" }, { value: "character" }] });
    const scout = (await tasks(tripId, "pending")).find((t) => t.agent === "stay_scout" && t.slotId === slotId);
    expect((scout?.input as { constraints: string[] }).constraints.some((c) => /widen the search/.test(c))).toBe(true);
    await runTasks(tripId);

    // The answer is one more constraint for the same slot; the question is not asked twice.
    await act(tripId, { type: "notice_choice", cardId: ask!.id, choice: "price" });
    const again = (await tasks(tripId, "pending")).find((t) => t.agent === "stay_scout" && t.slotId === slotId);
    expect((again?.input as { constraints: string[] }).constraints.at(-1)).toMatch(/^Price matters most/);
    await runTasks(tripId);
    await act(tripId, { type: "refine", slotId, text: "Quieter" });
    await runTasks(tripId);
    expect(openNotice(await view(tripId))).toBeUndefined();
    expect((await events(tripId)).filter((e) => e.type === "engagement.sharper_question")).toHaveLength(1);
  });

  it("going back to an earlier decision shows the impact first, before and after the lock", async () => {
    const tripId = await newTrip();
    let v = await toStaysDecided(tripId);
    await act(tripId, { type: "reopen", slotId: "route" });
    v = await view(tripId);
    const gate = primary(v, "gate");
    expect(gate.payload.title).toBe("Reopen route shape?");
    expect(gate.payload.impact?.reopens).toEqual(expect.arrayContaining(["Flights", "Stay · Hoi An", "Stay · Da Nang"]));
    expect(slotOf(v, "route").status).toBe("decided"); // nothing reopened yet
    await act(tripId, { type: "gate", cardId: gate.id, accept: false });
    v = await view(tripId);
    expect(slotOf(v, "route").status).toBe("decided");
    expect(slotOf(v, "flights").status).toBe("decided");

    // A slot nothing depends on reopens straight away.
    await act(tripId, { type: "express" });
    await runTasks(tripId);
    v = await view(tripId);
    expect(openPrimary(v)[0]?.payload.type).toBe("review");
    await act(tripId, { type: "reopen", slotId: "dining" });
    v = await view(tripId);
    expect(slotOf(v, "dining").status).toBe("options_ready");
    await act(tripId, { type: "accept", cardId: primary(v, "dining").id });
    await runTasks(tripId);
    await act(tripId, { type: "lock" });

    // After the lock the preview comes before the amendment starts.
    await act(tripId, { type: "reopen", slotId: "flights" });
    v = await view(tripId);
    const locked = primary(v, "gate");
    expect(locked.payload.impact?.rechecks).toContain("Day plans");
    expect(v.trip).toMatchObject({ status: "ready", amending: false });
    await act(tripId, { type: "gate", cardId: locked.id, accept: true });
    v = await view(tripId);
    expect(v.trip.amending).toBe(true);
    expect(slotOf(v, "flights").status).toBe("options_ready");
  });
});

describe("feature flags", () => {
  const afterDates = async (tripId: string): Promise<View> => {
    await toDates(tripId);
    const n = openNotice(await view(tripId));
    if (n) await act(tripId, { type: "notice_choice", cardId: n.id, choice: "keep" });
    return view(tripId);
  };

  it("duels on by default, off with the flag, and the trip keeps the value it was created with", async () => {
    const on = await newTrip();
    expect(types(await afterDates(on))).toContain("duel");

    setFlagOverrides({ "duels.enabled": false });
    const off = await newTrip();
    setFlagOverrides(null); // flipped back while the trip is in flight: this trip is unchanged
    expect((await db`select flags from trips where id = ${off}`)[0]?.flags).toMatchObject({ "duels.enabled": false, "duels.max": 4 });
    let v = await afterDates(off);
    expect(types(v)).not.toContain("duel");
    await runTasks(off, { only: ["strategist"] });
    v = await view(off);
    await act(off, { type: "choose", slotId: "route", optionId: primary(v, "options").payload.pickId });
    expect(types(await view(off))).not.toContain("duel");
  });

  it("duels.max caps how many are served", async () => {
    setFlagOverrides({ "duels.max": 1 });
    const tripId = await newTrip();
    let v = await afterDates(tripId);
    const duel = lastOf(v, "duel")!;
    await act(tripId, { type: "duel_pick", cardId: duel.id, choice: "a" });
    v = await view(tripId);
    expect(v.feed.filter((c) => c.payload.type === "duel")).toHaveLength(1);
    setFlagOverrides({ "duels.max": 0 });
    expect(types(await afterDates(await newTrip()))).not.toContain("duel");
  });

  it("vibe board: one photo grid instead of duels, each tap is taste evidence", async () => {
    setFlagOverrides({ "duels.style": "vibe_board" });
    const tripId = await newTrip();
    let v = await afterDates(tripId);
    expect(types(v)).not.toContain("duel");
    const board = lastOf(v, "vibe_board")!;
    expect(board.state).toBe("shown");
    expect(board.payload.tiles).toHaveLength(8);
    expect(new Set(board.payload.tiles.map((t) => t.trait)).size).toBe(4);
    const [first, , third] = board.payload.tiles;
    const meanBefore = v.taste.traits[first!.trait]?.mean as number;
    await act(tripId, { type: "vibe_pick", cardId: board.id, picks: [first!.id, third!.id, "not-a-tile"] });
    v = await view(tripId);
    expect(lastOf(v, "vibe_board")).toMatchObject({ state: "answered", payload: { picked: [first!.id, third!.id] } });
    expect(v.taste.evidence.map((e) => e.why)).toEqual([`Tapped "${first!.label}"`, `Tapped "${third!.label}"`]);
    expect(v.taste.traits[first!.trait]?.mean).toBeCloseTo(Math.max(0, Math.min(1, meanBefore + first!.delta)), 5);
    // Served once: later waits bring neither another board nor a duel.
    await runTasks(tripId, { only: ["strategist"] });
    v = await view(tripId);
    await act(tripId, { type: "choose", slotId: "route", optionId: primary(v, "options").payload.pickId });
    v = await view(tripId);
    expect(v.feed.filter((c) => c.payload.type === "vibe_board")).toHaveLength(1);
    expect(types(v)).not.toContain("duel");
  });

  it("speculation off: nothing is researched for a route the traveler has not chosen", async () => {
    setFlagOverrides({ "speculation.enabled": false });
    const tripId = await newTrip();
    await afterDates(tripId);
    await runTasks(tripId);
    let v = await view(tripId);
    expect(primary(v, "options").payload.slotId).toBe("route");
    expect((await tasks(tripId)).map((t) => t.agent).sort()).toEqual(["intake", "strategist"]);
    await act(tripId, { type: "choose", slotId: "route", optionId: primary(v, "options").payload.pickId });
    const started = (await tasks(tripId, "pending")).map((t) => t.agent);
    expect(started).toEqual(expect.arrayContaining(["flight_scout", "stay_scout", "experience_curator", "logistics_officer"]));
    // The journey still reaches a lockable review.
    await act(tripId, { type: "express" });
    await runTasks(tripId);
    v = await view(tripId);
    expect(primary(v, "review").payload.canLock).toBe(true);
    expect((await tasks(tripId)).every((t) => !t.key.includes("#spec"))).toBe(true);
  });

  it("speculation on (default): the likely path is researched before the route is chosen", async () => {
    const tripId = await newTrip();
    await afterDates(tripId);
    await runTasks(tripId, { only: ["strategist"] });
    expect((await tasks(tripId, "pending")).map((t) => t.agent)).toEqual(expect.arrayContaining(["flight_scout", "stay_scout"]));
  });

  it("critic.final_review off: the review comes from the code checks, with no Critic run for it", async () => {
    setFlagOverrides({ "critic.final_review": false });
    const tripId = await newTrip();
    await toDates(tripId);
    await act(tripId, { type: "express" });
    await runTasks(tripId);
    const v = await view(tripId);
    // Nothing from a Critic: only what the code itself can say (here, that some tickets have no price yet).
    expect(primary(v, "review").payload.canLock).toBe(true);
    expect(primary(v, "review").payload.findings.filter((f) => !f.id.startsWith("code:"))).toEqual([]);
    expect(primary(v, "review").payload.findings.every((f) => f.severity !== "blocker")).toBe(true);
    expect((await tasks(tripId)).filter((t) => t.agent === "critic" && t.slotId === "review")).toEqual([]);
    await act(tripId, { type: "lock" });
    expect((await view(tripId)).trip.status).toBe("ready");
  });

  it("discoveries off: the scout is never asked and no discovery card appears", async () => {
    setFlagOverrides({ "discoveries.enabled": false });
    const tripId = await newTrip();
    await toStaysDecided(tripId);
    expect((await tasks(tripId)).some((t) => t.agent === "discovery_scout")).toBe(false);
    expect(types(await view(tripId))).not.toContain("discovery");
  });

  it("express.offer_after_delegations: 0 never offers, 1 offers after the first \"you pick\"", async () => {
    const offered = async (n: number): Promise<boolean> => {
      setFlagOverrides({ "express.offer_after_delegations": n });
      const tripId = await newTrip();
      await afterDates(tripId);
      await runTasks(tripId);
      await act(tripId, { type: "delegate", slotId: "route" });
      const v = await view(tripId);
      return v.feed.some((c) => c.payload.type === "notice" && c.payload.title === "Want me to finish the rest?");
    };
    expect(await offered(0)).toBe(false);
    expect(await offered(1)).toBe(true);
    expect(await offered(2)).toBe(false);
  });
});
