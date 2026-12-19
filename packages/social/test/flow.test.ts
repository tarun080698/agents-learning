import "./setup";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import type { Dossier } from "@trip/protocol";
import {
  addWish, answerQuestion, askQuestion, buildSummary, debriefFor, draftForTrip, ensureProfile, feed, listQuestions, markRead, mute,
  notifications, openReports, placeNotes, postForShareToken, profileByHandle, publishPost, removeWish, reportPost, resolveReports,
  runTicks, scoreOf, tickFor, toggleSave, unmute, unreadCount, updatePost, updateProfile, verifiedLevel, withTravelerNotes,
} from "../src/index";

const db = postgres(process.env.DATABASE_URL!, { max: 4, onnotice: () => {} });
const fixture = JSON.parse(readFileSync(new URL("./fixtures/dossier.json", import.meta.url), "utf8")) as Dossier;

const AUTHOR = randomUUID();
const FAN = randomUUID();
const FRESH = randomUUID();
const REPORTERS = [randomUUID(), randomUUID(), randomUUID()];
const users = [AUTHOR, FAN, FRESH, ...REPORTERS];
const tag = randomBytes(3).toString("hex");
const email = (id: string, who: string): string => `${who}-${tag}-${id.slice(0, 4)}@trip.local`;

let tripId = "";
let shareToken = "";
let postId = "";
let dossier: Dossier;

async function addUser(id: string, who: string, ageDays: number): Promise<void> {
  await db`insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at, is_anonymous)
           values (${id}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', ${email(id, who)}, now() - make_interval(days => ${ageDays}), now(), false)`;
}

beforeAll(async () => {
  await addUser(AUTHOR, "author", 90);
  await addUser(FAN, "fan", 30);
  await addUser(FRESH, "fresh", 1);
  for (const r of REPORTERS) await addUser(r, "reporter", 30);
  shareToken = `t_${randomBytes(9).toString("base64url")}`;
  const [t] = await db<{ id: string }[]>`insert into trips (owner_id, status, title, share_token) values (${AUTHOR}, 'ready', ${fixture.title}, ${shareToken}) returning id`;
  tripId = t!.id;
  dossier = { ...fixture, tripId };
});

afterAll(async () => {
  await db`delete from trips where owner_id in ${db(users)}`;
  await db`delete from auth.users where id in ${db(users)}`;
  await db.end();
});

describe("the post card", () => {
  it("is built from the trip: route, nights, party, cost and a Planned stamp", () => {
    const s = buildSummary(dossier);
    expect(s.nights).toBe(4);
    expect(s.days.length).toBe(5);
    expect(s.origin).toBe("JFK");
    expect(s.path.length).toBeGreaterThanOrEqual(2);
    expect(s.bases.map((b) => b.nights).reduce((a, b) => a + b, 0)).toBe(4);
    expect(s.cost.perPerson).toBeGreaterThan(0);
    expect(verifiedLevel(dossier)).toBe("planned");
  });
});

describe("profiles", () => {
  it("are made on first use, refuse guests and keep handles unique", async () => {
    const a = await ensureProfile(db, { id: AUTHOR, email: email(AUTHOR, "author"), isGuest: false });
    expect(a.handle).toMatch(/^author/);
    await expect(ensureProfile(db, { id: randomUUID(), email: null, isGuest: true })).rejects.toMatchObject({ code: "guest" });
    await ensureProfile(db, { id: FAN, email: email(FAN, "fan"), isGuest: false });
    await expect(updateProfile(db, FAN, { handle: a.handle })).rejects.toMatchObject({ code: "handle_taken" });
    await expect(updateProfile(db, FAN, { handle: "admin" })).rejects.toBeTruthy();
    const me = await updateProfile(db, AUTHOR, { handle: `ana_${tag}`, homeAirport: "JFK", bio: "Slow trips, good noodles." });
    expect(me.homeAirport).toBe("JFK");
    for (const r of [FRESH, ...REPORTERS]) await ensureProfile(db, { id: r, email: email(r, "r"), isGuest: false });
  });
});

