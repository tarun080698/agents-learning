import type { AgentId } from "@trip/protocol";
import { AIRPORTS, distanceKm } from "./airports";
import { curatorIn, criticIn, discoveryIn, flightScoutIn, foodScoutIn, logisticsIn, packFor, stayScoutIn, strategistIn } from "./context";
import { budgetAskOpen } from "./brief";
import { raiseFindClashes, startCompose } from "./days";
import { cancelTasks, emitCard, isActive, isDecided, isExternal, isLocked, isSettled } from "./ops";
import { finishReview } from "./results";
import { assumedReviewHash, chosenOption, curatorKey, daysBasis, daysOf, discoveryKey, expectedHash, kindOf, routeDecided, staySlotId, workingRoute, STAY } from "./slots";
import type { SlotRec, TripState } from "./state";
import { ensureTask, taskKey } from "./tasks";

/** A slot needs (re)research when it is empty, or stale and not yet re-checked against its current inputs. */
function needsResearch(s: TripState, slot: SlotRec): string | null {
  if (slot.status === "waived" || isExternal(slot)) return null;
  const expected = expectedHash(s, slot.slotId);
  if (!expected) return null;
  if (slot.status === "empty") return expected;
  if (slot.status === "stale" && slot.inputsHash !== expected) return expected;
  // Self-heal: research that lost its task (cancelled elsewhere) is issued again for the same inputs.
  if (slot.status === "researching" && slot.kind !== "days" && slot.inputsHash === expected && !s.tasks.some((t) => t.slotId === slot.slotId && isActive(t))) return expected;
  return null;
}

function research(s: TripState, slot: SlotRec, agent: AgentId, hash: string, input: unknown): void {
  const prevHash = slot.inputsHash;
  const prevStatus = slot.status;
  slot.inputsHash = hash;
  if (slot.status === "empty") slot.status = "researching";
  const r = ensureTask(s, { agent, slotId: slot.slotId, hash, input, speculative: slot.speculative });
  if (r === "skipped") { slot.inputsHash = prevHash; slot.status = prevStatus; }
}

/** Code-computed heads-up: a short stay very far from home loses about a day each way. */
function longHaulNotice(s: TripState): void {
  if (s.meta.notices.includes("long_haul")) return;
  const brief = s.trip.brief;
  if (!isSettled(s.slot("brief")) || brief.nights == null || brief.nights > 5 || isDecided(s.slot("flights"))) return;
  const origin = brief.origin?.airport ? AIRPORTS[brief.origin.airport] : undefined;
  if (!origin) return;
  const R = workingRoute(s);
  const pack = packFor(brief);
  const dest = R ? AIRPORTS[R.data.entryAirport] ?? R.data.bases[0] : pack?.airports[0] ?? pack?.bases[0];
  if (!dest || distanceKm(origin, dest) <= 6000) return;
  const n = brief.nights;
  const from = brief.origin?.airport ?? brief.origin?.city ?? "home";
  const to = brief.destination?.country ?? brief.destination?.query ?? "there";
  s.meta.notices.push("long_haul");
  emitCard(
    s,
    {
      type: "notice", severity: "info", title: "Heads up",
      detail: `From ${from}, ${to} is about a day of travel each way; ${n} nights there means ~${n + 3} days away.`,
      choices: [{ value: "keep", label: `Keep ${n} nights` }, { value: "extend", label: `Make it ${n + 2} nights` }],
    },
    { meta: { key: "long_haul", defaultChoice: "keep", actions: { extend: { type: "edit_brief", patch: { nights: n + 2 }, confirmed: false } } }, score: { urgency: 0.6 } },
  );
  s.event("notice.created", { key: "long_haul", nights: n });
}

/**
 * Next-best-action planner. Looks at the graph and makes sure the right research exists, including speculative
 * work for the most likely path. Idempotent: running it twice creates nothing new.
 */
