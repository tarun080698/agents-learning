import "./setup";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import postgres from "postgres";
import { castVote, clearVote, createInvite, ensureProfile, groupFor, groupTrips, invitePreview, joinGroup, notifications, removeMember, revokeInvites, roleOf, setShare } from "../src/index";

const db = postgres(process.env.DATABASE_URL!, { max: 4, onnotice: () => {} });
const ORG = randomUUID();
const AMY = randomUUID();
const BEN = randomUUID();
const STRANGER = randomUUID();
const users = [ORG, AMY, BEN, STRANGER];
const tag = randomBytes(3).toString("hex");
let tripId = "";
let optionA = "";
let optionB = "";
let duelCard = "";

beforeAll(async () => {
  for (const [id, who] of [[ORG, "org"], [AMY, "amy"], [BEN, "ben"], [STRANGER, "str"]] as const) {
    await db`insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at, is_anonymous)
             values (${id}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', ${`${who}-${tag}@trip.local`}, now() - interval '20 days', now(), false)`;
    await ensureProfile(db, { id, email: `${who}-${tag}@trip.local`, isGuest: false });
  }
  const [t] = await db<{ id: string }[]>`insert into trips (owner_id, status, title) values (${ORG}, 'planning', 'Lisbon with friends') returning id`;
  tripId = t!.id;
  await db`insert into slots (trip_id, slot_id, kind) values (${tripId}, 'route', 'route')`;
  const opts = await db<{ id: string }[]>`
    insert into options (trip_id, slot_id, role, title, data, sources) values
      (${tripId}, 'route', 'best_fit', 'Lisbon and Porto', '{}'::jsonb, '[{"url":"https://example.com"}]'::jsonb),
      (${tripId}, 'route', 'wildcard', 'Lisbon and the Algarve', '{}'::jsonb, '[{"url":"https://example.com"}]'::jsonb)
    returning id`;
  optionA = opts[0]!.id;
  optionB = opts[1]!.id;
  const [c] = await db<{ id: string }[]>`insert into cards (trip_id, type, payload, state) values (${tripId}, 'duel', '{}'::jsonb, 'shown') returning id`;
  duelCard = c!.id;
});

afterAll(async () => {
  await db`delete from trips where owner_id in ${db(users)}`;
  await db`delete from auth.users where id in ${db(users)}`;
  await db.end();
});

