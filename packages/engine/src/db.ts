import postgres from "postgres";
import type { Db } from "./contracts";

export type Tx = postgres.TransactionSql;

/** pgmq queue the worker reads. Override with AGENT_TASKS_QUEUE (tests use an isolated queue). */
export const queueName = (): string => process.env.AGENT_TASKS_QUEUE || "agent_tasks";

export function createDb(url?: string): Db {
  const conn = url ?? process.env.DATABASE_URL;
  if (!conn) throw new Error("DATABASE_URL is not set");
  return postgres(conn, {
    max: Number(process.env.DB_POOL_MAX ?? 10),
    idle_timeout: 20,
    connect_timeout: 10,
    onnotice: () => {},
  });
}

/** jsonb parameter helper (postgres.js needs an explicit json wrapper for objects). */
export const jsonb = (tx: Tx | Db, value: unknown): postgres.Parameter => tx.json(value as postgres.JSONValue) as unknown as postgres.Parameter;

export const iso = (d: unknown): string => (d instanceof Date ? d.toISOString() : String(d));
export const isoOrNull = (d: unknown): string | null => (d == null ? null : iso(d));
