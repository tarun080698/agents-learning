import { z } from "zod";

/*
 * The social layer (Phase 0): copying a trip, profiles, posts, the timeline and "ask the traveler".
 * Additive to the protocol: nothing here changes an existing schema.
 */

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** What is different for the person copying a trip. Everything else is kept and re-checked. */
export const ForkChanges = z.object({
  dates: z.object({ start: isoDate, end: isoDate }).refine((d) => d.end > d.start, "The trip has to end after it starts.").optional(),
  travelers: z.object({ adults: z.number().int().min(1).max(12), children: z.number().int().min(0).max(12) }).optional(),
  origin: z.object({ city: z.string().max(80).nullable().optional(), airport: z.string().max(4).nullable().optional() }).optional(),
  budget: z.object({ level: z.enum(["low", "mid", "high"]).optional(), cap: z.number().positive().nullable().optional() }).optional(),
});
export type ForkChanges = z.infer<typeof ForkChanges>;

export const TickLevel = z.enum(["verified_traveler", "trusted_guide"]);
export type TickLevel = z.infer<typeof TickLevel>;

/** Planned (locked), Booked (every required item booked) or Verified (booked and taken). */
export const VerifiedLevel = z.enum(["planned", "booked", "verified"]);
export type VerifiedLevel = z.infer<typeof VerifiedLevel>;

export const ProfileCard = z.object({
  userId: z.string(),
  handle: z.string(),
  name: z.string(),
  avatar: z.string().nullable(),
  tick: TickLevel.nullable(),
  tickReason: z.string().nullable(),
  homeAirport: z.string().nullable(),
  demo: z.boolean(),
});
export type ProfileCard = z.infer<typeof ProfileCard>;

export const ProfileStats = z.object({
  trips: z.number().int(), stars: z.number().int(), copies: z.number().int(), bookedCopies: z.number().int(),
  followers: z.number().int(), following: z.number().int(),
});
export type ProfileStats = z.infer<typeof ProfileStats>;

export const Profile = ProfileCard.extend({
  bio: z.string(),
  createdAt: z.string(),
  stats: ProfileStats,
  viewer: z.object({ self: z.boolean(), following: z.boolean(), muted: z.boolean(), signedIn: z.boolean() }),
});
export type Profile = z.infer<typeof Profile>;

export const RoutePoint = z.object({ lat: z.number(), lng: z.number() });

/** What a feed card shows, built in code from the locked trip. Never a booking code, a name or a price paid. */
export const PostSummary = z.object({
  title: z.string(),
  destination: z.string(),
  country: z.string().nullable(),
  start: z.string().nullable(),
  end: z.string().nullable(),
  nights: z.number().int(),
  days: z.array(z.object({ index: z.number().int(), title: z.string() })),
  travelers: z.object({ adults: z.number().int(), children: z.number().int() }),
  origin: z.string().nullable(),
  way: z.enum(["flight", "train", "coach", "drive", "ferry"]).nullable(),
  bases: z.array(z.object({ name: z.string(), nights: z.number().int(), lat: z.number().nullable(), lng: z.number().nullable() })),
  /** The route as a line: the way in, each base, the way home. */
  path: z.array(RoutePoint),
  /** Optional: the home airport the trip starts and ends at, for drawing the flights there and back. */
  home: RoutePoint.nullable().optional(),
  cost: z.object({
    currency: z.string(),
    total: z.number(),
    perPerson: z.number(),
    /** From the bookings and the author's spend log, when there is any. */
    spentPerPerson: z.number().nullable(),
    /** Optional: where spentPerPerson comes from: paid bookings, the author's own log, or both. */
    spentBasis: z.enum(["bookings", "log", "both"]).nullable().optional(),
    /** Optional: true when the spent figure covers the whole plan (every bookable item has a booking), so comparing it with the plan is fair. */
    spentComplete: z.boolean().optional(),
    unpriced: z.number().int(),
  }),
  cover: z.string().nullable(),
  photos: z.array(z.string()),
  highlights: z.array(z.string()),
  pace: z.enum(["relaxed", "moderate", "packed"]).nullable(),
});
export type PostSummary = z.infer<typeof PostSummary>;

