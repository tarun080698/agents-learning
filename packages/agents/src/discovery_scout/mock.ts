import { VIETNAM_PHOTOS } from "@trip/knowledge";
import type { Discovery } from "@trip/protocol";
import { mockNow } from "../shared/mock";
import { resolvePack } from "../shared/pack";
import { source } from "../shared/text";
import type { MockFn } from "../shared/types";

export const mock: MockFn<"discovery_scout"> = (input) => {
  const { brief, route } = input;
  const pack = resolvePack(null, brief, route);
  const discoveries: Discovery[] = [];
  const dayIndexOf = (baseId: string) => {
    let day = 0;
    for (const b of route.bases) {
      if (b.id === baseId) return day;
      day += b.nights;
    }
    return 0;
  };

  if (pack) {
    const inRoute = pack.experiences.filter((e) => route.bases.some((b) => b.id === e.baseId));
    const lantern = inRoute.find((e) => e.id === "hoi-an-lantern-boat");
    const pick = lantern ?? inRoute.filter((e) => ["evening", "sunset", "sunrise"].includes(e.bestTime)).sort((a, b) => b.priority - a.priority)[0];
    if (pick) {
      discoveries.push({
        id: `discovery-${pick.id}`,
        title: pick.id === "hoi-an-lantern-boat" ? "Lantern boats on the river" : pick.name,
        detail: pick.id === "hoi-an-lantern-boat"
          ? "Hoi An's Old Town glows with lanterns every evening, and small boats on the river sell paper lanterns to float. Add a lantern boat to your first night?"
          : `${pick.blurb} Add it to your plan?`,
        image: pick.photos[0] ?? VIETNAM_PHOTOS[`activity:${pick.id}`] ?? null,
        baseId: pick.baseId, suggestedDayIndex: dayIndexOf(pick.baseId), bestTime: pick.bestTime, durationMin: pick.durationMin,
        location: { lat: pick.lat, lng: pick.lng }, price: pick.price, traitTags: pick.traitTags, sources: pick.sources.length ? pick.sources : [pack.sources[0]!],
      });
    }
  } else {
    const base = route.bases[0]!;
    discoveries.push({
      id: `discovery-${base.id}-golden-hour`, title: `Golden hour in ${base.name}`,
      detail: `The hour before sunset is when ${base.name} looks its best. Add an unhurried evening walk to your first night?`, image: null,
      baseId: base.id, suggestedDayIndex: 0, bestTime: "sunset", durationMin: 60, location: { lat: base.lat, lng: base.lng }, price: null,
      traitTags: { pace: 0.2, walkability: 0.8 }, sources: [source(`https://en.wikivoyage.org/wiki/${encodeURIComponent(base.name.replace(/ /g, "_"))}`, `${base.name} travel guide (Wikivoyage)`, mockNow())],
    });
  }
  return { output: { discoveries }, notes: ["looking for what is on around your dates", discoveries[0] ? `found: ${discoveries[0].title.toLowerCase()}` : "nothing timely this week"] };
};
