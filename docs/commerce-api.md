# Commerce API (Phases 1 to 4)

The routes behind partner links, the "Same price or better" badge, checkout, the wallet, Koolee, creator payouts,
Price Lock, Studio Plus, the group cost split and partner report imports. Types are the Zod
schemas in `packages/protocol/src/commerce.ts`; logic is in `packages/commerce`. Every route answers JSON with
`cache-control: no-store` (except `/go/[id]`, a redirect). A refusal is `{ ok: false, error: "<sentence to show>",
code: "<machine code>" }` with a 4xx status (503 for a mode or key problem). Success bodies are the objects below (no
`ok` wrapper).

Server components may call `@trip/commerce` directly instead: `const { db, engine } = getEngine();` then e.g.
`tripLinks(db, { trip, dossier, viewerId })` or `walletView(db, userId)`.

Auth: "public" works signed out. "user" needs a session (guests included); signed out gets 401. "owner" is the trip's
owner; anyone else gets 404 `not_found`. Money is always `Money = { minor, currency }`: integer minor units (cents)
and an ISO currency. Format with the currency's own decimals (JPY has none).

Mode: `BOOKING_MODE` is `mock` (default), `sandbox` or `live`. Mock and sandbox never move real money; the UI must show
a "Test mode" label whenever `demo` is true (on `CommerceConfig` and on every `OrderView`). Live is refused unless
`COMMERCE_LIVE=1`.

## Config

| Method | Path | Auth | Body / query | Returns |
|---|---|---|---|---|
| GET | `/api/commerce/config` | public | | `CommerceConfig` |

`partners.<partner>.affiliate` says which partner links earn (our id is set). `koolee` carries the airports and prices
to show before asking for the offer. No secrets are in it.

## Partner links (Phase 1)

| Method | Path | Auth | Body / query | Returns |
|---|---|---|---|---|
| GET | `/api/commerce/trips/[id]/links` | owner | | `TripLinks` |
| GET | `/api/commerce/share/[token]/links` | public | | `TripLinks` (404 for an unknown token) |
| GET | `/go/[id]` | public | | 302 to the partner; 404 text for an unknown link |

`TripLinks.links` has one `OfferLink` per activity with a cost (tickets on GetYourGuide, or Viator when only a Viator
id is set), per hotel (Booking.com through Awin), and an eSIM (Airalo) and travel insurance for a trip abroad. Place
them by `dayIndex` (activities), `slotId` (`stay:<baseId>`, `days`, `logistics`) and `itemRef`. Always link to `href`
(our `/go/<id>`), never to the partner directly: the click is recorded there and the partner gets our sub id.

- `affiliate: false` means no partner id is configured: the link opens the plain partner search and earns nothing.
- `credits: true` means a booking through it credits the trip's author (11% of our commission as demo credit). That
  happens on someone else's trip page (their post must exist, be published and not opted out with `earns = false`;
  demo posts never earn) and on your own copy of someone's trip (the source trip's author). Never on your own trip.
