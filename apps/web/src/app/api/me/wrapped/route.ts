import type { Dossier } from "@trip/protocol";
import { wrappedFrom, wrappedSocial } from "@trip/social";
import { json } from "@/lib/server/http";
import { withSession } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TAKEN = new Set(["completed", "traveling", "booked"]);

/** Trip Wrapped: the traveler's year in trips (`?year=`, default this year). */
export async function GET(request: Request) {
  const asked = Number(new URL(request.url).searchParams.get("year"));
  const now = new Date().getUTCFullYear();
  const year = Number.isInteger(asked) && asked >= 2020 && asked <= now ? asked : now;
  return withSession(async ({ db, engine, user }) => {
    const list = await engine.listTrips(db, { userId: user.id });
    const picked = list.filter((t) => TAKEN.has(t.status) && t.dates.start?.startsWith(`${year}-`)).slice(0, 60);
    const dossiers = (await Promise.all(picked.map((t) => engine.getDossier(db, { tripId: t.id, userId: user.id }).catch(() => null)))).filter((d): d is Dossier => d != null);
    return json(wrappedFrom(year, dossiers, await wrappedSocial(db, user.id, year)));
  });
}