export function plan(s: TripState): void {
  if (!s.meta.intakeDone || isLocked(s)) return;
  const briefOk = isSettled(s.slot("brief"));
  longHaulNotice(s);

  const route = s.slot("route");
  if (route) {
    const h = needsResearch(s, route);
    if (h) research(s, route, "strategist", h, strategistIn(s));
  }
  const R = workingRoute(s);
  if (!R) return;
  // A dated find the chosen journey leaves no room for is put to the traveler as soon as both are known.
  raiseFindClashes(s);
  const days = s.slot("days");
  const daysOpen = !!days && days.status !== "waived" && !isExternal(days);
  // `speculation.enabled` off: nothing is researched for a path the traveler has not chosen yet. Slower, cheaper.
  const speculate = s.flags["speculation.enabled"];

  // Experiences do not need dates: the curator starts as soon as a route is likely.
  if (days && daysOpen && (speculate || routeDecided(s))) {
    const key = curatorKey(s, R.data);
    if (s.meta.activities?.key !== key) {
      const r = ensureTask(s, { agent: "experience_curator", slotId: "days", hash: key, input: curatorIn(s, R.data), speculative: days.speculative });
      if (days.status === "empty" && r !== "skipped") days.status = "researching";
    }
  }
  if (!briefOk) return;

  // While the optional budget question is on the table, searches that are priced by it (flights, stays) wait for the
  // answer or the skip instead of being started and then redone. Everything else carries on.
  const awaitingBudget = budgetAskOpen(s);
  for (const slotId of ["flights", ...R.data.bases.map((b) => staySlotId(b.id)), "logistics"]) {
    const slot = s.slot(slotId);
    if (!slot || (slot.speculative && !speculate)) continue;
    if (awaitingBudget && slot.kind !== "logistics") continue;
    const h = needsResearch(s, slot);
    if (!h) continue;
    const kind = kindOf(slotId);
    if (kind === "flights") research(s, slot, "flight_scout", h, flightScoutIn(s, R.data));
    else if (kind === "logistics") research(s, slot, "logistics_officer", h, logisticsIn(s, R.data));
    else {
      const input = stayScoutIn(s, R.data, slotId.slice(STAY.length));
      if (input) research(s, slot, "stay_scout", h, input);
    }
  }

  // Timely finds for this route and these dates; only useful while the days can still be shaped around them.
  if (daysOpen && !isDecided(days) && !s.meta.flags.express && s.flags["discoveries.enabled"] && (speculate || routeDecided(s))) {
    const key = discoveryKey(s, R.data);
    if (s.meta.discovery.key !== key) {
      s.meta.discovery = { ...s.meta.discovery, key, pool: [], shown: [] };
      ensureTask(s, { agent: "discovery_scout", slotId: null, hash: key, input: discoveryIn(s, R.data), speculative: !isDecided(s.slot("route")) });
    }
  }

  // Days: solver + Composer as soon as every stay has a likely pick (speculative until they are decided).
  if (days && daysOpen && (days.status === "empty" || days.status === "researching" || days.status === "stale")) {
    const h = expectedHash(s, "days");
    const upstream = s.slots.filter((x) => x.kind === "stay" || x.kind === "flights");
    const upstreamBusy = upstream.some((x) => x.status === "stale" || x.status === "researching");
    // A decided plan is only re-checked once the traveler has settled what changed under it (no guessing twice).
    const awaitingChoice = days.status === "stale" && upstream.some((x) => x.status === "options_ready");
    if (h && days.inputsHash !== h && !upstreamBusy && !awaitingChoice && (speculate || !days.speculative)) startCompose(s, h);
  }

  const dining = s.slot("dining");
  if (dining && (speculate || !dining.speculative)) {
    const h = needsResearch(s, dining);
    if (h) research(s, dining, "food_scout", h, foodScoutIn(s, R.data, daysOf(daysBasis(s))));
  }

  const review = s.slot("review");
  if (review) {
    const h = needsResearch(s, review);
    // The last wait of the journey is the final check. Once the days are decided and only the dining list and the
    // before-you-go list are still on offer, it starts for the plan as it will be if they are accepted as they are.
    // Accepting them then finds the result already there; changing anything simply runs the check again.
    const critic = s.flags["critic.final_review"];
    const assumed = critic && speculate && !h && review.status === "empty" && isDecided(days) ? assumedReviewHash(s) : null;
    const spec = s.meta.reviewSpec ?? null;
    if (spec && spec !== (h ?? assumed) && (h !== null || review.status === "empty")) {
      // What the early check assumed no longer holds: stop it rather than pay for an answer nobody will read.
      cancelTasks(s, (t) => t.agent === "critic" && t.key === taskKey("critic", "review", spec));
      s.meta.reviewSpec = null;
    }
    if (h && !critic) {
      // `critic.final_review` off: the review card comes from the code checks alone (budget), with no model call.
      review.inputsHash = h;
      finishReview(s, review, []);
    } else if (h) research(s, review, "critic", h, criticIn(s, R.data, "final", daysOf(chosenOption(s, "days"))));
    else if (assumed && s.meta.reviewSpec !== assumed) {
      s.meta.reviewSpec = assumed;
      ensureTask(s, { agent: "critic", slotId: "review", hash: assumed, input: criticIn(s, R.data, "final", daysOf(chosenOption(s, "days")), true), speculative: true });
    }
  }
}
