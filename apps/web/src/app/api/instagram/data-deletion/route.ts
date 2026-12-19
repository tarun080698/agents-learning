import type { NextRequest } from "next/server";
import { getEngine } from "@/lib/server/engine";
import { callbackOrigin, handleDataDeletion } from "@/lib/server/instagram";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Meta's data-deletion callback. After the signed request checks out, the Instagram connection and every embed
 * imported through it are deleted at once, and Meta gets the shape it asks for: a status page URL and a
 * confirmation code the person can check there. Nothing about the Instagram user is kept. Answers whenever the
 * app secret is set, with or without IG_IMPORT.
 */
export async function POST(request: NextRequest) {
  return handleDataDeletion(request, () => getEngine().db, callbackOrigin(request));
}
