/**
 * Real-world trial runs: each persona plans a whole trip against the REAL engine and whichever worker is consuming
 * the queue, then the locked trip is checked in code and read by a judge.
 *
 *   pnpm --filter @trip/evals trial -- --persona chicago
 *   pnpm --filter @trip/evals trial -- --persona chicago,vietnam --think 0.5
 *   pnpm --filter @trip/evals trial -- --all [--parallel 2] [--no-judge]
 *
 * Reports land in evals/reports/<timestamp>/<persona>.json and summary.md.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createDb, type Db } from "@trip/engine";
import { ExperienceCuratorOut } from "@trip/protocol";
import type { Activity } from "@trip/protocol";
import { failures, planOf, runChecks, type CheckResult } from "./checks";
import { judgeTrip, type Verdict } from "./judge";
import { PERSONAS, personaById, type Persona } from "./personas";
import { runJourney, type JourneyResult } from "./traveler";

const WEB = process.env.EVAL_WEB_URL ?? "http://localhost:4100";
const EVAL_EMAIL = "evals@trip.local";

interface TaskRow { agent: string; slotId: string | null; status: string; attempt: number; speculative: boolean; startMs: number | null; endMs: number | null; ms: number | null; error: string | null }
export interface TrialReport {
  persona: string;
  label: string;
  journey: JourneyResult;
  checks: CheckResult[];
  verdict: Verdict | null;
  judgeError: string | null;
  tasks: TaskRow[];
  cost: { tripUsd: number; judgeUsd: number; byAgent: Record<string, { usd: number; runs: number; avgMs: number | null; maxMs: number | null }> };
  shareUrl: string | null;
  status: "pass" | "fail";
}

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return null;
  const v = process.argv[i + 1];
  return v && !v.startsWith("--") ? v : "";
}

async function evalUser(db: Db): Promise<string> {
  const find = async (): Promise<string | null> => {
    const rows = await db<{ id: string }[]>`select id from auth.users where email = ${EVAL_EMAIL} limit 1`;
    return rows[0]?.id ?? null;
  };
  const existing = await find();
  if (existing) return existing;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are not set; cannot create the eval user");
  const res = await fetch(`${url}/auth/v1/admin/users`, {
    method: "POST",
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ email: EVAL_EMAIL, password: `eval-${Math.random().toString(36).slice(2)}-${Date.now()}`, email_confirm: true }),
  });
  if (!res.ok) throw new Error(`could not create the eval user (${res.status})`);
  const created = await find();
  if (!created) throw new Error("the eval user was created but cannot be found");
  return created;
}

function workerRunning(): boolean {
  try {
    const out = execFileSync("pgrep", ["-fl", "src/index.ts"], { encoding: "utf8" });
    return out.split("\n").some((l) => /tsx/.test(l) && !/next/.test(l));
  } catch {
    return false;
  }
}

async function tripFacts(db: Db, tripId: string, t0: number): Promise<{ tasks: TaskRow[]; activities: Activity[]; costByAgent: Record<string, { usd: number; runs: number }>; tripUsd: number }> {
  const rows = await db<{ agent: string; slot_id: string | null; status: string; attempt: number; started_at: Date | null; finished_at: Date | null; error: string | null; trigger: string; output: unknown }[]>`
    select t.agent, t.slot_id, t.status, t.attempt, t.started_at, t.finished_at, t.error, r.trigger,
           case when t.agent = 'experience_curator' and t.status = 'done' then t.output else null end as output
    from tasks t join runs r on r.id = t.run_id where t.trip_id = ${tripId} order by t.started_at nulls last`;
  const tasks: TaskRow[] = rows.map((r) => {
    const s = r.started_at ? r.started_at.getTime() : null;
    const e = r.finished_at ? r.finished_at.getTime() : null;
    return { agent: r.agent, slotId: r.slot_id, status: r.status, attempt: r.attempt, speculative: r.trigger === "speculative", startMs: s != null ? s - t0 : null, endMs: e != null ? e - t0 : null, ms: s != null && e != null ? e - s : null, error: r.error };
  });
  let activities: Activity[] = [];
  for (const r of rows) {
    const parsed = r.output ? ExperienceCuratorOut.safeParse(r.output) : null;
    if (parsed?.success) activities = parsed.data.activities;
  }
  const costs = await db<{ agent: string; usd: string; runs: string }[]>`select agent, sum(usd)::text as usd, count(*)::text as runs from cost_ledger where trip_id = ${tripId} group by agent`;
  const costByAgent: Record<string, { usd: number; runs: number }> = {};
  let tripUsd = 0;
  for (const c of costs) {
    costByAgent[c.agent] = { usd: Number(c.usd), runs: Number(c.runs) };
    tripUsd += Number(c.usd);
  }
  return { tasks, activities, costByAgent, tripUsd };
}

async function trial(db: Db, persona: Persona, ownerId: string, o: { think: number; judge: boolean }): Promise<TrialReport> {
  const journey = await runJourney(db, persona, ownerId, { thinkScale: o.think, log: (l) => console.log(l) });
  return assess(db, persona, journey, { judge: o.judge });
}

/** Checks in code, the judge's read and the cost of one finished journey (driven here, or planned elsewhere and read back). */
export async function assess(db: Db, persona: Persona, journey: JourneyResult, o: { judge: boolean }): Promise<TrialReport> {
  const t0 = Date.parse(journey.startedAt);
  const facts = await tripFacts(db, journey.tripId, t0);
  const shareUrl = journey.shareToken ? `${WEB}/share/${journey.shareToken}` : null;
  let shareStatus: number | null = null;
  if (shareUrl) {
    try {
      shareStatus = (await fetch(shareUrl, { redirect: "manual", signal: AbortSignal.timeout(20_000) })).status;
    } catch {
      shareStatus = 0;
    }
  }
  const failedTasks = facts.tasks.filter((t) => t.status === "failed").map((t) => ({ agent: t.agent, error: t.error }));
  const checks = journey.view
    ? runChecks({ persona, view: journey.view, dossier: journey.dossier, shared: journey.shared, activities: facts.activities, shareStatus, failedTasks, steps: journey.steps, startedAt: journey.startedAt, timing: { lockMs: journey.timeline.lockMs, thinkMs: journey.timeline.thinkMs, observed: journey.observed === true }, plans: journey.plans })
    : [{ id: "journey", severity: "blocker" as const, pass: false, evidence: journey.error ?? "no trip view" }];
  if (journey.error) checks.unshift({ id: "journey.completed", severity: "blocker", pass: false, evidence: journey.error });

  let verdict: Verdict | null = null;
  let judgeUsd = 0;
  let judgeError: string | null = null;
  if (o.judge && journey.view && planOf(journey.view).route) {
    try {
      const scheduled = new Set(planOf(journey.view).days.flatMap((d) => d.items.map((i) => i.activityId).filter((x): x is string => !!x)));
      const opening = facts.activities.filter((a) => scheduled.has(a.id)).map((a) => ({ name: a.name, openDays: a.openDays ?? null, openHours: a.openHours ?? null }));
      const j = await judgeTrip(persona, journey, checks, AbortSignal.timeout(240_000), opening);
      verdict = j.verdict;
      judgeUsd = j.usage.usd;
    } catch (e) {
      judgeError = e instanceof Error ? e.message : String(e);
    }
  }
  const byAgent: TrialReport["cost"]["byAgent"] = {};
  for (const [agent, c] of Object.entries(facts.costByAgent)) byAgent[agent] = { ...c, avgMs: null, maxMs: null };
  for (const agent of new Set(facts.tasks.map((t) => t.agent))) {
    const ms = facts.tasks.filter((t) => t.agent === agent && t.ms != null && t.status === "done").map((t) => t.ms as number);
    const row = byAgent[agent] ?? { usd: 0, runs: 0, avgMs: null, maxMs: null };
    row.avgMs = ms.length ? Math.round(ms.reduce((a, b) => a + b, 0) / ms.length) : null;
    row.maxMs = ms.length ? Math.max(...ms) : null;
    byAgent[agent] = row;
  }
  const hard = failures(checks);
  // The bar: nothing wrong in code, the judge would book it (4 or 5), no blocker, and no major that is an error of fact or logic.
  const judgeHard = (verdict?.defects ?? []).filter((d) => d.severity === "blocker" || (d.severity === "major" && d.kind === "error"));
  const status = journey.locked && hard.length === 0 && judgeHard.length === 0 && (verdict != null ? verdict.scores.wouldBook >= 4 : !o.judge) ? "pass" : "fail";
  return { persona: persona.id, label: persona.label, journey, checks, verdict, judgeError, tasks: facts.tasks, cost: { tripUsd: facts.tripUsd, judgeUsd, byAgent }, shareUrl, status };
}