export const PostMedia = z.object({
  id: z.string(),
  kind: z.enum(["image", "video", "embed"]),
  /** App URL for an image or clip. Null for an embed. */
  src: z.string().nullable(),
  alt: z.string(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  durationMs: z.number().int().nullable(),
  dayIndex: z.number().int().nullable(),
  /** Embeds: the link that was pasted, and what its oEmbed said. */
  url: z.string().nullable(),
  provider: z.enum(["instagram", "tiktok", "youtube", "link"]).nullable(),
  /** For embeds: `frame` is the iframe source (loaded only when the reader taps); `thumbnail` is served from our own origin. */
  embed: z.object({ title: z.string().nullable(), author: z.string().nullable(), thumbnail: z.string().nullable(), frame: z.string().nullable().optional() }).nullable(),
});
export type PostMedia = z.infer<typeof PostMedia>;

export const Moment = z.object({ title: z.string().min(1).max(120), dayIndex: z.number().int().nullable().default(null), note: z.string().max(400).default("") });
export type Moment = z.infer<typeof Moment>;

export const SpendLine = z.object({ label: z.string().min(1).max(60), amount: z.number().nonnegative().max(1_000_000) });
export type SpendLine = z.infer<typeof SpendLine>;

export const PostStats = z.object({
  copies: z.number().int(), bookedCopies: z.number().int(), saves: z.number().int(), views: z.number().int(), questions: z.number().int(),
});
export type PostStats = z.infer<typeof PostStats>;

export const FeedItem = z.object({
  id: z.string(),
  shareToken: z.string(),
  author: ProfileCard,
  caption: z.string(),
  moments: z.array(Moment),
  verified: VerifiedLevel,
  summary: PostSummary,
  media: z.array(PostMedia),
  stats: PostStats,
  visibleFrom: z.string(),
  earns: z.boolean(),
  demo: z.boolean(),
  viewer: z.object({ saved: z.boolean(), self: z.boolean(), copied: z.boolean() }),
  /** Why this card is here, in a few words ("From JFK", "On your wishlist"). */
  reason: z.string().nullable(),
});
export type FeedItem = z.infer<typeof FeedItem>;

export const FeedTab = z.enum(["for_you", "following", "airport"]);
export type FeedTab = z.infer<typeof FeedTab>;

export const FeedPage = z.object({ items: z.array(FeedItem), next: z.string().nullable() });
export type FeedPage = z.infer<typeof FeedPage>;

export const PostDetail = FeedItem.extend({
  status: z.enum(["draft", "published", "hidden", "removed"]),
  changeNotes: z.string(),
  spend: z.array(SpendLine),
  /** The trip this one was copied from, when it was. */
  lineage: z.object({ handle: z.string().nullable(), title: z.string(), shareToken: z.string().nullable() }).nullable(),
});
export type PostDetail = z.infer<typeof PostDetail>;

/** The composer's working copy of a post. */
export const PostDraft = z.object({
  id: z.string(),
  tripId: z.string(),
  status: z.enum(["draft", "published", "hidden", "removed"]),
  caption: z.string(),
  moments: z.array(Moment),
  changeNotes: z.string(),
  spend: z.array(SpendLine),
  media: z.array(PostMedia),
  summary: PostSummary,
  verified: VerifiedLevel,
  /** "home": visible once the trip is over (the default); "now": visible as soon as it is published. */
  publishWhen: z.enum(["home", "now"]),
  visibleFrom: z.string().nullable(),
  earns: z.boolean(),
  shareToken: z.string().nullable(),
  author: ProfileCard,
});
export type PostDraft = z.infer<typeof PostDraft>;

export const PostPatch = z.object({
  caption: z.string().max(2200).optional(),
  moments: z.array(Moment).max(3).optional(),
  changeNotes: z.string().max(1000).optional(),
  spend: z.array(SpendLine).max(12).optional(),
  publishWhen: z.enum(["home", "now"]).optional(),
  mediaOrder: z.array(z.string()).max(20).optional(),
  mediaAlt: z.record(z.string(), z.string().max(300)).optional(),
  /** Optional: take part in the creator share for this trip. On shows "Earns from bookings" on the post (FTC). */
  earns: z.boolean().optional(),
});
export type PostPatch = z.infer<typeof PostPatch>;

export const Question = z.object({
  id: z.string(),
  body: z.string(),
  place: z.string().nullable(),
  answer: z.string().nullable(),
  answeredAt: z.string().nullable(),
  createdAt: z.string(),
  asker: ProfileCard,
  mine: z.boolean(),
});
export type Question = z.infer<typeof Question>;

export const NotificationItem = z.object({
  id: z.string(),
  kind: z.enum(["copied", "booked_copy", "new_post", "question", "answer", "tick", "credit", "koolee", "group_join", "group_vote", "price_drop", "booking", "payout", "price_lock", "plus", "settlement"]),
  actor: ProfileCard.nullable(),
  text: z.string(),
  href: z.string().nullable(),
  createdAt: z.string(),
  read: z.boolean(),
});
export type NotificationItem = z.infer<typeof NotificationItem>;

/* ---- Group trips (Phase 4): friends see the trip, vote on open choices and split the cost ---- */

export const GroupRole = z.enum(["organizer", "member"]);
export type GroupRole = z.infer<typeof GroupRole>;

export const GroupMember = z.object({ profile: ProfileCard, role: GroupRole, shareWeight: z.number(), joinedAt: z.string() });
export type GroupMember = z.infer<typeof GroupMember>;

/** Votes on one question: `duel:<card id>` (choices "a"/"b") or `slot:<slot id>` (choices are option ids). */
export const GroupTally = z.object({
  target: z.string(),
  counts: z.record(z.string(), z.number().int()),
  voters: z.record(z.string(), z.array(ProfileCard)),
  mine: z.string().nullable(),
});
export type GroupTally = z.infer<typeof GroupTally>;

export const GroupState = z.object({
  tripId: z.string(),
  title: z.string(),
  status: z.string(),
  you: z.object({ userId: z.string(), role: GroupRole }),
  members: z.array(GroupMember),
  /** The organizer's open invite link (null for members, or when none is open). */
  invite: z.object({ token: z.string(), url: z.string(), expiresAt: z.string(), usesLeft: z.number().int() }).nullable(),
  tallies: z.array(GroupTally),
  maxMembers: z.number().int(),
});
export type GroupState = z.infer<typeof GroupState>;
