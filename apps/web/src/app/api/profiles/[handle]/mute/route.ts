import { mute, profileByHandle, unmute } from "@trip/social";
import { fail, json } from "@/lib/server/http";
import { withMember } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { params: Promise<{ handle: string }> };

async function act(ctx: P, on: boolean) {
  const { handle } = await ctx.params;
  return withMember(async ({ db, user }) => {
    const profile = await profileByHandle(db, handle, user.id);
    if (!profile) return fail(404, "There is no one here by that name.");
    if (profile.userId === user.id) return fail(400, "That is you.");
    await (on ? mute(db, user.id, profile.userId) : unmute(db, user.id, profile.userId));
    return json({ muted: on });
  });
}

/** Muting removes the follow and keeps their new trips out of your timeline. The star they earned stays. */
export const POST = (_r: Request, ctx: P) => act(ctx, true);
export const DELETE = (_r: Request, ctx: P) => act(ctx, false);
