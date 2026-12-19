import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { TripStudio } from "./TripStudio";

export const metadata: Metadata = { title: "Studio" };

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ checkout?: string; koolee?: string; split?: string }> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  // Notification links (a price drop, the Koolee reminder) land on the checkout.
  if (sp.checkout === "1") redirect(`/trips/${encodeURIComponent(id)}/checkout`);
  if (sp.koolee === "1") redirect(`/trips/${encodeURIComponent(id)}/checkout?koolee=1`);
  // A share of a group booking: the group page shows it to members and sends the organizer on to the checkout.
  if (sp.split) redirect(`/trips/${encodeURIComponent(id)}/group?split=${encodeURIComponent(sp.split)}`);
  return <TripStudio tripId={id} />;
}
