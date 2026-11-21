import type { Slot, SlotKind } from "@trip/protocol";
import type { Algos } from "../contracts";
import { isDecided } from "./select";

/**
 * Which top-level Brief fields each slot kind was researched with.
 *  - `reopen`:  a change invalidates the decision; the slot goes back to research and the user chooses again.
 *  - `recheck`: a change may still be fine; the slot is re-validated quietly and reopens only if it no longer holds.
 * Fields not listed for a kind leave it untouched (e.g. a budget change never reopens anything).
 */
export const SLOT_INPUT_FIELDS: Readonly<Record<SlotKind, { reopen: readonly string[]; recheck: readonly string[] }>> = {
  brief: { reopen: [], recheck: [] },
  route: { reopen: ["destination", "nights"], recheck: [] },
  flights: { reopen: ["destination", "origin", "dates", "nights", "travelers"], recheck: ["budget"] },
  stay: { reopen: ["destination", "dates", "nights", "travelers"], recheck: ["budget"] },
  days: { reopen: ["destination"], recheck: ["dates", "nights", "pace", "interests", "hard"] },
  dining: { reopen: ["destination"], recheck: ["hard"] },
  logistics: { reopen: ["destination"], recheck: ["dates", "nights", "passportCountry"] },
  review: { reopen: ["destination"], recheck: [] },
};

/** Every brief field that can affect a slot. Used when a brief change arrives without a field list. */
export const BRIEF_INPUT_FIELDS: readonly string[] = [
  ...new Set(Object.values(SLOT_INPUT_FIELDS).flatMap((v) => [...v.reopen, ...v.recheck])),
].sort();

/**
 * When a decided slot of this kind changes, what happens to the slots that depend on it (directly or transitively).
 * Only a new route invalidates downstream decisions; a new flight or stay just needs the plan re-validated.
 */
export const SLOT_CHANGE_EFFECT: Readonly<Record<SlotKind, "reopen" | "recheck">> = {
  brief: "recheck",
  route: "reopen",
  flights: "recheck",
  stay: "recheck",
  days: "recheck",
  dining: "recheck",
  logistics: "recheck",
  review: "recheck",
};

type Effect = "reopen" | "recheck" | "keep";

/** "dates.start" -> "dates", "budget.cap" -> "budget" */
const topLevel = (field: string): string => field.trim().split(/[.[]/)[0] ?? field;

/** slotId -> every slot that depends on it, directly or through other slots. */
function dependents(slots: Slot[], rootId: string): Set<string> {
  const out = new Set<string>();
  const queue = [rootId];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (cur === undefined) break;
    for (const s of slots) {
      if (out.has(s.slotId) || s.slotId === rootId || !s.dependsOn.includes(cur)) continue;
      out.add(s.slotId);
      queue.push(s.slotId);
    }
  }
  return out;
}

function kindOfId(slotId: string): SlotKind | null {
  const head = slotId.split(":")[0] ?? slotId;
  return head in SLOT_INPUT_FIELDS ? (head as SlotKind) : null;
}

/**
 * Labels of decided slots that a change would reopen, quietly re-check, or keep.
 * Only decided/locked slots are listed: an undecided slot has nothing to lose, its research simply re-runs.
 * The changed slot itself and the brief are never listed.
 */
export const previewImpact: Algos["previewImpact"] = ({ slots, changed }) => {
  const changedSlot = slots.find((s) => s.slotId === changed.slotId);
  const changedKind: SlotKind | null = changedSlot?.kind ?? kindOfId(changed.slotId);
  const effects = new Map<string, Effect>();

  if (changedKind === "brief") {
    const fields = new Set((changed.fields && changed.fields.length > 0 ? changed.fields : BRIEF_INPUT_FIELDS).map(topLevel));
    const hits = (list: readonly string[]): boolean => list.some((f) => fields.has(f));
    for (const s of slots) {
      const deps = SLOT_INPUT_FIELDS[s.kind];
      effects.set(s.slotId, hits(deps.reopen) ? "reopen" : hits(deps.recheck) ? "recheck" : "keep");
    }
    // Anything downstream of a reopened slot was built on it, so it is at least re-checked.
    for (const s of slots) {
      if (effects.get(s.slotId) !== "reopen") continue;
      for (const id of dependents(slots, s.slotId)) if (effects.get(id) === "keep") effects.set(id, "recheck");
    }
  } else {
    const effect = changedKind ? SLOT_CHANGE_EFFECT[changedKind] : "recheck";
    const downstream = dependents(slots, changed.slotId);
    for (const s of slots) {
      if (!downstream.has(s.slotId)) effects.set(s.slotId, "keep");
      else effects.set(s.slotId, effect === "reopen" && s.kind !== "review" ? "reopen" : "recheck");
    }
  }

  const reopens: string[] = [];
  const rechecks: string[] = [];
  const keeps: string[] = [];
  for (const s of slots) {
    if (s.slotId === changed.slotId || s.kind === "brief" || !isDecided(s)) continue;
    const e = effects.get(s.slotId) ?? "keep";
    (e === "reopen" ? reopens : e === "recheck" ? rechecks : keeps).push(s.label);
  }
  return { reopens, rechecks, keeps };
};
