import { z } from "zod";

/* ------------------------------------------------------------------ */
/* Shared primitives                                                    */
/* ------------------------------------------------------------------ */

export const Source = z.object({
  url: z.string(),
  title: z.string(),
  retrievedAt: z.string(), // ISO
});
export type Source = z.infer<typeof Source>;

export const Price = z.object({
  amount: z.number(),
  currency: z.string().default("USD"),
  basis: z.enum(["total", "per_night", "per_person"]),
  freshness: z.enum(["live", "recent", "estimate"]),
  checkedAt: z.string(),
});
export type Price = z.infer<typeof Price>;

export const LatLng = z.object({ lat: z.number(), lng: z.number() });
export type LatLng = z.infer<typeof LatLng>;

/* ------------------------------------------------------------------ */
/* Brief                                                                */
/* ------------------------------------------------------------------ */

export const Assumption = z.object({
  field: z.string(), // e.g. "travelers", "origin", "budget", "pace"
  label: z.string(), // chip text, e.g. "Solo", "From JFK"
  confidence: z.number().min(0).max(1),
  source: z.enum(["stated", "memory", "default", "inferred"]),
});
export type Assumption = z.infer<typeof Assumption>;

export const Brief = z.object({
  rawPrompt: z.string().default(""),
  destination: z.object({ query: z.string(), country: z.string().nullable().default(null), packId: z.string().nullable().default(null) }).nullable().default(null),
  origin: z.object({ city: z.string().nullable().default(null), airport: z.string().nullable().default(null) }).nullable().default(null),
  dates: z.object({ start: z.string().nullable().default(null), end: z.string().nullable().default(null), hint: z.string().nullable().default(null) }).default({ start: null, end: null, hint: null }),
  nights: z.number().int().nullable().default(null),
  travelers: z.object({ adults: z.number().int().default(1), children: z.number().int().default(0) }).default({ adults: 1, children: 0 }),
  budget: z.object({ level: z.enum(["low", "mid", "high"]).default("mid"), cap: z.number().nullable().default(null), currency: z.string().default("USD"), /** Optional: the traveler's home currency (ISO 4217) for display; amounts stay in `currency`. */ displayCurrency: z.string().nullable().optional() }).default({ level: "mid", cap: null, currency: "USD" }),
  pace: z.enum(["relaxed", "moderate", "packed"]).nullable().default(null),
  interests: z.array(z.string()).default([]),
  hard: z.object({
    dietary: z.array(z.string()).default([]),
    accessibility: z.array(z.string()).default([]),
    avoid: z.array(z.string()).default([]),
    mustDo: z.array(z.string()).default([]),
  }).default({ dietary: [], accessibility: [], avoid: [], mustDo: [] }),
  passportCountry: z.string().nullable().default(null),
  assumptions: z.array(Assumption).default([]),
});
export type Brief = z.infer<typeof Brief>;
export const emptyBrief = (): Brief => Brief.parse({});

/** Fields that must be known before research can start. */
export const Blocker = z.enum(["destination", "dates", "origin", "nights"]);
export type Blocker = z.infer<typeof Blocker>;

/* ------------------------------------------------------------------ */
/* Taste                                                                */
/* ------------------------------------------------------------------ */

export const TRAITS = [
  "pace", // 0 slow .. 1 packed
  "budget", // 0 frugal .. 1 splurge
  "comfort", // 0 basic .. 1 plush
  "food_adventure", // 0 safe .. 1 street food / adventurous
  "culture", // 0 light .. 1 deep
  "nature", // 0 city .. 1 nature
  "beach", // 0 none .. 1 beach-first
  "nightlife", // 0 quiet .. 1 lively
  "crowds", // 0 avoids crowds .. 1 fine with crowds
  "early_bird", // 0 slow mornings .. 1 sunrise starts
  "walkability", // 0 doesn't matter .. 1 must be walkable
  "novelty", // 0 classics .. 1 offbeat
] as const;
export const Trait = z.enum(TRAITS);
export type Trait = z.infer<typeof Trait>;

export const TraitValue = z.object({ mean: z.number().min(0).max(1), uncertainty: z.number().min(0).max(1) });
export const TasteProfile = z.object({
  traits: z.record(Trait, TraitValue),
  evidence: z.array(z.object({ seq: z.number(), trait: Trait, delta: z.number(), why: z.string() })).default([]),
});
export type TasteProfile = z.infer<typeof TasteProfile>;

