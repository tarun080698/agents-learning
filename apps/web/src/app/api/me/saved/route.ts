import { savedPosts } from "@trip/social";
import { json } from "@/lib/server/http";
import { withSession } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const offset = Number(new URL(request.url).searchParams.get("offset") ?? 0) || 0;
  return withSession(async ({ db, user }) => json({ items: await savedPosts(db, user.id, { offset }) }));
}
