import { SocialError, ensureProfile } from "@trip/social";
import type { NextResponse } from "next/server";
import { getSessionUser, type SessionUser } from "@/lib/supabase/server";
import { getEngine, type Db, type EngineApi } from "./engine";
import { fail, handleError, json } from "./http";

export type Ctx = { db: Db; engine: EngineApi };

/** A refusal from the social layer or the engine, as the JSON the client shows; anything else is a 500. */
export function socialFail(err: unknown): NextResponse {
  if (err instanceof SocialError) return json({ ok: false, error: err.message, code: err.code }, { status: err.status });
  if (err instanceof Error && err.name === "EngineError") {
    const code = (err as Error & { code?: string }).code ?? "refused";
    const status = code === "not_found" || code === "forbidden" ? 404 : 400;
    return json({ ok: false, error: err.message, code }, { status });
  }
  return handleError(err);
}

/** Public routes: the viewer may be signed out (null). */
export async function withViewer(fn: (ctx: Ctx & { user: SessionUser | null }) => Promise<NextResponse>): Promise<NextResponse> {
  try {
    const { db, engine } = getEngine();
    const user = await getSessionUser().catch(() => null);
    return await fn({ db, engine, user });
  } catch (err) {
    return socialFail(err);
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
    return socialFail(err);
  }
}

/** A signed-in account with a profile (created on first use). Guests get 403 with code "guest". */
export async function withMember(fn: (ctx: Ctx & { user: SessionUser }) => Promise<NextResponse>): Promise<NextResponse> {
  return withSession(async (ctx) => {
    await ensureProfile(ctx.db, ctx.user);
    return fn(ctx);
  });
}

export async function body<T>(request: Request, parse: (raw: unknown) => { success: true; data: T } | { success: false }): Promise<T | null> {
  const raw = await request.json().catch(() => null);
  const r = parse(raw);
  return r.success ? r.data : null;
}

export const LOCKED = new Set(["ready", "booked", "traveling", "completed"]);
