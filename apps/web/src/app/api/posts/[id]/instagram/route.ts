import { igImportEnabled, importInstagramMedia } from "@trip/social";
import { z } from "zod";
import { fail, json } from "@/lib/server/http";
import { igOff } from "@/lib/server/instagram";
import { body, withMember } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { params: Promise<{ id: string }> };

const ImportBody = z.object({ mediaIds: z.array(z.string().regex(/^\d{5,30}$/)).min(1).max(20) });

/** Author: adds the chosen Instagram posts as embeds (links, never copies). `{ added: PostMedia[], skipped: string[] }`. */
export async function POST(request: Request, ctx: P) {
  if (!igImportEnabled()) return igOff();
  const { id } = await ctx.params;
  const input = await body(request, (r) => ImportBody.safeParse(r));
  if (!input) return fail(400, "Pick between 1 and 20 Instagram posts.");
  return withMember(async ({ db, user }) => json(await importInstagramMedia(db, { userId: user.id, postId: id, mediaIds: input.mediaIds }), { status: 201 }));
}