/** Feature vector an option exposes to the ranker: trait -> 0..1 (how strongly the option expresses the trait's high end). */
export const TraitTags = z.partialRecord(Trait, z.number().min(0).max(1)).default({});
export type TraitTags = z.infer<typeof TraitTags>;

/* ------------------------------------------------------------------ */
/* Slots                                                                */
/* ------------------------------------------------------------------ */

export const SlotKind = z.enum(["brief", "route", "flights", "stay", "days", "dining", "logistics", "review"]);
export type SlotKind = z.infer<typeof SlotKind>;

export const SlotStatus = z.enum(["empty", "researching", "options_ready", "decided", "locked", "stale", "failed", "waived"]);
export type SlotStatus = z.infer<typeof SlotStatus>;

export const SlotDecision = z.object({
  optionId: z.string().nullable().default(null),
  by: z.enum(["user", "delegated", "express", "external"]),
  reason: z.string().nullable().default(null),
  external: z.record(z.string(), z.unknown()).nullable().default(null), // "bring your own" booking details
  at: z.string(),
});
export type SlotDecision = z.infer<typeof SlotDecision>;

export const Slot = z.object({
  slotId: z.string(), // "brief" | "route" | "flights" | "stay:<baseId>" | "days" | "dining" | "logistics" | "review"
  kind: SlotKind,
  label: z.string(), // "Stay · Hoi An"
  required: z.boolean(),
  dependsOn: z.array(z.string()),
  status: SlotStatus,
  inputsHash: z.string().nullable(),
  speculative: z.boolean(),
  decision: SlotDecision.nullable(),
});
export type Slot = z.infer<typeof Slot>;

/* ------------------------------------------------------------------ */
/* Option payloads (options.data), discriminated by `kind`              */
/* ------------------------------------------------------------------ */

export const Scores = z.object({ fit: z.number(), value: z.number(), logistics: z.number(), quality: z.number(), risk: z.number(), total: z.number() });
export type Scores = z.infer<typeof Scores>;

export const Base = z.object({
  id: z.string(), // slug, e.g. "hoi-an"
  name: z.string(),
  nights: z.number().int(),
  lat: z.number(),
  lng: z.number(),
  why: z.string(),
});
export type Base = z.infer<typeof Base>;

export const RouteData = z.object({
  kind: z.literal("route"),
  name: z.string(), // "Central"
  bases: z.array(Base).min(1), // in travel order
  entryAirport: z.string(), // IATA
  exitAirport: z.string(),
  seasonNote: z.string(),
  highlights: z.array(z.string()),
  tradeoffs: z.object({ pros: z.array(z.string()), cons: z.array(z.string()) }),
  traitTags: TraitTags,
});
export type RouteData = z.infer<typeof RouteData>;

export const FlightLeg = z.object({
  from: z.string(), // IATA
  to: z.string(),
  stops: z.number().int(),
  via: z.array(z.string()).default([]),
  departLocal: z.string().nullable().default(null), // "2027-02-21T09:15"
  arriveLocal: z.string().nullable().default(null),
  durationHours: z.number().nullable().default(null),
  airline: z.string().nullable().default(null),
  /** Optional: how this leg is travelled. Absent means a flight (every trip planned before modes existed). */
  mode: z.enum(["flight", "train", "coach", "drive", "ferry"]).optional(),
  /** Optional: who runs it ("Amtrak Acela", "Eurostar", "Paulo Travels"); for a flight the airline field says it. */
  operator: z.string().nullable().optional(),
  /** Optional: the station, terminal or pier the leg leaves from and arrives at ("New York Penn Station", "Boston South Station"). */
  fromStation: z.string().nullable().optional(),
  toStation: z.string().nullable().optional(),
  /** Optional: how often it runs ("hourly from 06:00 to 21:00", "two overnight departures"). */
  frequencyNote: z.string().nullable().optional(),
  /** Optional: true when the leg runs through the night. */
  overnight: z.boolean().optional(),
  /** Optional: where the station, terminal or pier named in `fromStation` / `toStation` is, so the ride to the stay is timed from the real place. */
  fromPoint: LatLng.nullable().optional(),
  toPoint: LatLng.nullable().optional(),
});
export const FlightData = z.object({
  kind: z.literal("flights"),
  summary: z.string(), // "1 stop via ICN"
  outbound: FlightLeg,
  inbound: FlightLeg,
  price: Price, // total for all travelers
  baggageNote: z.string().nullable().default(null),
  /** Optional: door-to-door hours one way (the ride plus both ends), computed in code so modes can be compared. */
  doorToDoorHours: z.number().nullable().optional(),
  /** Optional: a line computed in code about the party and this way of travelling (one car for four, door-to-door time with children). */
  partyNote: z.string().nullable().optional(),
});
export type FlightData = z.infer<typeof FlightData>;

