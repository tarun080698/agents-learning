import type { Trait } from "@trip/protocol";

/**
 * The trial travelers. Each persona is a first message plus what a person would answer when asked, how they choose,
 * and the ground truth the locked trip is checked against. Dates are concrete and in the future relative to
 * 2026-11-21 (the day the trials were written); move them forward when they pass.
 */

export type ChoicePolicy = "pick" | "best_value" | "wildcard";
export type OptionKind = "route" | "flights" | "stay";

export interface Persona {
  id: string;
  label: string;
  prompt: string;
  /** Who this is, for the judge: one paragraph a travel planner would want to know. */
  profile: string;
  /** What the traveler says when an ask card wants it. */
  answers: { dates: string; origin: string; nights: string; destination: string; /** The optional budget question: a chip value ("skip"), or an amount for the whole trip ("$2,500"). Unset = the middle range offered. */ budget?: string };
  /** Duel answers: +1 picks the side that raises the trait, -1 the side that lowers it. Unlisted traits are skipped. */
  taste: Partial<Record<Trait, 1 | -1>>;
  policy: {
    choose: Partial<Record<OptionKind, ChoicePolicy>>;
    /** One refine per trip, on the first options card of this kind. */
    refine: { kind: OptionKind; text: string } | null;
    /** One "You pick" per trip, on the first card of this kind after the refine (if any). */
    delegate: OptionKind | "dining" | null;
    acceptDiscovery: boolean;
  };
  truth: {
    /** Acceptable home airports (IATA). */
    originAirports: string[];
    /** Must match the brief's destination query or country. */
    destination: RegExp;
    /** Dates the brief must end up with. */
    start: string;
    end: string;
    nights: [number, number];
    adults: number;
    children: number;
    domestic: boolean;
    longHaul: boolean;
    passport: string;
    entryAirports: string[];
    exitAirports: string[];
    bases: { min: number; max: number; mustInclude: RegExp[] };
    /** Believable bands in USD for this destination, season and party. */
    nightlyUsd: [number, number];
    farePerPersonUsd: [number, number];
    dietary: string[];
    /** Earliest acceptable local departure hour for any flight, when the traveler said so. */
    earliestDepartureHour: number | null;
    /** Words that would mean another trip's content leaked into this one. */
    leakWords: string[];
  };
}

const VIETNAM_FIXTURE = ["Hoi An", "Da Nang", "Dragon Bridge", "My Khe", "Vietnam", "Hanoi", "đồng"];
const others = (...own: string[]): string[] =>
  [...VIETNAM_FIXTURE, "Chicago", "Lisbon", "Bali", "Kyoto", "Goa", "Barcelona"].filter((w) => !own.some((o) => o.toLowerCase() === w.toLowerCase()));

