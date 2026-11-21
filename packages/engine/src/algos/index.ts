import type { Algos } from "../contracts";
import { computeBudget, defaultBudgetCap, effectiveCap, roomsFor, tripNights } from "./budget";
import { buildDossier, buildIcs, buildPacking, googleFlightsUrl, googleMapsSearchUrl, googleSearchUrl } from "./dossier";
import { defaultTravelMinutes, haversineKm } from "./geo";
import { inputsHash, stableStringify } from "./hash";
import { BRIEF_INPUT_FIELDS, previewImpact, SLOT_CHANGE_EFFECT, SLOT_INPUT_FIELDS } from "./impact";
import { fitScore, rankFlights, rankRoutes, rankStays, rankWeights } from "./rank";
import { BEST_TIME_WINDOWS, FULL_DAY_ENERGY, MEALS, PACE_ENERGY, solveDays, solveDaysWith } from "./solver";
import { applyTasteEvidence, initialTaste, MIN_DUEL_GAIN, pickDuel, traitSeparation } from "./taste";

/** Pure, deterministic algorithms: no I/O, no clock, no randomness. Same input, same output. */
export const algos: Algos = {
  rankStays,
  rankFlights,
  rankRoutes,
  initialTaste,
  applyTasteEvidence,
  pickDuel,
  solveDays,
  computeBudget,
  previewImpact,
  buildDossier,
};

export {
  // contract functions
  applyTasteEvidence, buildDossier, computeBudget, initialTaste, pickDuel, previewImpact, rankFlights, rankRoutes, rankStays, solveDays,
  // helpers
  BEST_TIME_WINDOWS, BRIEF_INPUT_FIELDS, buildIcs, buildPacking, defaultBudgetCap, defaultTravelMinutes, effectiveCap, fitScore, FULL_DAY_ENERGY,
  googleFlightsUrl, googleMapsSearchUrl, googleSearchUrl, haversineKm, inputsHash, MEALS, MIN_DUEL_GAIN, PACE_ENERGY, rankWeights,
  roomsFor, SLOT_CHANGE_EFFECT, SLOT_INPUT_FIELDS, solveDaysWith, stableStringify, traitSeparation, tripNights,
};
