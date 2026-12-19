import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/supabase/server";
import { Wallet } from "./Wallet";

export const metadata: Metadata = { title: "Wallet" };
export const dynamic = "force-dynamic";

export default async function Page() {
  const user = await getSessionUser().catch(() => null);
  if (!user) redirect("/login?next=%2Fwallet");
  return <Wallet />;
}
