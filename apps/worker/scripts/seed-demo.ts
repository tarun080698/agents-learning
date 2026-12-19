/**
 * Demo content for the social timeline, on the LOCAL database only.
 *
 *   pnpm --filter @trip/worker seed:demo            # create (or top up) the demo authors, their trips and posts
 *   pnpm --filter @trip/worker seed:demo --clean    # remove every demo account and everything that hangs off it
 *   pnpm --filter @trip/worker seed:demo --only maya_eats,sam_goes_solo
 *
 * Each demo author is a real local account (email `demo-<name>@demo.trip.local`, a random password nobody knows)
 * with a profile marked `demo`. Their trips are planned by the mock agents in this process, on a queue of its own,
 * answered the way a traveler would answer them, and locked. Each post is written here by hand, published, marked
 * `demo`, and back-dated over the last two weeks so the timeline has an age spread.
 *
 * What it never does: call a model or any paid API, touch the dev worker's queue, or invent social proof. No stars,
 * copies, saves, follows, views, questions or reports are created; every count on a demo card is real (zero).
 *
 * Re-running skips what is already there. `--clean` deletes only accounts on the demo email domain.
 */
import { randomBytes } from "node:crypto";
import type { Action, Dossier, Moment, SpendLine, TripView } from "@trip/protocol";

/* ------------------------------------------------------------------ */
/* Mode: mock agents and a private queue, set before the engine loads   */
/* ------------------------------------------------------------------ */

const QUEUE = "agent_tasks_seed";
process.env.MOCK_AGENTS = "true";
process.env.AGENT_TASKS_QUEUE = QUEUE;
process.env.MOCK_DELAY_MS = "0";
// Nothing below may reach a paid API: without keys, no code path can.
delete process.env.ANTHROPIC_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
delete process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
function localOnly(name: string, raw: string | undefined): string {
  if (!raw) throw new Error(`${name} is not set (expected the local Supabase from .env.local)`);
  let host: string;
  try {
    host = new URL(raw).hostname;
  } catch {
    throw new Error(`${name} is not a URL`);
  }
  if (!LOCAL_HOSTS.has(host)) throw new Error(`${name} points at ${host}, not localhost: this seed only runs against the local database`);
  return raw;
}
const DATABASE_URL = localOnly("DATABASE_URL", process.env.DATABASE_URL);
const SUPABASE_URL = localOnly("NEXT_PUBLIC_SUPABASE_URL", process.env.NEXT_PUBLIC_SUPABASE_URL).replace(/\/+$/, "");
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";

const { isMock, runAgent } = await import("@trip/agents");
const { createDb, engine, queueName, workerApi } = await import("@trip/engine");
const social = await import("@trip/social");

if (queueName() !== QUEUE) throw new Error(`queue is ${queueName()}, expected ${QUEUE}`);
if (!isMock()) throw new Error("agents are not in mock mode");

const db = createDb(DATABASE_URL);
const args = process.argv.slice(2);
const CLEAN = args.includes("--clean");
const onlyArg = args.find((a) => a.startsWith("--only"));
const onlyList = onlyArg === undefined ? "" : onlyArg.includes("=") ? onlyArg.slice(onlyArg.indexOf("=") + 1) : args[args.indexOf(onlyArg) + 1] ?? "";
const ONLY = new Set(onlyList.split(",").map((s) => s.trim().replace(/^@/, "")).filter(Boolean));

const DOMAIN = "demo.trip.local";
const TEST_EMAIL = "test@trip.local";
const DAY = 86_400_000;
const LOCKED = new Set(["ready", "booked", "traveling", "completed"]);

/* ------------------------------------------------------------------ */
/* The demo authors and their trips                                    */
/* ------------------------------------------------------------------ */

interface MomentSpec { title: string; note: string; /** Matches a day-plan item, which sets the moment's day. Without it the moment has no day. */ find?: RegExp }
interface TripSpec {
  prompt: string;
  nights: number;
  /** The Vietnam pack route to pick when it is offered ("Central", "North with mountains", ...). */
  route?: string;
  /** When the post went up, in days before now, and how long after the trip ended. */
  postDaysAgo: number;
  homeAfter: number;
  caption: string;
  /** Candidates; the first three whose place is in the plan are used. */
  moments: MomentSpec[];
  changeNotes: string;
  spend?: SpendLine[];
}
interface AuthorSpec { slug: string; handle: string; name: string; bio: string; airport: string; joinedDaysAgo: number; trips: TripSpec[] }

