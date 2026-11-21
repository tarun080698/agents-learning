"use client";

import { useMemo } from "react";
import { Studio } from "@/components/studio/Studio";

export function TripStudio({ tripId }: { tripId: string }) {
  const source = useMemo(() => ({ tripId }), [tripId]);
  return <Studio source={source} />;
}
