import { notifications } from "@trip/social";
import { json } from "@/lib/server/http";
import { withSession } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const cursor = new URL(request.url).searchParams.get("cursor");
  return withSession(async ({ db, user }) => json(await notifications(db, user.id, cursor)));
}
