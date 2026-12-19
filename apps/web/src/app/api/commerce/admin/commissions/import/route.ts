import { CommissionImportRequest } from "@trip/protocol";
import { importCommissionReport } from "@trip/commerce";
import { adminAllowed } from "@/lib/server/admin";
import { fail, json } from "@/lib/server/http";
import { body, withSession } from "../../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Admin: imports a GetYourGuide, Viator or Awin commission CSV. { partner, csv, apply? }: a dry run by default (what
 * each row would do), `apply: true` records them. Idempotent by (partner, external id). CommissionImportResult.
 */
export async function POST(request: Request) {
  const parsed = CommissionImportRequest.safeParse(await body(request));
  if (!parsed.success) return fail(400, 'Send { partner: "getyourguide" | "viator" | "awin", csv, apply? }.');
  return withSession(async (c) => {
    if (!adminAllowed(c.user)) return fail(403, "This page is not available to your account.");
    return json(await importCommissionReport(c.db, { partner: parsed.data.partner, csv: parsed.data.csv, apply: parsed.data.apply }));
  });
}