const AUTHORS: AuthorSpec[] = [
  {
    slug: "maya", handle: "maya_eats", name: "Maya Okafor", airport: "JFK", joinedDaysAgo: 41,
    bio: "Queens-raised, noodle-obsessed. I plan trips around breakfast and work backwards.",
    trips: [
      {
        prompt: "Hoi An and Da Nang, 5 nights, two of us from JFK. Mostly here for the food.",
        nights: 5, route: "Central", postDaysAgo: 0.4, homeAfter: 3,
        caption: "Five nights between Hoi An and Da Nang with my sister. We had cao lau three days running and regret nothing. The plan kept mornings loose and put every evening in the Old Town, which was exactly right.",
        moments: [
          { title: "Breakfast at the Central Market", find: /central market/i, note: "Go before 8. The banh mi stall at the back corner is worth the queue." },
          { title: "Cooking class in Tra Que", find: /tra que|cooking class/i, note: "Half of it is the market walk and the herb gardens. Bring a hat." },
          { title: "The lantern boat", find: /lantern boat/i, note: "Touristy, yes. Still lovely. Twenty minutes is plenty." },
          { title: "Han Market on the way out", find: /han market/i, note: "Upstairs for coffee and dried mango to bring home." },
        ],
        changeNotes: "I'd swap one Da Nang night for a third in Hoi An. Da Nang was fine, but we kept taking a Grab back to the Old Town for dinner.",
        spend: [{ label: "Food and coffee", amount: 310 }, { label: "Grab rides", amount: 64 }, { label: "Tailor (two linen shirts)", amount: 85 }],
      },
      {
        prompt: "Saigon and the Mekong Delta, 6 nights solo from JFK. Street food and markets.",
        nights: 6, route: "South", postDaysAgo: 9.5, homeAfter: 6,
        caption: "Six nights solo in the south: Saigon, Can Tho for the floating market, then Phu Quoc to do nothing at all. Saigon at night on the back of a scooter is the part I'll remember.",
        moments: [
          { title: "Street food by scooter", find: /scooter/i, note: "Book the evening run, not the afternoon one. You eat about nine things." },
          { title: "Cai Rang at dawn", find: /cai rang|floating market/i, note: "The 5:30 start is real. Worth it once." },
          { title: "Ben Thanh Market", find: /ben thanh/i, note: "Eat at the stalls inside, shop somewhere else." },
          { title: "Sao Beach", find: /sao beach/i, note: "Go on a weekday. Weekends bring the day-trip boats." },
        ],
        changeNotes: "Three bases in six nights was one too many for a solo trip. Next time I'd skip Phu Quoc and give Saigon the extra nights.",
      },
    ],
  },
  {
    slug: "devpriya", handle: "dev_and_priya", name: "Dev and Priya", airport: "EWR", joinedDaysAgo: 58,
    bio: "Two engineers in Jersey City who plan trips like product launches. Carry-on only.",
    trips: [
      {
        prompt: "Hanoi, Ha Long Bay and Ninh Binh, 6 nights, two of us from EWR for our anniversary.",
        nights: 6, route: "North", postDaysAgo: 2.2, homeAfter: 4,
        caption: "Our fifth anniversary: Hanoi, a night on Ha Long Bay, then Ninh Binh. The overnight cruise was the splurge and the right call. The Old Quarter at 6am, before the scooters, is a different city.",
        moments: [
          { title: "A night on the bay", find: /ha long bay cruise|cruise/i, note: "Pick a boat that goes into Lan Ha Bay. Fewer boats, same cliffs." },
          { title: "Trang An by rowboat", find: /trang an/i, note: "Two hours of being rowed through caves. The rower sets the pace; tip them." },
          { title: "Street food in the Old Quarter", find: /street-food|street food/i, note: "Bun cha for lunch, not dinner. Most stalls sell out by 2pm." },
          { title: "Temple of Literature", find: /temple of literature/i, note: "Right at opening, before the school groups." },
        ],
        changeNotes: "We'd do Ninh Binh before Ha Long, not after. Ending on the boat would have beaten ending on a transfer day.",
      },
      {
        prompt: "Vietnam top to bottom, 12 nights, two of us from EWR.",
        nights: 12, route: "Full length", postDaysAgo: 12.8, homeAfter: 8,
        caption: "Twelve nights, Hanoi to the Mekong. Six hotels and not one missed connection. It's a lot of moving, but if you only get one big trip this year it covers the whole country.",
        moments: [
          { title: "Hue's Imperial City", find: /imperial city/i, note: "Go at 4pm. Better light, and the tour groups have gone." },
          { title: "Hoi An Old Town on foot", find: /old town on foot/i, note: "One ticket covers five sights and lasts the whole stay." },
          { title: "Cu Chi tunnels", find: /cu chi/i, note: "Go early. By noon it's hot and crowded underground." },
          { title: "Ha Long Bay", find: /ha long bay cruise|cruise/i, note: "One night is enough. Two is a lot of the same view." },
        ],
        changeNotes: "Six bases in twelve nights was tiring by week two. We'd cut Can Tho and give Hoi An two more nights.",
        spend: [{ label: "Food and drinks", amount: 820 }, { label: "Tours and tickets", amount: 260 }, { label: "Taxis and Grab", amount: 145 }],
      },
    ],
  },
  {
    slug: "lopez", handle: "the_lopez_four", name: "Ana López", airport: "LGA", joinedDaysAgo: 71,
    bio: "Two kids, two carry-ons, one rule: nobody walks 10k steps before lunch. Family trips out of LaGuardia.",
    trips: [
      {
        prompt: "Da Nang and Hoi An, 5 nights, family of four with two kids, from LGA. Beach time and a relaxed pace.",
        nights: 5, route: "Central", postDaysAgo: 5.1, homeAfter: 5,
        caption: "Five nights with a 6- and a 9-year-old. Beach mornings, Hoi An once the heat broke. The kids rated the basket boats above everything else, the beach included.",
        moments: [
          { title: "Basket boats in Cam Thanh", find: /basket boats/i, note: "Agree the price per boat first. The spinning is optional; the kids insisted." },
          { title: "My Khe Beach at sunrise", find: /my khe/i, note: "Jet lag made this easy. Back at the pool by 9." },
          { title: "Dragon Bridge show", find: /dragon bridge/i, note: "Weekends at 9pm. Stand back unless you want the spray." },
          { title: "An Bang Beach", find: /an bang/i, note: "Loungers are free if you buy lunch. Calmest water before 2pm." },
        ],
        changeNotes: "Plan one fewer thing a day with kids. Even the relaxed pace was a little full for a 6-year-old.",
        spend: [{ label: "Meals for four", amount: 540 }, { label: "Taxis and Grab", amount: 120 }, { label: "Snacks, pool toys, one lantern", amount: 75 }],
      },
      {
        prompt: "Saigon and Phu Quoc, 5 nights, family of four with two kids, from LGA. Beaches and easy days.",
        nights: 5, route: "South", postDaysAgo: 13.9, homeAfter: 45,
        caption: "Finally writing up our fall-break trip. Saigon was plenty with kids; Phu Quoc was the real holiday. The cable car out to Hon Thom is still their answer to \"what was the best part\".",
        moments: [
          { title: "Hon Thom cable car", find: /hon thom/i, note: "Go in the morning. By afternoon the queue for the way back is long." },
          { title: "Sao Beach", find: /sao beach/i, note: "Shallow and calm, good for small swimmers. Bring shade." },
          { title: "Independence Palace", find: /independence palace/i, note: "The basement war rooms held the kids' attention far longer than we expected." },
          { title: "Ben Thanh Market", find: /ben thanh/i, note: "Fresh fruit stalls on the west side. Skip the souvenir aisles." },
        ],
        changeNotes: "Fly straight into Phu Quoc and do Saigon at the end. Starting in the city heat with jet-lagged kids was rough.",
        spend: [{ label: "Meals for four", amount: 460 }, { label: "Cable car and island tickets", amount: 180 }],
      },
    ],
  },
  {
    slug: "sam", handle: "sam_goes_solo", name: "Sam Whitaker", airport: "ORD", joinedDaysAgo: 47,
    bio: "Chicago. Solo trips, cheap hostels, expensive hiking boots.",
    trips: [
      {
        prompt: "Hanoi, Sapa and Ninh Binh, 8 nights solo from ORD. Hiking and mountains.",
        nights: 8, route: "North with mountains", postDaysAgo: 3.6, homeAfter: 4,
        caption: "Eight nights solo in the north: a day in Hanoi, the Muong Hoa valley on foot, then limestone and rivers in Ninh Binh to finish. Sapa was cold and misty. Bring a real jacket.",
        moments: [
          { title: "Muong Hoa Valley trek", find: /muong hoa/i, note: "Hire a local guide in town. Half the paths cross private rice terraces." },
          { title: "Fansipan by cable car", find: /fansipan/i, note: "Check the summit camera before you pay. I went up into a cloud." },
          { title: "Hang Mua viewpoint", find: /hang mua/i, note: "About 500 steps. Go for sunset and bring water." },
          { title: "Cat Cat village", find: /cat cat/i, note: "Downhill is easy, the climb back is not. Motorbike taxis wait at the bottom." },
        ],
        changeNotes: "One more night in Sapa. The trek day left no time for the villages, and the ride back down is long.",
      },
    ],
  },
  {
    slug: "june", handle: "june_wanders", name: "June Park", airport: "BOS", joinedDaysAgo: 26,
    bio: "Boston nurse with three weeks off a year. I plan the logistics so the trip doesn't feel planned.",
    trips: [
      {
        prompt: "Hoi An and Da Nang, 4 nights, two of us from BOS, me and my mom. History and culture, relaxed pace.",
        nights: 4, route: "Central", postDaysAgo: 7.3, homeAfter: 3,
        caption: "Four nights in Hoi An and Da Nang with my mom, who wanted history and no early starts. Every drive was short and every afternoon had a rest built in, which mattered more than I expected.",
        moments: [
          { title: "Hoi An Old Town on foot", find: /old town on foot/i, note: "The assembly halls are cooler and quieter than the street. Mom's favourite was the Fujian hall." },
          { title: "Museum of Cham Sculpture", find: /cham sculpture/i, note: "Small, air-conditioned and an easy hour. Better than it sounds." },
          { title: "Marble Mountains", find: /marble mountains/i, note: "There's a lift for the first stretch. Mom took it; I didn't, and regretted it." },
          { title: "Thanh Ha pottery village", find: /pottery/i, note: "You can throw a pot for a few dollars. Ours did not survive the trip home." },
          { title: "Han River at night", find: /han river|dragon bridge/i, note: "Watch from the east bank and leave before the crowd does." },
        ],
        changeNotes: "Four nights went fast. With an older parent I'd add a fifth and keep the afternoons empty.",
      },
    ],
  },
  {
    slug: "ollie", handle: "ollie_hikes", name: "Oliver Brandt", airport: "SFO", joinedDaysAgo: 52,
    bio: "Bay Area. I will walk 25k steps for a view and then complain about it.",
    trips: [
      {
        prompt: "Vietnam, 9 nights, three friends from SFO. Hiking, beaches and street food.",
        nights: 9, route: "North and Central", postDaysAgo: 10.7, homeAfter: 5,
        caption: "Three of us, nine nights, Hanoi down to Hoi An. Kayaking in Lan Ha Bay was the best day of the trip and one of the cheapest. Splitting rooms three ways made the nicer hotels easy.",
        moments: [
          { title: "Kayaking in Lan Ha Bay", find: /kayak/i, note: "Ask to be dropped at the far lagoons; the near ones are busy by 10." },
          { title: "Hoan Kiem Lake at dawn", find: /hoan kiem/i, note: "Hundreds of people doing tai chi and badminton before work. Free." },
          { title: "Hue's Imperial City", find: /imperial city/i, note: "Rent bikes; the citadel is bigger than it looks on the map." },
          { title: "Hoi An after dark", find: /lantern boat|night market/i, note: "Skip the paper lanterns for sale. The river is the show." },
        ],
        changeNotes: "Fly Hanoi to Hue instead of taking the train. Our scenic train was thirteen hours and late.",
        spend: [{ label: "Food and beer", amount: 690 }, { label: "Kayak and boat extras", amount: 95 }],
      },
    ],
  },
  {
    slug: "nina", handle: "nina_weekends", name: "Nina Castillo", airport: "JFK", joinedDaysAgo: 37,
    bio: "Short trips out of JFK. Long lunches, one carry-on.",
    trips: [
      {
        prompt: "Hanoi and Ha Long Bay, 4 nights solo from JFK.",
        nights: 4, route: "North", postDaysAgo: 1.3, homeAfter: 2,
        caption: "Four nights is short for Hanoi, but a long weekend plus two days off made it work: the Old Quarter, then one night on the bay. Jet lag was brutal both ways. I'd still do it again.",
        moments: [
          { title: "Water puppets", find: /water puppet/i, note: "Fifty minutes, all in Vietnamese, and completely charming anyway." },
          { title: "Temple of Literature", find: /temple of literature/i, note: "Go at opening. By ten it's school groups and graduation photos." },
          { title: "One night on Ha Long Bay", find: /ha long bay cruise|cruise/i, note: "Book a cruise with the Hanoi transfer included. It saves half a day." },
          { title: "Old Quarter on foot", find: /old quarter walk/i, note: "Each street used to sell one thing. A few still do." },
        ],
        changeNotes: "Arrive a day earlier if you can. Four nights with a 12-hour time change is mostly jet lag.",
      },
      {
        prompt: "Hoi An, 3 nights solo from JFK. Old town, tailors and slow mornings.",
        nights: 3, route: "Central", postDaysAgo: 11.6, homeAfter: 4,
        caption: "Three nights is the shortest Vietnam trip I'd make, and Hoi An is the place for it: everything is a bike ride away. I got a linen suit made in a day and a half and spent the rest of the time on two wheels.",
        moments: [
          { title: "The rice-paddy bike loop", find: /rice-paddy|bike loop/i, note: "Rent from your hotel, not the shops on the main road. Out to Tra Que and back by lunch." },
          { title: "An Hoi night market", find: /night market/i, note: "Eat first, shop after. The grilled corn is the move." },
          { title: "Old Town before the shops open", find: /old town on foot/i, note: "Seven in the morning is the only time it's quiet enough to look up." },
          { title: "The lantern boat", find: /lantern boat/i, note: "Share a boat with strangers and it costs almost nothing." },
          { title: "Breakfast at the Central Market", find: /central market/i, note: "Point at whatever the person next to you is having." },
        ],
        changeNotes: "Three nights was enough for Hoi An, but not for 20 hours of flights. Next time I'd add two nights on the beach in Da Nang.",
        spend: [{ label: "Linen suit, made to measure", amount: 180 }, { label: "Food and coffee", amount: 95 }],
      },
    ],
  },
  {
    slug: "marcus", handle: "marcus_on_points", name: "Marcus Bell", airport: "JFK", joinedDaysAgo: 64,
    bio: "Brooklyn. Points nerd. Mostly economy, sometimes not.",
    trips: [
      {
        prompt: "Ho Chi Minh City and Phu Quoc, 5 nights, two of us from JFK. Beach and food.",
        nights: 5, route: "South", postDaysAgo: 6.2, homeAfter: 3,
        caption: "Five nights: Saigon for the food, Phu Quoc to recover from Saigon. Booked the long-haul on points; the plan's hotel picks were better value than anything I'd have found myself.",
        moments: [
          { title: "Cho Lon and Thien Hau Temple", find: /cho lon|thien hau/i, note: "The incense coils hang for weeks. Go mid-morning for the light." },
          { title: "Snorkelling off An Thoi", find: /snorkel/i, note: "The boat trips all go to the same reefs. Pick the one with the earliest start." },
          { title: "War Remnants Museum", find: /war remnants/i, note: "Heavy, and important. Give it two hours and nothing straight after." },
          { title: "Phu Quoc night market", find: /night market/i, note: "Grilled squid and sea urchin. Agree the price per 100g first." },
        ],
        changeNotes: "Two nights in Saigon isn't enough. I'd add one and still keep the beach.",
      },
    ],
  },
];

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/(Bearer\s+|apikey[=:]\s*)[^\s"']+/gi, "$1[redacted]").slice(0, 400);

/** The local Supabase Auth admin API. The service key goes in headers only and is never printed. */
async function authAdmin(path: string, init: { method: string; body?: unknown }): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  if (!SERVICE_KEY) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
  const res = await fetch(`${SUPABASE_URL}/auth/v1/admin${path}`, {
    method: init.method,
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "content-type": "application/json" },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, body };
}

