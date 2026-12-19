import { unreadCount } from "@trip/social";
import { json } from "@/lib/server/http";
import { withSession } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return withSession(async ({ db, user }) => json({ unread: await unreadCount(db, user.id) }));
}