export const sec = (ms: number | null | undefined): string => (ms == null ? "-" : `${(ms / 1000).toFixed(1)}s`);
export const usd = (n: number): string => `$${n.toFixed(2)}`;

function describePlan(r: TrialReport): string[] {
  const v = r.journey.view;
  if (!v) return ["(no trip view)"];
  const p = planOf(v);
  const b = v.trip.brief;
  const lines: string[] = [];
  lines.push(`- Brief: ${b.destination?.query ?? "?"} (${b.destination?.country ?? "?"}) from ${b.origin?.city ?? "?"}/${b.origin?.airport ?? "?"}, ${b.dates.start}..${b.dates.end}, ${b.nights} nights, ${b.travelers.adults}+${b.travelers.children}, budget ${b.budget.level}${b.budget.cap != null ? ` cap ${b.budget.cap} ${b.budget.currency}` : ""}, pace ${b.pace ?? "-"}, dietary [${b.hard.dietary.join(", ")}], passport ${b.passportCountry ?? "-"}`);
  if (p.route) lines.push(`- Route: ${p.route.name}: ${p.route.bases.map((x) => `${x.name} ${x.nights}N`).join(" + ")}; in ${p.route.entryAirport}, out ${p.route.exitAirport}`);
  if (p.flights) {
    const leg = (l: typeof p.flights.outbound): string => `${l.from}->${l.to} ${l.stops === 0 ? "nonstop" : `${l.stops} stop via ${l.via.join(",")}`} ${l.departLocal ?? "?"} -> ${l.arriveLocal ?? "?"} (${l.durationHours ?? "?"} h, ${l.airline ?? "?"})`;
    lines.push(`- Flights: ${leg(p.flights.outbound)} | ${leg(p.flights.inbound)} | ${p.flights.price.currency} ${p.flights.price.amount} ${p.flights.price.basis} (${p.flights.price.freshness})`);
  }
  for (const s of p.stays) lines.push(`- Stay ${s.baseId}: ${s.name}, ${s.area} | ${s.price.currency} ${s.price.amount}/${s.price.basis} (${s.price.freshness}) | rating ${s.rating ?? "-"} (${s.reviewCount ?? "-"}) | placeId ${s.placeId ? "yes" : "no"} | ${s.photos.length} photos`);
  for (const d of p.days) lines.push(`- Day ${d.index + 1} ${d.date} [${d.baseId}] ${d.title}: ${d.items.map((i) => `${i.start}-${i.end} ${i.type === "activity" ? "" : `(${i.type}) `}${i.title}`).join("; ")}`);
  if (p.dining.length) lines.push(`- Dining: ${p.dining.map((x) => `D${x.dayIndex + 1} ${x.meal} ${x.name}${x.dish ? ` (${x.dish})` : ""}`).join("; ")}`);
  if (p.logistics.length) lines.push(`- Checklist: ${p.logistics.map((x) => `[${x.category}] ${x.title}`).join("; ")}`);
  lines.push(`- Budget: ${v.budget.lines.map((l) => `${l.label} ${Math.round(l.amount)}`).join(" + ")} = ${Math.round(v.budget.total)} ${v.budget.currency}${v.budget.cap != null ? ` of ${v.budget.cap}` : ""}`);
  return lines;
}

