import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/supabase/server";
import { EngineUnavailableError, getEngine, type Db, type EngineApi } from "./engine";

export function json<T>(data: T, init: { status?: number; headers?: Record<string, string> } = {}): NextResponse {
  return NextResponse.json(data, {
    status: init.status ?? 200,
    headers: { "cache-control": "no-store", ...init.headers },
  });
}

/** `{ ok: false, error }`, plus a machine `code` when the client needs to tell one refusal from another. */
export function fail(status: number, error: string, code?: string): NextResponse {
  return json(code ? { ok: false, error, code } : { ok: false, error }, { status });
}

export function handleError(err: unknown): NextResponse {
  if (err instanceof EngineUnavailableError) return fail(503, err.message);
  console.error("[api]", err instanceof Error ? err.message : "unknown error");
  return fail(500, "Something went wrong on our side.");
}

/** Runs a handler with the signed-in user and the engine; 401 when there is no session. */
export async function withUser(
  fn: (ctx: { userId: string; email: string | null; isGuest: boolean; engine: EngineApi; db: Db }) => Promise<NextResponse>,
): Promise<NextResponse> {
  const user = await getSessionUser();
  if (!user) return fail(401, "Sign in to continue.");
  try {
    const { engine, db } = getEngine();
    return await fn({ userId: user.id, email: user.email, isGuest: user.isGuest, engine, db });
  } catch (err) {
    return handleError(err);
  }
}
