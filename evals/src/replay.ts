/**
 * Replays trips that were planned with real agents through TODAY'S engine, on the path a fresh run takes, at no cost:
 *
 *   pnpm --filter @trip/evals replay -- --report 2026-11-21T23-04-29                 # every persona of that report
 *   pnpm --filter @trip/evals replay -- --report 2026-11-21T23-04-29 --persona goa   # one of them
 *   ... --keep            keep the replayed trips (they are deleted by default)
 *
 * For each persona of the report a NEW trip is created with the same request and driven by the same scripted
 * traveler through the engine's public API (createTrip, dispatch, getTripView). Its agent tasks are not run by a
 * model: an in-process worker claims each one and completes it with the output the same agent returned on the
 * original trip (same agent, same slot, same kind of call, in order), through the same `completeTask` the real worker
 * uses. So every result goes through results.ts, the solver, the Composer handling and the refine path exactly as it
 * would live. The tasks go to a queue of their own, so a worker that is running never sees them.
 *
 * It then runs the checks (no judge) on the stored trip as it is ("before") and on the replayed one ("after") and
 * prints the failing blocker and major checks of each, side by side. Nothing here calls a model or a paid API.
 */
process.env.AGENT_TASKS_QUEUE = `agent_tasks_replay_${process.pid}`;
process.env.MOCK_AGENTS = "false";
process.env.MOCK_DELAY_MS = "0";

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AIRPORTS, configureEngine, createDb, queueName, workerApi, type Db } from "@trip/engine";
import { failures, type CheckResult } from "./checks";
import { loadJourney, personaAsPlayed } from "./existing";
import { PERSONAS, personaById } from "./personas";
import { assess, sec, summaryMd, type TrialReport } from "./run";
import { runJourney, type JourneyResult } from "./traveler";

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  const v = i < 0 ? undefined : process.argv[i + 1];
  return v && !v.startsWith("--") ? v : null;
}

interface StoredTask { agent: string; slot_id: string | null; status: string; idempotency_key: string; input: Record<string, unknown> | null; output: unknown }

/** Which kind of call a task is, so a stored answer is only ever given to the same kind of question. */
function variant(agent: string, key: string, input: Record<string, unknown> | null): string {
  if (agent === "composer") return key.endsWith("#story") ? "story" : input && input.refine ? "refine" : "plain";
  if (agent === "experience_curator") return input && input.find ? "find" : "pool";
  return "";
}

type Days = { index: number; items: { activityId?: string | null; type: string; title: string }[] }[];
const stopsOf = (days: unknown): Set<string> => new Set((Array.isArray(days) ? (days as Days) : []).flatMap((d) => (d.items ?? []).filter((i) => i.type === "activity" || i.type === "anchor").map((i) => `${d.index}:${i.activityId ?? i.title}`)));
const jaccard = (a: Set<string>, b: Set<string>): number => {
  if (a.size === 0 && b.size === 0) return 1;
  let both = 0;
  for (const x of a) if (b.has(x)) both += 1;
  return both / (a.size + b.size - both);
};
const text = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v ?? null));

/**
 * The original trip's answers. A task of the replay gets the answer the same agent gave, for the same slot and the
 * same kind of call, to the question most like its own: for the Composer, the Critic and the Food Scout that is the
 * call whose day plan had the most stops on the same days (and, for a refine, the same request); for a scout, the
 * call made under the same refinements. Among equals the earliest unused one is taken. Timing differs between a live
 * run and a replay, so answers are matched by what was asked, never by order alone.
 */