describe("posting a trip", () => {
  it("drafts from the trip, waits until the traveler is home, then goes on the timeline", async () => {
    const draft = await draftForTrip(db, { userId: AUTHOR, tripId, dossier, debrief: null });
    postId = draft.id;
    expect(draft.status).toBe("draft");
    expect(draft.publishWhen).toBe("home");
    expect(draft.caption.length).toBeGreaterThan(0);

    const home = await publishPost(db, { userId: AUTHOR, postId, dossier });
    expect(home.status).toBe("published");
    expect(new Date(home.visibleFrom!).toISOString().slice(0, 10)).toBe("2027-02-27"); // the morning after Feb 26
    expect((await feed(db, { viewer: FAN, tab: "for_you" })).items.some((i) => i.id === postId)).toBe(false);
    expect(await postForShareToken(db, shareToken, FAN)).toBeNull();
    expect((await postForShareToken(db, shareToken, AUTHOR))?.id).toBe(postId); // the author's preview

    await updatePost(db, { userId: AUTHOR, postId, patch: { publishWhen: "now", caption: "Lanterns, tailors and the best cao lầu." } });
    await publishPost(db, { userId: AUTHOR, postId, dossier });
    const page = await feed(db, { viewer: FAN, tab: "for_you" });
    const item = page.items.find((i) => i.id === postId);
    expect(item?.caption).toBe("Lanterns, tailors and the best cao lầu.");
    expect(item?.earns).toBe(true);
    expect(item?.viewer).toEqual({ saved: false, self: false, copied: false });
    expect((await feed(db, { viewer: FAN, tab: "airport", airport: "EWR" })).items.some((i) => i.id === postId)).toBe(true); // same city
    expect((await feed(db, { viewer: FAN, tab: "following" })).items.some((i) => i.id === postId)).toBe(false);
  });

  it("shows on Following once the fan follows, and disappears for someone who muted the author", async () => {
    await db`insert into follows (follower_id, followee_id) values (${FAN}, ${AUTHOR})`;
    expect((await feed(db, { viewer: FAN, tab: "following" })).items[0]?.reason).toBe("From someone you starred");
    await mute(db, FAN, AUTHOR);
    expect((await feed(db, { viewer: FAN, tab: "for_you" })).items.some((i) => i.id === postId)).toBe(false);
    expect((await profileByHandle(db, `ana_${tag}`, FAN))?.viewer.muted).toBe(true);
    await unmute(db, FAN, AUTHOR);
    expect((await feed(db, { viewer: FAN, tab: "for_you" })).items.some((i) => i.id === postId)).toBe(true);
  });

  it("can be saved, and a wishlist place lifts it", async () => {
    expect(await toggleSave(db, FAN, postId)).toEqual({ saved: true });
    const key = (await addWish(db, FRESH, "Central Vietnam"))[0]!.key;
    const item = (await feed(db, { viewer: FRESH, tab: "for_you" })).items.find((i) => i.id === postId);
    expect(item?.stats.saves).toBe(1);
    const [{ destination_key: dk } = { destination_key: null }] = await db<{ destination_key: string | null }[]>`select destination_key from posts where id = ${postId}`;
    if (dk === key) expect(item?.reason).toBe("On your wishlist");
    await removeWish(db, FRESH, key);
  });
});

describe("ask the traveler", () => {
  it("notifies the author, and the answer becomes a place note the planner can read", async () => {
    const q = await askQuestion(db, { userId: FAN, postId, body: "Was the An Bàng beach stay worth it in February?", place: "An Bang Beach" });
    expect(q.mine).toBe(true);
    await expect(askQuestion(db, { userId: AUTHOR, postId, body: "Asking myself?" })).rejects.toMatchObject({ code: "own_post" });
    const inbox = await notifications(db, AUTHOR);
    expect(inbox.items[0]?.kind).toBe("question");
    expect(inbox.items[0]?.text).toContain("asked about");
    expect(inbox.items[0]?.href).toBe(`/share/${shareToken}#questions`);

    await answerQuestion(db, { userId: AUTHOR, questionId: q.id, answer: "Yes: cool and empty, bring a layer." });
    await expect(answerQuestion(db, { userId: FAN, questionId: q.id, answer: "Not mine to answer" })).rejects.toMatchObject({ code: "not_found" });
    const list = await listQuestions(db, postId, null);
    expect(list[0]?.answer).toBe("Yes: cool and empty, bring a layer.");
    const notes = await placeNotes(db, { places: ["An Bang Beach"] });
    expect(notes[0]?.note).toContain("bring a layer");
    expect((await notifications(db, FAN)).items.some((n) => n.kind === "answer")).toBe(true);

    // The worker hands the note to the place scouts planning a trip through the same place, and to no other agent.
    const input = { brief: { destination: { query: "Somewhere else" } }, route: { bases: [{ name: "An Bang Beach" }] } };
    const scout = (await withTravelerNotes(db, "food_scout", input)) as { travelerNotes?: { place: string; note: string }[] };
    expect(scout.travelerNotes?.some((n) => n.note.includes("bring a layer"))).toBe(true);
    expect(await withTravelerNotes(db, "route_planner", input)).toBe(input);
    const given = { ...input, travelerNotes: [] };
    expect(await withTravelerNotes(db, "food_scout", given)).toBe(given);

    expect(await unreadCount(db, AUTHOR)).toBeGreaterThan(0);
    expect(await markRead(db, AUTHOR)).toBe(0);
  });
});

