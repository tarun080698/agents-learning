import type { Brief, RouteData, Source } from "@trip/protocol";
import { mockNow } from "./mock";
import { source } from "./text";

/**
 * Outside the bundled Vietnam walkthrough, mock output is derived from the actual brief and says what it is:
 * every title, fact and source is marked as demo data, and nothing borrows another destination's content.
 */
export const DEMO = "Demo data";

/** A neutral page about the place itself; the title says plainly that nothing was looked up. */
export function demoSource(place: string, at: string = mockNow()): Source {
  const name = place.trim() || "Travel";
  return source(`https://en.wikivoyage.org/wiki/${encodeURIComponent(name.replace(/ /g, "_"))}`, `${name} travel guide (Wikivoyage) · ${DEMO.toLowerCase()}, nothing was looked up`, at);
}

/** The name demo content is written about: the base when there is one, else the destination as briefed. */
export function demoPlaceName(brief: Brief | null, route?: RouteData | null): string {
  return route?.bases[0]?.name ?? brief?.destination?.query ?? "your destination";
}
