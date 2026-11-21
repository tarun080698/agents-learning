"use client";

import type { Action, TripView } from "@trip/protocol";
import { createContext, useContext } from "react";
import type { ActionMeta, PendingAction } from "@/lib/optimistic";

export interface Highlight {
  optionId?: string | null;
  dayIndex?: number | null;
}

export interface StudioApi {
  view: TripView;
  fixture: boolean;
  pending: PendingAction[];
  /** Sends an action with an optimistic update; resolves false after a rollback. */
  act: (action: Action, meta?: ActionMeta) => Promise<boolean>;
  /** The card that currently owns keyboard shortcuts. */
  activeCardId: string | null;
  /** The most recently answered card: the one a plain "Undo" would take back. */
  lastAnsweredId: string | null;
  /** Points the map at an option or a day. Cards only ever set this; reading it lives with the map, so hovering does not re-render the lane. */
  setHighlight: (h: Highlight) => void;
  /** Cards that arrived after the page loaded (they animate in; restored ones do not). */
  isLive: (cardId: string) => boolean;
  /** Label to show while the engine reworks a card ("Re-ranking…"), or null. */
  busyNote: (cardId: string) => string | null;
  markBusy: (cardId: string, note: string) => void;
  scrollToSlot: (slotId: string) => void;
  /** Opens the booking list (attach a confirmation, mark as booked). */
  openBookings: () => void;
}

const Ctx = createContext<StudioApi | null>(null);
export const StudioProvider = Ctx.Provider;

export function useStudio(): StudioApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("useStudio must be used inside the Studio");
  return v;
}
