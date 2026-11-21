#!/usr/bin/env node
/**
 * `pnpm e2e:mock` — the full mock journey (e2e/journey.spec.ts) on its own stack, beside whatever is running.
 *
 * A real worker may be serving the dev server on its usual queue. This script never touches that: it starts a
 * SECOND web server (production build, port 4102) and a mock worker, both on an isolated pgmq queue
 * (AGENT_TASKS_QUEUE=agent_tasks_e2e, MOCK_AGENTS=true), points Playwright at them, and afterwards stops both,
 * cancels anything its trips left unfinished and drops the queue. Nothing here reaches a paid API: the agents are
 * mocks and the photo proxy only serves what is already cached (PHOTO_FETCH=off).
 *
 *   pnpm e2e:mock                         # build, run the journey on desktop and mobile, clean up
 *   pnpm e2e:mock --project desktop       # extra arguments go to Playwright
 *   E2E_MOCK_SKIP_BUILD=1 pnpm e2e:mock   # reuse the last `next build`
 *   E2E_MOCK_SPEC="e2e/journey.spec.ts e2e/limits.spec.ts" pnpm e2e:mock
 *
 * Needs local Supabase (DATABASE_URL in .env.local) and the seeded test user. Ports and queue: E2E_MOCK_PORT
 * (4102), E2E_MOCK_QUEUE (agent_tasks_e2e).
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);
if (existsSync(".env.local")) process.loadEnvFile(".env.local");

const PORT = process.env.E2E_MOCK_PORT ?? "4102";
const QUEUE = process.env.E2E_MOCK_QUEUE ?? "agent_tasks_e2e";
const BASE = `http://localhost:${PORT}`;
if (!/^[a-z][a-z0-9_]{2,40}$/.test(QUEUE) || QUEUE === "agent_tasks") throw new Error(`E2E_MOCK_QUEUE must be a queue of its own, not "${QUEUE}"`);
if (PORT === "3000" || PORT === (process.env.WEB_PORT ?? "4100")) throw new Error(`port ${PORT} belongs to another server`);

const require = createRequire(path.join(root, "apps/web/package.json"));
const postgres = require("postgres");
const sql = postgres(process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres", { max: 2, onnotice: () => {} });

mkdirSync(".logs", { recursive: true });
const children = [];
/** Starts a long-running process in its own group, logging to .logs/<name>.log. */
function start(name, command, args, env) {
  const out = openSync(path.join(".logs", `${name}.log`), "w");
  const child = spawn(command, args, { cwd: root, env: { ...process.env, ...env }, stdio: ["ignore", out, out], detached: true });
  children.push({ name, child });
  child.on("exit", (code) => { if (!stopping && code !== 0) console.error(`[e2e:mock] ${name} exited early (code ${code}); see .logs/${name}.log`); });
  return child;
}
function run(command, args, env) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: root, env: { ...process.env, ...env }, stdio: "inherit" });
    child.on("exit", (code) => resolve(code ?? 1));
  });
}
async function waitFor(url, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { if ((await fetch(url, { redirect: "manual" })).status === 200) return true; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}
async function portBusy(port) {
  try { await fetch(`http://localhost:${port}/`, { redirect: "manual", signal: AbortSignal.timeout(1500) }); return true; } catch { return false; }
}

let stopping = false;
async function cleanup() {
  if (stopping) return;
  stopping = true;
  for (const { child } of children) { try { process.kill(-child.pid, "SIGTERM"); } catch { /* already gone */ } }
  await new Promise((r) => setTimeout(r, 1500));
  for (const { child } of children) { try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ } }
  try {
    // Whatever this run's trips left unfinished must not be picked up later by another worker's orphan sweep
    // (that would run a test trip's task with real agents). The queue's own tables say exactly which tasks are ours.
    const [{ exists }] = await sql`select to_regclass(${`pgmq.q_${QUEUE}`}) is not null as exists`;
    if (exists) {
      const left = await sql.unsafe(
        `update tasks set status = 'cancelled', finished_at = now(), error = 'e2e:mock run ended'
          where status in ('pending', 'running')
            and id in (select (message->>'taskId')::uuid from pgmq.q_${QUEUE} union select (message->>'taskId')::uuid from pgmq.a_${QUEUE})
          returning id`);
      if (left.length > 0) console.log(`[e2e:mock] cancelled ${left.length} unfinished test task(s)`);
      await sql`select pgmq.drop_queue(${QUEUE})`;
      console.log(`[e2e:mock] dropped queue ${QUEUE}`);
    }
  } catch (err) {
    console.error(`[e2e:mock] cleanup problem: ${err instanceof Error ? err.message : err}`);
  }
  await sql.end({ timeout: 2 }).catch(() => {});
}
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { void cleanup().then(() => process.exit(130)); });

let code = 1;
try {
  if (await portBusy(PORT)) throw new Error(`something is already listening on port ${PORT}; stop it or set E2E_MOCK_PORT`);
  await sql`select 1`;
  await sql`select pgmq.create(${QUEUE})`;
  console.log(`[e2e:mock] queue ${QUEUE} ready`);

  if (!process.env.E2E_MOCK_SKIP_BUILD) {
    console.log("[e2e:mock] building the web app");
    if ((await run("pnpm", ["--filter", "@trip/web", "build"], {})) !== 0) throw new Error("the web build failed");
  }

  const shared = { AGENT_TASKS_QUEUE: QUEUE, MOCK_AGENTS: "true" };
  // RATE_LIMITS=off: every journey here is played by the one seeded user, and a production build would throttle that.
  // PHOTO_FETCH=off: mock trips carry real photo references from the destination pack; this stack must not pay
  // the photo provider for them (photos already cached on disk still show).
  start("e2e-web", "pnpm", ["--filter", "@trip/web", "start"], { ...shared, WEB_PORT: PORT, RATE_LIMITS: "off", PHOTO_FETCH: "off" });
  // TASK_STALE_SECONDS: at start-up a worker re-queues every task whose heartbeat has gone quiet, from any trip,
  // onto ITS queue. A mock worker must never adopt a real trip's task that way, so its sweep is switched off.
  start("e2e-worker", "pnpm", ["--filter", "@trip/worker", "start"], { ...shared, TASK_STALE_SECONDS: "315360000", TASK_SILENT_SECONDS: "315360000", MONITOR_SCHEDULER: "off" });

  if (!(await waitFor(`${BASE}/login`, 90_000))) throw new Error(`the web server did not come up on ${BASE}; see .logs/e2e-web.log`);
  console.log(`[e2e:mock] web on ${BASE}, mock worker on ${QUEUE}`);

  const spec = (process.env.E2E_MOCK_SPEC ?? "e2e/journey.spec.ts").split(/\s+/).filter(Boolean);
  code = await run("pnpm", ["exec", "playwright", "test", ...spec, ...process.argv.slice(2)], { E2E_BASE_URL: BASE, E2E_SKIP_JOURNEY: "", E2E_MOCK_STACK: "1" });
} catch (err) {
  console.error(`[e2e:mock] ${err instanceof Error ? err.message : err}`);
  code = 1;
} finally {
  await cleanup();
}
process.exit(code);