export function summaryMd(reports: TrialReport[], startedAt: string): string {
  const out: string[] = [];
  const total = reports.reduce((s, r) => s + r.cost.tripUsd + r.cost.judgeUsd, 0);
  out.push(`# Trial runs ${startedAt}`, "", `Spend: ${usd(total)} (trips ${usd(reports.reduce((s, r) => s + r.cost.tripUsd, 0))}, judge ${usd(reports.reduce((s, r) => s + r.cost.judgeUsd, 0))})`, "");
  out.push("| Persona | Status | Prompt to lock | Engine wait | Checks failed (blocker/major/minor) | Judge (book/route/flight/stay/days/food/logistics/value) | Judge defects: blocker / major error / major quality / minor | Cost | Trip |", "|---|---|---|---|---|---|---|---|---|");
  for (const r of reports) {
    const f = (sev: string): number => r.checks.filter((c) => !c.pass && c.severity === sev).length;
    const s = r.verdict?.scores;
    const dd = (sev: string, kind?: string): number => (r.verdict?.defects ?? []).filter((d) => d.severity === sev && (!kind || d.kind === kind)).length;
    out.push(`| ${r.persona} | ${r.status.toUpperCase()}${r.journey.locked ? "" : " (not locked)"} | ${sec(r.journey.timeline.lockMs)} | ${r.journey.observed ? "-" : sec(r.journey.timeline.waitMs)} | ${f("blocker")}/${f("major")}/${f("minor")} | ${s ? [s.wouldBook, s.routeLogic, s.flightSanity, s.stayQuality, s.dayPlan, s.food, s.logistics, s.value].join("/") : r.judgeError ? "judge failed" : "-"} | ${dd("blocker")}/${dd("major", "error")}/${dd("major", "quality")}/${dd("minor")} | ${usd(r.cost.tripUsd)} | ${r.shareUrl ?? r.journey.tripId} |`);
  }
  for (const r of reports) {
    const t = r.journey.timeline;
    out.push("", `## ${r.persona}: ${r.label} (${r.status.toUpperCase()})`, "", `> ${r.journey.prompt}`, "", `Trip \`${r.journey.tripId}\`${r.shareUrl ? ` · ${r.shareUrl}` : ""}${r.journey.error ? `\n\n**Journey error:** ${r.journey.error}` : ""}`, "");
    out.push(`**Timeline** first reply ${sec(t.firstReplyMs)} · ask ${sec(t.askMs)} · route ${sec(t.routeMs)} · flights ${sec(t.flightsMs)} · stays ${Object.entries(t.stayMs).map(([k, v]) => `${k.replace("stay:", "")} ${sec(v)}`).join(", ") || "-"} · days ${sec(t.daysMs)} · dining ${sec(t.diningMs)} · checklist ${sec(t.checklistMs)} · review ${sec(t.reviewMs)} · **lock ${sec(t.lockMs)}** ${r.journey.observed ? "(planned through the UI and read back from the trip's own record: the times include the person's thinking)" : `(waiting on the engine ${sec(t.waitMs)}, thinking ${sec(t.thinkMs)}; longest wait ${sec(t.longestWait?.ms)} before ${t.longestWait?.endedBy ?? "-"})`}`, "");
    out.push("**Plan**", ...describePlan(r), "");
    const failed = r.checks.filter((c) => !c.pass);
    out.push(`**Checks** ${r.checks.filter((c) => c.pass).length}/${r.checks.length} passed`);
    for (const c of failed) out.push(`- [${c.severity}] ${c.id}: ${c.evidence}`);
    out.push("");
    if (r.verdict) {
      const s = r.verdict.scores;
      out.push(`**Judge** would book ${s.wouldBook} · route ${s.routeLogic} · flights ${s.flightSanity} · stay ${s.stayQuality} · days ${s.dayPlan} · food ${s.food} · logistics ${s.logistics} · value ${s.value}`, "", r.verdict.summary, "");
      for (const d of r.verdict.defects) out.push(`- [${d.severity}/${d.kind}] (${d.area}) ${d.title}: ${d.evidence} -> ${d.fix}`);
    } else if (r.judgeError) out.push(`**Judge failed:** ${r.judgeError}`);
    out.push("", "**Agents** (runs, average and slowest run, cost)");
    for (const [agent, c] of Object.entries(r.cost.byAgent).sort((a, b) => (b[1].maxMs ?? 0) - (a[1].maxMs ?? 0))) out.push(`- ${agent}: ${c.runs} runs, avg ${sec(c.avgMs)}, max ${sec(c.maxMs)}, ${usd(c.usd)}`);
    const bad = r.tasks.filter((x) => x.status === "failed" || x.attempt > 1);
    if (bad.length) out.push("", "**Retries and failures**", ...bad.map((x) => `- ${x.agent} (${x.slotId ?? "-"}): ${x.status}, attempt ${x.attempt}${x.error ? `, ${x.error.slice(0, 200)}` : ""}`));
    out.push("", "<details><summary>Journey steps</summary>", "", ...r.journey.steps.map((s) => `- ${sec(s.atMs)} ${s.kind}: ${s.detail.replace(/\n/g, " ").slice(0, 500)}`), "", "</details>");
  }
  return out.join("\n");
}

