import { destinationCardData } from "../../_og/data";
import { OG_SIZE, OG_TYPE, renderCard } from "../../_og/render";

export const alt = "Trips to a destination on Trip Studio, verified by travelers: three of them and how many there are";
export const size = OG_SIZE;
export const contentType = OG_TYPE;

/** Same card as the Open Graph image, for X. */
export default async function Image({ params }: { params: Promise<{ destination: string }> }) {
  const { destination } = await params;
  return renderCard(await destinationCardData(destination));
}
