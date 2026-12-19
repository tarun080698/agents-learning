import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Loads ../../.env.local (DATABASE_URL for the local Supabase Postgres) and points the engine at a queue that
 * belongs to this test process only, so a worker running against the same database never picks up test tasks.
 */
const envPath = resolve(dirname(fileURLToPath(import.meta.url)), "../../../.env.local");
try {
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || !m[1] || line.trim().startsWith("#")) continue;
    if (process.env[m[1]] === undefined) process.env[m[1]] = (m[2] ?? "").replace(/^["']|["']$/g, "");
  }
} catch {
  // no .env.local: rely on the environment
}
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
process.env.AGENT_TASKS_QUEUE = `agent_tasks_test_${process.pid}`;
process.env.MOCK_AGENTS = "true";
