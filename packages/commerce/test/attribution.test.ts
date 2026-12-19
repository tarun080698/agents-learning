import "./setup";
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import {
  appendEntry, balances, clickAttribution, confirmDueMockCommissions, DEMO_NOTE, DISCLOSURE_AUTHOR, DISCLOSURE_US, recordClick, recordCommission, tripLinks, walletView,
} from "../src/index";
import { cleanup, createDb, makePost, makeTrip, makeUser } from "./helpers";

const db = createDb();
afterAll(async () => {
  await cleanup(db);
  await db.end();
});

const IDS_ENV = { GYG_PARTNER_ID: "GYG123", AWIN_ID: "111", AWIN_BOOKING_MID: "6776", AIRALO_REF: "https://airalo.pxf.io/c/1/2/3", INSURANCE_AFF_URL: "https://safetywing.com/?referenceID=ts" };
const ext = () => `test-${randomUUID()}`;

async function creditNotices(userId: string): Promise<{ text: string; href: string }[]> {
  const rows = await db<{ data: { text: string; href: string } }[]>`select data from notifications where user_id = ${userId} and kind = 'credit' order by created_at`;
  return rows.map((r) => r.data);
}

describe("links and clicks", () => {
  it("credits an earning author for a viewer on their trip, and the click carries the sub id", async () => {
    const author = await makeUser(db);
    const viewer = await makeUser(db);
    const trip = await makeTrip(db, author);
    const postId = await makePost(db, trip.id, author);

    const res = await tripLinks(db, { trip: { id: trip.id, ownerId: author }, dossier: trip.dossier, viewerId: viewer, postId, env: IDS_ENV });
    expect(res.creditsUserId).toBe(author);
    expect(res.disclosure).toBe(DISCLOSURE_AUTHOR);
    expect(res.links.every((l) => l.href === `/go/${l.id}`)).toBe(true);
    expect(res.links.filter((l) => l.affiliate).every((l) => l.credits)).toBe(true);
    // Minted once per viewer and item: the same ids come back.
    const again = await tripLinks(db, { trip: { id: trip.id, ownerId: author }, dossier: trip.dossier, viewerId: viewer, postId, env: IDS_ENV });
    expect(again.links.map((l) => l.id)).toEqual(res.links.map((l) => l.id));

    const hotel = res.links.find((l) => l.itemRef === "stay:alfama")!;
    const click = await recordClick(db, { linkId: hotel.id, viewerId: viewer });
    expect(click).not.toBeNull();
    const out = new URL(click!.url);
    expect(out.hostname).toBe("www.awin1.com");
    expect(out.searchParams.get("clickref")).toBe(click!.clickId);
    expect(await clickAttribution(db, click!.clickId)).toMatchObject({ tripId: trip.id, creditUserId: author, sourceTripId: trip.id, viewerId: viewer, partner: "booking", product: "hotel", postId });
    expect(await recordClick(db, { linkId: "nope-not-a-link", viewerId: viewer })).toBeNull();
  });

  it("gives plain partner links, no disclosure and no sub id when no partner ids are set", async () => {
    const author = await makeUser(db);
    const trip = await makeTrip(db, author);
    await makePost(db, trip.id, author);
    const res = await tripLinks(db, { trip: { id: trip.id, ownerId: author }, dossier: trip.dossier, viewerId: null, env: {} });
    expect(res.links.length).toBeGreaterThan(0);
    expect(res.links.every((l) => !l.affiliate && !l.credits)).toBe(true);
    expect(res.disclosure).toBeNull();
    const click = await recordClick(db, { linkId: res.links[0]!.id, viewerId: null });
    expect(click!.url).not.toContain(click!.clickId);
  });

  it("credits the source trip's author from a copy, and nobody on a self-copy or your own trip", async () => {
    const author = await makeUser(db);
    const copier = await makeUser(db);
    const src = await makeTrip(db, author);
    await makePost(db, src.id, author);
    const copy = await makeTrip(db, copier, { forkedFrom: src.id });

    const res = await tripLinks(db, { trip: { id: copy.id, ownerId: copier }, dossier: copy.dossier, viewerId: copier, env: IDS_ENV });
    expect(res.creditsUserId).toBe(author);
    const click = await recordClick(db, { linkId: res.links[0]!.id, viewerId: copier });
    expect(await clickAttribution(db, click!.clickId)).toMatchObject({ tripId: copy.id, creditUserId: author, sourceTripId: src.id, viewerId: copier });

    const selfCopy = await makeTrip(db, author, { forkedFrom: src.id });
    expect((await tripLinks(db, { trip: { id: selfCopy.id, ownerId: author }, dossier: selfCopy.dossier, viewerId: author, env: IDS_ENV })).creditsUserId).toBeNull();
    const own = await tripLinks(db, { trip: { id: src.id, ownerId: author }, dossier: src.dossier, viewerId: author, env: IDS_ENV });
    expect(own.creditsUserId).toBeNull();
    expect(own.disclosure).toBe(DISCLOSURE_US);
  });
});

