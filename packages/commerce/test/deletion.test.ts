import { afterAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { cleanup, createDb, dossier, makePost, makeTrip, makeUser } from "./helpers";

/*
 * Deleting an account must never be blocked by its money trail. A traveler who booked through someone's copied trip
 * leaves a commission that points at their click, their order item, their trip and themselves; deleting them clears
 * all of those on one row in one statement, and the author's share must survive with the traveler gone.
 */

const db = createDb();
afterAll(async () => {
  await cleanup(db);
  await db.end();
});

const id = (n = 12) => randomBytes(n).toString("base64url");

async function bookedThroughCopy() {
  const author = await makeUser(db);
  const traveler = await makeUser(db);
  const source = await makeTrip(db, author, { dossier: dossier({ tripId: randomUUID() }) });
  const post = await makePost(db, source.id, author);
  const copy = await makeTrip(db, traveler, { dossier: dossier({ tripId: randomUUID() }), forkedFrom: source.id });

  const link = id();
  await db`insert into commerce_links (id, trip_id, post_id, viewer_id, viewer_key, credit_user_id, source_trip_id, fork_trip_id, partner, product, item_ref, dest)
           values (${link}, ${copy.id}, ${post}, ${traveler}, ${`u:${traveler}`}, ${author}, ${source.id}, ${copy.id}, 'getyourguide', 'activity', 'act-pena', 'https://example.com/pena')`;
  const click = id();
  await db`insert into commerce_clicks (id, link_id, viewer_id) values (${click}, ${link}, ${traveler})`;
  const [order] = await db<{ id: string }[]>`
    insert into orders (trip_id, user_id, source_trip_id, credit_user_id, status, mode, currency)
    values (${copy.id}, ${traveler}, ${source.id}, ${author}, 'confirmed', 'mock', 'USD') returning id`;
  const [item] = await db<{ id: string }[]>`
    insert into order_items (order_id, kind, provider, item_ref, label, status, quoted_minor, amount_minor, currency)
    values (${order!.id}, 'activity', 'mock', 'act-pena', 'Pena Palace', 'confirmed', 6000, 6000, 'USD') returning id`;
  const [commission] = await db<{ id: string }[]>`
    insert into commissions (partner, external_id, click_id, order_item_id, trip_id, traveler_id, credit_user_id, mode, commission_minor, currency, creator_share_bps, creator_share_minor)
    values ('getyourguide', ${id()}, ${click}, ${item!.id}, ${copy.id}, ${traveler}, ${author}, 'mock', 500, 'USD', 1100, 55) returning id`;
  // The traveler's match credit is tied to the copy; the author's demo credit to the source.
  await db`insert into wallet_entries (user_id, kind, amount_minor, currency, idem_key, trip_id) values (${traveler}, 'match_credit', 250, 'USD', ${id()}, ${copy.id})`;
  await db`insert into wallet_entries (user_id, kind, amount_minor, currency, idem_key, trip_id) values (${author}, 'credit_demo', 55, 'USD', ${id()}, ${copy.id})`;
  return { author, traveler, source: source.id, copy: copy.id, order: order!.id, commission: commission!.id };
}

describe("deleting an account", () => {
  it("a traveler who booked through a copied trip can delete their account", async () => {
    const f = await bookedThroughCopy();
    await db`delete from auth.users where id = ${f.traveler}`;

    const [c] = await db`select click_id, order_item_id, trip_id, traveler_id, credit_user_id, creator_share_minor from commissions where id = ${f.commission}`;
    expect(c).toMatchObject({ click_id: null, trip_id: null, traveler_id: null, credit_user_id: f.author });
    expect(Number(c!.creator_share_minor)).toBe(55);
    // The order outlives the traveler for the books, with no one attached.
    const [o] = await db`select user_id, trip_id, credit_user_id from orders where id = ${f.order}`;
    expect(o).toMatchObject({ user_id: null, trip_id: null, credit_user_id: f.author });
    // The author's wallet keeps its entry; only the link to the deleted trip goes.
    const w = await db`select trip_id, amount_minor from wallet_entries where user_id = ${f.author}`;
    expect(w.map((r) => [r.trip_id, Number(r.amount_minor)])).toEqual([[null, 55]]);
    await db`delete from commissions where id = ${f.commission}`;
    await db`delete from orders where id = ${f.order}`;
  });

  it("the author can delete their account after someone booked through their trip", async () => {
    const f = await bookedThroughCopy();
    await db`delete from auth.users where id = ${f.author}`;

    const [c] = await db`select click_id, trip_id, traveler_id, credit_user_id from commissions where id = ${f.commission}`;
    expect(c).toMatchObject({ trip_id: f.copy, traveler_id: f.traveler, credit_user_id: null });
    const [o] = await db`select source_trip_id, credit_user_id, user_id from orders where id = ${f.order}`;
    expect(o).toMatchObject({ source_trip_id: null, credit_user_id: null, user_id: f.traveler });
  });

  it("both can go, in either order, in one transaction", async () => {
    const f = await bookedThroughCopy();
    await db.begin(async (tx) => {
      await tx`delete from auth.users where id = ${f.traveler}`;
      await tx`delete from auth.users where id = ${f.author}`;
    });
    const [c] = await db`select trip_id, traveler_id, credit_user_id from commissions where id = ${f.commission}`;
    expect(c).toMatchObject({ trip_id: null, traveler_id: null, credit_user_id: null });
    await db`delete from commissions where id = ${f.commission}`;
    await db`delete from orders where id = ${f.order}`;
  });

  it("wallet entries still refuse a direct edit or delete", async () => {
    const f = await bookedThroughCopy();
    await expect(db`update wallet_entries set amount_minor = 1 where user_id = ${f.traveler}`).rejects.toThrow(/append-only/);
    await expect(db`delete from wallet_entries where user_id = ${f.traveler}`).rejects.toThrow(/append-only/);
  });
});
