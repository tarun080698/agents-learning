import { z } from "zod";
import { postById } from "@trip/social";
import { fail, json } from "@/lib/server/http";
import { guardTripCreate } from "@/lib/server/limits";
import { body, withSession } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Twin = z.object({ perPerson: z.number().int().min(100).max(50_000).optional() }).nullable();

/**
 * Budget twin: "this $6k Amalfi trip, or a $2k Puglia version". Plans a new trip with the same shape and feel as a
 * popular post, somewhere that costs about a third (or the per-person budget given). A new trip, not a copy: the
 * original's author gets no star for it.
 */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const b = await body(request, (r) => Twin.safeParse(r ?? null));
  return withSession(async ({ db, engine, user }) => {
    const post = await postById(db, id, user.id);
    if (!post) return fail(404, "That trip is not here any more.");
    const s = post.summary;
    // Text from someone else's trip goes into this traveler's prompt: keep it short, one line, no quotes.
    const clean = (t: string, max = 80): string => t.replace(/["“”\n\r\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
    s.title = clean(s.title);
    s.highlights = s.highlights.map((h) => clean(h, 60));
    const cap = b?.perPerson ?? Math.max(300, Math.round((s.cost.perPerson || 3000) / 3 / 50) * 50);
    const party = s.travelers.children > 0 ? `${s.travelers.adults} adults and ${s.travelers.children} children` : `${s.travelers.adults} ${s.travelers.adults === 1 ? "adult" : "adults"}`;
    const feel = [...s.highlights.slice(0, 3), s.pace ? `${s.pace} pace` : null].filter(Boolean).join(", ");
    const prompt = [
      `A budget twin of "${s.title}": ${s.nights} nights for ${party}${s.origin ? ` from ${s.origin}` : ""}.`,
      `Same feel${feel ? ` (${feel})` : ""}, but somewhere else that costs much less: about $${cap} per person in total, flights included.`,
      s.start ? `Around the same time of year as ${s.start.slice(0, 7)}.` : "",
    ].filter(Boolean).join(" ");
    const refused = await guardTripCreate(db, user.id, user.isGuest);
    if (refused) return refused;
    const { tripId } = await engine.createTrip(db, { ownerId: user.id, prompt });
    return json({ tripId, prompt }, { status: 201 });
  });
}