async function main(): Promise<void> {
  const all = process.argv.includes("--all");
  const ids = (arg("persona") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const personas = all ? PERSONAS : ids.map((id) => {
    const p = personaById(id);
    if (!p) throw new Error(`unknown persona "${id}". Known: ${PERSONAS.map((x) => x.id).join(", ")}`);
    return p;
  });
  if (personas.length === 0) {
    console.error(`usage: trial -- --persona <id>[,<id>] | --all  [--think 1] [--parallel 1] [--no-judge]\npersonas: ${PERSONAS.map((p) => p.id).join(", ")}`);
    process.exit(2);
  }
  const think = Number(arg("think") ?? "1");
  const parallel = Math.max(1, Number(arg("parallel") ?? "1"));
  const judge = !process.argv.includes("--no-judge");
  if ((process.env.MOCK_AGENTS ?? "auto").toLowerCase() === "true") throw new Error("MOCK_AGENTS=true: the trials need real agents");
  if (!workerRunning()) console.warn("WARNING: no worker process found. Start one with `pnpm --filter @trip/worker dev` or the journeys will stall.");

  const db = createDb();
  const startedAt = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const here = dirname(fileURLToPath(import.meta.url));
  const dir = resolve(here, "..", "reports", startedAt);
  mkdirSync(dir, { recursive: true });
  const reports: TrialReport[] = [];
  try {
    const ownerId = await evalUser(db);
    const queue = [...personas];
    const runNext = async (): Promise<void> => {
      for (let p = queue.shift(); p; p = queue.shift()) {
        const persona = p;
        console.log(`\n=== ${persona.id}: ${persona.prompt}`);
        const report = await trial(db, persona, ownerId, { think, judge });
        reports.push(report);
        writeFileSync(join(dir, `${persona.id}.json`), JSON.stringify(report, null, 2));
        const hard = failures(report.checks);
        console.log(`=== ${persona.id}: ${report.status.toUpperCase()} · lock ${sec(report.journey.timeline.lockMs)} · ${hard.length} blocker/major check failures · judge ${report.verdict ? Object.values(report.verdict.scores).join("/") : "-"} · ${usd(report.cost.tripUsd)}`);
        for (const c of hard) console.log(`    [${c.severity}] ${c.id}: ${c.evidence}`.slice(0, 600));
        for (const d of report.verdict?.defects ?? []) console.log(`    judge [${d.severity}/${d.kind}] (${d.area}) ${d.title}: ${d.evidence}`.slice(0, 600));
        reports.sort((a, b) => personas.findIndex((x) => x.id === a.persona) - personas.findIndex((x) => x.id === b.persona));
        writeFileSync(join(dir, "summary.md"), summaryMd(reports, startedAt));
      }
    };
    await Promise.all(Array.from({ length: Math.min(parallel, personas.length) }, () => runNext()));
    console.log(`\nReport: ${join(dir, "summary.md")}`);
  } finally {
    await db.end({ timeout: 5 });
  }
  process.exit(reports.every((r) => r.status === "pass") ? 0 : 1);
}

// Only when this file is the command being run (judge-trip.ts imports the pieces above).
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.stack ?? e.message : String(e));
    process.exit(1);
  });
}
