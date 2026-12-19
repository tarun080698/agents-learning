import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/supabase/server";
import { MemberTrip } from "./MemberTrip";

export const metadata: Metadata = { title: "Planning together" };
export const dynamic = "force-dynamic";

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ split?: string }> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const user = await getSessionUser().catch(() => null);
  if (!user) redirect(`/login?next=${encodeURIComponent(`/trips/${id}/group${sp.split ? `?split=${encodeURIComponent(sp.split)}` : ""}`)}`);
  return <MemberTrip tripId={id} />;
}