async function userIdByEmail(email: string): Promise<string | null> {
  const rows = await db<{ id: string }[]>`select id from auth.users where lower(email) = ${email.toLowerCase()} limit 1`;
  return rows[0]?.id ?? null;
}

async function ensureUser(a: AuthorSpec): Promise<{ id: string; created: boolean }> {
  const email = `demo-${a.slug}@${DOMAIN}`;
  const found = await userIdByEmail(email);
  if (found) return { id: found, created: false };
  const r = await authAdmin("/users", {
    method: "POST",
    body: { email, password: randomBytes(24).toString("base64url"), email_confirm: true, user_metadata: { demo: true, name: a.name } },
  });
  const id = typeof r.body.id === "string" ? r.body.id : await userIdByEmail(email);
  if (!id) throw new Error(`could not create the demo account for @${a.handle} (auth answered ${r.status}${typeof r.body.msg === "string" ? `: ${r.body.msg}` : ""})`);
  return { id, created: true };
}

async function ensureDemoProfile(userId: string, a: AuthorSpec): Promise<void> {
  const owner = await db<{ user_id: string; demo: boolean }[]>`select user_id, demo from profiles where handle = ${a.handle}`;
  if (owner[0] && owner[0].user_id !== userId) throw new Error(`the handle @${a.handle} belongs to another account; not touching it`);
  await social.ensureProfile(db, { id: userId, email: `demo-${a.slug}@${DOMAIN}`, isGuest: false });
  await social.updateProfile(db, userId, { handle: a.handle, name: a.name, bio: a.bio, homeAirport: a.airport });
  await db`update profiles set demo = true, created_at = ${new Date(Date.now() - a.joinedDaysAgo * DAY)} where user_id = ${userId}`;
}

