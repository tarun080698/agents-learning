import { TRAITS } from "@trip/protocol";
import type { TasteProfile, Trait } from "@trip/protocol";
import type { Algos } from "../contracts";

export const TASTE_PRIOR = { mean: 0.5, uncertainty: 0.6 } as const;
/** Each piece of evidence multiplies the trait's uncertainty by this factor. */
export const EVIDENCE_SHRINK = 0.6;
export const MIN_UNCERTAINTY = 0.05;
/** A duel below this information gain is not worth a question. */
export const MIN_DUEL_GAIN = 0.08;

const MEMORY_UNCERTAINTY = 0.3;
const TRAIT_SET: ReadonlySet<string> = new Set(TRAITS);
const isTrait = (s: string): s is Trait => TRAIT_SET.has(s);
const clamp01 = (n: number): number => Math.max(0, Math.min(1, n));
const round = (n: number): number => Math.round(n * 1e6) / 1e6;

/** Memory keys with a fixed meaning. A truthy value applies the trait mean; `false` is ignored. */
export const KNOWN_MEMORY_TRAITS: Readonly<Record<string, { trait: Trait; mean: number }>> = {
  "stay.walkable": { trait: "walkability", mean: 0.85 },
  "stay.central": { trait: "walkability", mean: 0.8 },
  "stay.luxury": { trait: "comfort", mean: 0.9 },
  "stay.boutique": { trait: "comfort", mean: 0.7 },
  "stay.basic": { trait: "comfort", mean: 0.2 },
  "stay.beachfront": { trait: "beach", mean: 0.85 },
  "pace.relaxed": { trait: "pace", mean: 0.2 },
  "pace.slow": { trait: "pace", mean: 0.2 },
  "pace.packed": { trait: "pace", mean: 0.85 },
  "budget.frugal": { trait: "budget", mean: 0.2 },
  "budget.splurge": { trait: "budget", mean: 0.85 },
  "food.adventurous": { trait: "food_adventure", mean: 0.85 },
  "food.street": { trait: "food_adventure", mean: 0.85 },
  "food.safe": { trait: "food_adventure", mean: 0.2 },
  "avoid.crowds": { trait: "crowds", mean: 0.15 },
  "mornings.early": { trait: "early_bird", mean: 0.85 },
  "mornings.slow": { trait: "early_bird", mean: 0.15 },
  "likes.beach": { trait: "beach", mean: 0.85 },
  "likes.nature": { trait: "nature", mean: 0.85 },
  "likes.culture": { trait: "culture", mean: 0.85 },
  "likes.nightlife": { trait: "nightlife", mean: 0.85 },
  "likes.offbeat": { trait: "novelty", mean: 0.85 },
};

const LEVEL_WORDS: Readonly<Record<string, number>> = {
  low: 0.15, none: 0.1, no: 0.15, false: 0.15, medium: 0.5, mid: 0.5, moderate: 0.5, high: 0.85, yes: 0.85, true: 0.85, must: 0.95,
  relaxed: 0.2, slow: 0.2, packed: 0.85, fast: 0.85, frugal: 0.2, budget: 0.2, splurge: 0.85, luxury: 0.9,
};

interface Signal { trait: Trait; mean: number; uncertainty: number }

function valueToMean(value: unknown): { mean: number; uncertainty: number } | null {
  if (typeof value === "number" && Number.isFinite(value)) return { mean: clamp01(value), uncertainty: MEMORY_UNCERTAINTY };
  if (typeof value === "boolean") return { mean: value ? 0.85 : 0.15, uncertainty: MEMORY_UNCERTAINTY };
  if (typeof value === "string") {
    const word = LEVEL_WORDS[value.trim().toLowerCase()];
    if (word !== undefined) return { mean: word, uncertainty: MEMORY_UNCERTAINTY };
    const n = Number(value);
    return value.trim() !== "" && Number.isFinite(n) ? { mean: clamp01(n), uncertainty: MEMORY_UNCERTAINTY } : null;
  }
  if (value !== null && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    if (typeof rec.mean === "number" && Number.isFinite(rec.mean)) {
      const u = typeof rec.uncertainty === "number" && Number.isFinite(rec.uncertainty) ? clamp01(rec.uncertainty) : MEMORY_UNCERTAINTY;
      return { mean: clamp01(rec.mean), uncertainty: Math.max(MIN_UNCERTAINTY, u) };
    }
  }
  return null;
}

