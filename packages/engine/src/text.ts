import type { OptionData, Scores, TasteProfile, Trait } from "@trip/protocol";

export const money = (n: number, currency = "USD"): string => {
  const v = Math.round(n).toLocaleString("en-US");
  return currency === "USD" ? `$${v}` : `${v} ${currency}`;
};

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** Trims trailing punctuation so a fragment can be embedded in a sentence. */
export const frag = (t: string | null | undefined): string => (t ?? "").trim().replace(/[.!\s]+$/, "");
export const lowerFirst = (t: string): string => (t.length > 1 && /^[A-Z][a-z]/.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t);

/** A fragment as a full sentence: capitalised, one closing period. */
export const sentence = (t: string | null | undefined): string => {
  const f = frag(t);
  return f ? `${f.charAt(0).toUpperCase()}${f.slice(1)}.` : "";
};

/** Concierge rule: at most two sentences. Splits only where a sentence really ends (not inside "4.7" or "$1,120"). */
export function twoSentences(text: string): string {
  const parts = text.trim().split(/(?<=[.!?])\s+(?=[A-Z0-9"“(])/);
  return parts.length <= 2 ? text.trim() : parts.slice(0, 2).join(" ").trim();
}

const TRAIT_WORDS: Record<Trait, [low: string, high: string]> = {
  pace: ["a slow pace", "full days"],
  budget: ["keeping costs down", "a splurge"],
  comfort: ["simple stays", "extra comfort"],
  food_adventure: ["familiar food", "adventurous food"],
  culture: ["light sightseeing", "deep culture"],
  nature: ["city life", "nature"],
  beach: ["skipping the beach", "beach time"],
  nightlife: ["quiet nights", "lively nights"],
  crowds: ["avoiding crowds", "busy, popular spots"],
  early_bird: ["slow mornings", "early starts"],
  walkability: ["not needing to walk everywhere", "walkable places"],
  novelty: ["the classics", "offbeat finds"],
};

/** The taste trait an option expresses most strongly in the direction the traveler leans. */
export function tasteHook(tags: Partial<Record<Trait, number>> | undefined, taste: TasteProfile): string | null {
  if (!tags) return null;
  let best: { trait: Trait; high: boolean; strength: number } | null = null;
  for (const [k, tag] of Object.entries(tags) as [Trait, number][]) {
    const tv = taste.traits[k];
    if (!tv || typeof tag !== "number") continue;
    const lean = tv.mean - 0.5;
    const expr = tag - 0.5;
    if (Math.abs(lean) < 0.12 || Math.abs(expr) < 0.15 || Math.sign(lean) !== Math.sign(expr)) continue;
    const strength = Math.abs(lean) * Math.abs(expr) * (1 - tv.uncertainty * 0.5);
    if (!best || strength > best.strength) best = { trait: k, high: lean > 0, strength };
  }
  if (!best) return null;
  const words = TRAIT_WORDS[best.trait];
  return best.high ? words[1] : words[0];
}

const hhmm = (local: string | null): string | null => {
  const m = local?.match(/T(\d{2}:\d{2})/);
  return m?.[1] ?? null;
};

/** One line tied to real numbers (and taste when it lines up). Built in code; no model call. */
export function becauseFor(data: OptionData, taste: TasteProfile): string {
  switch (data.kind) {
    case "stay": {
      const bits: string[] = [];
      // In a city too big to walk across, minutes on foot to "the centre" say nothing: the area does.
      if (data.walkMinToCenter != null && data.walkMinToCenter <= 40) bits.push(`${Math.round(data.walkMinToCenter)}-min walk to the center`);
      else if (data.area) bits.push(`in ${data.area}`);
      if (data.rating != null) bits.push(`rated ${data.rating}${data.reviewCount ? ` by ${data.reviewCount.toLocaleString("en-US")} guests` : ""}`);
      bits.push(`${money(data.price.amount, data.price.currency)} a night`);
      const hook = tasteHook(data.traitTags, taste);
      return hook ? `${bits.join(", ")}; fits your lean toward ${hook}` : bits.join(", ");
    }
    case "flights": {
      const bits: string[] = [];
      const lands = hhmm(data.outbound.arriveLocal);
      const dep = data.outbound.departLocal?.slice(0, 10);
      const arr = data.outbound.arriveLocal?.slice(0, 10);
      if (dep && arr && dep < arr) {
        const nightsBefore = Math.round((Date.parse(`${arr}T00:00:00Z`) - Date.parse(`${dep}T00:00:00Z`)) / 86_400_000);
        bits.push(nightsBefore === 1 ? `leaves the day before at ${hhmm(data.outbound.departLocal) ?? "night"}` : `leaves ${nightsBefore} days before`);
      }
      if (lands) {
        const hour = Number(lands.slice(0, 2));
        bits.push(hour < 12 ? `lands ${lands}, so day one isn't lost` : hour >= 20 ? `lands ${lands}, so day one is mostly travel` : `lands ${lands}`);
      } else bits.push(data.summary);
      if (data.outbound.stops === 0 && data.inbound.stops === 0) bits.push("nonstop both ways");
      bits.push(`${money(data.price.amount, data.price.currency)} total`);
      return bits.join(", ");
    }
    case "route": {
      const shape = data.bases.map((b) => `${b.name} ${b.nights}N`).join(" + ");
      const hook = tasteHook(data.traitTags, taste);
      const tail = hook ? `fits your lean toward ${hook}` : lowerFirst(frag(data.seasonNote));
      return tail ? `${shape}; ${tail}` : shape;
    }
    default:
      return "";
  }
}

export function scoreLine(scores: Scores | null): string {
  if (!scores) return "";
  const pct = (v: number): number => Math.round(Math.max(0, Math.min(1, v)) * 100);
  return `fit ${pct(scores.fit)}, value ${pct(scores.value)}, logistics ${pct(scores.logistics)}, quality ${pct(scores.quality)}`;
}