export const StayData = z.object({
  kind: z.literal("stay"),
  baseId: z.string(),
  placeId: z.string().nullable().default(null), // Google place id
  name: z.string(),
  area: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number().nullable().default(null),
  reviewCount: z.number().nullable().default(null),
  price: Price, // per_night
  walkMinToCenter: z.number().nullable().default(null),
  facts: z.array(z.string()).default([]),
  photos: z.array(z.string()).default([]), // URLs servable by the web app (see tools.photoUrl)
  traitTags: TraitTags,
  bookingUrl: z.string().nullable().default(null),
  /** Optional: must-haves the traveler stated for this stay ("family room", "pool") that the sources confirm. */
  confirmed: z.array(z.string()).optional(),
  /** Optional: stated must-haves the sources do NOT confirm for this place. Shown as a warning and never counted as met. */
  unconfirmed: z.array(z.string()).optional(),
});
export type StayData = z.infer<typeof StayData>;

export const Activity = z.object({
  id: z.string(),
  baseId: z.string(),
  placeId: z.string().nullable().default(null),
  name: z.string(),
  blurb: z.string(),
  lat: z.number(),
  lng: z.number(),
  durationMin: z.number().int(),
  bestTime: z.enum(["sunrise", "morning", "midday", "afternoon", "sunset", "evening", "any"]).default("any"),
  openDays: z.array(z.number().int().min(0).max(6)).nullable().default(null), // 0=Sun; null = every day
  openHours: z.object({ open: z.string(), close: z.string() }).nullable().default(null), // "08:00"
  price: Price.nullable().default(null),
  needsBooking: z.boolean().default(false),
  priority: z.number().min(0).max(1).default(0.5), // curator's must-see weight
  energy: z.number().min(0).max(1).default(0.5), // physical/mental load
  indoor: z.boolean().default(false),
  photos: z.array(z.string()).default([]),
  traitTags: TraitTags,
  sources: z.array(Source).default([]),
  /** Optional: what you do here, specifically: what to see, eat or try, how long it takes and one practical tip. */
  description: z.string().nullable().optional(),
  /** Optional: the named places inside a long or open-ended stop (a walk, a neighbourhood, a beach, a market), each with a line. */
  waypoints: z.array(z.object({ name: z.string(), note: z.string() })).optional(),
});
export type Activity = z.infer<typeof Activity>;

export const DayItem = z.object({
  id: z.string(),
  type: z.enum(["arrival", "departure", "transfer", "activity", "meal", "free", "anchor"]),
  title: z.string(),
  start: z.string(), // "10:40"
  end: z.string(),
  activityId: z.string().nullable().default(null),
  placeId: z.string().nullable().default(null),
  lat: z.number().nullable().default(null),
  lng: z.number().nullable().default(null),
  travelMinFromPrev: z.number().nullable().default(null),
  note: z.string().nullable().default(null),
  cost: z.number().nullable().default(null), // USD, per traveler group
  /** Optional: one line on what you do here (what to see, eat or try, a tip). */
  description: z.string().nullable().optional(),
  /** Optional: the named places inside a long stop (a walk, a beach day), each with a line. */
  waypoints: z.array(z.object({ name: z.string(), note: z.string() })).optional(),
  /** Optional: how the traveler gets here from the item before it. */
  travelMode: z.enum(["walk", "transit", "ride", "bike"]).nullable().optional(),
});
export type DayItem = z.infer<typeof DayItem>;

export const DayPlan = z.object({
  index: z.number().int(), // 0-based
  date: z.string(), // ISO date
  baseId: z.string(),
  title: z.string(), // "Lanterns and a soft landing"
  summary: z.string(),
  items: z.array(DayItem),
});
export type DayPlan = z.infer<typeof DayPlan>;

export const DaysData = z.object({ kind: z.literal("days"), days: z.array(DayPlan), unusedActivityIds: z.array(z.string()).default([]) });
export type DaysData = z.infer<typeof DaysData>;

