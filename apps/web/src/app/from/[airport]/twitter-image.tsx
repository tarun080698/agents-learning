import { airportCardData } from "../../_og/data";
import { OG_SIZE, OG_TYPE, renderCard } from "../../_og/render";

export const alt = "Trips from an airport on Trip Studio, verified by travelers: three of them and how many there are";
export const size = OG_SIZE;
export const contentType = OG_TYPE;

/** Same card as the Open Graph image, for X. */
export default async function Image({ params }: { params: Promise<{ airport: string }> }) {
  const { airport } = await params;
  return renderCard(await airportCardData(airport));
}