/**
 * The inline worker: runs every pending task of the trip with the mock agents, until none are left. Returns how many
 * ran. Tasks are claimed straight from the table; their queue messages sit in the private queue until it is dropped.
 */
async function runTasks(tripId: string): Promise<number> {
  let ran = 0;
  for (let round = 0; round < 100; round++) {
    const pending = await db<{ id: string }[]>`select id from tasks where trip_id = ${tripId} and status = 'pending' order by started_at nulls first, id`;
    if (pending.length === 0) return ran;
    for (const t of pending) {
      const claimed = await workerApi.claimTask(db, t.id);
      if (!claimed) continue;
      try {
        const result = await runAgent(claimed.agent, claimed.input, { mock: true });
        await workerApi.completeTask(db, { taskId: claimed.taskId, output: result.output, usage: { ...result.usage, ms: 0 } });
      } catch (err) {
        await workerApi.failTask(db, { taskId: claimed.taskId, error: errText(err), retryable: false });
      }
      ran += 1;
    }
  }
  throw new Error("the tasks did not settle");
}

/** Plays the trip the way a traveler would (the same answers as scripts/journey.ts) until it is locked. */
async function planAndLock(ownerId: string, tripId: string, a: AuthorSpec, t: TripSpec, dates: { start: string; end: string }, notes: string[]): Promise<TripView> {
  const act = async (action: Action): Promise<void> => {
    const r = await engine.dispatch(db, { tripId, userId: ownerId, action });
    if (!r.ok) throw new Error(`${action.type} was refused: ${r.error}`);
  };
  const view = async (): Promise<TripView> => {
    const v = await engine.getTripView(db, { tripId, userId: ownerId });
    if (!v) throw new Error("trip view not found");
    return v;
  };
  const fixed = new Set<string>();
  await runTasks(tripId);
  for (let step = 0; step < 200; step++) {
    const v = await view();
    if (LOCKED.has(v.trip.status)) return v;
    const open = v.feed.filter((c) => c.state === "shown");
    const notice = open.find((c) => c.payload.type === "notice" && c.payload.choices.length > 0 && c.payload.choice == null);
    const filler = open.find((c) => c.payload.type === "duel" || c.payload.type === "discovery");
    const card = open.find((c) => ["ask", "options", "day_plan", "dining", "checklist", "review", "gate"].includes(c.payload.type));
    if (notice?.payload.type === "notice") {
      const choice = notice.payload.choices.some((c) => c.value === "keep") ? "keep" : notice.payload.choices[0]?.value ?? "";
      await act({ type: "notice_choice", cardId: notice.id, choice });
    } else if (filler?.payload.type === "discovery") {
      await act({ type: "discovery", cardId: filler.id, accept: true });
    } else if (filler?.payload.type === "duel") {
      await act({ type: "duel_pick", cardId: filler.id, choice: "skip" });
    } else if (card) {
      const p = card.payload;
      if (p.type === "ask") {
        const answers: Record<string, string> = {};
        for (const q of p.questions) {
          if (q.answer != null) continue;
          answers[q.id] = q.id === "dates" ? `${dates.start}..${dates.end}` : q.id === "origin" ? a.airport : q.id === "nights" ? String(t.nights) : q.id === "budget" ? q.chips[1]?.value ?? "skip" : "skip";
        }
        await act({ type: "answer", cardId: card.id, answers });
      } else if (p.type === "options") {
        let optionId = p.pickId;
        if (p.slotId === "route" && t.route) {
          const wanted = p.optionIds.find((id) => v.options[id]?.title.startsWith(`${t.route} ·`));
          if (wanted) optionId = wanted;
          else notes.push(`route "${t.route}" was not offered; took "${v.options[p.pickId]?.title ?? p.pickId}"`);
        }
        await act({ type: "choose", slotId: p.slotId, optionId });
      } else if (p.type === "day_plan" || p.type === "dining") {
        await act({ type: "accept", cardId: card.id });
      } else if (p.type === "checklist") {
        for (const item of p.items) {
          if (item.id === "esim" && item.choices.includes("add")) await act({ type: "checklist_set", cardId: card.id, itemId: item.id, choice: "add" });
          else if (item.category === "entry" && item.choices.includes("remind")) await act({ type: "checklist_set", cardId: card.id, itemId: item.id, choice: "remind" });
          else if (item.category === "insurance" && item.choices.includes("skip")) await act({ type: "checklist_set", cardId: card.id, itemId: item.id, choice: "skip" });
        }
        await act({ type: "accept", cardId: card.id });
      } else if (p.type === "review") {
        if (!p.canLock) {
          const blockers = p.findings.filter((f) => f.severity === "blocker");
          const fixable = blockers.find((f) => f.fix && !fixed.has(f.id));
          if (!fixable?.fix) throw new Error(`the review has blockers: ${blockers.map((f) => f.title).join("; ")}`);
          fixed.add(fixable.id);
          notes.push(`fixed "${fixable.title}" before locking`);
          await act({ type: "refine", slotId: fixable.slotId, text: fixable.fix.instruction, ...(fixable.fix.ops ? { ops: fixable.fix.ops } : {}) });
        } else {
          await act({ type: "lock" });
        }
      } else if (p.type === "gate") {
        await act({ type: "gate", cardId: card.id, accept: true });
      }
    } else if ((await runTasks(tripId)) === 0) {
      const waiting = v.slots.filter((s) => s.status !== "decided" && s.status !== "locked").map((s) => `${s.slotId}=${s.status}`);
      throw new Error(`stuck with nothing to answer; waiting on ${waiting.join(", ") || "nothing"}`);
    }
    await runTasks(tripId);
  }
  throw new Error("the trip did not lock");
}

