import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { engine, forkMeta, forkPatch } from "../src/index";
import { criticIn } from "../src/context";
import { asFlights, likelyOption } from "../src/slots";
import { defaultMeta } from "../src/state";
import { snapshot } from "../src/tick";
import { USER, act, db, events, newTrip, openPrimary, primary, runTasks, slotOf, view, type View } from "./helpers";

/** Dates answered, everything delegated, locked. Vietnam fixtures: Feb 22–26 2027, Hoi An 3N + Da Nang 1N. */
async function toLocked(tripId: string): Promise<View> {
  await runTasks(tripId, { only: ["intake"] });
  await act(tripId, { type: "answer", cardId: primary(await view(tripId), "ask").id, answers: { dates: "2027-02-22..2027-02-26" } });
  await act(tripId, { type: "express" });
  await runTasks(tripId);
  await act(tripId, { type: "lock" });
  const v = await view(tripId);
  expect(v.trip.status).toBe("ready");
  return v;
}

/** A second traveler (the copier), with an account older than a week so their copies count. */
const FAN = randomUUID();
const forks: string[] = [];
async function ensureFan(): Promise<void> {
  await db`insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at, is_anonymous)
           values (${FAN}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', ${`fan-${FAN.slice(0, 8)}@trip.local`}, now() - interval '30 days', now(), false)
           on conflict (id) do nothing`;
}
afterAll(async () => {
  if (forks.length > 0) await db`delete from trips where id in ${db(forks)}`;
  await db`delete from auth.users where id = ${FAN}`;
});

const fanView = async (tripId: string): Promise<View> => {
  const v = await engine.getTripView(db, { tripId, userId: FAN });
  if (!v) throw new Error("no view");
  return v;
};
const fanAct = async (tripId: string, action: Parameters<typeof engine.dispatch>[1]["action"]): Promise<void> => {
  const r = await engine.dispatch(db, { tripId, userId: FAN, action });
  if (!r.ok) throw new Error(`dispatch ${action.type} failed: ${r.error}`);
};

/** Answers whatever the copy asks (pick the recommended option, accept a reshaped plan, apply a gate) until the review is up. */
async function driveToReview(tripId: string): Promise<string[]> {
  const asked: string[] = [];
  for (let i = 0; i < 12; i++) {
    await runTasks(tripId);
    const v = await fanView(tripId);
    const card = openPrimary(v)[0];
    if (!card) continue;
    const p = card.payload;
    if (p.type === "review") return asked;
    asked.push(p.type === "options" ? `options:${p.slotId}` : p.type);
    if (p.type === "options") await fanAct(tripId, { type: "choose", slotId: p.slotId, optionId: p.pickId });
    else if (p.type === "day_plan" || p.type === "dining" || p.type === "checklist") await fanAct(tripId, { type: "accept", cardId: card.id });
    else if (p.type === "gate") await fanAct(tripId, { type: "gate", cardId: card.id, accept: true });
    else throw new Error(`unexpected card ${p.type}`);
  }
  throw new Error("the copy never reached its review");
}

describe("forkPatch and forkMeta", () => {
  it("turns the changes into a brief patch and the words for the first line", () => {
    const brief = { dates: { start: "2027-02-22", end: "2027-02-26", hint: null } } as Parameters<typeof forkPatch>[0];
    const r = forkPatch(brief, { dates: { start: "2027-10-03", end: "2027-10-07" }, travelers: { adults: 2, children: 1 }, origin: { airport: "ord" }, budget: { level: "low" } }, "2026-12-18");
    expect(r.patch).toEqual({ dates: { start: "2027-10-03", end: "2027-10-07", hint: null }, travelers: { adults: 2, children: 1 }, origin: { city: null, airport: "ORD" }, budget: { level: "low" } });
    expect(r.said).toEqual(["Oct 3–7", "2 adults and 1 child", "from ORD", "a tighter budget"]);
    expect(forkPatch(brief, undefined, "2026-12-18")).toEqual({ patch: {}, said: [] });
    // A trip that already happened cannot be copied onto its own dates.
    expect(() => forkPatch(brief, undefined, "2027-03-01")).toThrow(/pick new dates/);
  });

  it("keeps the plan's working state and drops what belonged to the first trip", () => {
    const src = { ...defaultMeta(), lockedAt: "2026-12-01T00:00:00Z", versions: [{ version: 1, lockedAt: "2026-12-01T00:00:00Z", total: 900 }], bookings: [], updates: [], debrief: { offered: true, done: true }, slots: { flights: { label: "Flights", constraints: ["no red-eyes"], prior: { optionId: "old", by: "user" as const, reason: null, name: null, amount: null } } } };
    const m = forkMeta(src, new Map([["old", "new"]]), { shareToken: "tok", title: "Vietnam" });
    expect(m.slots.flights?.prior?.optionId).toBe("new");
    expect(m.slots.flights?.constraints).toEqual(["no red-eyes"]);
    expect(m).toMatchObject({ lockedAt: null, versions: [], bookings: undefined, updates: undefined, debrief: undefined, lineage: { shareToken: "tok", title: "Vietnam" } });
    expect(src.slots.flights.prior.optionId).toBe("old");
  });
});

