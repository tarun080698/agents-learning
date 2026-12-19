import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { windowStart } from "../src/lib/limits";
import { loadAgentRuns } from "../src/lib/server/agentSettings";
import { loadFlagSettings, saveFlagSetting } from "../src/lib/server/flags";
import { WARM_RULE, warmAllowed } from "../src/lib/server/rateStore";

/**
 * The admin queries and the warm-up limit against the real local Postgres. Skipped when the database is not
 * running. Everything written here is removed again: a throwaway trip (its tasks and ledger rows go with it),
 * rate-limit rows under a made-up subject, and one flag that is put back to its default.
 */
const url = process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const sql = postgres(url, { max: 2, connect_timeout: 3, onnotice: () => {} });
const SEEDED_USER = "134dbfe0-5dba-47f8-8e70-22c9f95741b1";
const tag = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const subject = `test:warm:${tag}`;
// A fixed time of day, today: windows older than two days are swept at random, which made a fixed date flaky.
const TODAY = new Date().toISOString().slice(0, 10);
const agent = `test_agent_${tag}`;
let up = false;
let tripId: string | null = null;

beforeAll(async () => {
  try {
    await sql`select 1 from rate_limits limit 1`;
    await sql`select 1 from feature_flags limit 1`;
    up = true;
  } catch {
    up = false;
  }
});
afterAll(async () => {
  if (up) {
    if (tripId) await sql`delete from trips where id = ${tripId}`;
    await sql`delete from rate_limits where subject like ${`${subject}%`}`;
  }
  await sql.end({ timeout: 2 });
});

describe("warm-up signal: once per user per two minutes", () => {
  it("the rule is one request in a 120 second window, in its own bucket", () => {
    expect(WARM_RULE).toMatchObject({ bucket: "warm:120", limit: 1, windowSec: 120 });
    const now = Date.parse(`${TODAY}T10:17:30.000Z`);
    expect(new Date(windowStart(now, WARM_RULE.windowSec)).toISOString()).toBe(`${TODAY}T10:16:00.000Z`);
  });

  it("lets the first one through, holds the rest until the next window, and keeps users apart", async (ctx) => {
    if (!up) return ctx.skip();
    const now = Date.parse(`${TODAY}T10:17:30.000Z`);
    expect(await warmAllowed(sql, `${subject}:a`, now)).toBe(true);
    expect(await warmAllowed(sql, `${subject}:a`, now + 1_000)).toBe(false);
    expect(await warmAllowed(sql, `${subject}:a`, now + 29_000)).toBe(false); // still the 10:16 window
    expect(await warmAllowed(sql, `${subject}:b`, now)).toBe(true);
    expect(await warmAllowed(sql, `${subject}:a`, now + 31_000)).toBe(true); // 10:18: a new window
  });
});

describe("agent runs for the models table (Postgres)", () => {
  it("counts real ledger rows, sums their cost and averages each finished task once", async (ctx) => {
    if (!up) return ctx.skip();
    const [owner] = await sql`select id from auth.users where id = ${SEEDED_USER}`;
    if (!owner) return ctx.skip(); // the seeded test user is not in this database
    const [trip] = await sql<{ id: string }[]>`insert into trips (owner_id, status, title) values (${SEEDED_USER}, 'draft', 'Throwaway: agent run averages') returning id`;
    tripId = trip?.id ?? null;
    if (!tripId) throw new Error("no trip");
    const [run] = await sql<{ id: string }[]>`insert into runs (trip_id, trigger, status) values (${tripId}, 'user_action', 'done') returning id`;
    const runId = run?.id as string;
    const task = async (key: string, status: string, seconds: number): Promise<string> => {
      const [row] = await sql<{ id: string }[]>`
        insert into tasks (run_id, trip_id, agent, status, idempotency_key, started_at, finished_at)
        values (${runId}, ${tripId}, ${agent}, ${status}, ${key}, now() - interval '1 hour', now() - interval '1 hour' + make_interval(secs => ${seconds}))
        returning id`;
      return row?.id as string;
    };
    const quick = await task("quick", "done", 4);
    const slow = await task("slow", "done", 8);
    const failed = await task("failed", "failed", 30);
    const ledger = (taskId: string | null, model: string, usd: number, age = "1 hour") => sql`
      insert into cost_ledger (trip_id, run_id, task_id, agent, model, usd, created_at) values (${tripId}, ${runId}, ${taskId}, ${agent}, ${model}, ${usd}, now() - ${age}::interval)`;
    await ledger(quick, "claude-haiku-5-5", 0.004);
    await ledger(quick, "claude-haiku-5-5", 0.002); // a second ledger row for the same task: counted as a run, timed once
    await ledger(slow, "claude-haiku-5-5", 0.006);
    await ledger(failed, "claude-haiku-5-5", 0.003); // a failed task costs money but has no "seconds per run"
    await ledger(null, "mock", 0); // demo runs are left out
    await ledger(slow, "claude-haiku-5-5", 5, "8 days"); // outside the seven days

    const mine = (await loadAgentRuns(sql)).get(agent);
    expect(mine?.runs).toBe(4);
    expect(mine?.usd).toBeCloseTo(0.015, 5);
    expect(mine?.avgUsd).toBeCloseTo(0.00375, 6);
    expect(mine?.avgSeconds).toBeCloseTo(6, 3); // (4 + 8) / 2

    expect((await loadAgentRuns(sql, 30)).get(agent)?.runs).toBe(5);
    expect((await loadAgentRuns(sql)).get(`${agent}_never_ran`)).toBeUndefined();
  });
});

describe("feature flags (Postgres)", () => {
  it("saves an override, shows it with its timestamp, and removes the row when set back to the default", async (ctx) => {
    if (!up) return ctx.skip();
    const before = await loadFlagSettings(sql);
    if (before.overridden.includes("duels.max")) return ctx.skip(); // someone is using this flag right now: leave it alone
    try {
      expect(await saveFlagSetting(sql, { key: "duels.max", value: 3 })).toBeNull();
      const changed = await loadFlagSettings(sql);
      expect(changed.values["duels.max"]).toBe(3);
      expect(changed.defaults["duels.max"]).toBe(4);
      expect(changed.overridden).toContain("duels.max");
      expect(Date.parse(changed.updatedAt["duels.max"] ?? "")).toBeGreaterThan(Date.now() - 60_000);
    } finally {
      expect(await saveFlagSetting(sql, { key: "duels.max", value: 4 })).toBeNull();
    }
    const after = await loadFlagSettings(sql);
    expect(after.values["duels.max"]).toBe(4);
    expect(after.overridden).not.toContain("duels.max");
    expect(await sql`select 1 from feature_flags where key = 'duels.max'`).toHaveLength(0);
  });

  it("refuses unknown flags and values that do not fit, and writes nothing", async (ctx) => {
    if (!up) return ctx.skip();
    expect(await saveFlagSetting(sql, { key: "no.such.flag", value: true })).toBe("Unknown flag.");
    expect(await saveFlagSetting(sql, { key: "duels.style", value: "carousel" })).toBe("That value is not valid for this flag.");
    expect(await saveFlagSetting(sql, { key: "duels.enabled", value: 7 })).toBe("That value is not valid for this flag.");
    expect(await saveFlagSetting(sql, { key: 12, value: true })).toBe("Send a flag key and a value.");
    expect(await saveFlagSetting(sql, { key: "duels.max" })).toBe("Send a flag key and a value.");
    expect(await sql`select 1 from feature_flags where key = 'no.such.flag'`).toHaveLength(0);
  });
});