describe("reports", () => {
  it("three reports from established accounts take a post down until a moderator looks; dismissing puts it back", async () => {
    await reportPost(db, { userId: FRESH, postId, reason: "spam" }); // a day-old account does not count toward the hold
    for (const r of REPORTERS.slice(0, 2)) await reportPost(db, { userId: r, postId, reason: "fake" });
    expect((await db`select status from posts where id = ${postId}`)[0]?.status).toBe("published");
    await reportPost(db, { userId: REPORTERS[2]!, postId, reason: "fake", note: "Looks copied" });
    expect((await db`select status from posts where id = ${postId}`)[0]?.status).toBe("hidden");
    expect((await feed(db, { viewer: FAN, tab: "for_you" })).items.some((i) => i.id === postId)).toBe(false);
    const open = (await openReports(db)).find((r) => r.postId === postId);
    expect(open?.count).toBe(4);
    expect(open?.reasons).toEqual({ spam: 1, fake: 3 });
    await resolveReports(db, { postId, action: "dismiss" });
    expect((await db`select status from posts where id = ${postId}`)[0]?.status).toBe("published");
  });
});

describe("earned ticks", () => {
  it("follow the published thresholds", () => {
    const base = { verifiedTrips: 0, stars: 0, bookedCopies: 0, upheldReports90d: 0, accountAgeDays: 400 };
    expect(tickFor(base)).toBeNull();
    expect(tickFor({ ...base, verifiedTrips: 1 })?.level).toBe("verified_traveler");
    expect(tickFor({ ...base, verifiedTrips: 3, stars: 10, bookedCopies: 3 })?.level).toBe("trusted_guide");
    expect(tickFor({ ...base, verifiedTrips: 3, stars: 10, bookedCopies: 3, upheldReports90d: 1 })?.level).toBe("verified_traveler");
    expect(tickFor({ ...base, verifiedTrips: 3, stars: 10, bookedCopies: 3, accountAgeDays: 59 })?.level).toBe("verified_traveler");
  });

  it("a completed trip with two checked bookings earns Verified traveler, with a notification", async () => {
    const proof = { status: "attached", source: "confirmation", mismatches: [] };
    await db`insert into trips (owner_id, status, title, next_action) values (${AUTHOR}, 'completed', 'Lisbon', ${db.json({ bookings: [proof, proof] })})`;
    await runTicks(db);
    const [p] = await db<{ tick: string | null }[]>`select tick from profiles where user_id = ${AUTHOR}`;
    expect(p?.tick).toBe("verified_traveler");
    expect((await notifications(db, AUTHOR)).items.some((n) => n.kind === "tick" && n.text.includes("Verified traveler"))).toBe(true);
    const [f] = await db<{ tick: string | null }[]>`select tick from profiles where user_id = ${FAN}`;
    expect(f?.tick).toBeNull();
  });
});

describe("ranking", () => {
  it("copies and bookings outrank views, and a trip from your airport rises", () => {
    const row = { booked_copies: 0, copies: 0, saves_n: 0, views: 0, verified: "planned" as const, origin_airport: "JFK", on_wishlist: false, viewer_follows: false };
    expect(scoreOf({ ...row, copies: 1 }, 5, [])).toBeGreaterThan(scoreOf({ ...row, views: 40 }, 5, []));
    expect(scoreOf({ ...row, booked_copies: 1 }, 5, [])).toBeGreaterThan(scoreOf({ ...row, copies: 1 }, 5, []));
    expect(scoreOf(row, 5, ["JFK", "EWR", "LGA"])).toBeCloseTo(scoreOf(row, 5, []) * 1.5);
    expect(scoreOf(row, 1, [])).toBeGreaterThan(scoreOf(row, 48, []));
  });
});

describe("the debrief", () => {
  it("is read only when it was answered", async () => {
    expect(await debriefFor(db, tripId)).toBeNull();
  });
});
