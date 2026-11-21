import { findPack } from "@trip/knowledge";
import type { DestinationPack } from "@trip/protocol";
import { findGazetteer } from "../shared/gazetteer";
import { mockNow } from "../shared/mock";
import { slug, source } from "../shared/text";
import type { MockFn } from "../shared/types";

export const mock: MockFn<"pack_builder"> = (input) => {
  const bundled = findPack(input.destination);
  if (bundled) return { output: bundled, notes: [`loading the ${bundled.destination} pack`, "verifying sources"] };

  const at = mockNow();
  const gaz = findGazetteer(input.destination);
  const name = gaz?.name ?? input.destination.trim();
  const wiki = source(`https://en.wikivoyage.org/wiki/${encodeURIComponent(name.replace(/ /g, "_"))}`, `${name} travel guide (Wikivoyage)`, at);
  const bases = (gaz?.bases ?? [{ id: slug(name) || "base", name, lat: 0, lng: 0 }]).map((b) => ({
    id: b.id, name: b.name, region: "main", lat: b.lat, lng: b.lng, character: `${b.name}: details not researched in mock mode.`,
    idealNights: { min: 2, max: 4 }, nearestAirport: gaz?.airport ?? "XXX",
    areas: [{ name: `Central ${b.name}`, character: "Walkable to the main sights.", lat: b.lat, lng: b.lng }], traitTags: { culture: 0.6, walkability: 0.6 },
  }));
  const pack: DestinationPack = {
    id: slug(name) || "destination", destination: name, country: gaz?.country ?? name, version: 0, builtAt: at,
    summary: `Placeholder pack for ${name}, generated in mock mode without research.`,
    airports: gaz ? [{ iata: gaz.airport, city: bases[0]!.name, lat: bases[0]!.lat, lng: bases[0]!.lng }] : [],
    bases,
    routes: [{ id: "classic", name: "Classic", baseIds: bases.map((b) => b.id), minNights: 3, maxNights: 10, entryAirport: gaz?.airport ?? "XXX", exitAirport: gaz?.airport ?? "XXX", pitch: `The main stops in ${name}.`, traitTags: { culture: 0.6 } }],
    transfers: bases.length > 1 ? [{ from: bases[0]!.id, to: bases[1]!.id, mode: "train or car", minutes: 180, costUsd: null }] : [],
    seasons: Array.from({ length: 12 }, (_, i) => ({ month: i + 1, byRegion: { main: "Not researched in mock mode." } })),
    experiences: [], dishes: [], events: [],
    practical: { currency: "Not researched in mock mode.", tipping: "Not researched in mock mode.", connectivity: "Not researched in mock mode.", transportApps: [], etiquette: [], scams: [] },
    duels: [], sources: [wiki],
  };
  return { output: pack, notes: [`sketching a placeholder pack for ${name}`, "no research in mock mode"] };
};
