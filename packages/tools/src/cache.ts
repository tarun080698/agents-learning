import { createHash } from "node:crypto";
import postgres from "postgres";
import { recordCacheHit } from "./usage";

/**
 * Read-through cache in Postgres (`tool_cache`). Entirely optional: with no DATABASE_URL, or on any database
 * error, tools simply call upstream. Key = tool name + stable JSON of the arguments.
 */
export const TTL = { places: 7 * 86_400, routes: 30 * 86_400, climate: 30 * 86_400, fx: 12 * 3_600, forecast: 3 * 3_600 } as const;

type Sql = postgres.Sql;
let sql: Sql | null = null;
let disabledUntil = 0;
let override: ToolCacheStore | null | undefined;

export interface ToolCacheStore {
  get(key: string): Promise<unknown | undefined>;
  set(key: string, value: unknown, ttlSeconds: number): Promise<void>;
}

/** JSON with object keys sorted at every level, so equal arguments always produce the same key. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v === undefined ? null : v)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

export function cacheKey(tool: string, args: unknown): string {
  const body = stableStringify(args);
  return body.length <= 400 ? `${tool}:${body}` : `${tool}:sha256:${createHash("sha256").update(body).digest("hex")}`;
}

function client(): Sql | null {
  if (sql) return sql;
  const url = process.env.DATABASE_URL;
  if (!url || process.env.TOOL_CACHE === "off") return null;
  if (Date.now() < disabledUntil) return null;
  sql = postgres(url, { max: 2, idle_timeout: 20, connect_timeout: 5, onnotice: () => {} });
  return sql;
}

const pgStore: ToolCacheStore = {
  async get(key) {
    const db = client();
    if (!db) return undefined;
    const rows = await db<{ value: unknown }[]>`select value from tool_cache where key = ${key} and expires_at > now()`;
    return rows[0]?.value;
  },
  async set(key, value, ttlSeconds) {
    const db = client();
    if (!db) return;
    await db`
      insert into tool_cache (key, value, expires_at)
      values (${key}, ${db.json(value as postgres.JSONValue)}, now() + make_interval(secs => ${ttlSeconds}))
      on conflict (key) do update set value = excluded.value, expires_at = excluded.expires_at`;
  },
};

function store(): ToolCacheStore | null {
  if (override !== undefined) return override;
  return client() ? pgStore : null;
}

/** Tests (and callers with their own store) can swap the cache; pass null to disable, undefined to restore the default. */
export function setToolCacheStore(next: ToolCacheStore | null | undefined): void {
  override = next;
}

function onCacheError(): void {
  // Back off for a minute so a missing table or a down database does not slow every call.
  disabledUntil = Date.now() + 60_000;
  const old = sql;
  sql = null;
  void old?.end({ timeout: 1 }).catch(() => {});
}

export async function cached<T>(tool: string, args: unknown, ttlSeconds: number, load: () => Promise<T>): Promise<T> {
  const s = store();
  if (!s) return load();
  const key = cacheKey(tool, args);
  try {
    const hit = await s.get(key);
    if (hit !== undefined && hit !== null) {
      recordCacheHit(tool);
      return hit as T;
    }
  } catch {
    onCacheError();
    return load();
  }
  const value = await load();
  if (value !== undefined && value !== null) {
    try {
      await s.set(key, value, ttlSeconds);
    } catch {
      onCacheError();
    }
  }
  return value;
}

/** Closes the cache's database connections (call on shutdown and at the end of scripts). */
export async function closeToolCache(): Promise<void> {
  const old = sql;
  sql = null;
  if (old) await old.end({ timeout: 2 });
}