export const DiningPick = z.object({
  id: z.string(),
  dayIndex: z.number().int(),
  meal: z.enum(["breakfast", "lunch", "dinner", "snack"]),
  name: z.string(),
  placeId: z.string().nullable().default(null),
  lat: z.number().nullable().default(null),
  lng: z.number().nullable().default(null),
  dish: z.string().nullable().default(null),
  why: z.string(),
  priceLevel: z.enum(["$", "$$", "$$$"]).default("$"),
  estCost: z.number().nullable().default(null), // USD for the group
  needsBooking: z.boolean().default(false),
  rating: z.number().nullable().default(null),
  photos: z.array(z.string()).default([]),
  sources: z.array(Source).default([]),
});
export type DiningPick = z.infer<typeof DiningPick>;
/** A real restaurant or cafe the Food Scout found near a base: the pool meals are matched from in code. */
export const DiningCandidate = z.object({
  placeId: z.string(), name: z.string(), lat: z.number(), lng: z.number(), rating: z.number().nullable(), reviewCount: z.number().nullable(), priceLevel: z.number().nullable(),
  tags: z.array(z.string()), hours: z.array(z.object({ day: z.number(), open: z.number(), close: z.number() })).nullable(), mapsUrl: z.string().nullable(), photo: z.string().nullable(),
});
export type DiningCandidate = z.infer<typeof DiningCandidate>;
/** A dish the destination is known for, and where on this trip it is eaten (a pick's placeId; null when no meal could hold it). */
export const SignatureDish = z.object({ dish: z.string(), placeId: z.string().nullable(), note: z.string() });
export type SignatureDish = z.infer<typeof SignatureDish>;
export const DiningData = z.object({ kind: z.literal("dining"), picks: z.array(DiningPick), /** Optional: the signature dishes proposed for this trip and the pick each is eaten at. */ signatureDishes: z.array(SignatureDish).optional(), /** Optional: every candidate found, so a meal can be re-matched in code when the day changes. */ pool: z.array(DiningCandidate).optional() });
export type DiningData = z.infer<typeof DiningData>;

export const ChecklistItem = z.object({
  id: z.string(),
  category: z.enum(["entry", "health", "money", "connectivity", "insurance", "transport", "safety", "packing", "etiquette"]),
  title: z.string(),
  detail: z.string(),
  deadline: z.string().nullable().default(null), // ISO date
  cost: z.number().nullable().default(null),
  choices: z.array(z.enum(["remind", "add", "skip", "done"])).default([]), // empty = informational
  choice: z.enum(["remind", "add", "skip", "done"]).nullable().default(null),
  sources: z.array(Source).default([]),
});
export type ChecklistItem = z.infer<typeof ChecklistItem>;
export const LogisticsData = z.object({ kind: z.literal("logistics"), items: z.array(ChecklistItem) });
export type LogisticsData = z.infer<typeof LogisticsData>;

export const OptionData = z.discriminatedUnion("kind", [RouteData, FlightData, StayData, DaysData, DiningData, LogisticsData]);
export type OptionData = z.infer<typeof OptionData>;

export const OptionRole = z.enum(["best_fit", "best_value", "wildcard"]);
export type OptionRole = z.infer<typeof OptionRole>;

export const TripOption = z.object({
  id: z.string(),
  slotId: z.string(),
  role: OptionRole.nullable(),
  title: z.string(),
  because: z.string().nullable().default(null), // one line tied to taste + numbers
  data: OptionData,
  scores: Scores.nullable().default(null),
  sources: z.array(Source).min(1),
  status: z.enum(["proposed", "chosen", "rejected", "expired"]),
  rejection: z.string().nullable().default(null),
});
export type TripOption = z.infer<typeof TripOption>;

/* ------------------------------------------------------------------ */
/* Critic                                                               */
/* ------------------------------------------------------------------ */

/** One thing a refine of the day plan asks for. `target` and `with` are activity ids or names; `dayIndex` is 0-based. */
const RefineOpBase = z.object({
  op: z.enum(["swap", "add", "start_later", "earlier_nights", "less_walking", "more_walking", "more_food", "more_time", "remove", "move", "lighten", "fuller", "keep"]),
  target: z.string().nullable().default(null),
  with: z.string().nullable().default(null),
  dayIndex: z.number().int().nullable().default(null),
  /** Optional: the day a "move" goes to, 0-based. */
  toDayIndex: z.number().int().nullable().optional(),
  /** Optional: the same days as ISO dates ("2027-03-13"). A date is never ambiguous, so when given it wins over the index. */
  date: z.string().nullable().optional(),
  toDate: z.string().nullable().optional(),
});
export const RefineOp = RefineOpBase.extend({
  /** Optional: what to do instead when this cannot be done ("remove X, or move it to day 1"): tried in order, the first that works is taken. */
  or: z.array(RefineOpBase).optional(),
});
export type RefineOp = z.infer<typeof RefineOp>;

