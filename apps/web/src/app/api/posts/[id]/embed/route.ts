import { addEmbed, assertCanAddMedia, resolveEmbed } from "@trip/social";
import { z } from "zod";
import { fail, json } from "@/lib/server/http";
import { body, withMember } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { params: Promise<{ id: string }> };

const EmbedBody = z.object({
  url: z.string().trim().min(1).max(2048),
  alt: z.string().max(300).optional(),
  dayIndex: z.number().int().min(0).max(400).nullable().optional(),
});

/** Author: embeds an Instagram, TikTok or YouTube link. The media stays with the provider; we keep the link. */
export async function POST(request: Request, ctx: P) {
  const { id } = await ctx.params;
  const input = await body(request, (r) => EmbedBody.safeParse(r));
  if (!input) return fail(400, "Paste a link to an Instagram post or reel, a TikTok video or a YouTube video.");
  return withMember(async ({ db, user }) => {
    await assertCanAddMedia(db, user.id, id);
    const link = await resolveEmbed(input.url);
    const media = await addEmbed(db, { userId: user.id, postId: id, link, alt: input.alt ?? null, dayIndex: input.dayIndex ?? null });
    return json(media, { status: 201 });
  });
}