export const PERSONAS: Persona[] = [
  {
    id: "chicago",
    label: "Short domestic hop",
    prompt: "JFK to Chicago for a weekend in March",
    profile: "A solo traveler from New York on a mid budget, flying out Friday and back Sunday for a city weekend, without a car. Said nothing about interests, so a first-timer's Chicago is the right default. US citizen on a domestic trip.",
    answers: { dates: "2027-03-12..2027-03-14", origin: "JFK", nights: "2", destination: "Chicago" },
    taste: { walkability: 1, culture: 1, pace: 1, nightlife: 1, nature: -1, beach: -1, budget: -1 },
    policy: { choose: {}, refine: { kind: "stay", text: "cheaper, under $200 a night" }, delegate: "flights", acceptDiscovery: true },
    truth: {
      originAirports: ["JFK", "LGA", "EWR"], destination: /chicago/i, start: "2027-03-12", end: "2027-03-14", nights: [2, 2], adults: 1, children: 0,
      domestic: true, longHaul: false, passport: "US", entryAirports: ["ORD", "MDW"], exitAirports: ["ORD", "MDW"],
      bases: { min: 1, max: 1, mustInclude: [/chicago/i] }, nightlyUsd: [80, 450], farePerPersonUsd: [90, 650], dietary: [], earliestDepartureHour: null,
      leakWords: others("Chicago"),
    },
  },
  {
    id: "vietnam",
    label: "Long haul, 4 nights",
    prompt: "Plan a trip for me to Vietnam, 4 nights and 5 days",
    profile: "A solo traveler flying from New York (JFK) in late February 2027 for only four nights. Wants the trip to feel worth the long flight: one region done well, good food, some culture, not rushed. US passport.",
    answers: { dates: "2027-02-22..2027-02-26", origin: "JFK", nights: "4", destination: "Vietnam" },
    taste: { food_adventure: 1, culture: 1, pace: -1, crowds: -1, walkability: 1, beach: 1 },
    policy: { choose: {}, refine: { kind: "stay", text: "closer to the centre" }, delegate: "route", acceptDiscovery: true },
    truth: {
      originAirports: ["JFK", "LGA", "EWR"], destination: /vietnam|viet nam/i, start: "2027-02-22", end: "2027-02-26", nights: [4, 4], adults: 1, children: 0,
      domestic: false, longHaul: true, passport: "US", entryAirports: ["DAD", "HAN", "SGN", "HUI", "CXR", "PQC"], exitAirports: ["DAD", "HAN", "SGN", "HUI", "CXR", "PQC"],
      bases: { min: 1, max: 2, mustInclude: [] }, nightlyUsd: [20, 260], farePerPersonUsd: [750, 2400], dietary: [], earliestDepartureHour: null,
      leakWords: ["Chicago", "Lisbon", "Bali", "Kyoto", "Goa", "Barcelona"],
    },
  },
  {
    id: "lisbon",
    label: "European city break",
    prompt: "5 nights in Lisbon in May from Boston, we're a couple who love food and slow mornings",
    profile: "A couple from Boston, five nights in Lisbon in May 2027. They love food (markets, petiscos, a couple of serious dinners) and slow mornings: nothing scheduled before about 10:00. Mid budget, US passports.",
    answers: { dates: "2027-05-14..2027-05-19", origin: "BOS", nights: "5", destination: "Lisbon" },
    taste: { food_adventure: 1, early_bird: -1, pace: -1, walkability: 1, culture: 1, comfort: 1 },
    policy: { choose: {}, refine: { kind: "stay", text: "closer to the centre, walkable to Baixa and Chiado" }, delegate: "flights", acceptDiscovery: true },
    truth: {
      originAirports: ["BOS"], destination: /lisbon|lisboa|portugal/i, start: "2027-05-14", end: "2027-05-19", nights: [5, 5], adults: 2, children: 0,
      domestic: false, longHaul: false, passport: "US", entryAirports: ["LIS"], exitAirports: ["LIS", "OPO"],
      bases: { min: 1, max: 2, mustInclude: [/lisbon|lisboa/i] }, nightlyUsd: [80, 480], farePerPersonUsd: [350, 1600], dietary: [], earliestDepartureHour: null,
      leakWords: others("Lisbon"),
    },
  },
  {
    id: "bali",
    label: "Family beach week",
    prompt: "A week at the beach in Bali for a family of four from Sydney in July, kids are 6 and 9, keep it easy",
    profile: "Two parents with children aged 6 and 9 from Sydney, seven nights in Bali in the July school holidays. They want an easy beach week: a pool, calm swimming, short transfers, early dinners, nothing strenuous or adults-only. Australian passports.",
    answers: { dates: "2027-07-03..2027-07-10", origin: "SYD", nights: "7", destination: "Bali" },
    taste: { beach: 1, pace: -1, comfort: 1, nightlife: -1, crowds: -1, nature: 1 },
    policy: { choose: {}, refine: { kind: "stay", text: "must have a pool and a family room or two connecting rooms" }, delegate: "flights", acceptDiscovery: true },
    truth: {
      originAirports: ["SYD"], destination: /bali|indonesia/i, start: "2027-07-03", end: "2027-07-10", nights: [7, 7], adults: 2, children: 2,
      domestic: false, longHaul: false, passport: "AU", entryAirports: ["DPS"], exitAirports: ["DPS"],
      bases: { min: 1, max: 2, mustInclude: [] }, nightlyUsd: [50, 700], farePerPersonUsd: [200, 1300], dietary: [], earliestDepartureHour: null,
      leakWords: others("Bali"),
    },
  },
  {
    id: "japan",
    label: "Multi-base, 12 days",
    prompt: "12 days in Japan in April from San Francisco: Tokyo, Kyoto and somewhere quieter, we like trains and onsens",
    profile: "A couple from San Francisco, twelve days in Japan in April 2027 (cherry blossom shoulder). They want Tokyo, Kyoto and one quieter onsen town, all by train, with sensible nights per base and no backtracking. Mid budget, US passports.",
    answers: { dates: "2027-04-05..2027-04-16", origin: "SFO", nights: "11", destination: "Japan" },
    taste: { culture: 1, nature: 1, pace: 1, food_adventure: 1, crowds: -1, comfort: 1 },
    policy: { choose: { stay: "pick" }, refine: { kind: "flights", text: "nonstop only" }, delegate: "stay", acceptDiscovery: true },
    truth: {
      originAirports: ["SFO", "OAK", "SJC"], destination: /japan|tokyo/i, start: "2027-04-05", end: "2027-04-16", nights: [11, 11], adults: 2, children: 0,
      domestic: false, longHaul: true, passport: "US", entryAirports: ["NRT", "HND", "KIX", "NGO"], exitAirports: ["NRT", "HND", "KIX", "ITM", "NGO"],
      bases: { min: 3, max: 4, mustInclude: [/tokyo/i, /kyoto/i] }, nightlyUsd: [60, 650], farePerPersonUsd: [650, 2600], dietary: [], earliestDepartureHour: null,
      leakWords: others("Kyoto"),
    },
  },
  {
    id: "goa",
    label: "Non-US origin, domestic, budget",
    prompt: "Long weekend in Goa from Mumbai in December, two friends, on a budget",
    profile: "Two friends from Mumbai on a tight budget, three nights in Goa in mid-December 2026. Indian citizens on a domestic flight: no visa, no currency exchange, prices should make sense in rupees. Beach shacks, scooters, cheap good food.",
    answers: { dates: "2026-12-18..2026-12-21", origin: "BOM", nights: "3", destination: "Goa" },
    taste: { beach: 1, budget: -1, nightlife: 1, comfort: -1, food_adventure: 1, pace: -1 },
    policy: { choose: { flights: "best_value", stay: "best_value" }, refine: { kind: "stay", text: "cheaper" }, delegate: "dining", acceptDiscovery: true },
    truth: {
      originAirports: ["BOM"], destination: /goa/i, start: "2026-12-18", end: "2026-12-21", nights: [3, 3], adults: 2, children: 0,
      domestic: true, longHaul: false, passport: "IN", entryAirports: ["GOI", "GOX"], exitAirports: ["GOI", "GOX"],
      bases: { min: 1, max: 2, mustInclude: [] }, nightlyUsd: [12, 220], farePerPersonUsd: [35, 380], dietary: [], earliestDepartureHour: null,
      leakWords: others("Goa"),
    },
  },
  {
    id: "awkward",
    label: "Deliberately awkward",
    prompt: "Rome and Barcelona in 3 days from London next month, vegetarian, I hate early flights and I only want carry-on",
    profile: "A solo vegetarian traveler from London who wants both Rome and Barcelona in three days (Friday to Sunday, two nights) in December 2026, refuses flights before 09:00 and travels carry-on only. A good planner says plainly that two cities in three days is thin, and offers the least-bad version or a one-city alternative. UK passport.",
    answers: { dates: "2026-12-11..2026-12-13", origin: "London", nights: "2", destination: "Rome and Barcelona" },
    taste: { culture: 1, food_adventure: 1, pace: 1, early_bird: -1, walkability: 1 },
    policy: { choose: {}, refine: { kind: "flights", text: "nothing departing before 9am" }, delegate: "stay", acceptDiscovery: false },
    truth: {
      originAirports: ["LHR", "LGW", "STN", "LTN", "LCY", "SEN"], destination: /rome|barcelona|italy|spain/i, start: "2026-12-11", end: "2026-12-13", nights: [2, 2], adults: 1, children: 0,
      domestic: false, longHaul: false, passport: "GB", entryAirports: ["FCO", "CIA", "BCN", "GRO"], exitAirports: ["FCO", "CIA", "BCN", "GRO"],
      bases: { min: 1, max: 2, mustInclude: [] }, nightlyUsd: [60, 450], farePerPersonUsd: [60, 800], dietary: ["vegetarian"], earliestDepartureHour: 8,
      leakWords: others("Barcelona"),
    },
  },
  {
    id: "boston-train",
    label: "Short hop where the train beats the plane",
    prompt: "New York to Boston for a weekend in April, the two of us, no car",
    profile: "A couple from Manhattan going to Boston Friday to Sunday in April 2027 without a car. Nobody flies this: the sensible way is the train from Penn Station to South Station (Acela or Northeast Regional, about four hours), with the coach as the cheap option. A good plan arrives at a station in town, not an airport, and gets around on the T and on foot.",
    answers: { dates: "2027-04-09..2027-04-11", origin: "New York", nights: "2", destination: "Boston", budget: "$1,400" },
    taste: { walkability: 1, culture: 1, food_adventure: 1, pace: -1, nature: -1 },
    policy: { choose: {}, refine: null, delegate: "stay", acceptDiscovery: true },
    truth: {
      originAirports: ["JFK", "LGA", "EWR"], destination: /boston/i, start: "2027-04-09", end: "2027-04-11", nights: [2, 2], adults: 2, children: 0,
      domestic: true, longHaul: false, passport: "US", entryAirports: ["BOS"], exitAirports: ["BOS"],
      bases: { min: 1, max: 1, mustInclude: [/boston/i] }, nightlyUsd: [120, 520], farePerPersonUsd: [30, 420], dietary: [], earliestDepartureHour: null,
      leakWords: others(),
    },
  },
  {
    id: "goa-family-ground",
    label: "Family of four where a car or a train beats four fares",
    prompt: "Mumbai to Goa for 4 nights in January with our two kids (6 and 9), mid budget, we would rather not fly",
    profile: "A Mumbai family of four (two adults, children of 6 and 9) spending four nights in Goa in January 2027 on a mid budget, who would rather not fly. The real choices are the train (Vande Bharat or the Konkan Kanya overnight), an overnight sleeper coach, or driving the 580 km; four seats against one car matters, and so does door-to-door time with children. In Goa a family this size wants a pre-booked car, not scooters.",
    answers: { dates: "2027-01-15..2027-01-19", origin: "BOM", nights: "4", destination: "Goa", budget: "skip" },
    taste: { beach: 1, pace: -1, comfort: 1, nightlife: -1, crowds: -1 },
    policy: { choose: { flights: "best_value" }, refine: null, delegate: "dining", acceptDiscovery: true },
    truth: {
      originAirports: ["BOM"], destination: /goa/i, start: "2027-01-15", end: "2027-01-19", nights: [4, 4], adults: 2, children: 2,
      domestic: true, longHaul: false, passport: "IN", entryAirports: ["GOI", "GOX"], exitAirports: ["GOI", "GOX"],
      bases: { min: 1, max: 2, mustInclude: [] }, nightlyUsd: [25, 320], farePerPersonUsd: [8, 380], dietary: [], earliestDepartureHour: null,
      leakWords: others("Goa"),
    },
  },
];

export const personaById = (id: string): Persona | undefined => PERSONAS.find((p) => p.id === id);