/** The first three moments whose place made it into the plan, each pinned to its day. */
function momentsFor(d: Dossier, specs: MomentSpec[]): Moment[] {
  const days = social.readDays(d);
  const out: Moment[] = [];
  for (const m of specs) {
    if (out.length >= 3) break;
    if (!m.find) { out.push({ title: m.title, dayIndex: null, note: m.note }); continue; }
    const day = days.find((x) => x.items.some((it) => m.find!.test(it.title)));
    if (day) out.push({ title: m.title, dayIndex: day.index, note: m.note });
  }
  return out;
}

interface Made { handle: string; airport: string; destination: string; nights: number; party: string; daysAgo: number; skipped: boolean; notes: string[] }

/** One trip and its post for an author. Skips a trip whose post is already published; replaces a half-made one. */
async function seedTrip(ownerId: string, a: AuthorSpec, t: TripSpec): Promise<Made> {
  const notes: string[] = [];
  const existing = await db<{ id: string; status: string; post_status: string | null }[]>`
    select t.id, t.status, p.status as post_status from trips t left join posts p on p.trip_id = t.id
    where t.owner_id = ${ownerId} and t.brief->>'rawPrompt' = ${t.prompt}`;
  const done = existing.find((r) => r.post_status === "published");
  if (done) {
    const post = await db<{ destination: string | null; summary: { nights?: number; travelers?: { adults: number; children: number } }; visible_from: Date }[]>`
      select destination, summary, visible_from from posts where trip_id = ${done.id}`;
    const s = post[0];
    const tr = s?.summary.travelers;
    return { handle: a.handle, airport: a.airport, destination: s?.destination ?? "?", nights: s?.summary.nights ?? t.nights, party: tr ? `${tr.adults}+${tr.children}` : "?", daysAgo: s ? (Date.now() - new Date(s.visible_from).getTime()) / DAY : t.postDaysAgo, skipped: true, notes };
  }
  // A trip from an earlier run that never got its post: start it again.
  if (existing.length > 0) await db`delete from trips where id in ${db(existing.map((r) => r.id))} and owner_id = ${ownerId}`;

  const postAt = Date.now() - t.postDaysAgo * DAY;
  const endMs = postAt - t.homeAfter * DAY;
  const dates = { start: isoDay(endMs - t.nights * DAY), end: isoDay(endMs) };
  const { tripId } = await engine.createTrip(db, { ownerId, prompt: t.prompt });
  const v = await planAndLock(ownerId, tripId, a, t, dates, notes);

  const dossier = await engine.getDossier(db, { tripId, userId: ownerId });
  if (!dossier) throw new Error("no dossier after locking");
  const draft = await social.draftForTrip(db, { userId: ownerId, tripId, dossier, debrief: null, earns: false });
  const moments = momentsFor(dossier, t.moments);
  if (moments.length < 2) notes.push(`only ${moments.length} moment(s) matched the plan`);
  await social.updatePost(db, { userId: ownerId, postId: draft.id, dossier, patch: { caption: t.caption, moments, changeNotes: t.changeNotes, spend: t.spend ?? [], publishWhen: "now" } });
  const published = await social.publishPost(db, { userId: ownerId, postId: draft.id, dossier });
  const at = new Date(postAt);
  await db`
    update posts set demo = true, visible_from = ${at}, published_at = ${at}, updated_at = ${at}, created_at = ${new Date(postAt - 40 * 60_000)}
    where id = ${draft.id} and author_id = ${ownerId}`;
  const tr = published.summary.travelers;
  return { handle: a.handle, airport: a.airport, destination: published.summary.destination, nights: published.summary.nights, party: `${tr.adults}+${tr.children}`, daysAgo: t.postDaysAgo, skipped: false, notes: [...notes, `trip ${v.trip.status}, ${dates.start}..${dates.end}`] };
}

