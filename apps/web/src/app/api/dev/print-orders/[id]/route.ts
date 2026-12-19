import { z } from "zod";
import { fail, json } from "@/lib/server/http";
import { SIMULATED, devPrintToolsOn, simulateMockPrinter } from "@/lib/server/printOrders";
import { body, withSession } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Step = z.object({ status: z.enum(SIMULATED) });

/**
 * Dev only (404 in production): plays the mock printer's webhook for one of the caller's orders, through the same
 * status code a real Lulu webhook uses. Tracking and the "your book has shipped" notice follow as they would live.
 */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!devPrintToolsOn()) return fail(404, "Not found.");
  const { id } = await ctx.params;
  const input = await body(request, (r) => Step.safeParse(r));
  if (!input) return fail(400, "Pick a status.");
  return withSession(async ({ db, user }) => json(await simulateMockPrinter(db, user.id, id, input.status)));
}
