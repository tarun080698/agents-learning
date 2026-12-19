import type { Metadata } from "next";
import { DevShareKit } from "./DevShareKit";
import { SHARE_KIT_FIXTURES, type ShareKitFixture } from "./fixture";

export const metadata: Metadata = { title: "Share kit fixture" };

/** /dev/share-kit?trip=portugal|long|solo&demo=1&photos=none&open=0 */
export default async function Page({ searchParams }: { searchParams: Promise<{ trip?: string; demo?: string; photos?: string; open?: string }> }) {
  const sp = await searchParams;
  const key: ShareKitFixture = sp.trip === "long" || sp.trip === "solo" ? sp.trip : "portugal";
  let post = SHARE_KIT_FIXTURES[key];
  if (sp.demo === "1") post = { ...post, demo: true };
  if (sp.photos === "none") post = { ...post, media: [], summary: { ...post.summary, cover: null, photos: [] } };
  return <DevShareKit post={post} fixture={key} startOpen={sp.open !== "0"} />;
}
