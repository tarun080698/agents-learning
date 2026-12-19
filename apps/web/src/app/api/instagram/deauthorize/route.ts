import type { NextRequest } from "next/server";
import { getEngine } from "@/lib/server/engine";
import { handleDeauthorize } from "@/lib/server/instagram";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Meta's deauthorize callback: someone removed our app from their Instagram settings. The signed request is
 * checked against the app secret, then their connection (and its sealed token) is deleted. Imported embeds stay
 * on their posts until they ask for deletion (the data-deletion callback). Answers whenever the app secret is set,
 * with or without IG_IMPORT.
 */
export async function POST(request: NextRequest) {
  return handleDeauthorize(request, () => getEngine().db);
}