class Stored {
  private byKind = new Map<string, { input: Record<string, unknown> | null; output: unknown; used: number; at: number }[]>();
  readonly used: string[] = [];
  constructor(tasks: StoredTask[]) {
    tasks.forEach((t, at) => {
      if (t.status !== "done" || t.output == null) return;
      const k = `${t.agent}|${t.slot_id ?? ""}|${variant(t.agent, t.idempotency_key, t.input)}`;
      this.byKind.set(k, [...(this.byKind.get(k) ?? []), { input: t.input, output: t.output, used: 0, at }]);
    });
  }
  private likeness(agent: string, mine: Record<string, unknown> | null, theirs: Record<string, unknown> | null): number {
    if (agent === "composer") return jaccard(stopsOf(mine?.schedule), stopsOf(theirs?.schedule)) + (text((mine?.refine as { text?: string } | null)?.text) === text((theirs?.refine as { text?: string } | null)?.text) ? 1 : 0);
    if (agent === "critic" || agent === "food_scout") return jaccard(stopsOf(mine?.days), stopsOf(theirs?.days));
    if (agent === "flight_scout" || agent === "stay_scout") {
      const own = (x: Record<string, unknown> | null): string[] => ((x?.constraints as string[] | undefined) ?? []).filter((c) => !/^Route check:/i.test(c)).map((c) => c.replace(/\s*\(compared with[\s\S]*$/, "").trim().toLowerCase());
      const a = own(mine), b = own(theirs);
      return a.length === b.length && a.every((c, i) => c === b[i]) ? 2 : a.length === b.length ? 1 : 0;
    }
    return 0;
  }
  next(agent: string, slotId: string | null, key: string, input: Record<string, unknown> | null): { output: unknown; from: "stored" | "repeat" | "empty" } {
    const k = `${agent}|${slotId ?? ""}|${variant(agent, key, input)}`;
    const list = this.byKind.get(k) ?? [];
    const best = [...list].sort((x, y) => this.likeness(agent, input, y.input) - this.likeness(agent, input, x.input) || x.used - y.used || x.at - y.at)[0];
    if (best) {
      const from = best.used === 0 ? "stored" as const : "repeat" as const;
      best.used += 1;
      this.used.push(`${agent}:${from}`);
      return { output: best.output, from };
    }
    this.used.push(`${agent}:empty`);
    // A check with nothing to say, and a story that leaves the plain titles: both are valid answers.
    if (agent === "critic") return { output: { findings: [] }, from: "empty" };
    if (agent === "composer") {
      // A kind of Composer call the original trip never made (a refine, say): the plain story of the nearest plan stands in, without its hints.
      const any = [...this.byKind.entries()].filter(([x]) => x.startsWith(`composer|${slotId ?? ""}|`)).flatMap(([, v]) => v).sort((x, y) => this.likeness(agent, input, y.input) - this.likeness(agent, input, x.input))[0];
      const out = any?.output as { days?: unknown[] } | undefined;
      return { output: { days: out?.days ?? [], solverHints: null }, from: "empty" };
    }
    return { output: null, from: "empty" };
  }
}

/** The measured road times of the original trip, served to the engine in place of the routing service. */
function useStoredRoadTimes(meta: { transfers?: Record<string, number>; travel?: Record<string, number> }, bases: { id: string; lat: number; lng: number }[]): void {
  const same = (a: { lat: number; lng: number }, b: { lat: number; lng: number }): boolean => Math.abs(a.lat - b.lat) < 1e-6 && Math.abs(a.lng - b.lng) < 1e-6;
  const airportAt = (p: { lat: number; lng: number }): string | null => Object.entries(AIRPORTS).find(([, ap]) => same(ap, p))?.[0] ?? null;
  const baseAt = (p: { lat: number; lng: number }): string | null => bases.find((b) => same(b, p))?.id ?? null;
  const pair = (a: { lat: number; lng: number }, b: { lat: number; lng: number }): string => `${a.lat.toFixed(4)},${a.lng.toFixed(4)}|${b.lat.toFixed(4)},${b.lng.toFixed(4)}`;
  configureEngine({
    transferMinutes: async (from, to) => {
      const inCode = airportAt(from), outCode = airportAt(to);
      const key = inCode ? `in:${inCode}:${baseAt(to) ?? ""}` : outCode ? `out:${outCode}:${baseAt(from) ?? ""}` : "";
      return meta.transfers?.[key] ?? null;
    },
    dayTravel: async (points) => {
      const travel = meta.travel ?? {};
      const m = points.map((a) => points.map((b) => travel[pair(a, b)] ?? travel[pair(b, a)] ?? null));
      return m.some((row) => row.some((v) => v !== null)) ? m : null;
    },
    fxRate: null, forecast: null,
  });
}

/** Completes every pending task on this process's own queue from the stored answers until the journey says it is over. */
async function serve(db: Db, stored: Stored, done: () => boolean, log: (l: string) => void, wait = 4_000): Promise<void> {
  const held = new Set<string>();
  while (!done()) {
    const rows = await db<{ id: string; agent: string; slot_id: string | null; idempotency_key: string; input: Record<string, unknown> | null }[]>`
      select id, agent, slot_id, idempotency_key, input from tasks where queue = ${queueName()} and status = 'pending' order by agent = 'intake' desc, agent = 'strategist' desc, id`;
    if (rows.length === 0) { await new Promise((r) => setTimeout(r, 40)); continue; }
    for (const row of rows) {
      const claimed = await workerApi.claimTask(db, row.id);
      if (!claimed) continue;
      // Live, the scouts take half a minute and the Director fills that wait with finds. Here the experience research
      // is held for a few seconds (once per trip), long enough for the same finds to be offered.
      if (row.agent === "experience_curator" && !(row.input && row.input.find) && held.size === 0 && wait > 0) { held.add(row.id); setTimeout(() => { void finish(row).catch(() => {}); }, wait); continue; }
      await finish(row);
    }
  }
  async function finish(row: { id: string; agent: string; slot_id: string | null; idempotency_key: string; input: Record<string, unknown> | null }): Promise<void> {
    {
      const { output, from } = stored.next(row.agent, row.slot_id, row.idempotency_key, row.input);
      if (output == null) {
        await workerApi.failTask(db, { taskId: row.id, error: "replay: the original trip has no answer from this agent for this slot", retryable: false });
        log(`[replay] ${row.agent} ${row.slot_id ?? "-"}: no stored answer, failed`);
        return;
      }
      await workerApi.completeTask(db, { taskId: row.id, output, usage: { model: `replay-${from}`, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, searches: 0, apiCalls: 0, usd: 0, ms: 0 } });
    }
  }
}

export interface Replayed { persona: string; before: TrialReport; after: TrialReport; original: { tripId: string; lockMs: number | null }; newTripId: string }

export async function replayOne(db: Db, personaId: string, originalTripId: string, o: { keep?: boolean; log?: (l: string) => void; timed?: { lockMs: number | null; thinkMs: number }; recorded?: JourneyResult } = {}): Promise<Replayed> {
  const log = o.log ?? (() => {});
  const base = personaById(personaId);
  if (!base) throw new Error(`unknown persona ${personaId}`);
  // Before: the stored trip as it stands, read with today's checks.
  const loaded = await loadJourney(db, originalTripId, base.id);
  const played = loaded.journey.view?.trip.brief.dates;
  if (played?.start && played.end && !/\d{4}-\d{2}-\d{2}\s*\.\.\s*\d{4}-\d{2}-\d{2}/.test(loaded.answers.dates ?? "")) loaded.answers.dates = `${played.start}..${played.end}`;
  const { persona } = personaAsPlayed(base, loaded.journey.prompt, loaded.answers);
  // The original run was timed by the trial harness: its own clock (and its scripted reading time) is what is judged.
  if (o.timed) { loaded.journey.timeline = { ...loaded.journey.timeline, lockMs: o.timed.lockMs, thinkMs: o.timed.thinkMs }; loaded.journey.observed = false; }
  // "Before" is the plan exactly as it was handed over: the view and dossier the trial recorded at the time, when the
  // report holds them (a view read today is already drawn by today's code).
  const asRecorded: JourneyResult = o.recorded && o.recorded.view ? { ...o.recorded, observed: false } : loaded.journey;
  const before = await assess(db, persona, asRecorded, { judge: false });

  const tasks = await db<StoredTask[]>`select agent, slot_id, status, idempotency_key, input, output from tasks where trip_id = ${originalTripId} order by started_at nulls last, id`;
  const metaRows = await db<{ meta: { transfers?: Record<string, number>; travel?: Record<string, number> } }[]>`select next_action as meta from trips where id = ${originalTripId}`;
  const bases = Object.values(loaded.journey.view?.options ?? {}).flatMap((x) => (x.data.kind === "route" ? x.data.bases : []));
  useStoredRoadTimes(metaRows[0]?.meta ?? {}, bases);
  const stored = new Stored(tasks);

  let finished = false;
  const worker = serve(db, stored, () => finished, log);
  let journey: JourneyResult;
  try {
    // The finds the original traveler added are the ones added here (and only those), whenever the Director offers them.
    const added = loaded.journey.steps.filter((x) => x.kind === "discovery" && /->\s*add\s*$/.test(x.detail)).map((x) => /^"([\s\S]*)"\s*->/.exec(x.detail)?.[1] ?? "").filter(Boolean);
    journey = await runJourney(db, persona, loaded.journey.ownerId, { thinkScale: 0, pollMs: 60, stallMs: 15_000, maxMs: 180_000, log, discoveries: added });
  } finally {
    finished = true;
    await worker.catch(() => {});
  }
  const after = await assess(db, persona, journey, { judge: false });
  if (!o.keep) await db`delete from trips where id = ${journey.tripId}`;
  return { persona: personaId, before, after, original: { tripId: originalTripId, lockMs: loaded.journey.timeline.lockMs }, newTripId: journey.tripId };
}

const hard = (r: TrialReport): CheckResult[] => failures(r.checks);
const ids = (list: CheckResult[]): string => (list.length === 0 ? "none" : list.map((c) => c.id).join(", "));

export function compareMd(rows: Replayed[], reportName: string): string {
  const out = [`# Replay of ${reportName} through today's engine`, "", "Failing blocker and major checks (today's extended checks, no judge). Before = the stored trip as it stands; after = the same request and the same agent answers, replayed through the engine.", "", "| Persona | Before: failing | After: failing | Locked after | Fixed | Still failing | New |", "|---|---|---|---|---|---|---|"];
  for (const r of rows) {
    const b = hard(r.before), a = hard(r.after);
    const bi = new Set(b.map((c) => c.id)), ai = new Set(a.map((c) => c.id));
    out.push(`| ${r.persona} | ${b.length} | ${a.length} | ${r.after.journey.locked ? `yes (${sec(r.after.journey.timeline.lockMs)} with stored answers)` : `no: ${r.after.journey.error ?? "?"}`} | ${[...bi].filter((x) => !ai.has(x)).join(", ") || "-"} | ${[...ai].filter((x) => bi.has(x)).join(", ") || "-"} | ${[...ai].filter((x) => !bi.has(x)).join(", ") || "-"} |`);
  }
  out.push("");
  for (const r of rows) {
    out.push(`## ${r.persona}`, "", `Before (${r.original.tripId}): ${ids(hard(r.before))}`, "");
    for (const c of hard(r.before)) out.push(`- [${c.severity}] ${c.id}: ${c.evidence.slice(0, 400)}`);
    out.push("", `After: ${ids(hard(r.after))}`, "");
    for (const c of hard(r.after)) out.push(`- [${c.severity}] ${c.id}: ${c.evidence.slice(0, 400)}`);
    out.push("");
  }
  return out.join("\n");
}

async function main(): Promise<void> {
  const here = dirname(fileURLToPath(import.meta.url));
  const name = arg("report");
  if (!name) {
    console.error(`usage: replay -- --report <folder under evals/reports> [--persona a,b] [--keep]\npersonas: ${PERSONAS.map((p) => p.id).join(", ")}`);
    process.exit(2);
  }
  const dir = resolve(here, "..", "reports", name);
  const only = (arg("persona") ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const files = readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => f.replace(/\.json$/, "")).filter((p) => only.length === 0 || only.includes(p));
  const db = createDb();
  const rows: Replayed[] = [];
  try {
    await db`select pgmq.create(${queueName()})`;
    for (const p of files) {
      const report = JSON.parse(readFileSync(join(dir, `${p}.json`), "utf8")) as { journey: JourneyResult };
      try {
        const r = await replayOne(db, p, report.journey.tripId, { keep: process.argv.includes("--keep"), log: process.argv.includes("--verbose") ? (l) => console.log(l) : undefined, timed: report.journey.timeline ? { lockMs: report.journey.timeline.lockMs, thinkMs: report.journey.timeline.thinkMs } : undefined, recorded: report.journey });
        rows.push(r);
        console.log(`=== ${p}: before ${hard(r.before).length} failing (${ids(hard(r.before))}) -> after ${hard(r.after).length} failing (${ids(hard(r.after))}); ${r.after.journey.locked ? "locked" : `NOT locked: ${r.after.journey.error}`}`);
      } catch (e) {
        console.log(`=== ${p}: replay failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const stamp = `${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}-replay`;
    const outDir = resolve(here, "..", "reports", stamp);
    mkdirSync(outDir, { recursive: true });
    for (const r of rows) writeFileSync(join(outDir, `${r.persona}.json`), JSON.stringify(r.after, null, 2));
    writeFileSync(join(outDir, "summary.md"), summaryMd(rows.map((r) => r.after), stamp));
    writeFileSync(join(outDir, "compare.md"), compareMd(rows, name));
    console.log(`\n${compareMd(rows, name).split("\n").slice(4, 6 + rows.length).join("\n")}\n\nReport: ${join(outDir, "compare.md")}`);
  } finally {
    try { await db`select pgmq.drop_queue(${queueName()})`; } catch { /* the queue may not exist */ }
    await db.end({ timeout: 5 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.stack ?? e.message : String(e));
    process.exit(2);
  });
}
