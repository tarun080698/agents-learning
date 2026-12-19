import { z } from "zod";
import { ensureProfile, updateProfile } from "@trip/social";
import { fail, json } from "@/lib/server/http";
import { body, withMember } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return withMember(async ({ db, user }) => json(await ensureProfile(db, user)));
}

const Patch = z.object({
  handle: z.string().trim().toLowerCase().max(24).optional(),
  name: z.string().trim().max(60).optional(),
  bio: z.string().max(280).optional(),
  homeAirport: z.string().trim().toUpperCase().max(3).nullable().optional(),
});

export async function PATCH(request: Request) {
  const patch = await body(request, (r) => Patch.safeParse(r));
  if (!patch) return fail(400, "That change does not fit a profile.");
  return withMember(async ({ db, user }) => json(await updateProfile(db, user.id, { ...patch, homeAirport: patch.homeAirport === "" ? null : patch.homeAirport })));
}
