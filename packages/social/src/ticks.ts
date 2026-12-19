import type { BookingRecord, TickLevel } from "@trip/protocol";
import type { Db } from "./db";
import { verifiedBookings } from "./summary";
import { plural } from "./text";

/** What the earned tick looks at. Nothing here can be bought or self-awarded: every number comes from real trips. */
export interface TickFacts {
  verifiedTrips: number;   // completed trips with at least two bookings checked against a confirmation
  stars: number;           // distinct travelers who locked a copy (accounts at least a week old)
  bookedCopies: number;    // of those, copies that were booked
  upheldReports90d: number;
  accountAgeDays: number;
}

export const TRUSTED_GUIDE = { verifiedTrips: 3, stars: 10, bookedCopies: 3, accountAgeDays: 60 } as const;

export function tickFor(f: TickFacts): { level: TickLevel; reason: string } | null {
  if (
    f.verifiedTrips >= TRUSTED_GUIDE.verifiedTrips && f.stars >= TRUSTED_GUIDE.stars && f.bookedCopies >= TRUSTED_GUIDE.bookedCopies &&
    f.upheldReports90d === 0 && f.accountAgeDays >= TRUSTED_GUIDE.accountAgeDays
  ) {
    return { level: "trusted_guide", reason: `${plural(f.verifiedTrips, "verified trip")}, ${plural(f.stars, "star")}, ${plural(f.bookedCopies, "booked copy", "booked copies")}` };
  }
  if (f.verifiedTrips >= 1) return { level: "verified_traveler", reason: f.verifiedTrips === 1 ? "Took a trip with bookings checked against confirmations" : `${plural(f.verifiedTrips, "verified trip")}` };
  return null;
}

const RANK: Record<string, number> = { verified_traveler: 1, trusted_guide: 2 };

/**
 * The nightly tick pass: recomputes every non-demo profile's tick, saves the changes and congratulates upgrades.
 * A tick can also be lost (an upheld report takes away Trusted guide for 90 days).
 */
export async function runTicks(db: Db): Promise<{ checked: number; changed: number }> {
  const people = await db<{ user_id: string; handle: string; tick: TickLevel | null; tick_reason: string | null; age_days: number; stars: number; booked_copies: number; upheld: number }[]>`
    select p.user_id, p.handle, p.tick, p.tick_reason,
      floor(extract(epoch from (now() - u.created_at)) / 86400)::int as age_days,
      (select count(*)::int from stars s where s.receiver_id = p.user_id) as stars,
      (select count(*)::int from stars s where s.receiver_id = p.user_id and s.booked) as booked_copies,
      (select count(*)::int from reports r join posts x on x.id = r.post_id
        where x.author_id = p.user_id and r.status = 'upheld' and r.resolved_at > now() - interval '90 days') as upheld
    from profiles p join auth.users u on u.id = p.user_id
    where not p.demo`;
  if (people.length === 0) return { checked: 0, changed: 0 };
  const trips = await db<{ owner_id: string; bookings: BookingRecord[] | null }[]>`
    select t.owner_id, t.next_action->'bookings' as bookings from trips t
    where t.status = 'completed' and t.owner_id in ${db(people.map((p) => p.user_id))}`;
  const verified = new Map<string, number>();
  for (const t of trips) {
    if (verifiedBookings(Array.isArray(t.bookings) ? t.bookings : []).length >= 2) verified.set(t.owner_id, (verified.get(t.owner_id) ?? 0) + 1);
  }
  let changed = 0;
  for (const p of people) {
    const next = tickFor({ verifiedTrips: verified.get(p.user_id) ?? 0, stars: p.stars, bookedCopies: p.booked_copies, upheldReports90d: p.upheld, accountAgeDays: p.age_days });
    if ((next?.level ?? null) === p.tick && (next?.reason ?? null) === p.tick_reason) continue;
    changed += 1;
    await db.begin(async (tx) => {
      await tx`update profiles set tick = ${next?.level ?? null}, tick_reason = ${next?.reason ?? null}, tick_at = ${next ? tx`now()` : null}, updated_at = now() where user_id = ${p.user_id}`;
      if (next && (RANK[next.level] ?? 0) > (RANK[p.tick ?? ""] ?? 0)) {
        await tx`insert into notifications (user_id, kind, data) values (${p.user_id}, 'tick', ${tx.json({ level: next.level, href: `/u/${p.handle}` })})`;
      }
    });
  }
  return { checked: people.length, changed };
}
