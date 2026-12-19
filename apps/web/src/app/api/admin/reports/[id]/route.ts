import { z } from "zod";
import { resolveReports } from "@trip/social";
import { adminAllowed } from "@/lib/server/admin";
import { getEngine } from "@/lib/server/engine";
import { fail, json } from "@/lib/server/http";
import { socialFail } from "@/lib/server/social";
import { getSessionUser } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Act = z.object({ action: z.enum(["dismiss", "hide"]) });

/** `id` is the reported post. "hide" upholds the reports and takes the post down; "dismiss" clears them. */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return fail(401, "Sign in to continue.");
  if (!adminAllowed(user)) return fail(403, "This page is not available to your account.");
  const parsed = Act.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(400, "Choose dismiss or hide.");
  const { id } = await ctx.params;
  try {
    await resolveReports(getEngine().db, { postId: id, action: parsed.data.action });
    return json({ ok: true });
  } catch (err) {
    return socialFail(err);
  }
}
