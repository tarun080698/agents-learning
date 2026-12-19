import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { actionRules, readLimits, tripCreateRules } from "../src/lib/limits";
import { hit, tripSpendUsd } from "../src/lib/server/rateStore";

/**
 * The limiter against the real local Postgres (table public.rate_limits), with low limits read from the
 * environment the way the server reads them. Skipped when the database is not running.
 */
const url = process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const sql = postgres(url, { max: 2, connect_timeout: 3, onnotice: () => {} });
const subject = `test:${Date.now()}:${Math.random().toString(36).slice(2)}`;
// A fixed time of day, today: windows older than two days are swept at random, which made a fixed date flaky.
const TODAY = new Date().toISOString().slice(0, 10);
let up = false;

beforeAll(async () => {
  try {
    await sql`select 1 from rate_limits limit 1`;
    up = true;
  } catch {
    up = false;
  }
});
afterAll(async () => {
  if (up) await sql`delete from rate_limits where subject like ${`${subject}%`}`;
  await sql.end({ timeout: 2 });
});

describe("rate limiter (Postgres)", () => {
  it("allows up to the limit, then refuses with the time left in the window", async (ctx) => {
    if (!up) return ctx.skip();
    const limits = readLimits({ RATE_TRIPS_PER_HOUR: "2", RATE_TRIPS_PER_DAY: "30" });
    const rules = tripCreateRules(limits, false);
    const now = Date.parse(`${TODAY}T10:17:30.000Z`);
    expect(await hit(sql, `${subject}:a`, rules, now)).toEqual({ ok: true });
    expect(await hit(sql, `${subject}:a`, rules, now + 1000)).toEqual({ ok: true });
    const third = await hit(sql, `${subject}:a`, rules, now + 2000);
    expect(third.ok).toBe(false);
    if (!third.ok) { expect(third.rule.bucket).toBe("trip_create:3600"); expect(third.retryAfterSec).toBe(42 * 60 + 28); }
    // someone else is not affected
    expect(await hit(sql, `${subject}:b`, rules, now)).toEqual({ ok: true });
    // the next window starts clean
    expect(await hit(sql, `${subject}:a`, rules, now + 3600_000)).toEqual({ ok: true });
  });

  it("reports the longest wait when the daily limit is the one that is hit", async (ctx) => {
    if (!up) return ctx.skip();
    const rules = tripCreateRules(readLimits({ RATE_TRIPS_PER_HOUR: "5", RATE_TRIPS_PER_DAY: "1" }), false);
    const now = Date.parse(`${TODAY}T10:17:30.000Z`);
    expect((await hit(sql, `${subject}:day`, rules, now)).ok).toBe(true);
    const second = await hit(sql, `${subject}:day`, rules, now + 5000);
    expect(second.ok).toBe(false);
    if (!second.ok) { expect(second.rule.bucket).toBe("trip_create:86400"); expect(second.retryAfterSec).toBeGreaterThan(13 * 3600); }
  });

  it("guests get the guest limit", async (ctx) => {
    if (!up) return ctx.skip();
    const rules = tripCreateRules(readLimits({ RATE_GUEST_TRIPS_PER_HOUR: "1" }), true);
    expect((await hit(sql, `${subject}:guest`, rules)).ok).toBe(true);
    expect((await hit(sql, `${subject}:guest`, rules)).ok).toBe(false);
  });

  it("holds the line under concurrency: exactly `limit` of many simultaneous requests pass", async (ctx) => {
    if (!up) return ctx.skip();
    const rules = actionRules(readLimits({ RATE_ACTIONS_PER_MIN: "3" }));
    const now = Date.parse(`${TODAY}T10:17:30.000Z`);
    const results = await Promise.all(Array.from({ length: 10 }, () => hit(sql, `${subject}:burst`, rules, now)));
    expect(results.filter((r) => r.ok)).toHaveLength(3);
    const refused = results.find((r) => !r.ok);
    expect(refused && !refused.ok ? refused.retryAfterSec : null).toBe(30);
  });

  it("a limit of zero refuses the first request", async (ctx) => {
    if (!up) return ctx.skip();
    const rules = tripCreateRules(readLimits({ RATE_TRIPS_PER_HOUR: "0" }), false);
    expect((await hit(sql, `${subject}:zero`, rules)).ok).toBe(false);
  });

  it("reads a trip's spend from the cost ledger, scoped to its owner", async (ctx) => {
    if (!up) return ctx.skip();
    const [row] = await sql<{ trip_id: string; owner_id: string; usd: string }[]>`
      select c.trip_id, t.owner_id, sum(c.usd)::text as usd from cost_ledger c join trips t on t.id = c.trip_id
      group by 1, 2 having sum(c.usd) > 0 order by 3 desc limit 1`;
    if (!row) return ctx.skip(); // no real-agent trip in this database
    expect(await tripSpendUsd(sql, row.trip_id)).toBeCloseTo(Number(row.usd), 4);
    expect(await tripSpendUsd(sql, row.trip_id, row.owner_id)).toBeCloseTo(Number(row.usd), 4);
    expect(await tripSpendUsd(sql, row.trip_id, "00000000-0000-4000-8000-000000000000")).toBe(0);
    expect(await tripSpendUsd(sql, "not-a-uuid")).toBe(0);
  });
});
