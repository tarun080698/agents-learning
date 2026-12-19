import { CommissionReport } from "@trip/protocol";
import { recordCommission } from "@trip/commerce";
import { z } from "zod";
import { adminAllowed } from "@/lib/server/admin";
import { fail, json } from "@/lib/server/http";
import { body, withSession } from "../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ reports: z.array(CommissionReport).min(1).max(500) });

/**
 * Admin: imports rows of a partner's commission report (GetYourGuide, Viator, Awin, Impact ...). Each row is recorded
 * once per (partner, externalId); `clickRef` is the sub id the partner echoed back, which finds the trip and the author.
 */
export async function POST(request: Request) {
  const parsed = Body.safeParse(await body(request));
  if (!parsed.success) return fail(400, "Send { reports: [...] } with partner, externalId, status, commissionMinor and currency on each row.");
  return withSession(async (c) => {
    if (!adminAllowed(c.user)) return fail(403, "This page is not available to your account.");
    const results = [];
    for (const r of parsed.data.reports) {
      const res = await recordCommission(c.db, {
        partner: r.partner, externalId: r.externalId, clickId: r.clickRef ?? null, status: r.status, commissionMinor: r.commissionMinor,
        bookingMinor: r.bookingMinor ?? null, currency: r.currency, mode: "live", occurredAt: r.occurredAt ? new Date(r.occurredAt) : null, raw: { source: "admin_import" },
      });
      results.push({ externalId: r.externalId, ...res });
    }
    return json({ results });
  });
}
