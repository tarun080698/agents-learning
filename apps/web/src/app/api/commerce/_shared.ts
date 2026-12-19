import { CommerceError, engineBookingHooks, isUuid, type CheckoutDeps, type PlanDossier } from "@trip/commerce";
import { fx } from "@trip/tools";
import type { NextResponse } from "next/server";
import { getEngine, type Db, type EngineApi } from "@/lib/server/engine";
import { fail, handleError, json } from "@/lib/server/http";
import { getSessionUser, type SessionUser } from "@/lib/supabase/server";

/* Shared by the commerce routes: errors, sessions, the owner's trip, and the engine hooks the checkout uses. */

export type Ctx = { db: Db; engine: EngineApi };

/** A refusal from commerce as the JSON the client shows ({ ok: false, error, code }); anything else is a 500. */
export function commerceFail(err: unknown): NextResponse {
  if (err instanceof CommerceError) return json({ ok: false, error: err.message, code: err.code }, { status: err.status });
  return handleError(err);
}

/** Public routes: the viewer may be signed out (null). */
export async function withViewer(fn: (ctx: Ctx & { user: SessionUser | null }) => Promise<NextResponse>): Promise<NextResponse> {
  try {
    const { db, engine } = getEngine();
    const user = await getSessionUser().catch(() => null);
    return await fn({ db, engine, user });
  } catch (err) {
    return commerceFail(err);
  }
}

/** Any session, guests included. */
export async function withSession(fn: (ctx: Ctx & { user: SessionUser }) => Promise<NextResponse>): Promise<NextResponse> {
  const user = await getSessionUser();
  if (!user) return fail(401, "Sign in to continue.");
  try {
    const { db, engine } = getEngine();
    return await fn({ db, engine, user });
  } catch (err) {
    return commerceFail(err);
  }
}

/** The caller's own trip and its dossier (404 for anyone else's). */
export async function ownerTrip(ctx: Ctx, tripId: string, userId: string): Promise<{ trip: { id: string; ownerId: string }; dossier: PlanDossier }> {
  if (!isUuid(tripId)) throw new CommerceError("not_found", "Trip not found.", 404);
  const dossier = await ctx.engine.getDossier(ctx.db, { tripId, userId });
  if (!dossier) throw new CommerceError("not_found", "Trip not found.", 404);
  return { trip: { id: tripId, ownerId: userId }, dossier };
}

/** Exchange rates, bounded in time; null when unknown. */
export const fxLookup = async (from: string, to: string): Promise<number | null> => {
  try {
    const r = await Promise.race([fx.rate(from, to), new Promise<null>((resolve) => setTimeout(() => resolve(null), 3_000))]);
    return r && Number.isFinite(r.rate) && r.rate > 0 ? r.rate : null;
  } catch {
    return null;
  }
};

/**
 * What the checkout needs from the app: the database, exchange rates, and the engine's public `booking_mark` and
 * `booking_remove` actions to write each confirmed booking onto the trip and take a cancelled one off it (so its
 * booking progress and status follow, and the monitor takes over).
 */
export function checkoutDeps(ctx: Ctx): CheckoutDeps {
  return { db: ctx.db, fx: fxLookup, ...engineBookingHooks(ctx.engine, ctx.db) };
}

/**
 * Where to send the traveler back after Stripe (onboarding, Checkout): APP_URL when set, else the host they used
 * (localhost, or a tunnel in front of it).
 */
export function originOf(request: Request): string {
  const fixed = (process.env.APP_URL ?? "").trim().replace(/\/+$/, "");
  if (/^https?:\/\/[^\s/]+$/.test(fixed)) return fixed;
  const url = new URL(request.url);
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? url.host;
  const proto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || url.protocol.replace(":", "");
  return `${proto}://${host}`;
}

/** Reads a JSON body; null when it is not JSON. */
export async function body(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}
