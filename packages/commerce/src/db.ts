import { randomBytes } from "node:crypto";
import type postgres from "postgres";

export type Db = postgres.Sql;
export type Tx = postgres.TransactionSql;
export type Sql = Db | Tx;

/** jsonb parameter helper (postgres.js needs an explicit json wrapper for objects). */
export const jsonb = (tx: Sql, value: unknown): postgres.Parameter => tx.json(value as postgres.JSONValue) as unknown as postgres.Parameter;

export const iso = (d: unknown): string => (d instanceof Date ? d.toISOString() : String(d));
export const isoOrNull = (d: unknown): string | null => (d == null ? null : iso(d));

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

/** A short url-safe random id (links, clicks, mock references). */
export const shortId = (bytes = 12): string => randomBytes(bytes).toString("base64url");

/** bigint columns come back as strings: read them as numbers (amounts stay far below 2^53). */
export const num = (v: unknown): number => (v == null ? 0 : Number(v));
export const numOrNull = (v: unknown): number | null => (v == null ? null : Number(v));

/** A refusal the web shows as is (400/402/403/404/409), never a server fault. */
export class CommerceError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) {
    super(message);
    this.name = "CommerceError";
  }
}
