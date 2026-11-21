import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { devRoutesEnabled } from "@/lib/devRoutes";

export const dynamic = "force-dynamic";

/** Every fixture page sits under this layout, so one check covers them all (the proxy answers first; this is the second lock). */
export default function DevLayout({ children }: { children: ReactNode }) {
  if (!devRoutesEnabled()) notFound();
  return children;
}
