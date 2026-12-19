import { profileCardData } from "../../_og/data";
import { OG_SIZE, OG_TYPE, renderCard } from "../../_og/render";

export const alt = "A traveler on Trip Studio: their name, handle, home airport, stars and copies, and their most-copied trips";
export const size = OG_SIZE;
export const contentType = OG_TYPE;

/** The link preview for a profile: name, handle, tick, home airport, counts and the three most-copied trips. */
export default async function Image({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params;
  return renderCard(await profileCardData(handle));
}
