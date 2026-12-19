import { SHIPPING_LEVELS, SocialError, planBook, postById, printProvider } from "@trip/social";
import { z } from "zod";
import { fail, json } from "@/lib/server/http";
import { body, withSession } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { params: Promise<{ id: string }> };

const QuoteBody = z.object({
  quantity: z.number().int().min(1).max(20).default(1),
  level: z.enum(SHIPPING_LEVELS).default("MAIL"),
  countryCode: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/).default("US"),
  postcode: z.string().trim().max(20).optional(),
  stateCode: z.string().trim().max(10).optional(),
});

/**
 * A price for the printed book of a post the caller can read: its pages come from the same plan the book page
 * renders. Signed-in callers only, so nobody drives the print partner's API anonymously. Sample prices until
 * PRINT_ORDERS=1 and a partner's keys are set.
 */
export async function POST(request: Request, ctx: P) {
  const { id } = await ctx.params;
  const input = await body(request, (r) => QuoteBody.safeParse(r ?? {}));
  if (!input) return fail(400, "Pick how many copies, a shipping speed and the country to ship to.");
  return withSession(async ({ db, user }) => {
    const post = await postById(db, id, user.id);
    if (!post) throw new SocialError("not_found", "That post does not exist.", 404);
    const plan = planBook(post);
    const quote = await printProvider().quote({
      pages: plan.interiorPages, quantity: input.quantity, level: input.level,
      address: { countryCode: input.countryCode, ...(input.postcode ? { postcode: input.postcode } : {}), stateCode: input.stateCode ?? null },
    });
    return json({ quote, book: { pages: plan.interiorPages, format: "A5 portrait, colour, softcover" } });
  });
}
