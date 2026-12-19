import type { NextRequest } from "next/server";
import { deletionStatusPage } from "@/lib/server/instagram";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/* The page Meta links people to after a data-deletion request (see deletionStatusPage). */
export async function GET(request: NextRequest) {
  return deletionStatusPage(request.nextUrl.searchParams.get("code") ?? "");
}
