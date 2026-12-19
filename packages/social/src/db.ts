import type postgres from "postgres";

export type Db = postgres.Sql;
export type Tx = postgres.TransactionSql;
/** A piece of SQL composed into another query (postgres.js runs it only when awaited on its own). */
export type Frag = postgres.PendingQuery<postgres.Row[]>;

/** jsonb parameter helper (postgres.js needs an explicit json wrapper for objects). */
export const jsonb = (tx: Db | Tx, value: unknown): postgres.Parameter => tx.json(value as postgres.JSONValue) as unknown as postgres.Parameter;

export const iso = (d: unknown): string => (d instanceof Date ? d.toISOString() : String(d));
export const isoOrNull = (d: unknown): string | null => (d == null ? null : iso(d));

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

/** A refusal the web shows as is (400/403/404/409), never a server fault. */
export class SocialError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) {
    super(message);
    this.name = "SocialError";
  }
}
