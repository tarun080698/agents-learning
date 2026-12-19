import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/supabase/server";
import { Plus } from "./Plus";

export const metadata: Metadata = { title: "Studio Plus" };
export const dynamic = "force-dynamic";

/** Stripe sends the traveler back to /plus?checkout=done or ?checkout=cancelled. */
export default async function Page({ searchParams }: { searchParams: Promise<{ checkout?: string }> }) {
  const [sp, user] = await Promise.all([searchParams, getSessionUser().catch(() => null)]);
  if (!user) redirect("/login?next=%2Fplus");
  const checkout = sp.checkout === "done" || sp.checkout === "cancelled" ? sp.checkout : null;
  return <Plus guest={user.isGuest} checkout={checkout} />;
}
