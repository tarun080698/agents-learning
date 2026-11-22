import { AIRPORTS, distanceKm, nonstopHours } from "@trip/knowledge";
import { AGENT_IO } from "@trip/protocol";
import type { Activity, AgentId, AgentInput, AgentOutput, Source, StayData } from "@trip/protocol";

/**
 * Deterministic agent outputs for the Vietnam walkthrough (central route Hoi An 3N + Da Nang 1N, JFK <-> DAD via
 * ICN $1,120, riverside boutique $78, My Khe beachfront $65, lantern-boat discovery, Dragon Bridge weekday
 * finding, e-visa / eSIM checklist). Every output is validated against AGENT_IO[agent].out before it is returned.
 */

const AT = "2026-11-20T14:02:00.000Z";
const src = (slug: string, title: string): Source => ({ url: `https://example.test/${slug}`, title, retrievedAt: AT });

const addDays = (iso: string, n: number): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/* ---------------- intake ---------------- */
export const intake = (): AgentOutput<"intake"> => ({
  briefPatch: {
    destination: { query: "Vietnam", country: "Vietnam" },
    origin: { city: "New York", airport: "JFK" },
    nights: 4,
    travelers: { adults: 1, children: 0 },
    budget: { level: "mid" },
    pace: "relaxed",
    interests: ["old towns", "street food"],
    passportCountry: "US",
  },
  assumptions: [
    { field: "travelers", label: "Solo", confidence: 0.9, source: "inferred" },
    { field: "origin", label: "From JFK", confidence: 0.8, source: "memory" },
    { field: "budget", label: "Mid budget", confidence: 0.6, source: "default" },
  ],
  blockers: ["dates"],
  title: "Vietnam · 4 nights",
  ack: "Vietnam in four nights, great call. I'm sketching three ways to do it.",
});

/* ---------------- strategist ---------------- */
export function strategist(input: AgentInput<"strategist">): AgentOutput<"strategist"> {
  const n = input.brief.nights ?? 4;
  const main = Math.max(1, n - 1);
  return {
    shapes: [
      {
        id: "north", title: "North",
        data: {
          kind: "route", name: "North",
          bases: [
            { id: "hanoi", name: "Hanoi", nights: main, lat: 21.0285, lng: 105.8542, why: "Old Quarter food and lakeside mornings" },
            { id: "ha-long", name: "Ha Long Bay", nights: 1, lat: 20.9101, lng: 107.1839, why: "One night on the water" },
          ],
          entryAirport: "HAN", exitAirport: "HAN", seasonNote: "Cool and often misty in late February",
          highlights: ["Old Quarter", "Ha Long Bay cruise"], tradeoffs: { pros: ["Big food scene"], cons: ["Grey skies likely"] },
          traitTags: { culture: 0.8, food_adventure: 0.8, beach: 0.1, crowds: 0.7 },
        },
        sources: [src("north", "Northern Vietnam in February")],
      },
      {
        id: "central", title: "Central",
        data: {
          kind: "route", name: "Central",
          bases: [
            { id: "hoi-an", name: "Hoi An", nights: main, lat: 15.8801, lng: 108.338, why: "Lantern-lit old town you can walk end to end" },
            { id: "da-nang", name: "Da Nang", nights: 1, lat: 16.0544, lng: 108.2022, why: "Beach night next to the airport" },
          ],
          entryAirport: "DAD", exitAirport: "DAD", seasonNote: "Warm and mostly dry in late February",
          highlights: ["Hoi An Old Town", "My Son", "Marble Mountains"], tradeoffs: { pros: ["One airport, no internal flights"], cons: ["Skips Hanoi and Saigon"] },
          traitTags: { culture: 0.8, walkability: 0.9, beach: 0.6, pace: 0.3, food_adventure: 0.7 },
        },
        sources: [src("central", "Central Vietnam in February")],
      },
      {
        id: "south", title: "South",
        data: {
          kind: "route", name: "South",
          bases: [
            { id: "saigon", name: "Ho Chi Minh City", nights: main, lat: 10.7769, lng: 106.7009, why: "Big-city energy and street food" },
            { id: "can-tho", name: "Can Tho", nights: 1, lat: 10.0452, lng: 105.7469, why: "Floating markets at dawn" },
          ],
          entryAirport: "SGN", exitAirport: "SGN", seasonNote: "Hot and dry",
          highlights: ["District 1", "Mekong Delta"], tradeoffs: { pros: ["Guaranteed sun"], cons: ["Heat", "Traffic"] },
          traitTags: { nightlife: 0.8, crowds: 0.8, food_adventure: 0.8, pace: 0.7 },
        },
        sources: [src("south", "Southern Vietnam in February")],
      },
    ],
    recommendedId: "central",
    because: "Warm and mostly dry in late February, one airport, no internal flights",
  };
}