describe("commissions and the creator share", () => {
  it("records a commission once, credits 11% as demo credit on confirmation and takes it back on reversal", async () => {
    const author = await makeUser(db);
    const viewer = await makeUser(db);
    const trip = await makeTrip(db, author);
    await makePost(db, trip.id, author);
    const links = await tripLinks(db, { trip: { id: trip.id, ownerId: author }, dossier: trip.dossier, viewerId: viewer, env: IDS_ENV });
    const click = await recordClick(db, { linkId: links.links[0]!.id, viewerId: viewer });
    const base = { partner: "getyourguide", externalId: ext(), clickId: click!.clickId, currency: "USD", bookingMinor: 60_000 };

    expect(await recordCommission(db, { ...base, status: "pending", commissionMinor: 3_800 })).toMatchObject({ created: true, status: "pending", credited: 0, creditUserId: author });
    // The amount can still change while pending; the confirmation credits 11% of the final amount.
    const confirmed = await recordCommission(db, { ...base, status: "confirmed", commissionMinor: 4_000 });
    expect(confirmed).toMatchObject({ created: false, status: "confirmed", credited: 440 });
    expect(await recordCommission(db, { ...base, status: "confirmed", commissionMinor: 4_000 })).toMatchObject({ status: "confirmed", credited: 0 });
    expect(await balances(db, author)).toEqual([{ currency: "USD", demo: true, minor: 440 }]);
    expect(await balances(db, viewer)).toEqual([]);
    const notices = await creditNotices(author);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ href: "/wallet", text: expect.stringContaining("$4.40 in demo credit") });
    const [row] = await db<{ traveler_id: string; trip_id: string; creator_share_bps: number; creator_share_minor: string }[]>`select traveler_id, trip_id, creator_share_bps, creator_share_minor from commissions where id = ${confirmed.id}`;
    expect(row).toMatchObject({ traveler_id: viewer, trip_id: trip.id, creator_share_bps: 1100 });
    expect(Number(row!.creator_share_minor)).toBe(440);

    expect(await recordCommission(db, { ...base, status: "reversed", commissionMinor: 4_000 })).toMatchObject({ status: "reversed", reversed: 440 });
    expect((await balances(db, author))[0]?.minor).toBe(0);
    // Never moves back.
    expect(await recordCommission(db, { ...base, status: "pending", commissionMinor: 4_000 })).toMatchObject({ status: "reversed", credited: 0, reversed: 0 });
  });

  it("records our commission but credits nobody when the post opted out, is demo content, is not published, or does not exist", async () => {
    const cases = [{ earns: false }, { demo: true }, { status: "draft" }, { status: "hidden" }, { status: "removed" }, null] as const;
    for (const post of cases) {
      const author = await makeUser(db);
      const viewer = await makeUser(db);
      const trip = await makeTrip(db, author);
      if (post) await makePost(db, trip.id, author, post);
      const links = await tripLinks(db, { trip: { id: trip.id, ownerId: author }, dossier: trip.dossier, viewerId: viewer, env: IDS_ENV });
      expect(links.creditsUserId).toBeNull();
      expect(links.disclosure).toBe(DISCLOSURE_US);
      expect(links.links.some((l) => l.credits)).toBe(false);
      const click = await recordClick(db, { linkId: links.links[0]!.id, viewerId: viewer });
      const r = await recordCommission(db, { partner: "getyourguide", externalId: ext(), clickId: click!.clickId, status: "confirmed", commissionMinor: 1_000, currency: "USD" });
      expect(r).toMatchObject({ created: true, credited: 0, creditUserId: null });
      const [row] = await db<{ commission_minor: string; creator_share_minor: string; trip_id: string }[]>`select commission_minor, creator_share_minor, trip_id from commissions where id = ${r.id}`;
      expect(Number(row!.commission_minor)).toBe(1_000);
      expect(Number(row!.creator_share_minor)).toBe(0);
      expect(row!.trip_id).toBe(trip.id);
      expect(await balances(db, author)).toEqual([]);
    }
  });

  it("never credits travelers for their own booking", async () => {
    const author = await makeUser(db);
    const trip = await makeTrip(db, author);
    await makePost(db, trip.id, author);
    const r = await recordCommission(db, { partner: "liteapi", externalId: ext(), status: "confirmed", commissionMinor: 2_000, currency: "USD", tripId: trip.id, travelerId: author, creditUserId: author, sourceTripId: trip.id });
    expect(r).toMatchObject({ credited: 0, creditUserId: null });
  });

  it("confirms due mock commissions by themselves", async () => {
    const author = await makeUser(db);
    const traveler = await makeUser(db);
    const src = await makeTrip(db, author);
    await makePost(db, src.id, author);
    const r = await recordCommission(db, {
      partner: "liteapi", externalId: ext(), status: "pending", mode: "mock", commissionMinor: 3_780, currency: "USD", travelerId: traveler, creditUserId: author, sourceTripId: src.id,
      confirmAfter: new Date(Date.now() - 60_000),
    });
    await confirmDueMockCommissions(db);
    const [row] = await db<{ status: string }[]>`select status from commissions where id = ${r.id}`;
    expect(row?.status).toBe("confirmed");
    expect(await balances(db, author)).toEqual([{ currency: "USD", demo: true, minor: 415 }]);
  });
});

