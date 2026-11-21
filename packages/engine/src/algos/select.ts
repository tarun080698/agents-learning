import type { OptionData, Slot, TripOption } from "@trip/protocol";

export const isDecided = (s: Slot): boolean => s.status !== "waived" && (s.status === "decided" || s.status === "locked" || s.decision !== null);

export interface Resolved { slot: Slot; option: TripOption; decided: boolean }

/**
 * The option that currently represents a slot: the decided one, else (when `allowProposed`) the proposed best_fit.
 * Waived slots and "bring your own" decisions resolve to null.
 */
export function resolveOption(slot: Slot, options: TripOption[], allowProposed: boolean): Resolved | null {
  if (slot.status === "waived") return null;
  const mine = options.filter((o) => o.slotId === slot.slotId);
  const decidedId = slot.decision?.optionId ?? null;
  if (decidedId !== null) {
    const hit = mine.find((o) => o.id === decidedId) ?? options.find((o) => o.id === decidedId);
    if (hit) return { slot, option: hit, decided: true };
  }
  if (slot.decision !== null && decidedId === null) return null; // external
  const chosen = mine.find((o) => o.status === "chosen");
  if (chosen) return { slot, option: chosen, decided: true };
  if (!allowProposed) return null;
  const bestFit = mine.find((o) => o.status === "proposed" && o.role === "best_fit");
  return bestFit ? { slot, option: bestFit, decided: false } : null;
}

export function dataOfKind<K extends OptionData["kind"]>(r: Resolved | null, kind: K): Extract<OptionData, { kind: K }> | null {
  if (!r || r.option.data.kind !== kind) return null;
  return r.option.data as Extract<OptionData, { kind: K }>;
}
