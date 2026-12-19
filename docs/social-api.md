# Social API (Phase 0)

The routes behind the timeline, profiles, the public trip page and the post composer. Types are the Zod schemas in
`packages/protocol/src/social.ts`; logic is in `packages/social`. Every route answers JSON with `cache-control: no-store`.
A refusal is `{ ok: false, error: "<sentence to show>", code?: "<machine code>" }` with a 4xx status. Success bodies are
the objects below (no `ok` wrapper).

Server components may call `@trip/social` directly instead of going through these routes:
`const { db } = getEngine(); const user = await getSessionUser();` then e.g. `postForShareToken(db, token, user?.id ?? null)`.

Auth: "public" routes work signed out (viewer flags are then false). "user" routes need a session (guests included
unless noted); a signed-out call gets 401. Guests cannot have a profile, post, follow, ask or report (403,
`code: "guest"`); they can browse, save and copy.

## Feed

| Method | Path | Auth | Body / query | Returns |
|---|---|---|---|---|
| GET | `/api/feed` | public | `tab=for_you\|following\|airport`, `cursor?`, `airport?` (IATA; defaults to the viewer's home airport) | `FeedPage` |
| GET | `/api/discover/to` | public | `destination` (required), `from?` (IATA; widened to the metro group), `cursor?` | `FeedPage`: verified first, then booked, then newest; 12 a page; seen as the viewer (saves, copies, mutes) |

`following` signed out returns `{ items: [], next: null }`. `airport` with no airport known returns the same.

## Profiles

| Method | Path | Auth | Body / query | Returns |
|---|---|---|---|---|
| GET | `/api/me/profile` | user (not guest) | | `ProfileCard` (created on first call) |
| PATCH | `/api/me/profile` | user (not guest) | `{ handle?, name?, bio?, homeAirport? }` | `ProfileCard`; 409 `code: "handle_taken"` |
| POST | `/api/me/avatar` | user (not guest) | multipart `file` (image) | `{ avatarUrl }` |
| DELETE | `/api/me/avatar` | user (not guest) | | `{ avatarUrl: null }` |
| GET | `/api/me/saved` | user | | `{ items: FeedItem[] }` |
| GET | `/api/profiles/[handle]` | public | `offset?` | `{ profile: Profile, posts: FeedItem[] }`; 404 |
| GET | `/api/profiles/[handle]/people` | public | `which=followers\|following` | `{ people: ProfileCard[] }` |
| POST / DELETE | `/api/profiles/[handle]/mute` | user (not guest) | | `{ muted: boolean }` |

There is no follow button. Locking a copy of someone's trip follows them; muting removes the follow (the star stays).

## Posts

| Method | Path | Auth | Body / query | Returns |
|---|---|---|---|---|
| POST | `/api/trips/[id]/post` | owner (not guest) | | `PostDraft` (the trip's post, created as a draft on first call; trip must be locked) |
| GET | `/api/posts/[id]` | public | | `PostDetail` (published and visible, or the author's own) |
| GET | `/api/posts/[id]/draft` | author | | `PostDraft` |
| PATCH | `/api/posts/[id]` | author | `PostPatch` | `PostDraft` |
| POST | `/api/posts/[id]/publish` | author | | `PostDraft` |
| POST | `/api/posts/[id]/unpublish` | author | | `PostDraft` |
| DELETE | `/api/posts/[id]` | author | | `{ ok: true }` |
| POST | `/api/posts/[id]/save` | user | | `{ saved: boolean }` (toggles) |
| POST | `/api/posts/[id]/view` | public | | 204 |
| POST | `/api/posts/[id]/event` | public | `{ kind: "copy_tap" }`, or `{ kind: "share"\|"download"\|"link_copy", channel: "card"\|"reel" }` | 204. 400 for any other body. Counts for the cheap tests: a Copy tap from anyone but the author; share-kit actions only from the author; published posts only. One that does not count is still 204 |
| POST | `/api/posts/[id]/report` | user (not guest) | `{ reason: "spam"\|"fake"\|"unsafe"\|"offensive"\|"other", detail? }` | `{ ok: true }` |
| GET | `/api/posts/[id]/more` | public | | `{ items: FeedItem[] }` |
| GET | `/api/share/[token]/post` | public | | `{ post: PostDetail \| null }` |

## Media (on a post)

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| POST | `/api/posts/[id]/media` | author | multipart `file`, `alt?`, `dayIndex?` | `PostMedia` (location data stripped on the server) |
| DELETE | `/api/posts/[id]/media/[mediaId]` | author | | `{ ok: true }` |
| POST | `/api/posts/[id]/embed` | author | `{ url }` (Instagram, TikTok or YouTube link) | `PostMedia` (kind `embed`) |
| GET | `/api/media/[id]` | public if the post is visible, else author | `Range` supported | the bytes |
| GET | `/api/media/avatar/[userId]` | public | | the bytes |

Embeds render as a click-to-load facade: nothing loads from the third party until the reader taps it.

Uploads: JPEG, PNG or WebP photos (up to 15 MB) and MP4, MOV or WebM clips (up to 50 MB); avatars are photos up to
5 MB. Both POSTs answer 201. The type is read from the bytes, never the name or header. Call `prepareUpload(file)` from
`@/lib/media/reencode` before sending a photo: it re-encodes it in the browser (longest side 2560 px) and drops EXIF.
A post holds 20 items. Refusal codes: `guest` (403), `not_found` (404), `media_full` and `duplicate` (409),
`too_large` (413), `unsupported_type`, `type_mismatch`, `heic` and `no_video` (415), `damaged`, `bad_link`,
`no_file` (400). The stored embed keeps `{ id, frame }` (the iframe source built from the ID) next to the oEmbed fields.

Embed thumbnails expire (Instagram and TikTok sign their picture URLs). Two things keep them fresh, neither in a page's
way. A reader who hits a dead picture (`GET /api/media/[id]/thumb` sees a 403 or 404 from the CDN) triggers one oEmbed
refresh, at most once an hour per embed. The worker (`apps/worker/src/embeds.ts`, on unless `EMBED_REFRESH=0`) asks oEmbed
again for embeds that have gone `EMBED_REFRESH_DAYS` (default 3; YouTube, whose pictures do not expire, ten times that)
without a check: `EMBED_REFRESH_BATCH` (10) at a time, one request at a time with a pause, every `EMBED_REFRESH_MINUTES`
(15). A provider that fails (timeout, 429, 5xx) is not held against the embed: it is asked again in an hour, and a provider
that fails three times in a row is left alone for the rest of the pass. A post that is gone (404/410, or YouTube's
401/403) or a picture that no longer loads doubles the wait per failure (up to 16 times) and, after three failures or at
once for a removed post, drops the stored thumbnail: `PostMedia.embed.thumbnail` becomes `null` and the page, the book
and the print files fall back to the plain link card (title, author, provider, link). A later good answer restores it.
Instagram's oEmbed needs `META_OEMBED_TOKEN`; without it Instagram embeds are not checked. State lives in the embed's
own JSON (`thumbNextAt`, `thumbCheckedAt`, `thumbFailures`, `thumbBroken`), so there is no schema of its own.

## Copying a trip

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| POST | `/api/trips/fork` | user (guests too) | `{ shareToken, changes?: ForkChanges, via?: "story"\|"reel" }` | `{ tripId }` (201). 404 `not_found`; 400 `past_dates` or `bad_changes` |

The copy opens in the Studio at `/trips/{tripId}`. `TripView.lineage` is `{ shareToken, title }` for a copy.

`via` says the visitor reached the trip through a story card or route reel link (the share kit's Copy link adds
`?via=story` or `?via=reel` to the trip page address; the page keeps it for the tab). It is stored on the copy
(`trip_forks.via`) for cheap test 5. An unknown value is dropped, not refused.

## Questions ("Ask the traveler")

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| GET | `/api/posts/[id]/questions` | public | | `{ questions: Question[] }` |
| POST | `/api/posts/[id]/questions` | user (not guest) | `{ body, place? }` | `Question` |
| POST | `/api/questions/[id]/answer` | the post's author | `{ answer }` | `Question` (also becomes a place note the planner reads) |
| POST | `/api/questions/[id]/hide` | the post's author | | `{ ok: true }` |

## Notifications and wishlist

| Method | Path | Auth | Body / query | Returns |
|---|---|---|---|---|
| GET | `/api/notifications` | user | `cursor?` | `{ items: NotificationItem[], unread: number, next: string \| null }` |
| GET | `/api/notifications/count` | user | | `{ unread: number }` |
| POST | `/api/notifications/read` | user | `{ ids?: string[] }` (none: all) | `{ unread: number }` |
| GET | `/api/me/wishlist` | user | | `{ items: { key: string, label: string }[] }` |
| POST | `/api/me/wishlist` | user | `{ destination }` | `{ items: ... }` |
| DELETE | `/api/me/wishlist` | user | `key=` | `{ items: ... }` |

## Moderation

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| GET | `/api/admin/reports` | admin | | `{ reports: { id, postId, shareToken, title, author, reason, detail, count, createdAt }[] }` |
| POST | `/api/admin/reports/[id]` | admin | `{ action: "dismiss" \| "hide" }` | `{ ok: true }` |

## Roadmap numbers

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| GET | `/api/admin/growth` | admin | | `Growth` (`apps/web/src/lib/server/growth.ts`): the cheap tests (`tests`), and each phase's exit numbers (`social`, `linking`, `checkout`, `live`) with `met` |

The same numbers are on `/admin/growth`. Demo posts and demo accounts never count. Rates are `{ num, den, rate }`,
with `rate: null` when nothing is under them yet.

## Group trips (Phase 4)

Friends join a trip through an invite link, see it read-only, vote on what is open, and split the cost at checkout.
The organizer (the trip's owner) still decides; votes are shown to them. Up to 12 travelers. Types: `GroupState`,
`GroupMember`, `GroupTally` in `packages/protocol/src/social.ts`.

| Method | Path | Auth | Body / query | Returns |
|---|---|---|---|---|
| GET | `/api/trips/[id]/group` | organizer or member | | `GroupState` (404 for anyone else) |
| POST | `/api/trips/[id]/group/invite` | organizer | | `{ token, url, expiresAt, usesLeft }` (the open link, or a new one) |
| DELETE | `/api/trips/[id]/group/invite` | organizer | | `{ ok: true }` (closes open links) |
| GET | `/api/join/[token]` | public | | `{ tripId, title, organizer, members, open }` |
| POST | `/api/join/[token]` | user (not guest) | | `{ tripId }` (410 `closed`, 409 `full`) |
| GET | `/api/trips/[id]/group/view` | organizer or member | | `TripView` (members get the choices and the plan, not the organizer's messages or bookings) |
| POST | `/api/trips/[id]/group/vote` | organizer or member | `{ target: "duel:<card id>" \| "slot:<slot id>", choice: "a" \| "b" \| <option id> }` | `{ tallies: GroupTally[] }` |
| DELETE | `/api/trips/[id]/group/vote` | organizer or member | `target=` | `{ tallies }` |
| DELETE | `/api/trips/[id]/group/members/[userId]` | organizer, or the member themself | | `{ ok: true }` |
| PATCH | `/api/trips/[id]/group/members/[userId]` | organizer | `{ shareWeight }` (1 = equal share, 0 = covered) | `{ ok: true }` |
| GET | `/api/me/groups` | user | | `{ trips: { tripId, title, status, organizer, members }[] }` |

`splitCost(totalMinor, members)` in `@trip/social` turns share weights into whole-cent amounts for checkout.

## Trip Wrapped, budget twin and partners

| Method | Path | Auth | Body / query | Returns |
|---|---|---|---|---|
| GET | `/api/me/wrapped` | user | `year?` | `Wrapped` (trips, nights, km, countries, places, longest, furthest, copies, booked copies, stars, most copied) |
| POST | `/api/posts/[id]/twin` | user | `{ perPerson? }` | `{ tripId, prompt }` (201): a new trip with the same feel, somewhere cheaper |
| GET | `/api/public/trips` | public, CORS for `PARTNER_ORIGINS` | `to=<destination>&from=<IATA>&limit?` | `{ to, from, trips: [...] }`: published trips there, verified first (for Koolee's confirmation page) |

## Printed trip book

An A5 photo book of a live post, laid out by one page plan (`planBook`) that the screen book, the price and the print
files all share. Author only; the post must be published and visible (the printer reads it as a guest).

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| GET | `/share/[token]/book` | whoever can read the post | | the book on screen (A5 pages, "Print or save as PDF", order sheet for the author) |
| POST | `/api/posts/[id]/print/quote` | user | `{ quantity?, level?, countryCode?, postcode?, stateCode? }` | `{ quote: PrintQuote, book: { pages, format } }` |
| GET | `/api/posts/[id]/print/orders` | user | | `{ orders: PrintOrderView[] }` (the caller's, newest first) |
| POST | `/api/posts/[id]/print/orders` | member (not guest) | `{ quantity, level, address, email? }` | `{ order, quote }` (201): priced for the address, saved unpaid |
| GET | `/api/print-orders/[id]` | owner | | `{ order }` |
| POST | `/api/print-orders/[id]/pay` | owner | | `{ order }`: payment authorized (mock by default); 402 `declined` |
| POST | `/api/print/webhook` | Lulu, `Lulu-HMAC-SHA256` header | Lulu's `PRINT_JOB_STATUS_CHANGED` | `{ ok, matched }` (404 unless `PRINT_ORDERS=1` and both Lulu keys) |
| POST | `/api/dev/print-orders/[id]` | owner, dev only (404 in production) | `{ status: "in_production" \| "shipped" \| "rejected" \| "cancelled" }` | `{ order }`: plays the mock printer |

Order status: `quoted -> paid -> submitting -> submitted -> in_production -> shipped`, or `rejected` / `cancelled` (refunded) /
`failed` (payment released). The address is stored in the order row only, shown back as name, city and country, never
logged, and cleared 90 days after the order is final (at once for an abandoned or orphaned order).

**Money and the printer.** `quote` and `orders` work in mock from the start (sample prices, no card, no printer).
`PRINT_ORDERS=1` plus `LULU_CLIENT_KEY` and `LULU_CLIENT_SECRET` switches the printer to Lulu (`LULU_SANDBOX=1` for their
sandbox); a live printer is never paired with test money. Payment is `@trip/commerce`'s provider: authorized at `pay`,
captured by the worker once the printer has the job, released if the job cannot be sent, refunded if the printer turns it
down later.

**The worker** (`apps/worker/src/print.ts`, only with `PRINT_ORDERS=1`, every `PRINT_SCAN_SECONDS`, default 60) takes paid
orders, renders the two print files with headless Chromium from `/share/[token]/book/print/interior` and `/cover` (they
open only with a signed, 30-minute render key for that order: `PRINT_RENDER_SECRET`, else derived from the service key),
checks each PDF (page count, page size within 0.5 mm, every font embedded), stores them in the private `print-files`
bucket, sends the job with 14-day signed links, then captures payment. It also asks the printer about orders quiet for
`PRINT_POLL_MINUTES` (30) in case a webhook never came, refunds, and sweeps addresses. Chromium reaches the app at
`PRINT_RENDER_ORIGIN` (else `localhost:$WEB_PORT`); the back cover names `PUBLIC_APP_ORIGIN`. When an order first becomes
`shipped` the author gets a notification (kind `booking`, linking to the book page).

**Print files** (Lulu's Book Creation Guide numbers, all from `@trip/social`'s `print.ts`):

- Interior: one page per sheet at trim plus 3.175 mm bleed on every side (154.35 x 216.35 mm for A5), padded with note pages
  to an even count of at least 32. Words, folios and faces sit inside the 12.7 mm safety margin; the inside margin is
  `max(18 mm, gutterMm(pages))`, wider for thicker books. Photos and cover colour run into the bleed on the outer sides.
- Cover: one PDF, one spread (back, spine, front), `coverSize(pages)` wide: `2 x (148 + 3.175) + spine` by `210 + 2 x 3.175` mm.
  `spineWidthMm(pages, pagesPerInch)` is the one spine formula: `(pages / pagesPerInch + 0.06) x 25.4` mm; `pagesPerInch`
  comes from the paper in the product code (`pagesPerInch(A5_BOOK)` is 444). Spine text only above 80 pages.
- Fonts are embedded (Chromium subsets them; variable fonts become Type 3 outlines), and the worker refuses a PDF with a
  font it would have to supply itself.
- Photos: every picture is measured where it is placed. Below 150 dpi it is flagged: a chip in the book's toolbar and a note
  in the order sheet (before anyone pays), and a `print.low_res` log line (order id, file, counts, lowest dpi) in the worker.
  The order is not refused.

**Mock end to end:** `Print this book` -> price -> address -> pay (demo) -> the worker renders and "sends" -> the order sheet
shows `At the printer`; in dev its "Start printing" and "Mark shipped" buttons call the simulator, which uses the same status
code as the Lulu webhook, so tracking, the shipped notice and refunds behave as they would live. Tests: `packages/social/test/print*.test.ts`,
`apps/worker/test/print.test.ts`, `apps/web/test/print.webhook.db.test.ts`, `apps/web/test/book.geometry.test.ts`.

## Instagram import and Meta's callbacks

Behind `IG_IMPORT=1` (and `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `APP_ENCRYPTION_KEY`). A traveler with an Instagram
Business or Creator account connects it, picks their own posts, and each becomes an embed on the post (a link, never a copy).
The access token is sealed with AES-256-GCM bound to the user id, never logged, and sent only to Instagram's own hosts.
`INSTAGRAM_REDIRECT_URI` pins the redirect (it must match the one registered in the Meta app).

| Method | Path | Auth | Body / query | Returns |
|---|---|---|---|---|
| GET | `/api/instagram/connect` | user (not guest) | `next=` | 303 to Instagram's consent screen (state in a sealed, http-only cookie) |
| DELETE | `/api/instagram/connect` | member | | `{ connected: false, removed }`: forget our token |
| GET | `/api/instagram/callback` | the browser coming back | `code`, `state` | 303 to `next` with `?instagram=connected\|denied\|error\|guest` |
| GET | `/api/instagram/media` | member | | `{ username, items: [{ id, permalink, thumbnail, caption, timestamp, type }] }` |
| POST | `/api/posts/[id]/instagram` | author | `{ mediaIds: string[] }` (1 to 20) | `{ added: PostMedia[], skipped: string[] }` (201) |
| POST | `/api/instagram/deauthorize` | Meta, form `signed_request` | | `{ ok: true }` |
| POST | `/api/instagram/data-deletion` | Meta, form `signed_request` | | `{ url, confirmation_code }` |
| GET | `/api/instagram/data-deletion/status` | public | `code=` | an HTML page (404 for an unknown or altered code) |

**Meta's callbacks** are checked, not trusted. `signed_request` is `<signature>.<payload>`, both base64url; the signature must be
the HMAC-SHA256 of the payload string keyed with the app secret (compared in constant time), the payload's `algorithm` must be
`HMAC-SHA256`, and its `user_id` a plain number (kept as text, so 17-digit ids lose nothing). Anything else is a 400 and
changes nothing. Deauthorize deletes the connection and its sealed token; imported embeds stay until deletion is asked for.
Data deletion deletes the connection and every embed that came in through the import (marked when imported, matched by the
app-scoped id), keeps links the traveler pasted, and answers `{ url, confirmation_code }`: the status page URL and a code that
carries the time and the count, signed with the app secret, so the page can vouch for it without keeping any record of the
person. **Both callbacks answer whenever `INSTAGRAM_APP_SECRET` is set, even with `IG_IMPORT` off**: a deletion request
must be honoured after the import is switched off. Register `https://<host>/api/instagram/deauthorize` and
`/api/instagram/data-deletion` in the Meta app, and the data-deletion callback must be a public HTTPS URL.