/** The owner's own test account gets a profile (and JFK as home, when none is set) so the airport tab works for them. */
async function ensureTestProfile(): Promise<string> {
  const id = await userIdByEmail(TEST_EMAIL);
  if (!id) return `${TEST_EMAIL} not found (run pnpm db:seed first); skipped`;
  const card = await social.ensureProfile(db, { id, email: TEST_EMAIL, isGuest: false });
  if (card.homeAirport) return `@${card.handle} (home ${card.homeAirport}, unchanged)`;
  const after = await social.updateProfile(db, id, { homeAirport: "JFK" });
  return `@${after.handle} (home ${after.homeAirport})`;
}

async function queueExists(): Promise<boolean> {
  const rows = await db`select 1 from pgmq.list_queues() where queue_name = ${QUEUE}`;
  return rows.length > 0;
}

/** Whatever the run left unfinished is cancelled (no other worker may pick it up), and the private queue is dropped. */
async function closeQueue(): Promise<void> {
  await db`update tasks set status = 'cancelled', finished_at = now(), error = 'seed-demo run ended' where status in ('pending', 'running') and queue = ${QUEUE}`;
  if (await queueExists()) await db`select pgmq.drop_queue(${QUEUE})`;
}

/* ------------------------------------------------------------------ */
/* Clean                                                               */
/* ------------------------------------------------------------------ */

