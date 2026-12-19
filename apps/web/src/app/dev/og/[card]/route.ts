import { readFile } from "node:fs/promises";
import path from "node:path";
import { renderCard } from "../../../_og/render";
import { devRoutesEnabled } from "@/lib/devRoutes";
import { OG_CASES, isOgCase } from "../fixture";

export const dynamic = "force-dynamic";

/** One link-preview card drawn from fixture data: /dev/og/trip-photo, /dev/og/invite, … (see ../fixture.ts). */
export async function GET(_r: Request, ctx: { params: Promise<{ card: string }> }) {
  if (!devRoutesEnabled()) return new Response("Not found", { status: 404 });
  const { card } = await ctx.params;
  if (!isOgCase(card)) return new Response(`Unknown card. Try: ${Object.keys(OG_CASES).join(", ")}`, { status: 404 });
  let photo: string | null = null;
  if (card.endsWith("photo")) {
    const bytes = await readFile(path.join(process.cwd(), "public", "fixtures", card === "trip-photo" ? "lanterns.jpg" : "oldtown.jpg")).catch(() => null);
    photo = bytes ? `data:image/jpeg;base64,${bytes.toString("base64")}` : null;
  }
  return renderCard(OG_CASES[card](photo));
}
