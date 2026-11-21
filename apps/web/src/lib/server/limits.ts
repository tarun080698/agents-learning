import type { Action } from "@trip/protocol";
import { NextResponse } from "next/server";
import { actionLimitMessage, actionRules, readLimits, researchKind, spendLevel, spendVerdict, tripCreateRules, tripLimitMessage, type Limits } from "@/lib/limits";
import type { Db } from "./engine";
import { hit, tripSpendUsd } from "./rateStore";

function refuse(status: number, code: string, error: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}): NextResponse {
  return NextResponse.json({ ok: false, code, error, ...extra }, { status, headers: { "cache-control": "no-store", ...headers } });
}

/** A 429 for trip creation when the traveler is over a limit, or null to go ahead. */
export async function guardTripCreate(db: Db, userId: string, isGuest: boolean, limits: Limits = readLimits()): Promise<NextResponse | null> {
  if (!limits.enabled) return null;
  const result = await hit(db, userId, tripCreateRules(limits, isGuest));
  if (result.ok) return null;
  return refuse(429, "rate_limited", tripLimitMessage(result.rule, result.retryAfterSec, isGuest), { retryAfterSec: result.retryAfterSec }, { "retry-after": String(result.retryAfterSec) });
}

/** A 429 (too many actions) or 402 (the trip is past its research budget), or null to go ahead. */
export async function guardAction(db: Db, userId: string, tripId: string, action: Action, limits: Limits = readLimits()): Promise<NextResponse | null> {
  if (!limits.enabled) return null;
  const result = await hit(db, userId, actionRules(limits));
  if (!result.ok) {
    return refuse(429, "rate_limited", actionLimitMessage(result.retryAfterSec), { retryAfterSec: result.retryAfterSec }, { "retry-after": String(result.retryAfterSec) });
  }
  if (researchKind(action) === "none") return null; // never starts an agent: no need to look at the ledger
  const real = spendVerdict(action, await tripSpendUsd(db, tripId, userId), limits);
  if (real.allowed) return null;
  return refuse(402, "cost_cap", real.message, { level: real.level });
}

/** Response header for GET /view so the Studio can explain a paused trip before the traveler runs into it. */
export async function spendHeader(db: Db, tripId: string, limits: Limits = readLimits()): Promise<Record<string, string>> {
  if (!limits.enabled) return {};
  try {
    return { "x-trip-research": spendLevel(await tripSpendUsd(db, tripId), limits) };
  } catch {
    return {};
  }
}
