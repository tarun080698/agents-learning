# Trip Engine: build spec (read this first)

Clean-slate rebuild. Product blueprint: `docs/blueprint.html` (open it for the experience, UI and engine design).
Old app lives in `legacy/` for reference only. Never import from it.

## Non-negotiables
- Contracts are code: `packages/protocol/src/*` (Zod schemas: Brief, Slot, TripOption, Card payloads, Action, AGENT_IO, TripView, Dossier)
  and `packages/engine/src/contracts.ts` (EngineApi, WorkerApi, Algos, KnowledgeApi). **Do not change them.** If a contract is truly
  wrong, make the smallest additive change (new optional field) and list it in your final report.
- Stay inside the directories you own (listed in your brief). Other agents are editing the rest of the repo right now.
- TypeScript strict, ESM, no `any` in exported signatures. Every package: `pnpm --filter <name> typecheck` and `test` must pass.
- Add a dependency with `pnpm add --filter <package> <dep>` (retry once if the lockfile is busy). Do not run a bare `pnpm install` loop.
- Never print or log secrets. Read keys from the environment (`.env.local` at repo root; scripts use `tsx --env-file=../../.env.local`).
- No AI/Claude attribution anywhere (code comments, commits, docs). Do not commit; the lead commits.
- Never run `supabase db reset`, never delete files outside your directories, never touch `legacy/`.

