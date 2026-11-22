import type { AgentInput, AgentOutput } from "@trip/protocol";

/**
 * What the traveler said a stay must have ("must have a pool and a family room or two connecting rooms"), and what a
 * party needs whether they said it or not (two adults and two children need a room that sleeps four). Each is checked
 * in code against what the sources actually say about a place; "ask when booking" is not a yes.
 */
export interface Must { key: string; label: string; has: RegExp }

type Candidate = AgentOutput<"stay_scout">["candidates"][number];

const FAMILY = /\b(family (room|suite|villa|apartment|bungalow)s?|(connecting|interconnecting|adjoining|interconnected) rooms?|two[- ]bedroom|2[- ]bedroom|three[- ]bedroom|3[- ]bedroom|sleeps (four|five|six|4|5|6)|for (four|five|six|4|5|6) (people|guests)|quad(ruple)? rooms?|two rooms with a (connecting )?door)\b/i;
/** Amenities a sentence can confirm. `ask` finds it in what the traveler wrote; `has` finds it in what a source says. */
const KNOWN: { key: string; label: string; ask: RegExp; has: RegExp }[] = [
  { key: "family-room", label: "family room or connecting rooms", ask: /\b(family (room|suite)|(connecting|interconnecting|adjoining) rooms?|two rooms|2 rooms|room for (four|five|4|5)|sleeps? (four|five|4|5))\b/i, has: FAMILY },
  { key: "pool", label: "pool", ask: /\b(swimming )?pools?\b/i, has: /\b(swimming |outdoor |indoor |rooftop |infinity |kids'? |children'?s? |lagoon |heated )?pools?\b/i },
  { key: "breakfast", label: "breakfast", ask: /\bbreakfast\b/i, has: /\bbreakfast\b/i },
  { key: "kitchen", label: "kitchen", ask: /\bkitchen(ette)?\b/i, has: /\bkitchen(ette)?\b/i },
  { key: "parking", label: "parking", ask: /\bparking\b/i, has: /\b(parking|car park|garage)\b/i },
  { key: "air-conditioning", label: "air conditioning", ask: /\b(air[- ]?con(ditioning|ditioned)?|a\/?c)\b/i, has: /\b(air[- ]?con(ditioning|ditioned)?|a\/c)\b/i },
  { key: "gym", label: "gym", ask: /\b(gym|fitness)\b/i, has: /\b(gym|fitness (centre|center|room))\b/i },
  { key: "spa", label: "spa", ask: /\bspa\b/i, has: /\bspa\b/i },
  { key: "beachfront", label: "on the beach", ask: /\b(beach ?front|on the beach|right on the beach)\b/i, has: /\b(beach ?front|on the beach|private beach|direct beach access)\b/i },
  { key: "lift", label: "lift", ask: /\b(lift|elevator)\b/i, has: /\b(lift|elevator)\b/i },
  { key: "step-free", label: "step-free access", ask: /\b(step[- ]free|wheelchair|accessible room)\b/i, has: /\b(step[- ]free|wheelchair[- ]accessible|accessible rooms?)\b/i },
  { key: "front-desk", label: "24-hour front desk", ask: /\b(24[- ]hour (reception|front desk)|late check[- ]?in|after[- ]midnight)\b/i, has: /\b24[- ]hour (reception|front desk)\b/i },
  { key: "onsen", label: "onsen", ask: /\b(onsen|hot spring)\b/i, has: /\b(onsen|hot[- ]spring baths?)\b/i },
  { key: "hot-tub", label: "hot tub", ask: /\b(hot tub|jacuzzi)\b/i, has: /\b(hot tub|jacuzzi|whirlpool)\b/i },
  { key: "laundry", label: "laundry", ask: /\b(laundry|washing machine)\b/i, has: /\b(laundry|washing machine|washer)\b/i },
  { key: "balcony", label: "balcony", ask: /\bbalcon(y|ies)\b/i, has: /\b(balcon(y|ies)|terrace)\b/i },
  { key: "cot", label: "cot", ask: /\b(cot|crib)\b/i, has: /\b(cots?|cribs?)\b/i },
  { key: "kids-club", label: "kids' club", ask: /\b(kids'?|children'?s?) club\b/i, has: /\b(kids'?|children'?s?) club\b/i },
  { key: "pets", label: "pet-friendly", ask: /\b(pets?|dog)[- ]friendly|\bpets? allowed\b/i, has: /\b(pets?|dog)[- ]friendly|\bpets? (are )?(allowed|welcome)\b/i },
];
/** A wish that is about something else (price, distance, noise) or says what is NOT wanted names no must-have. */
const NEGATED = /\b(no|not|without|don'?t (need|want)|skip)\b[^,;.]{0,24}$/i;

/** The must-haves of this search: what the refine or reject reasons demand, plus a room that sleeps the party. */
export function mustHaves(input: Pick<AgentInput<"stay_scout">, "constraints" | "brief">): Must[] {
  const out = new Map<string, Must>();
  for (const raw of input.constraints) {
    const said = (raw.split(" (compared with")[0] ?? raw).trim();
    for (const k of KNOWN) {
      const m = k.ask.exec(said);
      if (m && !NEGATED.test(said.slice(0, m.index))) out.set(k.key, { key: k.key, label: k.label, has: k.has });
    }
  }
  const { adults, children } = input.brief.travelers;
  if ((children > 0 || adults > 2) && !out.has("family-room")) {
    out.set("family-room", { key: "family-room", label: `family room or connecting rooms for ${adults + children}`, has: FAMILY });
  }
  return [...out.values()];
}

/** Words that turn a sentence into a question to ask the hotel rather than something a source says. */
export const UNSURE = /\b(confirm(ed)?|check(?![- ]?(in|out)\b)|ask|verify|whether|unclear|unknown|not (listed|confirmed|stated|shown|sure|mentioned|advertised)|may|might|could|if (they|it|the)|before booking|when booking|at booking|on request)\b/i;
const DENIED = /\b(no|not|without|lacks?|does not have|doesn'?t have|none)\b[^,;.]{0,30}$/i;

/** True when one of these statements plainly says the place has it. */
export function confirms(must: Must, evidence: string[]): boolean {
  for (const text of evidence) {
    for (const clause of text.split(/;|(?<=[.!?])\s+/)) {
      const m = must.has.exec(clause);
      if (!m || UNSURE.test(clause) || DENIED.test(clause.slice(0, m.index))) continue;
      return true;
    }
  }
  return false;
}

/** Which must-haves the evidence for one place confirms, and which it does not. */
export function checkMusts(musts: Must[], evidence: string[]): { confirmed: string[]; unconfirmed: string[] } {
  const confirmed: string[] = [], unconfirmed: string[] = [];
  for (const m of musts) (confirms(m, evidence) ? confirmed : unconfirmed).push(m.label);
  return { confirmed, unconfirmed };
}

/**
 * Marks every candidate with what is and is not confirmed, makes each unconfirmed must-have say so in the facts, and
 * puts the places that confirm everything first (then those that confirm more), keeping the order otherwise.
 * `extra` is what else is known of a place by its id: the Places summary, a review line.
 */
export function applyMusts(candidates: Candidate[], musts: Must[], extra: (c: Candidate) => string[] = () => []): Candidate[] {
  if (musts.length === 0) return candidates;
  const marked = candidates.map((c, i) => {
    // The rate line is about money, never evidence for an amenity.
    const said = c.data.facts.filter((f) => !/^Estimated \$/.test(f));
    const { confirmed, unconfirmed } = checkMusts(musts, [...said, ...extra(c)]);
    const facts = [...c.data.facts];
    for (const m of musts.filter((x) => unconfirmed.includes(x.label))) {
      // One plain line per unconfirmed must-have, unless a fact already says it is not confirmed.
      if (said.some((f) => m.has.test(f) && UNSURE.test(f))) continue;
      const line = `${m.label.charAt(0).toUpperCase()}${m.label.slice(1)} not confirmed by the sources; check before booking`;
      const rate = facts.findIndex((f) => /^Estimated \$/.test(f));
      facts.splice(rate < 0 ? facts.length : rate, 0, line);
    }
    return { c: { ...c, data: { ...c.data, facts, confirmed, unconfirmed } }, i, n: confirmed.length };
  });
  return marked.sort((a, b) => b.n - a.n || a.i - b.i).map((x) => x.c);
}
