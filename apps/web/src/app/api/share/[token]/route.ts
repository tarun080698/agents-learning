import { getEngine } from "@/lib/server/engine";
import { fail, handleError, json } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public: a share token is the only credential. */
export async function GET(_request: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  if (!token || token.length > 200) return fail(404, "This link does not lead anywhere.");
  try {
    const { engine, db } = getEngine();
    const dossier = await engine.getSharedDossier(db, { shareToken: token });
    return dossier ? json(dossier) : fail(404, "This link does not lead anywhere.");
  } catch (err) {
    return handleError(err);
  }
}
