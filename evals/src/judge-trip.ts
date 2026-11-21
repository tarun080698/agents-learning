/**
 * Checks and judges a trip that ALREADY exists (planned through the UI), without creating or changing anything:
 *
 *   pnpm --filter @trip/evals judge -- --trip <tripId> --persona <id>
 *   pnpm --filter @trip/evals judge -- --trip <tripId> --persona <id> --no-judge     # the checks in code only, no model call
 *   pnpm --filter @trip/evals judge -- --trip <tripId> --persona <id> --resolve      # re-solve the days with today's solver first (in memory)
 *
 * The persona says who the traveler is and what the trip is held to (airports, party, bands); the request and the
 * answers are taken from what was really typed. Writes evals/reports/<timestamp>/<persona>.json and summary.md,
 * the same report the trial runs write. Exit code 0 on a pass, 1 on a fail.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createDb } from "@trip/engine";
import { ExperienceCuratorOut, FoodScoutOut } from "@trip/protocol";
import { failures } from "./checks";
import { loadJourney, personaAsPlayed } from "./existing";
import { PERSONAS, personaById } from "./personas";
import { resolveDays } from "./resolve";
import { assess, sec, summaryMd, usd } from "./run";

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  const v = i < 0 ? undefined : process.argv[i + 1];
  return v && !v.startsWith("--") ? v : null;
}

async function main(): Promise<void> {
  const tripId = arg("trip");
  const personaId = arg("persona");
  const base = personaId ? personaById(personaId) : undefined;
  if (!tripId || !base) {
    console.error(`usage: judge -- --trip <tripId> --persona <id> [--no-judge] [--resolve] [--allow-mock] [--allow-unlocked]\npersonas: ${PERSONAS.map((p) => p.id).join(", ")}`);
    process.exit(2);
  }
  const judge = !process.argv.includes("--no-judge");
  const db = createDb();
  let passed = false;
  try {
    const loaded = await loadJourney(db, tripId, base.id);
    if (loaded.mock && !process.argv.includes("--allow-mock")) throw new Error("this trip was planned with demo data (mock agents); judging it says nothing about real trips. Pass --allow-mock to do it anyway.");
    if (!loaded.journey.locked && !process.argv.includes("--allow-unlocked")) throw new Error(`this trip is not locked yet (status "${loaded.journey.view?.trip.status ?? "?"}"). Lock it in the UI first, or pass --allow-unlocked.`);
    // Dates picked by tapping a month or a range chip are whatever the brief ended up with: the plan is held to those.
    const played = loaded.journey.view?.trip.brief.dates;
    if (played?.start && played.end && !/\d{4}-\d{2}-\d{2}\s*\.\.\s*\d{4}-\d{2}-\d{2}/.test(loaded.answers.dates ?? "")) loaded.answers.dates = `${played.start}..${played.end}`;
    const { persona, notes } = personaAsPlayed(base, loaded.journey.prompt, loaded.answers);
    for (const n of notes) console.log(`note: ${n}`);

    // --resolve: build the days again with today's solver from the trip's stored state (in memory; nothing is saved),
    // then check and judge that plan instead of the stored one.
    if (process.argv.includes("--resolve")) {
      const poolFile = arg("pool");
      const pool = poolFile ? ExperienceCuratorOut.parse(JSON.parse(readFileSync(poolFile, "utf8"))).activities : undefined;
      const tablesFile = arg("tables");
      const tables = tablesFile ? FoodScoutOut.parse(JSON.parse(readFileSync(tablesFile, "utf8"))).pool : undefined;
      const r = await resolveDays(db, loaded.journey, { pool, tables });
      console.log(`re-solved: ${r.changedDays.length ? `days ${r.changedDays.join(", ")} changed` : "no day changed"}${r.droppedTables ? `; ${r.droppedTables} tables no longer reachable were dropped (the Food Scout would be asked again)` : ""}`);
      for (const d of r.after) console.log(`  day ${d.index + 1} ${d.date}: ${d.items.map((i) => `${i.start}-${i.end} ${i.type === "activity" ? "" : `(${i.type}) `}${i.title}${i.cost != null ? ` $${i.cost}` : ""}`).join("; ")}`);
    }
    const report = await assess(db, persona, loaded.journey, { judge });
    const startedAt = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const dir = resolve(dirname(fileURLToPath(import.meta.url)), "..", "reports", startedAt);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${persona.id}.json`), JSON.stringify(report, null, 2));
    writeFileSync(join(dir, "summary.md"), summaryMd([report], startedAt));

    const hard = failures(report.checks);
    console.log(`=== ${persona.id} (trip ${tripId}): ${report.status.toUpperCase()} · lock ${sec(report.journey.timeline.lockMs)} · ${hard.length} blocker/major check failures · judge ${report.verdict ? Object.values(report.verdict.scores).join("/") : report.judgeError ? `failed: ${report.judgeError}` : "-"} · trip ${usd(report.cost.tripUsd)} · judge ${usd(report.cost.judgeUsd)}`);
    for (const c of report.checks.filter((x) => !x.pass)) console.log(`    [${c.severity}] ${c.id}: ${c.evidence}`.slice(0, 600));
    for (const d of report.verdict?.defects ?? []) console.log(`    judge [${d.severity}/${d.kind}] (${d.area}) ${d.title}: ${d.evidence}`.slice(0, 600));
    console.log(`\nReport: ${join(dir, "summary.md")}`);
    passed = report.status === "pass";
  } finally {
    await db.end({ timeout: 5 });
  }
  process.exit(passed ? 0 : 1);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(2);
});
