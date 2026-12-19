import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/supabase/server";
import { Checkout } from "./Checkout";

export const metadata: Metadata = { title: "Checkout" };
export const dynamic = "force-dynamic";

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ koolee?: string; bags?: string }> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const user = await getSessionUser().catch(() => null);
  if (!user) redirect(`/login?next=${encodeURIComponent(`/trips/${id}/checkout`)}`);
  const bags = sp.bags && /^\d{1,2}$/.test(sp.bags) ? Math.min(12, Math.max(1, Number(sp.bags))) : null;
  return <Checkout tripId={id} kooleeOn={sp.koolee === "1"} bags={bags} />;
}
