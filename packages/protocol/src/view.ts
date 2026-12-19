import { z } from "zod";
import { Card } from "./cards";
import { Bookable, BookingRecord, Brief, BudgetSummary, Slot, TasteProfile, TripOption, TripStatus, TripUpdate, UnmetChange, Way } from "./domain";

/** One read model for the Studio. GET /api/trips/:id/view returns this; the client refetches on realtime pings. */
export const MapFeature = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pin"), id: z.string(), role: z.enum(["base", "stay", "activity", "dining", "airport", "candidate"]), label: z.string(), lat: z.number(), lng: z.number(), dayIndex: z.number().int().nullable().default(null), optionId: z.string().nullable().default(null) }),
  z.object({ kind: z.literal("path"), id: z.string(), role: z.enum(["day", "transfer", "flight"]), dayIndex: z.number().int().nullable().default(null), points: z.array(z.object({ lat: z.number(), lng: z.number() })) }),
]);
export type MapFeature = z.infer<typeof MapFeature>;

export const CrewStatus = z.object({ id: z.string(), state: z.enum(["idle", "working", "done", "failed"]), note: z.string().nullable() });
export type CrewStatus = z.infer<typeof CrewStatus>;

export const TripView = z.object({
  trip: z.object({
    id: z.string(), title: z.string(), status: TripStatus, version: z.number().int(), amending: z.boolean(),
    brief: Brief, shareToken: z.string().nullable(), lastSeq: z.number(), createdAt: z.string(),
  }),
  slots: z.array(Slot),
  feed: z.array(Card), // shown + answered cards, oldest first
  options: z.record(z.string(), TripOption), // every option referenced by the feed or a decision, by id
  crew: z.array(CrewStatus),
  budget: BudgetSummary,
  taste: TasteProfile,
  map: z.array(MapFeature),
  progress: z.object({ required: z.number().int(), decided: z.number().int(), estSecondsLeft: z.number().int().nullable() }),
  mock: z.boolean(),
  /** Optional: how the traveler gets there and back, as every part of the plan reads it. */
  way: Way.optional(),
  /** Optional: changes asked of the day plan that could not be made and are not yet acknowledged. */
  unmet: z.array(UnmetChange).optional(),
  /* ---- after the plan (all optional) ---- */
  bookings: z.array(BookingRecord).optional(),
  bookables: z.array(Bookable).optional(),
  bookingProgress: z.object({ booked: z.number().int(), total: z.number().int() }).optional(),
  /** A confirmation is being read right now. */
  bookingPending: z.boolean().optional(),
  updates: z.array(TripUpdate).optional(), // newest first
  monitor: z.object({ enabled: z.boolean(), lastCheckedAt: z.string().nullable() }).optional(),
  debrief: z.object({ available: z.boolean(), done: z.boolean() }).optional(),
  /** Optional: the trip this one was copied from (its public link and title). */
  lineage: z.object({ shareToken: z.string(), title: z.string() }).nullable().optional(),
});
export type TripView = z.infer<typeof TripView>;

export const TripSummary = z.object({
  id: z.string(), title: z.string(), status: TripStatus, version: z.number().int(),
  dates: z.object({ start: z.string().nullable(), end: z.string().nullable() }),
  progress: z.object({ required: z.number().int(), decided: z.number().int() }),
  nextAction: z.string().nullable(), updatedAt: z.string(),
  booking: z.object({ booked: z.number().int(), total: z.number().int() }).optional(),
});
export type TripSummary = z.infer<typeof TripSummary>;

/** Dossier = everything the locked-trip page and the public share page render. Built in code from the ledger. */
export const Dossier = z.object({
  tripId: z.string(), title: z.string(), version: z.number().int(), lockedAt: z.string().nullable(),
  brief: Brief, route: z.unknown(), flights: z.unknown().nullable(), stays: z.array(z.unknown()),
  days: z.array(z.unknown()), dining: z.array(z.unknown()), logistics: z.array(z.unknown()),
  budget: BudgetSummary, bookingLinks: z.array(z.object({ slotId: z.string(), label: z.string(), url: z.string(), deadline: z.string().nullable() })),
  packing: z.array(z.string()), taxiSheet: z.array(z.object({ name: z.string(), address: z.string(), localAddress: z.string().nullable() })),
  ics: z.string(), // iCalendar text
  /** Optional: how the traveler gets there and back. */
  way: Way.optional(),
  /* ---- after the plan (all optional). On the public share page confirmation codes and names are removed. ---- */
  status: TripStatus.optional(),
  bookings: z.array(BookingRecord).optional(),
  bookables: z.array(Bookable).optional(),
  bookingProgress: z.object({ booked: z.number().int(), total: z.number().int() }).optional(),
  updates: z.array(TripUpdate).optional(),
  monitor: z.object({ enabled: z.boolean(), lastCheckedAt: z.string().nullable() }).optional(),
  debrief: z.object({ available: z.boolean(), done: z.boolean() }).optional(),
});
export type Dossier = z.infer<typeof Dossier>;
export type { TasteProfile };