/** A change the traveler asked for that the plan could not take, kept until they have seen it. */
export const UnmetChange = z.object({ id: z.string(), asked: z.string(), reason: z.string(), acknowledged: z.boolean().default(false) });
export type UnmetChange = z.infer<typeof UnmetChange>;

export const Finding = z.object({
  id: z.string(),
  severity: z.enum(["blocker", "warning", "info"]),
  slotId: z.string(),
  title: z.string(),
  detail: z.string(),
  fix: z.object({
    label: z.string(), instruction: z.string(),
    /** Optional: the same fix as operations the engine carries out exactly (the instruction is then written from them in code). */
    ops: z.array(RefineOp).optional(),
  }).nullable().default(null), // instruction is fed to a refine action
  sources: z.array(Source).default([]),
});
export type Finding = z.infer<typeof Finding>;

/* ------------------------------------------------------------------ */
/* The way in and out (computed in code)                                */
/* ------------------------------------------------------------------ */

export const TravelModeZ = z.enum(["flight", "train", "coach", "drive", "ferry"]);
/** One end of the journey: where the traveler arrives (or leaves from), how, when, and the ride between it and the stay. */
export const WayEnd = z.object({
  mode: TravelModeZ,
  /** IATA code for a flight; null for a station, a pier or a car. */
  code: z.string().nullable(),
  /** What it is called on the plan: "DAD", "Thivim railway station", "Boston South Station". */
  name: z.string(),
  lat: z.number().nullable(), lng: z.number().nullable(),
  /** Local time of arriving (in) or leaving (out), "2027-04-11T17:00"; null when not known yet. */
  timeLocal: z.string().nullable(),
  /** Door-to-door minutes between this terminal and the stay; null when the terminal could not be located. */
  transferMin: z.number().nullable(),
  /** False when the terminal's position is not known and the minutes are a placeholder to confirm. */
  transferConfirmed: z.boolean(),
});
export type WayEnd = z.infer<typeof WayEnd>;
/**
 * How the traveler gets there and back: the one description every part of the plan reads (day-plan arrival and
 * departure, route notes, checklist, getting around, booking labels, the budget line and the review).
 */
export const Way = z.object({
  /** True once the traveler (or "you pick") chose it; false while it is only the likely one, or nothing is chosen. */
  decided: z.boolean(),
  /** "flights" | "none": where it comes from. With "none" the plan does not yet say how the traveler gets there. */
  source: z.enum(["chosen", "likely", "none"]),
  /** The traveler said no flying (in the request, the brief or a refine): flights are never offered. */
  noFly: z.boolean(),
  /** A way of travelling the traveler asked for by name ("by train", "we will drive"); null when none. */
  wanted: TravelModeZ.nullable(),
  in: WayEnd, out: WayEnd,
  /** "Train · Amtrak Northeast Regional", "Flights · Delta": the label for the booking and the budget line. */
  label: z.string(),
  /** Total fare for the party in the trip's currency; null when nothing is chosen. */
  fare: z.number().nullable(),
});
export type Way = z.infer<typeof Way>;

/* ------------------------------------------------------------------ */
/* Budget (computed in code)                                            */
/* ------------------------------------------------------------------ */

export const BudgetLine = z.object({ slotId: z.string(), label: z.string(), amount: z.number(), freshness: z.enum(["live", "recent", "estimate"]) });
export const BudgetSummary = z.object({
  currency: z.string(), cap: z.number().nullable(), total: z.number(), lines: z.array(BudgetLine),
  /** Optional: how to show these amounts in the traveler's home currency. `rate` is units of `display.currency` per 1 unit of `currency`. */
  display: z.object({ currency: z.string(), rate: z.number(), asOf: z.string() }).nullable().optional(),
  /** Optional: scheduled things that cost money but have no confirmed price (a ticket, an event). When above zero the total is partial, never "all in". */
  unpricedCount: z.number().int().nonnegative().optional(),
});
export type BudgetSummary = z.infer<typeof BudgetSummary>;

/* ------------------------------------------------------------------ */
/* Trip status                                                          */
/* ------------------------------------------------------------------ */

export const TripStatus = z.enum(["draft", "planning", "ready", "booked", "traveling", "completed", "archived"]);
export type TripStatus = z.infer<typeof TripStatus>;

/* ------------------------------------------------------------------ */
/* After the plan: bookings and monitor updates                         */
/* ------------------------------------------------------------------ */

