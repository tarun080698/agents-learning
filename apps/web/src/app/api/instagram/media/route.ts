import { igImportEnabled, listInstagramMedia } from "@trip/social";
import { json } from "@/lib/server/http";
import { igOff } from "@/lib/server/instagram";
import { withMember } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The connected account's recent posts to pick from: `{ username, items: [{ id, permalink, thumbnail, caption, timestamp, type }] }`. */
export async function GET() {
  if (!igImportEnabled()) return igOff();
  return withMember(async ({ db, user }) => json(await listInstagramMedia(db, user.id)));
}
