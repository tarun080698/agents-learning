import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/supabase/server";
import { Notifications } from "./Notifications";

export const metadata: Metadata = { title: "Notifications" };
export const dynamic = "force-dynamic";

export default async function Page() {
  const user = await getSessionUser().catch(() => null);
  if (!user) redirect("/login?next=%2Fnotifications");
  return <Notifications />;
}