/* ---------------- flights ---------------- */
const pad = (n: number): string => String(n).padStart(2, "0");
/** "2027-02-22T10:40" shifted by a number of hours (may cross midnight either way). */
const shiftLocal = (local: string, hours: number): string => {
  const d = new Date(`${local}:00Z`);
  d.setTime(d.getTime() + Math.round(hours * 60) * 60_000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
};
const r1 = (n: number): number => Math.round(n * 10) / 10;

/**
 * Durations follow the distance (nonstop estimate + connection time) and the clock times follow the durations and
 * the time difference, so every itinerary here is one a person could fly. The exception is the two-day "Seoul
 * stopover": it is in the list to show that the engine drops what fails its sanity checks.
 */
export function flightScout(input: AgentInput<"flight_scout">, o: { priceFactor?: number; badFlights?: boolean } = {}): AgentOutput<"flight_scout"> {
  const from = input.brief.origin?.airport ?? "JFK";
  const to = input.route.entryAirport;
  const exit = input.route.exitAirport;
  const start = input.brief.dates.start ?? "2027-02-22";
  const end = input.brief.dates.end ?? addDays(start, 4);
  const f = (o.priceFactor ?? 1) * Math.max(1, input.brief.travelers.adults + input.brief.travelers.children);
  const home = AIRPORTS[from];
  const entry = AIRPORTS[to];
  const leave = AIRPORTS[exit];
  const outNonstop = home && entry ? nonstopHours(distanceKm(home, entry)) : 17.9;
  const backNonstop = home && leave ? nonstopHours(distanceKm(leave, home)) : 17.9;
  const tzOut = home && entry ? entry.tz - home.tz : 12;
  const tzBack = home && leave ? home.tz - leave.tz : -12;
  const leg = (
    id: string, title: string, airline: string, price: number,
    out: { via: string[]; lands: string; extra: number }, back: { via: string[]; leaves: string; extra: number },
  ): AgentOutput<"flight_scout">["candidates"][number] => {
    const outHours = r1(outNonstop + out.extra);
    const backHours = r1(backNonstop + back.extra);
    const arrive = `${start}T${out.lands}`;
    const depart = `${end}T${back.leaves}`;
    return {
      id, title,
      data: {
        kind: "flights", summary: title,
        outbound: { from, to, stops: out.via.length, via: out.via, departLocal: shiftLocal(arrive, -(outHours + tzOut)), arriveLocal: arrive, durationHours: outHours, airline },
        inbound: { from: exit, to: from, stops: back.via.length, via: back.via, departLocal: depart, arriveLocal: shiftLocal(depart, backHours + tzBack), durationHours: backHours, airline },
        price: { amount: Math.round(price * f), currency: "USD", basis: "total", freshness: "estimate", checkedAt: AT },
        baggageNote: "1 checked bag included",
      },
      sources: [src(`flights-${id}`, `${from} to ${to} ${title}`)],
    };
  };
  // What a model can get wrong: day-long "flights", a connection on the wrong side of the planet, the wrong airport.
  if (o.badFlights) {
    return {
      candidates: [
        leg("slow", "23 h with a long layover", "Slow Air", 900, { via: ["ICN"], lands: "09:00", extra: 9 }, { via: ["ICN"], leaves: "10:00", extra: 9 }),
        leg("detour", "1 stop via Sao Paulo", "Detour Air", 880, { via: ["GRU"], lands: "11:00", extra: 4 }, { via: ["GRU"], leaves: "12:00", extra: 4 }),
        { ...leg("elsewhere", "Nonstop to somewhere else", "Wrong Air", 700, { via: [], lands: "12:00", extra: 0.3 }, { via: [], leaves: "13:00", extra: 0.3 }), id: "elsewhere" },
      ].map((c, i) => (i === 2 ? { ...c, data: { ...c.data, outbound: { ...c.data.outbound, to: "SYD" } } } : c)),
    };
  }
  return {
    candidates: [
      leg("icn", "1 stop via ICN", "Korean Air", 1120, { via: ["ICN"], lands: "10:40", extra: 3.9 }, { via: ["ICN"], leaves: "19:30", extra: 3.6 }),
      leg("tpe", "1 stop via TPE", "EVA Air", 940, { via: ["TPE"], lands: "22:15", extra: 4.2 }, { via: ["TPE", "LAX"], leaves: "06:10", extra: 6.4 }),
      leg("hkg", "1 stop via HKG", "Cathay Pacific", 1290, { via: ["HKG"], lands: "13:55", extra: 4.3 }, { via: ["HKG"], leaves: "15:10", extra: 3.9 }),
      leg("seoul-stopover", "Seoul stopover", "Asiana", 1180, { via: ["ICN"], lands: "13:05", extra: 21 }, { via: ["ICN"], leaves: "17:45", extra: 3.8 }),
    ],
  };
}

/* ---------------- stays ---------------- */
const stay = (baseId: string, id: string, name: string, area: string, lat: number, lng: number, price: number, walk: number, rating: number, reviews: number, tags: StayData["traitTags"], facts: string[]): AgentOutput<"stay_scout">["candidates"][number] => ({
  id, title: name,
  data: {
    kind: "stay", baseId, placeId: `place-${id}`, name, area, lat, lng, rating, reviewCount: reviews,
    price: { amount: price, currency: "USD", basis: "per_night", freshness: "recent", checkedAt: AT },
    walkMinToCenter: walk, facts, photos: [], traitTags: tags, bookingUrl: `https://example.test/book/${id}`,
  },
  sources: [src(`stay-${id}`, name)],
});

const HOI_AN = [
  stay("hoi-an", "riverside", "Riverside boutique, An Hoi", "An Hoi", 15.8759, 108.3262, 78, 8, 4.7, 1840, { walkability: 0.9, comfort: 0.7, culture: 0.7 }, ["River-view rooms", "8-min walk to Old Town"]),
  stay("hoi-an", "garden", "Garden homestay, Tra Que", "Tra Que", 15.9005, 108.3372, 41, 35, 4.8, 620, { walkability: 0.2, nature: 0.8, budget: 0.2, novelty: 0.7 }, ["Free bikes", "Herb-garden breakfast"]),
  stay("hoi-an", "beach-villa", "Beach villa, An Bang", "An Bang", 15.9139, 108.3411, 96, 55, 4.6, 410, { walkability: 0.1, beach: 0.95, comfort: 0.8 }, ["Pool on the sand"]),
  stay("hoi-an", "heritage", "Heritage house hotel, Old Town", "Old Town", 15.8773, 108.3285, 132, 2, 4.4, 980, { walkability: 1, comfort: 0.6, crowds: 0.8 }, ["Inside the pedestrian zone"]),
  stay("hoi-an", "lantern-lane", "Lantern Lane guesthouse", "Cam Pho", 15.8786, 108.3229, 54, 9, 4.5, 730, { walkability: 0.85, budget: 0.3 }, ["Quiet lane", "Family run"]),
  stay("hoi-an", "rice-field", "Rice-field lodge, Cam Chau", "Cam Chau", 15.8872, 108.3447, 62, 22, 4.6, 510, { walkability: 0.4, nature: 0.8 }, ["Paddy views"]),
];
const DA_NANG = [
  stay("da-nang", "my-khe", "Beachfront, My Khe", "My Khe", 16.0617, 108.2466, 65, 6, 4.6, 2210, { walkability: 0.8, comfort: 0.7, beach: 0.5 }, ["On the sand", "6 minutes from the Dragon Bridge"]),
  stay("da-nang", "city", "City hotel, Hai Chau", "Hai Chau", 16.0678, 108.2208, 38, 22, 3.9, 310, { walkability: 0.3, budget: 0.2, nightlife: 0.7, crowds: 0.8 }, ["Near Han Market"]),
  stay("da-nang", "loft", "Riverside loft, Han River", "An Hai", 16.0712, 108.2296, 88, 10, 4.6, 340, { comfort: 0.8, nightlife: 0.7, novelty: 0.6 }, ["Bridge views"]),
];

export function stayScout(input: AgentInput<"stay_scout">, o: { priceFactor?: number } = {}): AgentOutput<"stay_scout"> {
  const f = o.priceFactor ?? 1;
  const excluded = new Set(input.excludeNames.map((n) => n.toLowerCase()));
  let pool: AgentOutput<"stay_scout">["candidates"];
  if (input.base.id === "hoi-an") pool = excluded.size === 0 ? HOI_AN.slice(0, 4) : HOI_AN;
  else if (input.base.id === "da-nang") pool = DA_NANG;
  else {
    pool = [
      stay(input.base.id, `${input.base.id}-a`, `${input.base.name} central hotel`, "Center", input.base.lat + 0.002, input.base.lng + 0.002, 70, 6, 4.5, 900, { walkability: 0.8 }, []),
      stay(input.base.id, `${input.base.id}-b`, `${input.base.name} budget inn`, "Center", input.base.lat - 0.004, input.base.lng + 0.001, 35, 12, 4.2, 400, { budget: 0.2 }, []),
      stay(input.base.id, `${input.base.id}-c`, `${input.base.name} design loft`, "Riverside", input.base.lat + 0.01, input.base.lng - 0.006, 95, 18, 4.7, 250, { comfort: 0.8, novelty: 0.7 }, []),
    ];
  }
  const candidates = pool
    .filter((c) => !excluded.has(c.data.name.toLowerCase()))
    .map((c) => ({ ...c, data: { ...c.data, price: { ...c.data.price, amount: Math.round(c.data.price.amount * f) } } }));
  return { candidates, areaNote: `Walkable to the heart of ${input.base.name} at night, quiet lanes after ten.` };
}

/* ---------------- experiences ---------------- */
const act = (a: Partial<Activity> & Pick<Activity, "id" | "baseId" | "name" | "lat" | "lng" | "durationMin">): Activity => ({
  placeId: null, blurb: `${a.name}.`, bestTime: "any", openDays: null, openHours: null, price: null, needsBooking: false, priority: 0.5, energy: 0.3,
  indoor: false, photos: [], traitTags: {}, sources: [src(`act-${a.id}`, a.name)], ...a,
});
const usd = (amount: number): Activity["price"] => ({ amount, currency: "USD", basis: "per_person", freshness: "recent", checkedAt: AT });

export const ACTIVITIES: Activity[] = [
  act({ id: "old-town-walk", baseId: "hoi-an", name: "Hoi An Old Town on foot", lat: 15.8771, lng: 108.326, durationMin: 150, bestTime: "afternoon", price: usd(5), priority: 0.95, energy: 0.35, traitTags: { culture: 0.9, walkability: 0.9 } }),
  act({ id: "my-son", baseId: "hoi-an", name: "My Son Sanctuary at opening", lat: 15.7636, lng: 108.1242, durationMin: 150, bestTime: "morning", openHours: { open: "06:00", close: "17:00" }, price: usd(6), priority: 0.85, energy: 0.55, traitTags: { culture: 0.9, early_bird: 0.7 } }),
  act({ id: "cooking-class", baseId: "hoi-an", name: "Tra Que cooking class", lat: 15.901, lng: 108.338, durationMin: 210, bestTime: "afternoon", price: usd(35), needsBooking: true, priority: 0.75, energy: 0.4, traitTags: { food_adventure: 0.8 } }),
  act({ id: "basket-boats", baseId: "hoi-an", name: "Cam Thanh basket boats", lat: 15.877, lng: 108.375, durationMin: 90, bestTime: "morning", openHours: { open: "07:00", close: "17:00" }, price: usd(8), priority: 0.7, energy: 0.3, traitTags: { nature: 0.7, novelty: 0.6 } }),
  act({ id: "an-bang", baseId: "hoi-an", name: "An Bang Beach afternoon", lat: 15.9137, lng: 108.3407, durationMin: 180, bestTime: "afternoon", priority: 0.65, energy: 0.2, traitTags: { beach: 0.9, pace: 0.2 } }),
  act({ id: "central-market", baseId: "hoi-an", name: "Central Market breakfast", lat: 15.8772, lng: 108.3312, durationMin: 60, bestTime: "morning", openHours: { open: "06:00", close: "18:00" }, priority: 0.55, energy: 0.2, indoor: true, traitTags: { food_adventure: 0.8 } }),
  act({ id: "bike-loop", baseId: "hoi-an", name: "Rice-paddy bike loop", lat: 15.8935, lng: 108.3385, durationMin: 120, bestTime: "morning", priority: 0.5, energy: 0.5, traitTags: { nature: 0.8 } }),
  act({ id: "night-market", baseId: "hoi-an", name: "An Hoi night market", lat: 15.8756, lng: 108.3262, durationMin: 60, bestTime: "evening", openHours: { open: "17:00", close: "22:00" }, priority: 0.45, energy: 0.15, traitTags: { food_adventure: 0.6 } }),
  act({ id: "marble-mountains", baseId: "da-nang", name: "Marble Mountains", lat: 16.0035, lng: 108.264, durationMin: 150, bestTime: "morning", openHours: { open: "07:00", close: "17:30" }, price: usd(2), priority: 0.85, energy: 0.6, traitTags: { nature: 0.7, culture: 0.6 } }),
  act({ id: "dragon-bridge", baseId: "da-nang", name: "Dragon Bridge fire show", lat: 16.0611, lng: 108.2274, durationMin: 30, bestTime: "evening", openDays: [6, 0], openHours: { open: "21:00", close: "21:30" }, priority: 0.7, energy: 0.1, traitTags: { nightlife: 0.6 } }),
  act({ id: "river-cruise", baseId: "da-nang", name: "Han River night cruise", lat: 16.074, lng: 108.225, durationMin: 75, bestTime: "evening", openHours: { open: "18:00", close: "22:00" }, price: usd(6), priority: 0.55, energy: 0.1, traitTags: { nightlife: 0.5 } }),
  act({ id: "han-market", baseId: "da-nang", name: "Han Market", lat: 16.0685, lng: 108.2243, durationMin: 60, bestTime: "morning", openHours: { open: "06:00", close: "19:00" }, priority: 0.55, energy: 0.2, indoor: true, traitTags: { food_adventure: 0.6 } }),
];

export function experienceCurator(input: AgentInput<"experience_curator">): AgentOutput<"experience_curator"> {
  const bases = new Set(input.route.bases.map((b) => b.id));
  const mine = ACTIVITIES.filter((a) => bases.has(a.baseId));
  if (mine.length >= 3) return { activities: mine };
  // Other shapes: three generic stops per base so the journey still works.
  return {
    activities: input.route.bases.flatMap((b) =>
      ["Morning market", "Old quarter walk", "Riverside sunset"].map((name, i) =>
        act({ id: `${b.id}-${i}`, baseId: b.id, name: `${b.name}: ${name}`, lat: b.lat + 0.003 * (i + 1), lng: b.lng + 0.002 * i, durationMin: 90, bestTime: i === 0 ? "morning" : i === 1 ? "afternoon" : "sunset", priority: 0.8 - i * 0.1 }),
      ),
    ),
  };
}

/* ---------------- discovery ---------------- */
export function discoveryScout(input: AgentInput<"discovery_scout">): AgentOutput<"discovery_scout"> {
  if (!input.route.bases.some((b) => b.id === "hoi-an")) return { discoveries: [] };
  return {
    discoveries: [
      {
        id: "disc-lantern-boat", title: "Lantern boats on the river",
        detail: "Hoi An's Old Town glows with lanterns every evening, and small boats on the river sell paper lanterns to float.",
        image: null, baseId: "hoi-an", suggestedDayIndex: 0, bestTime: "evening", durationMin: 45, location: { lat: 15.8766, lng: 108.3271 },
        price: { amount: 6, currency: "USD", basis: "per_person", freshness: "recent", checkedAt: AT },
        traitTags: { culture: 0.7, novelty: 0.5 }, sources: [src("lantern-boat", "Hoai River lantern boats")],
      },
    ],
  };
}

/* ---------------- logistics ---------------- */
export function logisticsOfficer(input: AgentInput<"logistics_officer">): AgentOutput<"logistics_officer"> {
  const start = input.brief.dates.start ?? "2027-02-22";
  return {
    items: [
      { id: "e-visa", category: "entry", title: "e-visa", detail: "US passports need an e-visa; allow three working days.", deadline: addDays(start, -7), cost: 25, choices: ["remind", "done"], choice: null, sources: [src("evisa", "Vietnam e-visa portal")] },
      { id: "esim", category: "connectivity", title: "eSIM · 10 GB", detail: "Data-only eSIM that activates on landing.", deadline: null, cost: 21, choices: ["add", "skip"], choice: null, sources: [src("esim", "eSIM plans for Vietnam")] },
      { id: "money", category: "money", title: "Cash for markets, cards elsewhere", detail: "ATMs are easy to find in both towns.", deadline: null, cost: null, choices: [], choice: null, sources: [src("money", "Money in Vietnam")] },
      { id: "insurance", category: "insurance", title: "Travel insurance", detail: "Medical cover for five days.", deadline: null, cost: 45, choices: ["add", "skip"], choice: null, sources: [src("insurance", "Travel insurance basics")] },
    ],
    notices: [{ severity: "info", title: "Clear of Tet", detail: "Tet falls on 6 Feb 2027, so late February is clear of holiday closures.", sources: [src("tet", "Vietnamese public holidays 2027")] }],
  };
}

/* ---------------- composer / critic / food ---------------- */
const DAY_TITLES = ["Lanterns and a soft landing", "Temples at opening", "Boats and the beach", "Marble and the river", "Market and wheels up"];

export function composer(input: AgentInput<"composer">): AgentOutput<"composer"> {
  const only = input.refine?.dayIndex ?? null;
  const slower = !!input.refine && /slow|relax|easy|lighter/i.test(input.refine.text);
  return {
    days: input.schedule
      .filter((d) => only == null || d.index === only)
      .map((d) => {
        const stops = d.items.filter((i) => i.type === "activity" || i.type === "anchor").map((i) => i.title);
        return {
          index: d.index,
          title: only != null && slower ? "A slower day" : DAY_TITLES[d.index] ?? `Day ${d.index + 1}`,
          summary: only != null && slower ? "One unhurried stop, a long lunch, and the afternoon free" : stops.length > 0 ? stops.join(", ") : "Time to wander",
          itemNotes: {},
        };
      }),
    solverHints: only != null && slower ? { energyBudgetByDay: { [String(only)]: 0.16 }, drop: [], pin: [] } : null,
  };
}

export function critic(input: AgentInput<"critic">, o: { blocker?: boolean } = {}): AgentOutput<"critic"> {
  if (input.scope === "days") {
    return {
      findings: [
        {
          id: "dragon-bridge-weekday", severity: "warning", slotId: "days", title: "Dragon Bridge show is weekends only",
          detail: "The Dragon Bridge fire show runs on weekend nights; your Da Nang night is a Thursday. The Han River night cruise takes its place.",
          fix: { label: "Keep the river cruise", instruction: "Keep the Han River night cruise on day 4 instead of the Dragon Bridge show" },
          sources: [src("dragon-bridge", "Dragon Bridge show times")],
        },
      ],
    };
  }
  return {
    findings: [
      { id: "evisa-deadline", severity: "warning", slotId: "logistics", title: "e-visa by Feb 15", detail: "Apply at least a week before departure.", fix: null, sources: [src("evisa", "Vietnam e-visa portal")] },
      ...(o.blocker ? [{ id: "blocker", severity: "blocker" as const, slotId: "flights", title: "Fare no longer available", detail: "The chosen fare is gone.", fix: null, sources: [] }] : []),
    ],
  };
}

export function foodScout(input: AgentInput<"food_scout">): AgentOutput<"food_scout"> {
  const NAMES = ["Banh mi counter", "Cao lau house", "Riverside grill", "White rose kitchen", "Mi quang stall", "Seafood shack", "Market pho", "Garden cafe"];
  const picks: AgentOutput<"food_scout">["picks"] = [];
  for (const d of input.days) {
    for (const meal of ["lunch", "dinner"] as const) {
      // The first four days always get both; after that a table for each lunch or dinner the day really has.
      if (d.index >= 4 && !d.items.some((x) => x.type === "meal" && x.title.toLowerCase().startsWith(meal))) continue;
      const i = picks.length;
      // A table by where that meal is eaten: next to the stop just before it on the day (the stay, when nothing is).
      const at = d.items.findIndex((x) => x.type === "meal" && x.title.toLowerCase().startsWith(meal));
      const near = (at >= 0 ? d.items.slice(0, at).reverse() : [...d.items].reverse()).find((x) => x.lat != null && x.lng != null && x.type !== "arrival");
      const base = input.route.bases.find((b) => b.id === d.baseId);
      const here = near && near.lat != null && near.lng != null ? { lat: near.lat, lng: near.lng } : base && (base.lat !== 0 || base.lng !== 0) ? { lat: base.lat, lng: base.lng } : { lat: 15.877, lng: 108.327 };
      picks.push({
        id: `eat-${d.index}-${meal}`, dayIndex: d.index, meal, name: NAMES[i % NAMES.length] ?? "Local spot", placeId: null,
        lat: here.lat + 0.0005 + i * 0.0001, lng: here.lng + 0.0005 + i * 0.0001, dish: meal === "lunch" ? "Banh mi" : "Cao lau", why: "On that day's route",
        priceLevel: "$", estCost: meal === "lunch" ? 6 : 14, needsBooking: i === 3 || i === 5, rating: 4.5, photos: [], sources: [src(`eat-${i}`, NAMES[i % NAMES.length] ?? "Local spot")],
      });
    }
  }
  const book = picks.filter((p) => p.needsBooking).length;
  return { picks, summary: `${picks.length} places woven into your days, all on your route. ${book} need booking ahead.` };
}

export function concierge(input: AgentInput<"concierge">): AgentOutput<"concierge"> {
  const card = input.visibleCards.find((c) => c.type === "options" && c.slotId);
  if (/you pick/i.test(input.message) && card?.slotId) return { reply: "Happy to choose.", actions: [{ type: "delegate", slotId: card.slotId }] };
  return { reply: "Noted. I'll keep that in mind.", actions: [] };
}

/**
 * Booking Assistant stand-in: reads `key=value` pairs ("kind=stay; name=Riverside boutique; start=2027-02-22; end=2027-02-25;
 * code=HX12"). `slot=` names the item it belongs to; without it the first candidate of the same kind is proposed.
 */
export function bookingAssistant(input: AgentInput<"booking_assistant">): AgentOutput<"booking_assistant"> {
  const f = Object.fromEntries([...(input.text ?? "").matchAll(/(\w+)\s*=\s*([^;\n]+)/g)].map((m) => [m[1] as string, (m[2] as string).trim()]));
  const kind = f.kind === "flight" || f.kind === "stay" || f.kind === "activity" ? f.kind : "other";
  const candidate = input.candidates.find((c) => c.slotId === f.slot) ?? input.candidates.find((c) => c.kind === kind);
  return {
    booking: {
      kind, provider: f.provider ?? null, confirmationCode: f.code ?? null, travelerNames: f.traveler ? [f.traveler] : [], startDate: f.start ?? null, endDate: f.end ?? null,
      startTime: null, endTime: null, flightNumbers: f.flight ? [f.flight] : [], fromAirport: f.from ?? null, toAirport: f.to ?? null, propertyName: f.name ?? null, address: null,
      pricePaid: f.paid ? Number(f.paid) : null, currency: f.paid ? "USD" : null, cancellation: f.cancel ?? null,
    },
    slotId: candidate?.slotId ?? null, itemId: candidate?.itemId ?? null, confidence: f.confidence ? Number(f.confidence) : candidate ? 0.9 : 0.1, note: null,
  };
}

export interface FixtureOptions { priceFactor?: number; blocker?: boolean; badFlights?: boolean; /** Memory Keeper proposal for a debrief note. */ keeper?: { key: string; label: string }; /** The intake reads no pace from the message. */ noPace?: boolean }

/** Output for any agent given its stored task input. Throws if a fixture drifts from the contract. */
export function fixtureFor(agent: AgentId, input: unknown, o: FixtureOptions = {}): unknown {
  const make = (): unknown => {
    switch (agent) {
      case "intake": return o.noPace ? { ...intake(), briefPatch: { ...intake().briefPatch, pace: null } } : intake();
      case "strategist": return strategist(input as AgentInput<"strategist">);
      case "flight_scout": return flightScout(input as AgentInput<"flight_scout">, o);
      case "stay_scout": return stayScout(input as AgentInput<"stay_scout">, o);
      case "experience_curator": return experienceCurator(input as AgentInput<"experience_curator">);
      case "discovery_scout": return discoveryScout(input as AgentInput<"discovery_scout">);
      case "logistics_officer": return logisticsOfficer(input as AgentInput<"logistics_officer">);
      case "composer": return composer(input as AgentInput<"composer">);
      case "critic": return critic(input as AgentInput<"critic">, o);
      case "food_scout": return foodScout(input as AgentInput<"food_scout">);
      case "concierge": return concierge(input as AgentInput<"concierge">);
      case "memory_keeper": return { proposals: o.keeper ? [{ key: o.keeper.key, label: o.keeper.label, value: true, confidence: 0.7 }] : [] };
      case "booking_assistant": return bookingAssistant(input as AgentInput<"booking_assistant">);
      default: throw new Error(`no fixture for ${agent}`);
    }
  };
  return AGENT_IO[agent].out.parse(make());
}
