import type { MockFn } from "../shared/types";

const PATTERNS: { key: string; label: string; test: RegExp; value: unknown }[] = [
  { key: "stay_walkable", label: "Remember that you like staying walkable to the center?", test: /\b(\d{1,2}[- ]min(?:ute)? walk|walk(?:able)? to|on foot)\b/i, value: true },
  { key: "stay_beachfront", label: "Remember that you like staying on the beach?", test: /\b(beachfront|on the sand|sea[- ]view)\b/i, value: true },
  { key: "flights_arrive_morning", label: "Remember that you prefer flights that land before noon?", test: /\blands? (?:0\d|1[01]):\d{2}\b/i, value: true },
];

/** What a debrief note can say about the traveler, in the words people actually use. */
const NOTE_PATTERNS: { key: string; label: string; test: RegExp }[] = [
  { key: "stay.pool", label: "Remember that you like a hotel with a pool?", test: /\bpool\b/i },
  { key: "flights.no_redeye", label: "Remember that you would rather avoid overnight flights?", test: /\b(red-?eye|overnight flight|night flight)\b/i },
  { key: "food.vegetarian_friendly", label: "Remember to look for vegetarian-friendly places?", test: /\b(vegetarian|vegan)\b/i },
  { key: "stay.quiet", label: "Remember that you prefer a quiet place to stay?", test: /\b(noisy|noise|loud|quiet)\b/i },
  { key: "transport.private_transfers", label: "Remember that you prefer private transfers to buses?", test: /\b(bus(es)?|shuttle) (was|were) (too )?(long|slow|crowded|tiring)|private (car|transfer|driver)\b/i },
];

export const mock: MockFn<"memory_keeper"> = (input) => {
  const known = new Set(input.existing.map((m) => m.key));
  if (input.debrief) {
    const hit = NOTE_PATTERNS.find((p) => !known.has(p.key) && p.test.test(input.debrief?.note ?? ""));
    return { output: { proposals: hit ? [{ key: hit.key, label: hit.label, value: true, confidence: 0.7 }] : [] }, notes: ["reading what you said about the trip"] };
  }
  const userDecisions = input.recentDecisions.filter((d) => d.slotId.startsWith("stay:") || d.slotId === "flights");
  for (const pattern of PATTERNS) {
    if (known.has(pattern.key)) continue;
    const hits = userDecisions.filter((d) => pattern.test.test(`${d.chosenTitle} ${d.facts.join(" ")}`));
    const wanted = pattern.key.startsWith("stay_") ? hits.filter((d) => d.slotId.startsWith("stay:")) : hits.filter((d) => d.slotId === "flights");
    if (wanted.length > 0) {
      return { output: { proposals: [{ key: pattern.key, label: pattern.label, value: pattern.value, confidence: Math.min(0.9, 0.6 + 0.1 * wanted.length) }] }, notes: ["looking for patterns in your choices"] };
    }
  }
  return { output: { proposals: [] }, notes: ["looking for patterns in your choices"] };
};
