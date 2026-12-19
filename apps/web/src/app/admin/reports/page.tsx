import { openReports } from "@trip/social";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AppHeader } from "@/components/home/AppHeader";
import type { ReportRow } from "@/lib/social/api";
import { socialDb } from "@/lib/social/server";
import { adminAllowed } from "@/lib/server/admin";
import { getSessionUser } from "@/lib/supabase/server";
import { Reports } from "./Reports";

export const metadata: Metadata = { title: "Reports" };
export const dynamic = "force-dynamic";

export default async function Page() {
  const user = await getSessionUser();
  if (!user) redirect("/login?next=%2Fadmin%2Freports");
  if (!adminAllowed(user)) notFound();

  let rows: ReportRow[] | null = null;
  try {
    rows = (await openReports(socialDb())).map((r) => ({ ...r, author: { handle: r.author.handle, name: r.author.name } }));
  } catch (err) {
    console.error("[admin/reports]", err instanceof Error ? err.message : "reports failed");
  }

  return (
    <div className="min-h-dvh">
      <AppHeader signedIn />
      <Reports initial={rows} />
    </div>
  );
}
