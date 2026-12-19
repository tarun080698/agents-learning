import { z } from "zod";
import { markRead } from "@trip/social";
import { json } from "@/lib/server/http";
import { withSession } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Read = z.object({ ids: z.array(z.string().max(20)).max(200).optional() }).nullable();

/** Marks the given notifications read, or all of them. */
export async function POST(request: Request) {
  const raw = await request.json().catch(() => null);
  const ids = Read.safeParse(raw).data?.ids;
  return withSession(async ({ db, user }) => json({ unread: await markRead(db, user.id, ids) }));
}
