import { Activity } from "@trip/protocol";
import type { PlaceLite } from "@trip/tools";
import { describe, expect, it } from "vitest";
import { identOf, nearbyWaypoints, polish, sightActivity } from "../src/experience_curator/run";

const place = (id: string, name: string, lat: number, lng: number, o: Partial<PlaceLite> = {}): PlaceLite => ({
  placeId: id, name, address: null, lat, lng, rating: 4.6, reviewCount: 1200, priceLevel: null, types: ["tourist_attraction"], photoRefs: [], businessStatus: "OPERATIONAL", googleMapsUri: `https://maps.google.com/?cid=${id}`, ...o,
});
const act = (o: Record<string, unknown>): Activity => Activity.parse({ id: "a", baseId: "b", name: "Old Town", blurb: "", lat: 41.0, lng: 2.0, durationMin: 90, priority: 0.8, energy: 0.3, sources: [], ...o });

const found = [
  place("p1", "Cathedral of the Sea", 41.001, 2.001, { editorialSummary: "Gothic church with soaring columns. Free before noon." }),
  place("p2", "Picasso Museum", 41.002, 2.0, { types: ["museum"] }),
  place("p3", "Hotel Gothic", 41.0005, 2.0005, { types: ["lodging"] }),
  place("p4", "Far Tower", 41.2, 2.2),
  place("p5", "Airport transfers desk", 41.001, 2.0),
];

describe("waypoints and descriptions on curated activities", () => {
  it("fills a walk's waypoints from the named places this run found nearby, sights first, never a hotel or a far one", () => {
    const w = nearbyWaypoints({ name: "Gothic Quarter walk", lat: 41.0, lng: 2.0 }, found);
    expect(w.map((x) => x.name).sort()).toEqual(["Cathedral of the Sea", "Picasso Museum"]);
    expect(w.find((x) => x.name === "Cathedral of the Sea")?.note).toBe("Gothic church with soaring columns.");
    expect(nearbyWaypoints({ name: "Gothic Quarter walk", lat: 45, lng: 9 }, found)).toEqual([]);
  });

  it("keeps the model's waypoints when they are real names and drops vague ones in favour of the listings", () => {
    const walk = act({ id: "walk", name: "Gothic Quarter walk" });
    const own = polish([walk], found, new Map([["walk", { doHere: "", waypoints: [{ name: "Plaça del Rei", note: "The medieval square." }, { name: "Roman walls", note: "On Carrer del Sots-tinent Navarro." }] }]]));
    expect(own[0]?.waypoints?.map((x) => x.name)).toEqual(["Plaça del Rei", "Roman walls"]);
    const vague = polish([walk], found, new Map([["walk", { doHere: "", waypoints: [{ name: "local shops", note: "Browse." }, { name: "the old streets", note: "Wander." }] }]]));
    expect(vague[0]?.waypoints?.map((x) => x.name).sort()).toEqual(["Cathedral of the Sea", "Picasso Museum"]);
  });

  it("never lets a generic walk with nothing named inside it into the pool", () => {
    const out = polish([act({ id: "walk", name: "Evening stroll", lat: 45, lng: 9 }), act({ id: "sight", name: "Picasso Museum", placeId: "p2" })], found);
    expect(out.map((a) => a.id)).toEqual(["sight"]);
  });

  it("uses the written description when it says what you do, and builds one from the listing when it does not", () => {
    const good = "See the Blue Period rooms and the Las Meninas series on the upper floor; allow 90 minutes. Tip: book a timed ticket, Thursday evenings are free.";
    const out = polish([act({ id: "m", name: "Picasso Museum", placeId: "p2" }), act({ id: "c", name: "Cathedral of the Sea", placeId: "p1" })], found, new Map([["m", { doHere: good, waypoints: [] }], ["c", { doHere: "A must-see popular attraction.", waypoints: [] }]]));
    expect(out[0]?.description).toBe(good);
    expect(out[1]?.description).toMatch(/^Gothic church with soaring columns\. .*allow about 1\.5 h/);
    expect(out[0]?.waypoints).toBeUndefined();
  });
});

describe("a place Google names in another script", () => {
  // Japan: the stored activity was { id: "kinosaki-onsen-", name: "日和山海岸" }, which the Critic then reported as broken.
  const coast = place("ChIJR_B-bs63_18RvND1Oty16_E", "日和山海岸", 35.66, 134.83);
  it("never gets an empty id, and shows a readable name when the model gives one", () => {
    expect(identOf("kinosaki-onsen", coast)).toEqual({ id: "kinosaki-onsen-place-rvnd1oty16-e", name: "日和山海岸", readable: false });
    expect(identOf("kinosaki-onsen", coast, "Hiyoriyama Coast")).toEqual({ id: "kinosaki-onsen-hiyoriyama-coast", name: "Hiyoriyama Coast (日和山海岸)", readable: true });
    expect(identOf("kyoto", place("p1", "Kinkaku-ji", 35.04, 135.73), "Golden Pavilion")).toEqual({ id: "kyoto-kinkaku-ji", name: "Kinkaku-ji", readable: true });
  });
  it("is not added in code with a name the traveler cannot read", () => {
    expect(sightActivity(coast, { id: "kinosaki-onsen", lat: 35.62, lng: 134.81 }, "2026-11-21T00:00:00.000Z")).toBeNull();
    expect(sightActivity(place("p2", "Kinosaki Ropeway", 35.62, 134.8), { id: "kinosaki-onsen", lat: 35.62, lng: 134.81 }, "2026-11-21T00:00:00.000Z")?.id).toBe("kinosaki-onsen-kinosaki-ropeway");
  });
});
