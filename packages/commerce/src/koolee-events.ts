import { KooleeEventType, type KooleeEventView } from "@trip/protocol";
import { z } from "zod";
import { KOOLEE, webhookSecrets, type Env } from "./config";
import { CommerceError, iso, isUuid, jsonb, shortId, type Db, type Sql } from "./db";
import { mintLinks, recordClick } from "./links";
import { notify } from "./notify";
import { signKoolee, verifyKooleeSignature } from "./signing";

/*
 * Koolee's webhooks: what happens to the traveler's bags after they book on Koolee's page (pickup scheduled, picked
 * up, at the airport, checked in with the airline, cancelled, refunded). Signed with KOOLEE_WEBHOOK_SECRET over
 * `${timestamp}.${raw body}`, refused when older than five minutes, stored once per Koolee event id, and tied to the trip
 * through the click id Koolee echoes back as `reference` (the ts_click parameter on our booking link).
 *
 * The trip's own bookings are not touched: the engine records bookings only against flights, stays and activities of
 * the plan, and a bag pickup is none of them. The timeline and the notification carry it instead.
 */

const MAX_BODY = 64 * 1024;

/** Koolee's payload (our proposal until Koolee confirms; extra fields are kept in `data`). */
export const KooleeWebhook = z.object({
  id: z.string().min(1).max(120),
  type: KooleeEventType,
  /** ISO time or Unix seconds; the time of receipt when missing. */
  created_at: z.union([z.string().max(40), z.number()]).optional(),
  data: z.looseObject({
    reference: z.string().max(120).nullable().optional(),
    booking_id: z.string().max(120).nullable().optional(),
    airport: z.string().max(8).nullable().optional(),
    bags: z.number().int().min(0).max(50).nullable().optional(),
    /** Pickup window, ISO times. */
    pickup_start: z.string().max(40).nullable().optional(),
    pickup_end: z.string().max(40).nullable().optional(),
    airline: z.string().max(80).nullable().optional(),
    amount_minor: z.number().int().nullable().optional(),
    currency: z.string().max(3).nullable().optional(),
  }).default({}),
});
export type KooleeWebhook = z.infer<typeof KooleeWebhook>;

const when = (v: string | number | undefined, fallback: Date): Date => {
  if (v == null) return fallback;
  const d = typeof v === "number" ? new Date(v * 1000) : new Date(v);
  return Number.isFinite(d.getTime()) ? d : fallback;
};

const AIRPORT: Record<string, string> = { JFK: "JFK", LGA: "LaGuardia", EWR: "Newark" };

const timeIn = (isoTime: unknown): string | null => {
  if (typeof isoTime !== "string") return null;
  const d = new Date(isoTime);
  if (!Number.isFinite(d.getTime())) return null;
  return new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: KOOLEE.timeZone }).format(d);
};

/** The line the trip page and the notification show for an event. */
export function kooleeEventText(type: KooleeEventType, data: Record<string, unknown> = {}): string {
  const airport = typeof data.airport === "string" ? AIRPORT[data.airport.toUpperCase()] ?? data.airport.toUpperCase() : null;
  const n = typeof data.bags === "number" && data.bags > 0 ? data.bags : null;
  const bags = n ? `your ${n} bag${n === 1 ? "" : "s"}` : "your bags";
  const Bags = `Y${bags.slice(1)} ${n === 1 ? "is" : "are"}`;
  const airline = typeof data.airline === "string" && data.airline.trim() ? data.airline.trim() : "the airline";
  switch (type) {
    case "pickup_scheduled": {
      const at = timeIn(data.pickup_start);
      return `Koolee will collect ${bags}${at ? ` on ${at}` : ""}.`;
    }
    case "picked_up": return `Koolee has ${bags}.`;
    case "at_airport": return `${Bags} at ${airport ?? "the airport"}.`;
    case "checked_in": return `${Bags} checked in with ${airline}${airport ? ` at ${airport}` : ""}. Collect them at your destination.`;
    case "cancelled": return "Your Koolee pickup was cancelled.";
    case "refunded": return "Koolee refunded your pickup.";
  }
}

/** The trip and its owner behind a Koolee reference: our click id, or (fallback) the link id. */
async function tripFor(db: Sql, reference: string | null | undefined): Promise<{ tripId: string; userId: string } | null> {
  if (!reference || !/^[A-Za-z0-9_-]{8,40}$/.test(reference)) return null;
  const [r] = await db<{ trip_id: string; owner_id: string }[]>`
    select l.trip_id, t.owner_id from commerce_links l join trips t on t.id = l.trip_id
    where l.partner = 'koolee' and (l.id = ${reference} or l.id = (select link_id from commerce_clicks where id = ${reference}))
    limit 1`;
  return r ? { tripId: r.trip_id, userId: r.owner_id } : null;
}

export interface KooleeWebhookResult { eventId: string; type: KooleeEventType; duplicate: boolean; matched: boolean; tripId: string | null }

/**
 * Handles one delivery. Refusals: no secret configured (503 webhook_off), a missing, stale or wrong signature (401
 * bad_signature), a body that is too large (413) or not a Koolee event (400 bad_payload). A repeated event id is
 * acknowledged and changes nothing. An event whose reference matches no trip is stored (for reconciling) and
 * acknowledged with matched: false.
 */