describe("group trips", () => {
  let token = "";

  it("the organizer opens one invite link; friends join with it and the organizer hears about it", async () => {
    expect(await roleOf(db, tripId, ORG)).toBe("organizer");
    expect(await roleOf(db, tripId, AMY)).toBeNull();
    await expect(createInvite(db, { userId: AMY, tripId })).rejects.toMatchObject({ code: "not_found" });
    const invite = await createInvite(db, { userId: ORG, tripId, origin: "http://x" });
    token = invite.token;
    expect(invite.url).toBe(`http://x/join/${token}`);
    expect((await createInvite(db, { userId: ORG, tripId })).token).toBe(token); // the open link is reused
    expect((await invitePreview(db, token))?.title).toBe("Lisbon with friends");

    expect(await joinGroup(db, { userId: AMY, token })).toEqual({ tripId });
    expect(await joinGroup(db, { userId: AMY, token })).toEqual({ tripId }); // twice is fine
    await joinGroup(db, { userId: BEN, token });
    expect(await roleOf(db, tripId, BEN)).toBe("member");
    const inbox = await notifications(db, ORG);
    expect(inbox.items.filter((n) => n.kind === "group_join").length).toBe(2);
    expect((await groupTrips(db, AMY)).map((g) => g.tripId)).toEqual([tripId]);
  });

  it("members vote on open choices; a vote can change; nonsense is refused", async () => {
    await castVote(db, { userId: AMY, tripId, target: "slot:route", choice: optionA });
    await castVote(db, { userId: BEN, tripId, target: "slot:route", choice: optionB });
    let t = await castVote(db, { userId: BEN, tripId, target: "slot:route", choice: optionA });
    expect(t.find((x) => x.target === "slot:route")?.counts).toEqual({ [optionA]: 2 });
    t = await castVote(db, { userId: ORG, tripId, target: `duel:${duelCard}`, choice: "b" });
    expect(t.find((x) => x.target === `duel:${duelCard}`)?.mine).toBe("b");
    await expect(castVote(db, { userId: AMY, tripId, target: "slot:route", choice: randomUUID() })).rejects.toMatchObject({ code: "bad_vote" });
    await expect(castVote(db, { userId: AMY, tripId, target: `duel:${duelCard}`, choice: "c" })).rejects.toMatchObject({ code: "bad_vote" });
    await expect(castVote(db, { userId: STRANGER, tripId, target: "slot:route", choice: optionA })).rejects.toMatchObject({ code: "not_found" });
    t = await clearVote(db, { userId: BEN, tripId, target: "slot:route" });
    expect(t.find((x) => x.target === "slot:route")?.counts).toEqual({ [optionA]: 1 });
    expect((await notifications(db, ORG)).items.filter((n) => n.kind === "group_vote").length).toBe(2); // one per member per hour
  });

  it("shows members and shares to everyone on the trip, the invite only to the organizer, nothing to strangers", async () => {
    await setShare(db, { userId: ORG, tripId, memberId: BEN, weight: 0 });
    await expect(setShare(db, { userId: AMY, tripId, memberId: BEN, weight: 2 })).rejects.toMatchObject({ code: "not_found" });
    const g = await groupFor(db, tripId, ORG);
    expect(g?.members.map((m) => m.role)).toEqual(["organizer", "member", "member"]);
    expect(g?.members.find((m) => m.profile.userId === BEN)?.shareWeight).toBe(0);
    expect(g?.invite?.token).toBe(token);
    expect((await groupFor(db, tripId, AMY))?.invite).toBeNull();
    expect(await groupFor(db, tripId, STRANGER)).toBeNull();
  });

  it("members can leave, the organizer can remove, closed links stop working", async () => {
    await expect(removeMember(db, { userId: AMY, tripId, memberId: BEN })).rejects.toMatchObject({ code: "forbidden" });
    await removeMember(db, { userId: BEN, tripId, memberId: BEN });
    expect(await roleOf(db, tripId, BEN)).toBeNull();
    await expect(removeMember(db, { userId: ORG, tripId, memberId: ORG })).rejects.toMatchObject({ code: "organizer" });
    await revokeInvites(db, { userId: ORG, tripId });
    await expect(joinGroup(db, { userId: STRANGER, token })).rejects.toMatchObject({ code: "closed" });
  });

  it("a group is only as big as the organizer's plan allows, and says so", async () => {
    // Fill the trip to whatever it holds now (at least two), then give the organizer a plan of exactly that size.
    await db`update trip_invites set revoked_at = now() where trip_id = ${tripId}`;
    const open = await createInvite(db, { userId: ORG, tripId });
    await joinGroup(db, { userId: AMY, token: open.token });
    const size = (await groupFor(db, tripId, ORG))!.members.length;
    const limit = async (organizer: string) => (organizer === ORG ? size : 12);
    await db`update trip_invites set revoked_at = now() where trip_id = ${tripId}`;
    const invite = await createInvite(db, { userId: ORG, tripId, limit });
    expect(invite.usesLeft).toBe(size - 1);
    await expect(joinGroup(db, { userId: STRANGER, token: invite.token, limit })).rejects.toMatchObject({ code: "full", message: expect.stringContaining(`${size} travelers`) });
    expect((await groupFor(db, tripId, ORG, "", limit))?.maxMembers).toBe(size);
    // A broken plan lookup never shrinks a group below the default.
    expect((await groupFor(db, tripId, ORG, "", async () => { throw new Error("down"); }))?.maxMembers).toBe(12);
  });
});
