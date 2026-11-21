import type { Metadata } from "next";
import { TripsGrid } from "./TripsGrid";

export const metadata: Metadata = { title: "Trips" };

export default function Page() {
  return <TripsGrid />;
}