## Runtime
- Local Supabase is running (Docker). Postgres: `DATABASE_URL` (postgresql://postgres:postgres@127.0.0.1:54322/postgres).
  API: http://127.0.0.1:54321. Studio: http://127.0.0.1:54323. Mailpit: http://127.0.0.1:54324.
- Schema: `supabase/migrations/20261121042028_engine_core.sql` (trips, trip_events + `append_event()`, slots, options, cards, runs,
  tasks, taste_profiles, memories, destination_packs, cost_ledger, pgmq queue `agent_tasks`, RLS, realtime on trip_events/cards/slots/tasks).
  Need another table? Add a NEW migration file in `supabase/migrations/` (timestamp prefix later than existing), apply with
  `supabase migration up --local < /dev/null`, and include the SQL in your final report.
- Server-side DB access: `postgres` (porsager) with `DATABASE_URL` and transactions. The browser uses supabase-js only for auth + realtime.
- Env switches: `MOCK_AGENTS=auto|true|false` (auto = mock when `ANTHROPIC_API_KEY` is empty), `MOCK_DELAY_MS` (default 700),
  `WORKER_CONCURRENCY` (default 8).

## Architecture in one page
```
Browser (apps/web)  --POST action-->  API route  --engine.dispatch()-->  Postgres (ledger, slots, cards, tasks) + pgmq
        ^                                                                         |
        |  realtime ping (cards/slots/tasks) -> refetch GET /api/trips/:id/view   v
        +------------------------------------------------------------  apps/worker: readQueue -> claimTask ->
                                                                        agents.runAgent() -> engine.completeTask()
```
- **Engine tick** (inside one transaction holding `pg_advisory_xact_lock` per trip): load state -> reduce(action or task result)
  -> append events -> resolve staleness -> **plan** (which tasks to enqueue, incl. speculative) -> **direct** (card ops) -> persist.
- **Agents never write to the DB.** They return typed output; the engine validates (AGENT_IO[agent].out), ranks, stores options, emits cards.
- **Deterministic first:** dates, money, distances, schedules, ranking, staleness, impact previews, card pacing are code.
  Models do research, judgment and wording only.

## Slots (decision graph)
`brief` -> `route` -> `flights`, `stay:<baseId>` (one per base), `logistics` -> `days` (needs route + stays; flights soft) -> `dining` -> `review`.
Required: brief, route, flights, every stay, days, logistics, review. Optional: dining. Slots for stays are created when a route is decided.
`inputsHash` = hash of the exact inputs a slot was researched with; mismatch after an upstream change => `stale` (re-validate quietly,
reopen only if it no longer holds). Decisions can be `user`, `delegated` ("You pick"), `express`, or `external` (bring your own).

## Journey rules (Guided lane; target <= 5 min to lock, see blueprint "Five-minute journey")
1. `createTrip` stores the prompt and enqueues `intake`. Intake returns brief patch, assumptions, blockers, title, ack.
2. Blockers (max 2 questions, usually just dates) go out as one `ask` card with assumption chips. Never ask what can be inferred.
3. **Speculation:** as soon as destination is known, enqueue `strategist` (+ `discovery_scout`). When shapes arrive, before the user picks,
   start `flight_scout`, `stay_scout` (per base), `experience_curator`, `logistics_officer` for the recommended shape (`speculative=true`).
   If the user picks another shape, cancel those tasks and re-plan. When a stay is likely (best_fit), start composing days speculatively.
4. **Director** releases ONE primary card at a time, in leverage order: ask -> route options -> flights -> each stay -> day plan -> dining
   -> checklist -> review/lock. While the next primary card is not ready and a task has been running > 3 s, it fills the wait with a
   `duel` (max 5 per trip, picked by info gain) or a `discovery` (max 1 per chapter). Max 2 questions in a row. One gate at a time.
   Every primary card is preceded by a short Concierge `message` (<= 2 sentences, leads with the pick and its reason).
5. Options cards always show <= 3 options: best_fit, best_value, wildcard, with `pickId` + `because`. `delegate` picks best_fit.
   `express` delegates every open slot as its options arrive, then shows the review card.
6. `refine` re-runs only that slot (or one day) with the text as a constraint; `reject` stores the reason and it becomes a hard filter.
7. Days: `experience_curator` output -> `algos.solveDays` -> `composer` (narrative, optional solver hints) -> `critic` (scope "days")
   -> `day_plan` card with findings. A finding's `fix.instruction` can be applied as a refine.
8. Brief edits that would invalidate decided slots go through a `gate` card with `previewImpact` first (`edit_brief.confirmed=false`).
9. Review: `critic` (scope "final") + `computeBudget` -> `review` card. `lock` requires zero blockers: trip.status=ready, version+1,
   slots locked, share token created, `reveal` card. `amend` reopens only affected slots; re-lock bumps the version.
10. Trip status: draft (no decision yet) -> planning -> ready (locked). `undo` reverts the last decision event.

## Mock mode
Every agent has a deterministic mock (Vietnam fixtures matching the blueprint walkthrough: central route Hoi An 3N + Da Nang 1N,
JFK<->DAD via ICN $1,120, riverside boutique $78, My Khe beachfront $65, 5 composed days, Dragon Bridge weekday finding, e-visa/eSIM
checklist, lantern-boat discovery). Mocks sleep `MOCK_DELAY_MS` (+ jitter per agent) so UI pacing is visible. Mock options carry
sources too. The whole journey must reach lock in mock mode with no network.

## Real mode (Claude)
Use `@anthropic-ai/sdk` (TypeScript). Models: `claude-opus-5-5` (concierge effort low + `speed:"fast"`, strategist high + fast,
composer medium + fast, critic high), `claude-sonnet-5-5` (scouts, effort medium, tools: `web_search_20260209`, `web_fetch_20260209`
plus custom tools for Places/Routes/weather/FX), `claude-haiku-5-5` (intake, memory_keeper). Structured outputs via
`output_config.format` (Zod helpers); `strict: true` on custom tools; never forced `tool_choice`; adaptive thinking; set effort
explicitly; prompt caching on the frozen persona/system block; hard timeout per agent; report token usage. Reference docs for the SDK
are in the `claude-api` skill (invoke it) — do not guess SDK shapes.
Grounding rule: no source, no option. Prices carry `freshness` (web-search fares = "estimate") and `checkedAt`.

## Photos
Option photos are strings the web app can load directly: `/api/photo?ref=<url-encoded Google Places photo resource name>&w=800`.
`packages/tools` exposes `fetchPlacePhoto(ref, w)` for that route. Nothing else hotlinks images.

## Auth (keep it simple)
Supabase email + password, no email confirmation. Seeded test user: `test@trip.local` / `trip-test-1234`. Plus "Continue as guest"
(Supabase anonymous sign-in). API routes read the session from cookies (`@supabase/ssr`) and pass `userId` to the engine.

## Ownership
| Dir | Owner |
|---|---|
| `packages/protocol`, `packages/engine/src/contracts.ts`, `supabase/migrations/2026112104*`, root config | lead (frozen) |
| `packages/engine/src/algos/**` | algos agent |
| `packages/engine/src/**` (everything else), `packages/engine/test/**` | engine agent |
| `packages/tools`, `packages/agents`, `packages/knowledge`, `apps/worker` | agents agent |
| `apps/web`, `packages/ui`, `e2e/` | web agent |

## M7: real-world trial runs (owner requirement, last build item)
Before calling the build done, run 5–7 complete trips end to end **in the UI with real agents** (no mocks) and check that each plan
makes sense in the real world. Cover: a short domestic hop (JFK → Chicago, 2 nights), long-haul (Vietnam 4N), a European city break,
a family beach trip, a multi-base trip (10+ nights), a non-US origin, and one deliberately awkward request.
Each run is judged on: correct parsing of origin/destination/dates; flights that a person would actually take (sane routing and
duration for the distance, right airports, no detours through another continent); real, open venues near each other; day plans that
fit opening hours and travel times; prices in a believable range; totals that add up; nothing left over from another destination.
Fix every defect found, then re-run that trip.

Engine rules that follow from this:
- **Everything stays editable** at any point: origin and destination airports, dates, travelers, budget, each decision. Changing the
  origin airport re-researches flights only.
- **Flight sanity checks in code** (reject the candidate, do not show it): total duration must be within a believable band for the
  great-circle distance (roughly distance/800 km/h + 1 h per stop + 2 h, with a hard ceiling of 2.2× the nonstop estimate);
  every connection airport must lie reasonably along the way (detour ratio ≤ 1.6 on short/medium haul, ≤ 1.35 on long haul);
  domestic and short-haul routes (< 3,000 km) allow at most one stop; origin/destination airports must match the brief.
- **Mocks must never look like real research for a different trip.** Outside the Vietnam fixture story, mock output is derived from
  the actual brief (right cities and airports, plausible distance-based durations) and the Studio shows a visible "Demo data" badge.

## Models and cost (owner decision, 21 Nov 2026)
Every agent runs on `claude-haiku-5-5` by default. Sonnet 5.5 is the ceiling and is opt-in per agent; Opus is not offered.
Defaults live in `packages/agents/src/meta.ts`; per-agent overrides (model, effort) live in the `agent_settings` table, are edited
on `/admin` ("Agent models"), and are re-read by the worker every 5 seconds (`agentConfig(agent)` is the only way to read them).
The eval judge runs on Haiku unless `JUDGE_MODEL=claude-sonnet-5-5`. Real-API spend must stay small: prefer unit tests, mock
journeys and single-agent runs; ask before any batch of real trips.

## Feature flags
Every flag has a safe default in `packages/engine/src/flags.ts` (`FLAG_DEFAULTS`, described by `FLAG_SPECS`); a row in the
`feature_flags` table overrides it and is removed again when the value goes back to the default. Flags are edited on `/admin`
("Flags", `GET`/`POST /api/admin/flags`, always through the engine's `saveFlag`) and read with `loadFlags`, which caches for a few
seconds per process. Journey-shaping flags (`JOURNEY_FLAGS`) are stored on the trip when it is created (`trips.flags`), so a change
applies to trips created from then on and `/admin` can show the funnel and time to lock by flag value; monitor flags are read
live. `monitor.price_recheck` is the one flag that spends money (each check is a paid agent run): it is off by default, takes an
explicit second tap to turn on, and is never switched on by a test.

## After the plan (M5)
- **Status** after the lock is derived in code (`packages/engine/src/lifecycle.ts`, `statusFor`): `ready` -> `booked` (every required
  bookable item has a booking: flights unless waived or booked outside, and every stay) -> `traveling` (from the start date) ->
  `completed` (after the end date, or "I'm back"). It is derived whenever a view, a trip list or a dossier is read and written
  down by the next tick; `archived` is a user action (`archive`). "Locked" means any of ready / booked / traveling / completed.
- **Bookings** live in the trip's meta (`bookings`), uploaded files in `booking_files` (bytea, server only). `booking_submit`
  starts the `booking_assistant` agent (Haiku; text always, PDF and image bytes attached by the worker for a real run only); the
  engine checks its answer against the decided option in code (`verifyBooking`: dates, airports, property name) and either
  attaches it or raises a notice with attach anyway / update the plan to match (an amendment: the slot becomes the traveler's
  own booking) / discard. `booking_mark` attaches without the agent. The public share page never carries codes, names or prices.
- **Trip Monitor** (`monitor.ts`, `runMonitor`): code-only rules for locked trips (forecast within ten days via Open-Meteo, checklist
  deadlines, check-in 24 h before each flight, required items still unbooked at 21 / 7 / 3 days). Findings become `notice` cards
  and the dossier's "Updates" list, each said once. The worker scans every `MONITOR_SCAN_MINUTES` (10) for trips not checked in
  `MONITOR_INTERVAL_HOURS` (6) and not touched in the last two minutes; the web calls it when a locked trip opens and on
  "Check now". `MONITOR_SCHEDULER=off` disables the scan. Price re-checks run the scouts and stay behind `monitor.price_recheck`.
- **Debrief** (`debrief_start`, `debrief_answer`): three answers become memory proposals in code (`debriefProposals`); the
  `memory_keeper` reads only the free text. Nothing is saved without a tap. A confirmed pace also becomes the next trip's
  starting pace, shown as an assumption.
- **Engagement signals** handled in the reducer: `hesitate` (one Concierge line per card), the third refine on a slot (wider
  search plus one sharper question), a backtracking `reopen` (impact gate first; `confirmed: true` skips it), the Express offer
  after N delegations (a notice), and "compare" (a code-built side-by-side line).
- **Warm-up**: `POST /api/warm` sends a Postgres NOTIFY (`requestWarm`) that the worker answers with its free keep-alive request.
