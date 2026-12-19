import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AppHeader } from "@/components/home/AppHeader";
import { adminAllowed } from "@/lib/server/admin";
import { getSessionUser } from "@/lib/supabase/server";
import { Commissions } from "./Commissions";

export const metadata: Metadata = { title: "Partner commissions" };
export const dynamic = "force-dynamic";

/** Same gate as the rest of /admin: signed in (not a guest), and on ADMIN_EMAILS when that is set. */
export default async function Page() {
  const user = await getSessionUser().catch(() => null);
  if (!user) redirect("/login?next=%2Fadmin%2Fcommissions");
  if (!adminAllowed(user)) notFound();
  return (
    <div className="min-h-dvh">
      <AppHeader signedIn />
      <Commissions />
    </div>
  );
}