export async function handleKooleeWebhook(db: Db, a: { rawBody: string; signature: string | null; timestamp: string | null; env?: Env; now?: Date }): Promise<KooleeWebhookResult> {
  const env = a.env ?? process.env;
  const now = a.now ?? new Date();
  const secrets = webhookSecrets(env, "KOOLEE_WEBHOOK_SECRET");
  if (secrets.length === 0) throw new CommerceError("webhook_off", "Koolee webhooks are not configured.", 503);
  if (Buffer.byteLength(a.rawBody, "utf8") > MAX_BODY) throw new CommerceError("too_large", "The body is too large.", 413);
  const check = verifyKooleeSignature(a.rawBody, a.signature, a.timestamp, secrets, now.getTime(), KOOLEE.webhook.toleranceSeconds);
  if (!check.ok) throw new CommerceError("bad_signature", `Signature refused (${check.reason}).`, 401);
  let body: unknown;
  try { body = JSON.parse(a.rawBody); } catch { throw new CommerceError("bad_payload", "The body is not JSON.", 400); }
  const parsed = KooleeWebhook.safeParse(body);
  if (!parsed.success) throw new CommerceError("bad_payload", "Not a Koolee event this endpoint knows.", 400);
  const e = parsed.data;
  const data = e.data as Record<string, unknown>;
  const trip = await tripFor(db, e.data.reference);
  const occurredAt = when(e.created_at, now);

  const [stored] = await db<{ id: string }[]>`
    insert into koolee_events (id, type, trip_id, user_id, reference, booking_ref, occurred_at, data)
    values (${e.id}, ${e.type}, ${trip?.tripId ?? null}, ${trip?.userId ?? null}, ${e.data.reference ?? null}, ${e.data.booking_id ?? null}, ${occurredAt}, ${jsonb(db, data)})
    on conflict (id) do nothing returning id`;
  if (!stored) return { eventId: e.id, type: e.type, duplicate: true, matched: trip != null, tripId: trip?.tripId ?? null };
  if (trip) {
    await notify(db, {
      userId: trip.userId, kind: "koolee", tripId: trip.tripId, text: kooleeEventText(e.type, data), href: `/trips/${trip.tripId}?koolee=1`,
      data: { event: e.type, eventId: e.id, bookingRef: e.data.booking_id ?? null },
    });
  }
  return { eventId: e.id, type: e.type, duplicate: false, matched: trip != null, tripId: trip?.tripId ?? null };
}

/** What Koolee reported for a trip: every event (newest first) and the latest as the trip page's status line. */
export async function kooleeTimeline(db: Sql, tripId: string): Promise<{ status: KooleeEventView | null; timeline: KooleeEventView[] }> {
  if (!isUuid(tripId)) return { status: null, timeline: [] };
  const rows = await db<{ id: string; type: KooleeEventType; occurred_at: Date; booking_ref: string | null; data: Record<string, unknown> }[]>`
    select id, type, occurred_at, booking_ref, data from koolee_events where trip_id = ${tripId} order by occurred_at desc, received_at desc limit 50`;
  const timeline = rows.map((r) => ({ id: r.id, type: r.type, text: kooleeEventText(r.type, r.data ?? {}), at: iso(r.occurred_at), bookingRef: r.booking_ref }));
  return { status: timeline[0] ?? null, timeline };
}

/**
 * Development only (behind the web's devRoutesEnabled): sends a signed Koolee event for a trip through the real
 * handler. Uses the owner's Koolee link (minting one if the trip has none), records a click on it as Koolee's
 * reference, and signs with KOOLEE_WEBHOOK_SECRET, or a throwaway secret when none is set.
 */
export async function simulateKooleeEvent(db: Db, a: { tripId: string; ownerId: string; type: KooleeEventType; bags?: number; airport?: string; env?: Env; now?: Date }): Promise<KooleeWebhookResult> {
  const env = a.env ?? process.env;
  const now = a.now ?? new Date();
  let [link] = await db<{ id: string }[]>`select id from commerce_links where trip_id = ${a.tripId} and partner = 'koolee' and viewer_id = ${a.ownerId} order by updated_at desc limit 1`;
  if (!link) {
    const [minted] = await mintLinks(db, { tripId: a.tripId, postId: null, viewerId: a.ownerId, credit: { userId: null, sourceTripId: null, forkTripId: null, earns: false } }, [{
      partner: "koolee", product: "koolee", itemRef: "koolee", label: "Door to gate by Koolee", title: "Door to gate by Koolee (dev)",
      dest: KOOLEE.defaultUrl, subParam: KOOLEE.params.click, affiliate: true, dayIndex: null, slotId: "logistics", private: true,
    }]);
    link = minted ? { id: minted.id } : undefined;
  }
  if (!link) throw new CommerceError("not_found", "Could not make a Koolee link for this trip.", 404);
  const click = await recordClick(db, { linkId: link.id, viewerId: a.ownerId });
  if (!click) throw new CommerceError("not_found", "Could not record a click on the Koolee link.", 404);
  const [prior] = await db<{ booking_ref: string | null }[]>`select booking_ref from koolee_events where trip_id = ${a.tripId} and booking_ref is not null order by occurred_at desc limit 1`;
  const pickup = new Date(now.getTime() + 2 * 86_400_000);
  const body = JSON.stringify({
    id: `dev_${shortId(10)}`, type: a.type, created_at: now.toISOString(),
    data: {
      reference: click.clickId, booking_id: prior?.booking_ref ?? `KOOLEE-TEST-${shortId(4).toUpperCase()}`, airport: a.airport ?? "JFK", bags: a.bags ?? 2,
      pickup_start: pickup.toISOString(), pickup_end: new Date(pickup.getTime() + 2 * 3_600_000).toISOString(),
    },
  });
  const secret = webhookSecrets(env, "KOOLEE_WEBHOOK_SECRET")[0] ?? `dev_${shortId(24)}`;
  const signed = signKoolee(body, secret, Math.floor(now.getTime() / 1000));
  return handleKooleeWebhook(db, { rawBody: body, signature: signed.signature, timestamp: signed.timestamp, env: { ...env, KOOLEE_WEBHOOK_SECRET: secret }, now });
}
