import { shareCardData } from "../../_og/data";
import { OG_SIZE, OG_TYPE, renderCard } from "../../_og/render";

export const alt = "A trip on Trip Studio: its title, route, nights, party, cost per person and how far it was verified";
export const size = OG_SIZE;
export const contentType = OG_TYPE;

/** The link preview for a shared trip. Public post data only; without a published post, the plan's title alone. */
export default async function Image({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return renderCard(await shareCardData(token));
}