- `disclosure` is the FTC sentence to show next to the links ("We may earn a commission ... the traveler who made
  this trip gets a share ..."). It is null when no link can earn; show it whenever it is not null.
- Links are minted per viewer, so call the route for the viewer who sees the page (it is cheap and idempotent).

The Koolee link is private: `/go/<id>` opens only for the trip's owner (404 for anyone else).

## Same price or better (copies)

| Method | Path | Auth | Body / query | Returns |
|---|---|---|---|---|
| GET | `/api/commerce/trips/[id]/compare` | owner | | `PriceComparison` |

Compares the copy's current plan with the snapshot the worker took when the source trip was locked, per person, over
stays and activities (flights are listed but `counted: false`). Show the badge when `badge` is true. `status` is
`same_or_better`, `higher` or `unknown` (not a copy, no snapshot yet, or another currency with no exchange rate:
`reason` says which). `items` has per-item `source`, `copy` and `diff` (per person) for a breakdown. `fx` is set when
the source was priced in another currency.

## Koolee (door to gate)

| Method | Path | Auth | Body / query | Returns |
|---|---|---|---|---|
| GET | `/api/commerce/trips/[id]/koolee` | owner | `bags?` (1 to 12; default one per adult) | `KooleeTrip` (`KooleeOffer` + `status` + `timeline`) |

Eligible when the trip is locked (status ready or booked), flies out of JFK, LGA or EWR, and has not left. `pickupDate`
is the flight day, or the evening before a flight before 10:00. `price` is $29 + $15 a bag (10% off from 3 bags; to be
confirmed with Koolee). `href` is our private `/go` link to Koolee's prefilled booking page; the booking and the
payment happen on Koolee's site. Not eligible: `eligible: false` with `reason`, `href` and `price` null.

After the traveler books on Koolee's page, Koolee reports what happens to the bags (webhook, below). `timeline` is
every event for the trip, newest first (`KooleeEventView`: `id`, `type`, `text`, `at`, `bookingRef`); `status` is the
latest one, null before Koolee reports anything. Show `status.text` as the trip page's one-line status ("Koolee has
your 2 bags.", "Your 2 bags are checked in with TAP Air Portugal at JFK. Collect them at your destination."). Event
types: `pickup_scheduled`, `picked_up`, `at_airport`, `checked_in` (handed to the airline), `cancelled`, `refunded`.
The trip's own bookings are not changed: the engine only records bookings for flights, stays and activities.

## Checkout (Phase 2)

| Method | Path | Auth | Body / query | Returns |
|---|---|---|---|---|
| GET | `/api/commerce/trips/[id]/checkout` | owner | | `{ orders: OrderView[] }` (newest first) |
| POST | `/api/commerce/trips/[id]/checkout` | owner | `CheckoutRequest` (`{ items?, koolee?: { bags }, idempotencyKey? }`) | `OrderView`, 201 (status `quoted`) |
| GET | `/api/commerce/orders/[id]` | order owner | | `OrderView` |
| POST | `/api/commerce/orders/[id]/hold` | order owner | | `OrderView` (status `held`, or `failed` when nothing could be held) |
| POST | `/api/commerce/orders/[id]/pay` | order owner | `PayRequest` (`{ holder: { firstName, lastName, email, phone? }, testCard? }`) | `OrderView` (`confirmed`, `partial` or `failed`) |
| POST | `/api/commerce/orders/[id]/cancel` | order owner | | `OrderView` (`cancelled`) |

The flow, one order across providers:

1. **Quote.** POST checkout quotes every unbooked stay of the locked trip (flights too once `FLIGHTS_IN_CHECKOUT=1`;
   off by default). Activities are never in checkout: they go through the partner links. `koolee` adds the Koolee
   item. Send an `idempotencyKey` (a random string per click) so a double submit returns the same order. Items that
   cannot be quoted come back `unavailable` with `error` (sold out); the rest are `quoted`.
2. **Hold.** POST hold holds each quoted item (mock: 15 minutes; `holdExpiresAt` per item) and sets up the payment for
   `totals.charge`. With Stripe (sandbox), `payment.clientSecret` is the PaymentIntent's client secret: confirm it in
   the browser with Stripe.js (`confirmPayment`, `redirect: "if_required"`); it is a manual-capture intent, so the card
   is only authorized. The client secret is returned by hold only: after a reload, POST hold again (same total: same
   intent and secret; holds that ran out are re-held, and a new total gets a new intent). In mock, `clientSecret` is
   null and there is no browser step.
3. **Pay.** POST pay books each held item, then captures only what was confirmed; the rest of the authorization is
   released, so a failed item is never charged. Each confirmed stay is written onto the trip as a booking (through
   the engine), so the trip becomes booked. Final status: `confirmed` (all), `partial` (some: show the failed items'
   `error` and `totals.refunded` as "not charged"), or `failed` (none; nothing charged).
4. **Cancel.** Before paying: releases the holds and the authorization. After: cancels each confirmed booking with its
   provider, refunds what the provider gives back (never more than that line was charged), reverses the commissions
   (and the author's share), takes back match credit, and takes the booking off the trip through the engine
   (`booking_remove`), so the trip's booking progress drops and a new quote offers those stays again. Each item stands
   alone: one the provider refuses to cancel stays `confirmed`, charged and on the trip (its `error` says why), and
   the order stays `confirmed` or `partial` while any item is still confirmed. If taking a booking off the trip fails,
   the item keeps `attached: true`; POST cancel again on the cancelled order finishes it (nothing is refunded twice).
   A group trip's split follows: shares are split again on what is still paid, or `void` when nothing is.

`OrderView` fields to show: per item `label`, `detail`, `price` (`priceChanged` when it moved since the quote, with
`quoted` the old one), `status`, `error`, `confirmationCode`, `authorPrice` and `matchCredit` (copies only), `payOn`
(`checkout`, or `partner` for Koolee: show `partnerHref` as "Finish on Koolee", it is not in the card charge).
`totals.charge` is what the card is charged; `totals.partner` is paid on Koolee's site; `totals.matchCredit` is the
wallet credit a copy gets. With a Price Lock (below): `priceLockId` is set, each line's `lockCredit` is the part of its
price rise we cover, `totals.lockCredit` is their sum and `totals.feeCredit` is the lock's fee counted toward the
order; both are already taken off `totals.charge`. Show them as lines ("Price Lock: -$120", "Price Lock fee counted:
-$9"). On the quote they are projected; hold claims the lock for the order.

**Match credit.** When a stay in your copy costs more than the source trip's author paid (scaled to your party and
nights), you get the difference as wallet credit: at most $25 and at most half our commission on it. It is shown as
projected on the quote and credited when the item is confirmed (demo credit in mock and sandbox).

Refusal codes: `not_found` (404); `not_bookable` (409, trip not locked or already under way); `nothing_to_book`,
`already_booked`, `expired` (the order ran out: start again), `bad_state` (wrong step, e.g. pay before hold),
`hold_expired` (hold again) (409); `unknown_item`, `not_in_checkout`, `phone_needed` (sandbox and live stays need
`holder.phone`), `bad_request` (400); `payment_incomplete` (402: the card was declined or the browser step is not
done; the order stays `held`, let the traveler retry); `live_refused`, `missing_key`, `live_key_refused`,
`test_key_in_live`, `bad_key` (503: configuration).

Trying failures in mock mode (no keys needed):

- A holder email containing `+decline@` (e.g. `ana+decline@example.com`) is declined (402).
- `MOCK_BOOKING_FAIL=stay:<baseId>,...` (or `*`) makes those bookings fail at pay (partial or failed order).
- `MOCK_BOOKING_SOLD_OUT=stay:<baseId>` makes them unavailable at quote.
- `MOCK_SELLOUT_RATE=0` stops the random ~5% sell-outs; `MOCK_PRICE_DRIFT=0.05` fixes the drift (default: up to
  ±8% a day, the same all day).
- Confirmation codes start with `TEST-`.

## Wallet

| Method | Path | Auth | Body / query | Returns |
|---|---|---|---|---|
| GET | `/api/commerce/wallet` | user | `cursor?` | `WalletView` |

`balances` is one row per currency and demo flag (zero balances are left out). Demo credit is not cash: label it
"Demo credit" and show `note` under the balance. Entries, newest first: `credit_demo` (an author's share of a
booking from their trip, demo), `creator` (an author's share of a live commission once payouts are on: cash credit
that can be paid out), `match_credit`, `adjustment` (negative: a reversal), `payout` (negative: paid out; positive:
a failed or returned payout put back). Page with `next`.

## Creator payouts (Phase 3, `PAYOUTS=1`)

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| GET | `/api/commerce/payouts` | user | | `PayoutsView` |
| POST | `/api/commerce/payouts` | user (not a guest) | `{ action: "onboard" }` | `{ url }`: send the browser there |
| POST | `/api/commerce/payouts` | user (not a guest) | `{ action: "refresh" }` | `PayoutsView` (re-read from Stripe) |
| POST | `/api/commerce/payouts` | user (not a guest) | `{ action: "payout", amountMinor?, idempotencyKey? }` | `PayoutView` |

Only confirmed cash creator credit can be paid out: the `creator` entries a live commission writes once `PAYOUTS=1`
(less reversals and earlier payouts). Demo credit (`credit_demo`, mock and sandbox orders) never can. `available` is
that amount in USD; `minimum` is $25. `canRequest` and `reason` say whether the button works and why not ("Connect a
payout account first.", "There is no confirmed credit to pay out yet. Demo credit can't be paid out.", "Payouts start
at $25."). With `PAYOUTS` off, GET answers `enabled: false` and POST refuses.

- **Onboard.** Mock: the account is ready at once and `url` is our `/wallet?payouts=return`. Stripe (test mode): a
  Connect Express account is created and `url` is Stripe's hosted onboarding; Stripe sends the traveler back to
  `/wallet?payouts=return` (or `?payouts=refresh` when the link expired: POST onboard again). On return, POST refresh
  (the `account.updated` webhook also updates it). `account.status`: `pending` (details not submitted), `active`,
  `restricted` (Stripe needs more: `requirements` lists Stripe's names), `disabled`.
- **Payout.** Pays out everything available, or `amountMinor` of it. Send an `idempotencyKey` per click: the same key
  returns the same payout. The amount leaves the balance at once (a `payout` entry); `status` is `paid` (sent),
  `processing` (Stripe did not answer: retried by the worker under the same key), `failed` or `returned` (the amount
  is back in the balance, `failure` says why). In mock mode nothing is sent anywhere ("test payout account").

Refusal codes: `guest` (403, a guest session asking to get paid); `payouts_off` (403); `no_account`, `account_not_ready`, `nothing_to_pay`, `insufficient`,
`below_minimum` (409); `bad_amount` (400); `missing_key`, `bad_key`, `live_refused` (503).

## Price Lock (Phase 4, `PRICE_LOCK=1`)

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| GET | `/api/commerce/trips/[id]/price-lock` | owner | | `PriceLockState` (`{ enabled, quote, lock }`) |
| POST | `/api/commerce/trips/[id]/price-lock` | owner | `PriceLockBuy` (`{ holder?, idempotencyKey? }`) | `PriceLockView` |
| GET | `/api/commerce/price-locks/[id]` | lock owner | | `PriceLockView` |
| POST | `/api/commerce/price-locks/[id]/confirm` | lock owner | `PriceLockConfirm` (`{ holder?, testCard? }`) | `PriceLockView` |

For a copy of someone else's trip, locked (status ready or booked). A fee holds today's checkout prices of its
unbooked stays (and flights once they are in checkout) for 72 hours. Fee: 1% of their total, at least $5, at most
$25. Cover: up to 15% of the total, at most $150 (other currencies are converted from USD). Show `quote.terms`
word for word before the traveler pays (`PRICE_LOCK_TERMS` in `@trip/protocol`, version `termsVersion`).

- `quote.available: false` with `reason` when it does not apply (off, not a copy, not locked, nothing to lock, an
  open lock already). `quote.items` lists what would be locked and at what price.
- **Buy.** Mock: paid at once (`status: "active"`, `expiresAt` = paid + 72 h; a holder email with `+decline@` is
  declined: 402 and no lock). Stripe: the lock comes back `pending` with `payment.clientSecret`; confirm it with
  Stripe.js, then POST confirm (sandbox: `testCard: true` confirms on the server). An unpaid lock is cancelled after
  an hour.
- **At checkout** within the window, the quote and hold use the lock: each line's rise over its locked price is
  covered (`lockCredit`), in order, until the cover runs out, and the fee counts toward the order (`feeCredit`). Hold
  ties the lock to that order; paying makes it `used` and records what it cost us (`price_lock_claims`: each covered
  rise and the fee counted). If nothing in that order is confirmed, the lock stays active for another try.
- **Not booked in time:** the worker marks it `expired`; the fee is kept. One reminder goes out 12 hours before.

`lock.status`: `pending` (fee not paid), `active`, `used`, `expired`, `cancelled` (never paid). `covered` is what we
paid out under it. Refusal codes: `price_lock_off` (403); `already_locked`, `not_available`, `bad_state` (409);
`payment_incomplete` (402); `bad_request` (400, test card outside sandbox); `not_found` (404); key codes (503).

## Studio Plus (Phase 4)

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| GET | `/api/commerce/plus` | user | | `PlusStatus` |
| POST | `/api/commerce/plus` | user (not a guest) | | `PlusCheckout` |
| POST | `/api/commerce/plus/cancel` | user | | `PlusStatus` |
| POST | `/api/commerce/plus/resume` | user | | `PlusStatus` |
| POST | `/api/commerce/plus/portal` | user | | `{ url }`: Stripe's billing page, or `null` for a test subscription |

$39 a year. `entitlements` is what the traveler may use: `{ plus, subscribed, enforced, priceWatchLimit, groupMax,
offlineDossier }`. Free: 1 watched upcoming trip, groups up to 4, no offline dossier. Plus: unlimited (`null`), up to
12, offline dossier. Enforcement is off by default (`PLUS_ENFORCE` unset): then everyone gets Plus entitlements
(`plus: true`, `enforced: false`), so nothing is limited locally. Use `entitlements` to gate features, never
`subscription`.

- **Start.** Mock: active at once (`status: "active"`, `url: null`). Stripe (test mode): `status: "pending"` and `url`
  to Stripe Checkout; Stripe sends the traveler back to `/plus?checkout=done` (or `?checkout=cancelled`), and the
  webhook makes it active (poll GET until `entitlements.subscribed`).
- **Cancel.** At the end of the period: Plus stays until `subscription.currentPeriodEnd`
  (`cancelAtPeriodEnd: true`), nothing is refunded for the rest of it.
- **Resume.** Takes back a cancellation while Plus is still in force (`cancelAtPeriodEnd` back to `false`, it renews as
  before). A no-op when nothing was cancelled. Stripe calls carry an idempotency key that includes the subscription's
  last change, so cancel, resume, cancel again each reach Stripe instead of replaying the first answer.
- **Billing page.** Stripe's customer portal (update the card after a failed renewal, read invoices), returning to
  `/plus`. A mock subscription has no card, so `url` is `null`.
- `subscription.status`: `active`, `trialing`, `past_due` (a renewal payment failed; Stripe retries; still Plus),
  `canceled`, `expired`, `incomplete`. `features` are the lines for the upgrade screen.

Refusal codes: `guest` (403, a guest session starting Plus), `already_plus` (409), `not_subscribed` (404),
`not_ready` (409, Stripe still setting it up), key codes (503). The group limit is exported as `groupMaxFor(db, organizerId)` for the join flow.

## Group cost split (Phase 4)

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| GET | `/api/commerce/trips/[id]/split` | trip owner or member | | `{ splits: GroupSplit[] }` (newest order first) |
| POST | `/api/commerce/orders/[id]/split` | organizer or a member of that order | `SettleRequest` | `GroupSplit` |

On a group trip (two or more travelers in `trip_members`), the organizer pays the whole order and each traveler's
share is recorded when it is paid: by `share_weight`, rounded down, the remainder on the organizer. **No money moves
between travelers through Trip Studio**: show `note` ("Trip Studio doesn't move money between travelers ...").
Members settle up with the organizer directly.

- Member: `{ action: "paid" }` (owed -> marked_paid), `{ action: "unpaid" }` (back to owed) for their own share.
- Organizer: `{ action: "confirm", userId }` (-> confirmed), `{ action: "waive", userId }` (-> waived),
  `{ action: "reopen", userId }` (-> owed) for a member's share.
- Share `status`: `organizer` (the organizer's own), `owed`, `marked_paid`, `confirmed`, `waived`, `void` (the
  booking was cancelled). `outstanding` is owed + marked but not confirmed. `total` is what the organizer paid and
  kept paying (captured less refunds).

Refusal codes: `forbidden` (403: someone else's share, or an organizer action by a member); `bad_state` (409: already
in that state, or void); `bad_request` (400); `not_found` (404, also for anyone outside the trip).

## Webhooks

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| POST | `/api/commerce/stripe/webhook` | `Stripe-Signature` | Stripe event (raw) | `{ received: true, eventId, type, handled, duplicate, ignored }` |
| POST | `/api/partners/koolee/webhook` | `x-koolee-signature` + `x-koolee-timestamp` | Koolee event (raw) | `{ received: true, eventId, type, duplicate, matched, tripId }` (200; 202 when no trip matched) |

**Stripe.** Verified against `STRIPE_WEBHOOK_SECRET` (comma-separated for several endpoints, e.g. the platform and the
Connect endpoint), five-minute tolerance. Handled: `account.updated` and `transfer.reversed` (payouts),
`checkout.session.completed` (a Plus checkout), `customer.subscription.created|updated|deleted`,
`invoice.payment_failed` (Plus). Each event id is handled once; a retried delivery answers `duplicate: true`. Live
events are ignored unless `COMMERCE_LIVE=1`. Errors: 503 `webhook_off` (no secret), 400 `bad_signature`,
`bad_payload`; a handler failure answers 500 so Stripe retries.

**Koolee** (our proposal, until Koolee confirms its format). JSON
`{ id, type, created_at, data: { reference, booking_id, airport, bags, pickup_start, pickup_end, airline, ... } }`.
`reference` is the `ts_click` value from our booking link (our click id), which ties the event to the trip.
Headers: `x-koolee-timestamp: <unix seconds>`, `x-koolee-signature: sha256=<hex>` where the hex is
HMAC-SHA256(`KOOLEE_WEBHOOK_SECRET`, `"<timestamp>.<raw body>"`). The timestamp is signed with the body so the
five-minute window cannot be replayed around. Constant-time comparison. Each event id is stored once; the trip's
owner gets a `koolee` notification. Errors: 503 `webhook_off`, 401 `bad_signature` (missing, malformed, stale or
wrong), 400 `bad_payload`, 413 `too_large` (over 64 KB). An event whose reference matches no trip is stored and
answered 202 `matched: false`.

## Admin and development

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| POST | `/api/commerce/admin/commissions` | admin | `{ reports: CommissionReport[] }` (1 to 500) | `{ results: [{ externalId, id, status, created, credited, reversed, creditUserId }] }` |
| POST | `/api/commerce/dev/commission` | dev routes on, mock mode | `{ orderId, status?: "confirmed" \| "reversed" }` | `{ results }` |
| POST | `/api/commerce/admin/commissions/import` | admin | `CommissionImportRequest` (`{ partner: "getyourguide" \| "viator" \| "awin", csv, apply? }`) | `CommissionImportResult` |
| POST | `/api/commerce/dev/koolee` | dev routes on | `{ tripId, type, bags?, airport? }` | `{ eventId, type, duplicate, matched, tripId }` |

Admin import records each partner report row once per `(partner, externalId)`; `clickRef` is the sub id the partner
echoed back (our click id), which finds the trip, the viewer and the author. Rows move pending, confirmed, reversed,
never back. The author is credited when a row is confirmed and debited if it is reversed later.

**CSV import.** Paste a partner's commission export (comma, semicolon or tab separated, header row first). The
default is a dry run: `rows` says per line what applying would do (`new`, `update`, `unchanged`, `skip` with `error`)
and `columns` which header each field was read from; show it, then POST again with `apply: true`. Applying records
each row once per `(partner, externalId)`, so the same file twice changes nothing. Statuses: earned rows are
`confirmed`; booked rows are `pending` until their travel date has passed (GetYourGuide, Viator) or the advertiser
approves (Awin); cancelled rows are `reversed`. Awin rows from an advertiser other than `AWIN_BOOKING_MID` are skipped.
Column names live in `packages/commerce/src/report-columns.ts`. Codes: `unknown_columns` (400: not that partner's
export), `empty_report` (400), `too_many_rows` (413: over 5,000).

The dev Koolee route sends a signed Koolee event for one of your trips through the real webhook handler (with
`KOOLEE_WEBHOOK_SECRET`, or a throwaway secret when unset), so the trip's Koolee status and the notification can be
seen. Repeat it with `pickup_scheduled`, `picked_up`, `at_airport`, `checked_in` to walk the timeline.

The dev commission route plays the partner for one of your mock orders: it confirms (or reverses) its commissions now instead of
after the stay, so the author's credit and the wallet can be seen without waiting. Mock commissions also confirm by
themselves after the stay's checkout date (worker).

## Notifications

Commerce writes into `notifications` with the social layer's shape (`data.text`, `data.href`):

| Kind | When | `href` | Extra `data` |
|---|---|---|---|
| `credit` | an author's share is credited; a copy's match credit | `/wallet` | `amountMinor`, `currency`, `demo`, `commissionId` or `orderId` |
| `booking` | an order is paid (all or some booked) | `/trips/<id>` | `orderId`, `status`, `demo` |
| `price_drop` | a watched stay drops at least 5% and at least 10.00 in its currency | `/trips/<id>?checkout=1` | `items: [{ label, wasMinor, nowMinor, currency }]` |
| `koolee` | 72 hours before a flight from JFK, LGA or EWR (once per trip) | `/trips/<id>?koolee=1` | `airport`, `departsAt`, `pickupDate`, `destination`, `totalMinor` |
| `koolee` | a Koolee webhook event for the trip | `/trips/<id>?koolee=1` | `event`, `eventId`, `bookingRef` |
| `payout` | a payout was sent, failed or was returned; the payout account became ready | `/wallet` | `payoutId`, `amountMinor`, `currency`, `status` |
| `price_lock` | a lock is paid, ends in 12 hours, or ended unused | `/trips/<id>?lock=1` | `lockId`, `status` (`active`, `ending`, `expired`) |
| `plus` | Studio Plus started, was cancelled, or a renewal payment failed | `/plus` | `status` |
| `settlement` | a member's share of a group order; a member says they paid; the organizer confirmed or waived it | `/trips/<id>?split=<orderId>` | `orderId`, `amountMinor`, `status` |

## Worker

`apps/worker/src/commerce.ts` runs every `COMMERCE_SCAN_MINUTES` (default 5; `COMMERCE_SCHEDULER=off` stops it):
price snapshots for newly locked trip versions, the Koolee reminder, the price watch (each upcoming trip at most every
6 hours, stays only, through the stay provider: in mock no network), mock commissions that are due, and expiring
checkouts whose holds ran out an hour ago, Price Locks (the 12-hour reminder, ending unused ones, cancelling unpaid
ones after an hour) and payouts Stripe did not answer (sent again under the same idempotency key).

## Configuration

| Variable | Default | What it does |
|---|---|---|
| `BOOKING_MODE` | `mock` | `mock`, `sandbox` or `live`. `BOOKING_MODE_LITEAPI`, `BOOKING_MODE_DUFFEL`, `BOOKING_MODE_STRIPE` override one provider. |
| `COMMERCE_LIVE` | off | Must be `1` for `live`; otherwise live is refused. |
| `LITEAPI_KEY` | | Stays in sandbox (sandbox key) and live (`prod_` key). |
| `DUFFEL_TOKEN` | | Flights (`duffel_test_` in sandbox). Only used with `FLIGHTS_IN_CHECKOUT=1`. |
| `STRIPE_SECRET_KEY` | | `sk_test_` in sandbox; `sk_live_` is refused unless live is enabled. The browser needs the matching publishable key. |
| `GYG_PARTNER_ID`, `VIATOR_PID` | | Activity links (GetYourGuide first, else Viator). |
| `AWIN_ID`, `AWIN_BOOKING_MID` | | Booking.com links through Awin (both needed). |
| `AIRALO_REF` | | Airalo's tracking link (https URL from Impact). |
| `INSURANCE_AFF_URL` | | The insurance partner's affiliate URL (https). |
| `KOOLEE_BOOKING_URL` | `https://getkoolee.com` | Koolee's booking page; parameter names are in `KOOLEE.params` in `packages/commerce/src/config.ts`. |
| `KOOLEE_REF` | `tripstudio` | The referral code sent to Koolee. |
| `FLIGHTS_IN_CHECKOUT` | off | `1` adds flights (Duffel) to checkout. |
| `PAYOUTS` | off | `1` turns on creator payouts, and makes a live commission's creator share cash credit (`creator`). |
| `PRICE_LOCK` | off | `1` turns on Price Lock. Locks already paid are honored even if it is turned off later. |
| `PLUS_ENFORCE` | off | `1` enforces the free tier's limits. Off: everyone gets Plus entitlements. |
| `STRIPE_WEBHOOK_SECRET` | | `whsec_...` (comma-separated for several endpoints). Without it the Stripe webhook refuses (503). |
| `STRIPE_PLUS_PRICE_ID` | | A Stripe Price for Plus; without it Checkout uses an inline $39/year price. |
| `KOOLEE_WEBHOOK_SECRET` | | Koolee's signing secret (comma-separated to rotate). Without it the Koolee webhook refuses (503). |
| `APP_URL` | the request's host | Where Stripe sends the traveler back (onboarding, Checkout), e.g. `https://tripstudio.app`. |
| `MOCK_PAYOUT_FAIL`, `MOCK_CANCEL_FAIL` | | Mock only: `1` refuses payouts; `stay:<baseId>,...` makes those cancellations fail. |