/** What a booking confirmation says, read by the Booking Assistant (or typed in by the traveler). */
export const Booking = z.object({
  kind: z.enum(["flight", "stay", "activity", "other"]),
  provider: z.string().nullable().default(null), // airline, hotel brand or booking site
  confirmationCode: z.string().nullable().default(null),
  travelerNames: z.array(z.string()).default([]),
  startDate: z.string().nullable().default(null), // ISO date: departure, check-in or the day of the activity
  endDate: z.string().nullable().default(null), // ISO date: return flight or check-out
  startTime: z.string().nullable().default(null), // "09:15"
  endTime: z.string().nullable().default(null),
  flightNumbers: z.array(z.string()).default([]),
  fromAirport: z.string().nullable().default(null), // IATA
  toAirport: z.string().nullable().default(null),
  propertyName: z.string().nullable().default(null), // hotel, or the activity's name
  address: z.string().nullable().default(null),
  pricePaid: z.number().nullable().default(null),
  currency: z.string().nullable().default(null),
  cancellation: z.string().nullable().default(null), // cancellation terms in one line
});
export type Booking = z.infer<typeof Booking>;

/** A booking attached (or waiting to be attached) to one bookable item of the plan. */
export const BookingRecord = z.object({
  id: z.string(),
  slotId: z.string(),
  itemId: z.string().nullable().default(null), // activity id when the booking is for one activity of the day plan
  label: z.string(), // "Flights", "Stay · Hoi An", "Cooking class"
  source: z.enum(["confirmation", "manual"]),
  status: z.enum(["attached", "needs_review"]),
  booking: Booking,
  /** What the confirmation says that the plan does not ("Confirmation is for Feb 23–26, the plan has Feb 22–25"). */
  mismatches: z.array(z.string()).default([]),
  fileId: z.string().nullable().default(null),
  fileName: z.string().nullable().default(null),
  attachedAt: z.string(),
});
export type BookingRecord = z.infer<typeof BookingRecord>;

/** One thing in the plan that can carry a booking. `required` ones decide when the trip counts as booked. */
export const Bookable = z.object({
  slotId: z.string(),
  itemId: z.string().nullable().default(null),
  kind: z.enum(["flight", "stay", "activity"]),
  label: z.string(),
  detail: z.string(), // "JFK ⇄ DAD · Feb 21 – Feb 26", "Riverside boutique · Feb 22–25"
  required: z.boolean(),
  booked: z.boolean(),
});
export type Bookable = z.infer<typeof Bookable>;

/** One line of the trip's "Updates" list, written by the Trip Monitor. */
export const TripUpdate = z.object({
  id: z.string(),
  at: z.string(),
  kind: z.enum(["weather", "deadline", "checkin", "unbooked", "price", "all_clear"]),
  severity: z.enum(["info", "warning", "critical"]),
  title: z.string(),
  detail: z.string(),
  slotId: z.string().nullable().default(null),
});
export type TripUpdate = z.infer<typeof TripUpdate>;

export const AGENT_IDS = [
  "intake", "concierge", "strategist", "composer", "flight_scout", "stay_scout", "experience_curator",
  "food_scout", "logistics_officer", "discovery_scout", "critic", "memory_keeper", "pack_builder", "booking_assistant",
] as const;
export const AgentId = z.enum(AGENT_IDS);
export type AgentId = z.infer<typeof AgentId>;

/** Crew shown in the Studio (includes code-only roles). */
export const CREW = [
  { id: "concierge", short: "Co", name: "Concierge" },
  { id: "director", short: "Di", name: "Director" },
  { id: "intake", short: "In", name: "Intake Analyst" },
  { id: "strategist", short: "St", name: "Route Strategist" },
  { id: "flight_scout", short: "Fl", name: "Flight Scout" },
  { id: "stay_scout", short: "Sy", name: "Stay Scout" },
  { id: "experience_curator", short: "Ex", name: "Experience Curator" },
  { id: "food_scout", short: "Fo", name: "Food Scout" },
  { id: "logistics_officer", short: "Lo", name: "Logistics Officer" },
  { id: "discovery_scout", short: "Ds", name: "Discovery Scout" },
  { id: "composer", short: "Cm", name: "Itinerary Composer" },
  { id: "budget", short: "Bu", name: "Budget Controller" },
  { id: "critic", short: "Cr", name: "Critic" },
  { id: "memory_keeper", short: "Me", name: "Memory Keeper" },
] as const;