function memorySignal(key: string, value: unknown): Signal | null {
  const k = key.trim();
  if (k.startsWith("taste.")) {
    const name = k.slice("taste.".length);
    if (!isTrait(name)) return null;
    const v = valueToMean(value);
    return v ? { trait: name, ...v } : null;
  }
  const known = KNOWN_MEMORY_TRAITS[k];
  if (known) {
    if (value === false || value === null || value === undefined) return null;
    return { trait: known.trait, mean: known.mean, uncertainty: MEMORY_UNCERTAINTY };
  }
  // "pace": "relaxed", "budget.level": "high"
  if (k === "pace" || k === "budget.level") {
    const v = valueToMean(value);
    return v ? { trait: k === "pace" ? "pace" : "budget", ...v } : null;
  }
  return null; // "diet", names, home airport... are not taste
}

/** All 12 traits at the prior; remembered preferences move the mean and tighten the uncertainty. */
export const initialTaste: Algos["initialTaste"] = (memories) => {
  const traits = {} as TasteProfile["traits"];
  for (const t of TRAITS) traits[t] = { mean: TASTE_PRIOR.mean, uncertainty: TASTE_PRIOR.uncertainty };

  // Order-independent: process by key so the same set of memories always yields the same profile.
  const ordered = memories
    .map((m, i) => ({ m, i }))
    .sort((a, b) => (a.m.key < b.m.key ? -1 : a.m.key > b.m.key ? 1 : a.i - b.i));
  const hits = new Map<Trait, number>();
  for (const { m } of ordered) {
    const s = memorySignal(m.key, m.value);
    if (!s) continue;
    const n = hits.get(s.trait) ?? 0;
    const cur = traits[s.trait];
    traits[s.trait] = n === 0
      ? { mean: round(s.mean), uncertainty: round(s.uncertainty) }
      : { mean: round((cur.mean * n + s.mean) / (n + 1)), uncertainty: round(Math.max(MIN_UNCERTAINTY, Math.min(cur.uncertainty, s.uncertainty) * 0.85)) };
    hits.set(s.trait, n + 1);
  }
  return { traits, evidence: [] };
};

/** Pure update: shifts the mean by delta (clamped to 0..1), shrinks uncertainty, appends the evidence. */
export const applyTasteEvidence: Algos["applyTasteEvidence"] = (p, e) => {
  const cur = p.traits[e.trait] ?? TASTE_PRIOR;
  const next = {
    mean: round(clamp01(cur.mean + e.delta)),
    uncertainty: round(Math.max(MIN_UNCERTAINTY, cur.uncertainty * EVIDENCE_SHRINK)),
  };
  return {
    traits: { ...p.traits, [e.trait]: next },
    evidence: [...p.evidence, { seq: e.seq, trait: e.trait, delta: e.delta, why: e.why }],
  };
};

/** Normalized variance (0..1) of one trait across candidates; a candidate that does not tag the trait counts as neutral 0.5. */
export function traitSeparation(trait: Trait, candidateTags: Partial<Record<Trait, number>>[]): number {
  if (candidateTags.length === 0) return 1;
  const xs = candidateTags.map((c) => c[trait] ?? 0.5);
  const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
  const variance = xs.reduce((s, x) => s + (x - mean) ** 2, 0) / xs.length;
  return Math.min(1, variance / 0.25); // 0.25 = largest possible variance of values in 0..1
}

/** Next duel by information gain = uncertainty x separation. Ties: order of the bank. */
export const pickDuel: Algos["pickDuel"] = ({ taste, bank, asked, candidateTags }) => {
  const askedSet = new Set<Trait>(asked);
  const useCandidates = candidateTags !== undefined && candidateTags.length > 0;
  let best: { index: number; gain: number } | null = null;
  bank.forEach((duel, index) => {
    if (askedSet.has(duel.trait)) return;
    const uncertainty = (taste.traits[duel.trait] ?? TASTE_PRIOR).uncertainty;
    const separation = useCandidates ? traitSeparation(duel.trait, candidateTags) : 1;
    const gain = Math.round(uncertainty * separation * 1e4) / 1e4;
    if (!best || gain > best.gain) best = { index, gain };
  });
  const picked = best as { index: number; gain: number } | null;
  if (!picked || picked.gain < MIN_DUEL_GAIN) return null;
  const duel = bank[picked.index];
  return duel ? { ...duel, infoGain: picked.gain } : null;
};