async function clean(): Promise<void> {
  const users = await db<{ id: string }[]>`select id from auth.users where email like ${`%@${DOMAIN}`}`;
  const ids = users.map((u) => u.id);
  if (ids.length === 0) {
    await closeQueue();
    console.log("seed:demo --clean: no demo accounts found; nothing to remove.");
    return;
  }
  // Belt and braces: an account on the demo domain whose profile is not marked demo is left alone.
  const notDemo = await db<{ user_id: string; handle: string }[]>`select user_id, handle from profiles where user_id in ${db(ids)} and not demo`;
  const keep = new Set(notDemo.map((p) => p.user_id));
  const target = ids.filter((id) => !keep.has(id));
  const [counts] = target.length > 0
    ? await db<{ trips: number; posts: number; profiles: number }[]>`
        select (select count(*)::int from trips where owner_id in ${db(target)}) as trips,
               (select count(*)::int from posts where author_id in ${db(target)}) as posts,
               (select count(*)::int from profiles where user_id in ${db(target)}) as profiles`
    : [{ trips: 0, posts: 0, profiles: 0 }];
  const handles = target.length > 0 ? (await db<{ handle: string }[]>`select handle from profiles where user_id in ${db(target)} order by handle`).map((r) => `@${r.handle}`) : [];
  if (target.length > 0) await db`delete from trips where owner_id in ${db(target)}`;
  let removed = 0;
  const failed: string[] = [];
  for (const id of target) {
    const r = await authAdmin(`/users/${id}`, { method: "DELETE" });
    if (r.ok || r.status === 404) removed += 1;
    else failed.push(`${id.slice(0, 8)} (auth answered ${r.status})`);
  }
  await closeQueue();
  console.log(`seed:demo --clean: removed ${removed} demo account(s), ${counts?.trips ?? 0} trip(s), ${counts?.posts ?? 0} post(s), ${counts?.profiles ?? 0} profile(s).`);
  if (handles.length > 0) console.log(`  ${handles.join(" ")}`);
  if (notDemo.length > 0) console.log(`  left alone (profile not marked demo): ${notDemo.map((p) => `@${p.handle}`).join(" ")}`);
  if (failed.length > 0) {
    console.log(`  could not remove: ${failed.join(", ")}`);
    process.exitCode = 1;
  }
}

