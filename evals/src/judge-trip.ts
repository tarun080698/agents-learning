/**
 * Checks and judges a trip that ALREADY exists (planned through the UI), without creating or changing anything:
 *
 *   pnpm --filter @trip/evals judge -- --trip <tripId> --persona <id>
 *   pnpm --filter @trip/evals judge -- --trip <tripId> --persona <id> --no-judge     # the checks in code only, no model call
 *
 * The persona says who the traveler is and what the trip is held to (airports, party, bands); the request and the
 * answers are taken from what was really typed. Writes evals/reports/<timestamp>/<persona>.json and summary.md,
 * the same report the trial runs write. Exit code 0 on a pass, 1 on a fail.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createDb } from "@trip/engine";
import { failures } from "./checks";
import { loadJourney, personaAsPlayed } from "./existing";
import { PERSONAS, personaById } from "./personas";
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
    console.error(`usage: judge -- --trip <tripId> --persona <id> [--no-judge] [--allow-mock] [--allow-unlocked]\npersonas: ${PERSONAS.map((p) => p.id).join(", ")}`);
    process.exit(2);
  }
  const judge = !process.argv.includes("--no-judge");
  const db = createDb();
  let passed = false;
  try {
    const loaded = await loadJourney(db, tripId, base.id);
    if (loaded.mock && !process.argv.includes("--allow-mock")) throw new Error("this trip was planned with demo data (mock agents); judging it says nothing about real trips. Pass --allow-mock to do it anyway.");
    if (!loaded.journey.locked && !process.argv.includes("--allow-unlocked")) throw new Error(`this trip is not locked yet (status "${loaded.journey.view?.trip.status ?? "?"}"). Lock it in the UI first, or pass --allow-unlocked.`);
    const { persona, notes } = personaAsPlayed(base, loaded.journey.prompt, loaded.answers);
    for (const n of notes) console.log(`note: ${n}`);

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
