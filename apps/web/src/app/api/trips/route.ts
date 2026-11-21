import { z } from "zod";
import { fail, json, withUser } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CreateBody = z.object({ prompt: z.string().trim().min(1).max(2000) });

export async function GET() {
  return withUser(async ({ engine, db, userId }) => json({ trips: await engine.listTrips(db, { userId }) }));
}

export async function POST(request: Request) {
  const parsed = CreateBody.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(400, "Tell us where you would like to go.");
  return withUser(async ({ engine, db, userId }) => {
    const { tripId } = await engine.createTrip(db, { ownerId: userId, prompt: parsed.data.prompt });
    return json({ tripId }, { status: 201 });
  });
}
