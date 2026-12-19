import { inviteCardData } from "../../_og/data";
import { OG_SIZE, OG_TYPE, renderCard } from "../../_og/render";

export const alt = "An invitation to plan a trip together on Trip Studio";
export const size = OG_SIZE;
export const contentType = OG_TYPE;

/** The link preview for a group-trip invite: the trip, its route and the organizer's first name. Nobody else is named. */
export default async function Image({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return renderCard(await inviteCardData(token));
}
