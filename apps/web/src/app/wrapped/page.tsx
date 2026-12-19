import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { WrappedApp } from "@/components/wrapped";
import { getSessionUser } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Trip Wrapped" };
export const dynamic = "force-dynamic";

/** /wrapped?year=YYYY: the signed-in traveler's year in trips. */
export default async function Page({ searchParams }: { searchParams: Promise<{ year?: string }> }) {
  const [sp, user] = await Promise.all([searchParams, getSessionUser().catch(() => null)]);
  const year = Number(sp.year);
  if (!user) redirect(`/login?next=${encodeURIComponent(Number.isInteger(year) ? `/wrapped?year=${year}` : "/wrapped")}`);
  return <WrappedApp initialYear={Number.isInteger(year) ? year : null} />;
}