/* ------------------------------------------------------------------ */
/* Seed                                                                */
/* ------------------------------------------------------------------ */

async function seed(): Promise<void> {
  if (!(await queueExists())) await db`select pgmq.create(${QUEUE})`;
  const authors = AUTHORS.filter((a) => ONLY.size === 0 || ONLY.has(a.handle) || ONLY.has(a.slug));
  if (authors.length === 0) throw new Error(`--only matched no author (handles: ${AUTHORS.map((a) => a.handle).join(", ")})`);
  const made: Made[] = [];
  const failures: string[] = [];
  let createdUsers = 0;
  for (const a of authors) {
    let userId: string;
    try {
      const u = await ensureUser(a);
      userId = u.id;
      if (u.created) createdUsers += 1;
      await ensureDemoProfile(userId, a);
    } catch (err) {
      failures.push(`@${a.handle}: ${errText(err)}`);
      continue;
    }
    for (const t of a.trips) {
      const started = Date.now();
      try {
        const m = await seedTrip(userId, a, t);
        made.push(m);
        console.log(`  @${a.handle}: ${m.skipped ? "kept" : "posted"} ${m.destination}, ${m.nights} nights, party ${m.party}${m.skipped ? "" : ` (${((Date.now() - started) / 1000).toFixed(1)} s)`}${m.notes.length ? ` · ${m.notes.join("; ")}` : ""}`);
      } catch (err) {
        failures.push(`@${a.handle} "${t.prompt.slice(0, 50)}": ${errText(err)}`);
        console.log(`  @${a.handle}: FAILED "${t.prompt.slice(0, 50)}": ${errText(err)}`);
      }
    }
  }
  const test = await ensureTestProfile();

  const [totals] = await db<{ users: number; posts: number; airports: string }[]>`
    select (select count(*)::int from profiles where demo) as users,
           (select count(*)::int from posts where demo and status = 'published') as posts,
           (select coalesce(string_agg(origin_airport || ' ' || n, ', ' order by n desc, origin_airport), '') from
             (select origin_airport, count(*)::int as n from posts where demo and status = 'published' group by origin_airport) x) as airports`;
  console.log("");
  console.log(`seed:demo: ${made.filter((m) => !m.skipped).length} new post(s), ${made.filter((m) => m.skipped).length} already there; ${createdUsers} new demo account(s).`);
  console.log(`  demo profiles ${totals?.users ?? 0}, published demo posts ${totals?.posts ?? 0}; posts by home airport: ${totals?.airports ?? ""}`);
  console.log(`  authors: ${authors.map((a) => `@${a.handle} (${a.airport})`).join(" ")}`);
  console.log(`  test account: ${test}`);
  console.log("  no stars, copies, saves, follows, views, questions or reports were created.");
  if (failures.length > 0) {
    console.log(`\nproblems:\n${failures.map((f) => `  - ${f}`).join("\n")}`);
    process.exitCode = 1;
  }
}

try {
  if (CLEAN) await clean();
  else await seed();
} finally {
  await closeQueue().catch((err: unknown) => console.error(`seed:demo: queue cleanup problem: ${errText(err)}`));
  await db.end({ timeout: 5 });
}