describe("forkTrip", () => {
  it("copies a locked trip with every pick kept, reaches the review, and locking the copy stars and follows the author", async () => {
    await ensureFan();
    const sourceId = await newTrip();
    const source = await toLocked(sourceId);
    const token = source.trip.shareToken;
    expect(token).toBeTruthy();

    const { tripId } = await engine.forkTrip(db, { ownerId: FAN, shareToken: token! });
    forks.push(tripId);
    let v = await fanView(tripId);
    expect(v.trip.status).toBe("planning");
    expect(v.lineage).toEqual({ shareToken: token, title: source.trip.title });
    expect(v.trip.shareToken).toBeNull();
    for (const id of ["route", "flights", "stay:hoi-an", "stay:da-nang", "days"]) expect(slotOf(v, id).status).toBe("decided");
    expect(slotOf(v, "review").status).not.toBe("locked");
    // The same picks, under the copy's own option ids.
    const title = (vv: View, id: string) => vv.options[slotOf(vv, id).decision?.optionId ?? ""]?.title;
    for (const id of ["route", "flights", "stay:hoi-an", "stay:da-nang"]) {
      expect(title(v, id)).toBe(title(source, id));
      expect(slotOf(v, id).decision?.optionId).not.toBe(slotOf(source, id).decision?.optionId);
    }
    expect(v.feed[0]?.payload).toMatchObject({ type: "user_message" });
    expect(v.bookings ?? []).toEqual([]);

    // Nothing changed, so nothing is asked: straight to the review, then lock.
    expect(await driveToReview(tripId)).toEqual([]);
    await fanAct(tripId, { type: "lock" });
    v = await fanView(tripId);
    expect(v.trip.status).toBe("ready");
    expect(v.trip.shareToken).not.toBe(token);

    const [fork] = await db`select * from trip_forks where fork_trip_id = ${tripId}`;
    expect(fork).toMatchObject({ source_trip_id: sourceId, author_id: USER, forker_id: FAN, counts: true });
    expect(fork?.locked_at).toBeTruthy();
    expect(await db`select receiver_id from stars where giver_id = ${FAN} and source_trip_id = ${sourceId}`).toEqual([{ receiver_id: USER }]);
    expect(await db`select followee_id from follows where follower_id = ${FAN}`).toEqual([{ followee_id: USER }]);
    expect((await db`select kind from notifications where user_id = ${USER} and actor_id = ${FAN}`).map((r) => r.kind)).toEqual(["copied"]);
    expect((await events(tripId)).map((e) => e.type).slice(0, 2)).toEqual(["trip.created", "trip.forked"]);

    // A second copy by the same fan is still a copy, but not a second star.
    const again = await engine.forkTrip(db, { ownerId: FAN, shareToken: token!, changes: { dates: { start: "2027-02-22", end: "2027-02-26" } } });
    forks.push(again.tripId);
    await driveToReview(again.tripId);
    await fanAct(again.tripId, { type: "lock" });
    expect(await db`select count(*)::int as n from stars where giver_id = ${FAN}`).toEqual([{ n: 1 }]);
    await db`delete from notifications where user_id = ${USER} and actor_id = ${FAN}`;
  });

  it("applies new dates and a new home airport, re-plans only what they touch, and never stars a self-copy", async () => {
    const sourceId = await newTrip();
    const source = await toLocked(sourceId);
    const { tripId } = await engine.forkTrip(db, { ownerId: USER, shareToken: source.trip.shareToken!, changes: { dates: { start: "2027-03-08", end: "2027-03-12" }, origin: { airport: "BOS" } } });
    forks.push(tripId);
    let v = await view(tripId);
    expect(v.trip.brief.dates).toMatchObject({ start: "2027-03-08", end: "2027-03-12" });
    expect(v.trip.brief.origin?.airport).toBe("BOS");
    expect(v.feed[0]?.payload).toMatchObject({ type: "user_message", text: expect.stringContaining("from BOS") });
    // The flights were for New York in February: they go back to research. A new month re-checks the route quietly.
    expect(["stale", "researching", "empty"]).toContain(slotOf(v, "flights").status);
    expect(["decided", "stale"]).toContain(slotOf(v, "route").status);
    const routeTitle = v.options[slotOf(v, "route").decision?.optionId ?? ""]?.title;
    expect(routeTitle).toBe(source.options[slotOf(source, "route").decision?.optionId ?? ""]?.title);

    for (let i = 0; i < 12; i++) {
      await runTasks(tripId);
      v = await view(tripId);
      const card = openPrimary(v)[0];
      if (!card || card.payload.type === "review") break;
      const p = card.payload;
      if (p.type === "options") await act(tripId, { type: "choose", slotId: p.slotId, optionId: p.pickId });
      else if (p.type === "day_plan" || p.type === "dining" || p.type === "checklist") await act(tripId, { type: "accept", cardId: card.id });
      else if (p.type === "gate") await act(tripId, { type: "gate", cardId: card.id, accept: true });
    }
    expect(openPrimary(v)[0]?.payload.type).toBe("review");
    // The same route shape and stays survived the re-check.
    expect(v.options[slotOf(v, "route").decision?.optionId ?? ""]?.title).toBe(routeTitle);
    expect(slotOf(v, "stay:hoi-an").status).toBe("decided");
    const flights = v.options[slotOf(v, "flights").decision?.optionId ?? ""]?.data;
    expect(flights?.kind === "flights" ? flights.outbound.from : null).toBe("BOS");
    await act(tripId, { type: "lock" });
    expect((await view(tripId)).trip.status).toBe("ready");
    const [fork] = await db`select counts, locked_at from trip_forks where fork_trip_id = ${tripId}`;
    expect(fork?.counts).toBe(false);
    expect(fork?.locked_at).toBeTruthy();
    expect(await db`select 1 from stars where source_trip_id = ${sourceId}`).toEqual([]);
  });

  it("never asks the critic to judge a re-dated copy by the original's flights and stays", async () => {
    const source = await toLocked(await newTrip());
    const { tripId } = await engine.forkTrip(db, { ownerId: USER, shareToken: source.trip.shareToken!, changes: { dates: { start: "2027-03-08", end: "2027-03-12" } } });
    forks.push(tripId);
    const s = (await snapshot(db, tripId))!;
    const route = likelyOption(s, "route")!.data;
    if (route.kind !== "route") throw new Error("the copy has no route");
    const original = /2027-02-2[1-7]/;
    // Until they are re-researched, the copy still holds the February flights (planning may lean on them)...
    expect(JSON.stringify(asFlights(likelyOption(s, "flights")))).toMatch(original);
    // ...but the critic only sees picks that hold for the new dates, so it never flags the old ones.
    const input = criticIn(s, route, "days", []);
    expect(JSON.stringify({ flights: input.flights, stays: input.stays })).not.toMatch(original);
  });

  it("refuses an unknown or unlocked trip, and changes that do not fit, without creating anything", async () => {
    await expect(engine.forkTrip(db, { ownerId: USER, shareToken: "no-such-token" })).rejects.toThrow(/cannot be copied/);
    const draftId = await newTrip();
    await db`update trips set share_token = ${`draft-${draftId}`} where id = ${draftId}`;
    await expect(engine.forkTrip(db, { ownerId: USER, shareToken: `draft-${draftId}` })).rejects.toThrow(/cannot be copied/);
    const sourceId = await newTrip();
    const source = await toLocked(sourceId);
    const before = await db`select count(*)::int as n from trips where owner_id = ${USER}`;
    await expect(engine.forkTrip(db, { ownerId: USER, shareToken: source.trip.shareToken!, changes: { dates: { start: "2027-03-12", end: "2027-03-08" } } })).rejects.toThrow(/end after it starts/);
    expect(await db`select count(*)::int as n from trips where owner_id = ${USER}`).toEqual(before);
  });
});
