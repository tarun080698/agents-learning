import { findPack } from "@trip/knowledge";
import { AIRPORTS, cleanPlaceName, findPlaceMentions, reconcileOrigin, resolveOrigin, type OriginRef, type PlaceMention } from "@trip/knowledge";
import { findGazetteer } from "../shared/gazetteer";

/**
 * Code-level reading of where a trip starts and where it goes. The mock intake uses it to parse the prompt; the
 * real intake uses the clean-up half on whatever the model returned, so a sentence fragment can never become a
 * destination and a city and airport can never disagree.
 */

export interface DestinationRef { query: string; country: string | null; packId: string | null }

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });
export function countryName(iso2: string | null | undefined): string | null {
  if (!iso2) return null;
  try {
    return regionNames.of(iso2) ?? null;
  } catch {
    return null;
  }
}

const ORIGIN_LEAD = /\b(?:from|out of|departing(?: from)?|leaving(?: from)?|flying (?:from|out of)|fly (?:from|out of)|based in|live in|living in)\s+(?:the\s+)?$/i;
const DEST_LEAD = /\b(?:to|in|into|around|visit(?:ing)?|explor(?:e|ing)|see(?:ing)?|discover(?:ing)?|for)\s+(?:the\s+)?$/i;
const PAIR_LINK = /^\s*(?:to|->|=>|→|–|—|-)\s*(?:the\s+)?$/i;
const NOT_A_PLACE = /^(January|February|March|April|May|June|July|August|September|October|November|December|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|I|My|We|Our|The|A|An|Plan|Trip|Please|Christmas|Easter|Thanksgiving)$/i;

/** The traveler's own word for the place when it is a real name ("Maldives", "Saigon"); the table's name for codes and nicknames ("LAX", "NYC"). */
function nameOf(m: PlaceMention): string {
  const own = cleanPlaceName(m.text);
  return !m.viaAirport && own.replace(/[^\p{L}]/gu, "").length >= 4 ? own : m.place.name;
}

const originOf = (m: PlaceMention): OriginRef => (m.viaAirport ? { city: AIRPORTS[m.viaAirport]?.city ?? m.place.name, airport: m.viaAirport } : { city: m.place.name, airport: m.place.airport });

/** The destination as the engine wants it: a clean name, its country when known, and a pack when one covers it. */
export function destinationFor(name: string, country: string | null = null): DestinationRef | null {
  const query = cleanPlaceName(name);
  if (!query) return null;
  const pack = findPack(`${query} ${country ?? ""}`);
  return { query, country: country ?? pack?.country ?? null, packId: pack?.id ?? null };
}

export interface ParsedPlaces { origin: OriginRef | null; destination: DestinationRef | null }

/** Deterministic reading of "JFK to Chicago for a weekend", "from Boston Logan to Lisbon", "3 days in Tokyo", "Vietnam, 4 nights". */
export function parsePlaces(prompt: string): ParsedPlaces {
  const mentions = findPlaceMentions(prompt);
  const before = (m: PlaceMention): string => prompt.slice(0, m.start);
  let origin: PlaceMention | null = null;
  let destination: PlaceMention | null = null;

  // "from X ..." names the origin outright.
  origin = mentions.find((m) => ORIGIN_LEAD.test(before(m))) ?? null;
  // "X to Y": two places joined by "to" (or an arrow or a dash).
  for (let i = 0; i + 1 < mentions.length && !destination; i++) {
    const a = mentions[i];
    const b = mentions[i + 1];
    if (!a || !b || !PAIR_LINK.test(prompt.slice(a.end, b.start))) continue;
    if (origin && origin !== a) continue;
    origin = a;
    destination = b;
  }
  let originRef: OriginRef | null = origin ? originOf(origin) : null;
  let originSpan: [number, number] | null = origin ? [origin.start, origin.end] : null;

  if (!originRef) {
    // An origin the tables do not know: "from BTV", "from Asheville".
    const code = prompt.match(/\b(?:from|out of|departing(?: from)?|leaving(?: from)?)\s+([A-Z]{3})\b/);
    const city = prompt.match(/\b(?:from|out of|departing from|leaving from|based in|live in)\s+((?:\p{Lu}[\p{L}'-]+)(?:\s+\p{Lu}[\p{L}'-]+){0,2})/u);
    if (code?.[1] && code.index !== undefined) {
      originRef = resolveOrigin(code[1]);
      originSpan = [code.index, code.index + code[0].length];
    } else if (city?.[1] && city.index !== undefined && !NOT_A_PLACE.test(city[1].split(/\s+/)[0] ?? "")) {
      const resolved = resolveOrigin(city[1]);
      if (resolved.city || resolved.airport) {
        originRef = resolved;
        originSpan = [city.index, city.index + city[0].length];
      }
    }
  }

  // Everything except the origin is where the destination can be.
  const rest = originSpan ? `${prompt.slice(0, originSpan[0])} ${prompt.slice(originSpan[1])}` : prompt;
  const others = mentions.filter((m) => m !== origin);
  let dest: DestinationRef | null = null;
  const pack = findPack(rest);
  if (pack) dest = { query: pack.destination, country: pack.country, packId: pack.id };
  const fromMention = (m: PlaceMention): DestinationRef | null => destinationFor(nameOf(m), countryName(m.place.country));
  if (!dest && destination) dest = fromMention(destination);
  if (!dest) {
    // A country or region named outright ("a week in Japan") beats a city that only comes up later ("starting in Tokyo").
    const gaz = findGazetteer(rest);
    const named = gaz ? prompt.search(new RegExp(`\\b${gaz.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i")) : -1;
    const led = others.find((m) => DEST_LEAD.test(before(m))) ?? null;
    if (gaz && named >= 0 && (!led || named < led.start)) dest = { query: gaz.name, country: gaz.country, packId: null };
    else if (led) dest = fromMention(led);
    else if (others[0]) dest = fromMention(others[0]);
    else if (gaz) dest = { query: gaz.name, country: gaz.country, packId: null };
  }
  if (!dest) {
    // A place none of the tables know: capitalised words after "to" / "in", cut down to a clean name.
    const m = rest.match(/\b(?:to|in|around|visit(?:ing)?|explor(?:e|ing)|see)\s+((?:\p{Lu}[\p{L}'-]+)(?:\s+(?:\p{Lu}[\p{L}'-]+|de|del|la|of|da|do|di))*(?:,\s*\p{Lu}[\p{L}'-]+)?)/u);
    const first = m?.[1]?.split(/\s+/)[0] ?? "";
    if (m?.[1] && !NOT_A_PLACE.test(first)) dest = destinationFor(m[1]);
  }
  return { origin: originRef, destination: dest };
}

/** Clean-up applied to every intake result, real or mock, before it leaves the agent. */
export function tidyPlaces(patch: Record<string, unknown>, prompt: string): void {
  const d = patch.destination as { query?: unknown; country?: unknown; packId?: unknown } | undefined;
  if (d && typeof d.query === "string") {
    const clean = destinationFor(d.query, typeof d.country === "string" && d.country.trim() ? d.country.trim() : null);
    if (clean) patch.destination = { query: clean.query, country: clean.country, packId: typeof d.packId === "string" && d.packId ? d.packId : clean.packId };
    else delete patch.destination;
  }
  const o = patch.origin as { city?: unknown; airport?: unknown } | undefined;
  if (o) {
    const fixed = reconcileOrigin({ city: typeof o.city === "string" ? o.city : null, airport: typeof o.airport === "string" ? o.airport : null }, prompt);
    if (fixed.city || fixed.airport) patch.origin = fixed;
    else delete patch.origin;
  }
}