describe("wallet", () => {
  it("appends entries once each, sums balances per currency and demo flag, and pages newest first", async () => {
    const u = await makeUser(db);
    const entry = { userId: u, kind: "credit_demo" as const, amountMinor: 500, currency: "usd", demo: true, idemKey: `test:${u}:1` };
    expect(await appendEntry(db, entry)).not.toBeNull();
    expect(await appendEntry(db, entry)).toBeNull();
    expect(await appendEntry(db, { ...entry, amountMinor: 0, idemKey: `test:${u}:zero` })).toBeNull();
    await appendEntry(db, { ...entry, kind: "adjustment", amountMinor: -200, idemKey: `test:${u}:2` });
    await appendEntry(db, { ...entry, kind: "match_credit", amountMinor: 300, currency: "EUR", demo: false, idemKey: `test:${u}:3` });

    expect(await balances(db, u)).toEqual([{ currency: "EUR", demo: false, minor: 300 }, { currency: "USD", demo: true, minor: 300 }]);
    const view = await walletView(db, u);
    expect(view.entries.map((e) => e.amount.minor)).toEqual([300, -200, 500]);
    expect(view.entries[2]).toMatchObject({ kind: "credit_demo", demo: true, amount: { currency: "USD" } });
    expect(view.next).toBeNull();
    expect(view.note).not.toBe(DEMO_NOTE);

    const demoOnly = await makeUser(db);
    await appendEntry(db, { ...entry, userId: demoOnly, idemKey: `test:${demoOnly}:1` });
    expect((await walletView(db, demoOnly)).note).toBe(DEMO_NOTE);
  });

  it("refuses to change or delete an entry", async () => {
    const u = await makeUser(db);
    await appendEntry(db, { userId: u, kind: "credit_demo", amountMinor: 100, currency: "USD", demo: true, idemKey: `test:${u}:locked` });
    await expect(db`update wallet_entries set amount_minor = 1000 where user_id = ${u}`).rejects.toThrow(/append-only/);
    await expect(db`delete from wallet_entries where user_id = ${u}`).rejects.toThrow(/append-only/);
    expect((await balances(db, u))[0]?.minor).toBe(100);
  });
});
