import { SocialError, type Db } from "./db";
import { destinationKey, titleCase } from "./text";

export interface WishItem { key: string; label: string }

const MAX = 50;

export async function wishlist(db: Db, userId: string): Promise<WishItem[]> {
  const rows = await db<{ destination_key: string; label: string }[]>`
    select destination_key, label from wishlist where user_id = ${userId} order by created_at desc limit ${MAX}`;
  return rows.map((r) => ({ key: r.destination_key, label: r.label }));
}

/** Posts there rank higher for this traveler ("On your wishlist"). */
export async function addWish(db: Db, userId: string, destination: string): Promise<WishItem[]> {
  const label = titleCase(destination.trim().replace(/\s+/g, " ")).slice(0, 80);
  const key = destinationKey(label);
  if (!key) throw new SocialError("bad_destination", "Name a place.");
  const [{ n } = { n: 0 }] = await db<{ n: number }[]>`select count(*)::int as n from wishlist where user_id = ${userId}`;
  if (n >= MAX) throw new SocialError("too_many", `A wishlist holds ${MAX} places. Remove one first.`);
  await db`insert into wishlist (user_id, destination_key, label) values (${userId}, ${key}, ${label}) on conflict do nothing`;
  return wishlist(db, userId);
}

export async function removeWish(db: Db, userId: string, key: string): Promise<WishItem[]> {
  await db`delete from wishlist where user_id = ${userId} and destination_key = ${key}`;
  return wishlist(db, userId);
}
