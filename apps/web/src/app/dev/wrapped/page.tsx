import type { Metadata } from "next";
import { DevWrapped, type DevWrappedCase } from "./DevWrapped";

export const metadata: Metadata = { title: "Wrapped fixture" };

/** /dev/wrapped?case=rich|big|road|empty|lonely|stars&year=2025&handle=none&state=loading|error */
export default async function Page({ searchParams }: { searchParams: Promise<{ case?: string; year?: string; handle?: string; state?: string }> }) {
  const sp = await searchParams;
  const CASES: DevWrappedCase[] = ["rich", "big", "road", "empty", "lonely", "stars"];
  const which = CASES.find((c) => c === sp.case) ?? "rich";
  const year = Number(sp.year);
  const state = sp.state === "loading" || sp.state === "error" ? sp.state : null;
  return <DevWrapped which={which} startYear={Number.isInteger(year) ? year : null} handle={sp.handle === "none" ? null : "maya"} state={state} />;
}
