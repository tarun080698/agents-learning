import { findPack } from "@trip/knowledge";
import type { Assumption, Blocker } from "@trip/protocol";
import { defaultCap } from "../shared/brief";
import { addDays, diffDays, parseDates, shortDate } from "../shared/dates";
import { airportForCity, cityForAirport, findGazetteer } from "../shared/gazetteer";
import { numberWord, wordToNumber } from "../shared/text";
import type { MockFn } from "../shared/types";

const NUM = "(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|a|an)";

export function parseNights(text: string): number | null {
  const t = text.toLowerCase();
  const nights = t.match(new RegExp(`\\b${NUM}[\\s-]*nights?\\b`));
  if (nights) return wordToNumber(nights[1]!);
  const days = t.match(new RegExp(`\\b${NUM}[\\s-]*days?\\b`));
  if (days) {
    const n = wordToNumber(days[1]!);
    return n === null ? null : Math.max(1, n - 1);
  }
  const weeks = t.match(new RegExp(`\\b${NUM}[\\s-]*weeks?\\b`));
  if (weeks) {
    const n = wordToNumber(weeks[1]!);
    return n === null ? null : n * 7;
  }
  if (/\blong weekend\b/.test(t)) return 3;
  if (/\bweekend\b/.test(t)) return 2;
  if (/\bfortnight\b/.test(t)) return 14;
  return null;
}

function parseTravelers(text: string): { adults: number; children: number; label: string } | null {
  const t = text.toLowerCase();
  const kids = t.match(new RegExp(`\\b${NUM}\\s*(?:kids|children)\\b`));
  const children = kids ? wordToNumber(kids[1]!) ?? 0 : /\b(?:kid|child|toddler|baby)\b/.test(t) ? 1 : 0;
  const adultsMatch = t.match(new RegExp(`\\b${NUM}\\s*(?:adults|people|of us|friends|travelers|travellers)\\b`));
  const family = t.match(new RegExp(`\\bfamily of ${NUM}\\b`));
  let adults: number | null = null;
  if (adultsMatch) adults = wordToNumber(adultsMatch[1]!);
  else if (family) adults = Math.max(1, (wordToNumber(family[1]!) ?? 2) - children);
  else if (/\b(couple|honeymoon|anniversary|for two|my (?:wife|husband|partner|girlfriend|boyfriend|fianc[eé]e?))\b/.test(t)) adults = 2;
  else if (/\b(solo|for me|by myself|just me|on my own|alone)\b/.test(t)) adults = 1;
  if (adults === null && children === 0) return null;
  const a = adults ?? 2;
  const label = a === 1 && children === 0 ? "Solo" : a === 2 && children === 0 ? "Two travelers" : `${a} adults${children ? `, ${children} ${children === 1 ? "child" : "children"}` : ""}`;
  return { adults: a, children, label };
}

function parseOrigin(text: string): { city: string | null; airport: string | null } | null {
  const code = text.match(/\b(?:from|out of|departing|leaving)\s+([A-Z]{3})\b/);
  if (code) return { city: cityForAirport(code[1]!), airport: code[1]! };
  const city = text.match(/\b(?:from|out of|departing from|leaving from|based in|live in)\s+((?:[A-Z][\p{L}.]+)(?:\s+[A-Z][\p{L}.]+){0,2})/u);
  if (city) {
    const name = city[1]!.trim();
    const airport = airportForCity(name);
    if (airport || !/^(January|February|March|April|May|June|July|August|September|October|November|December|The)\b/.test(name)) return { city: name, airport };
  }
  return null;
}

function parseBudget(text: string): { cap: number | null; level: "low" | "mid" | "high" | null } {
  const t = text.toLowerCase();
  let cap: number | null = null;
  const m = t.match(/(?:\$|usd\s*)\s?(\d[\d,]*(?:\.\d+)?)\s*(k)?\b/) ?? t.match(/\b(\d[\d,]*(?:\.\d+)?)\s*(k)?\s*(?:usd|dollars|bucks)\b/);
  if (m) {
    const n = Number(m[1]!.replace(/,/g, "")) * (m[2] ? 1000 : 1);
    if (Number.isFinite(n) && n >= 100) cap = n;
  }
  const level = /\b(budget|cheap|backpack\w*|shoestring|frugal|low[- ]cost)\b/.test(t) ? "low" : /\b(luxury|luxurious|splurge|high[- ]end|five[- ]star|5[- ]star|no expense)\b/.test(t) ? "high" : /\bmid[- ]?(?:range|budget)\b/.test(t) ? "mid" : null;
  return { cap, level };
}

const INTERESTS: [RegExp, string][] = [
  [/\b(food|eat|eating|culinary|street food|restaurants?)\b/, "food"], [/\b(beach|beaches|swim|snorkel\w*|diving)\b/, "beach"],
  [/\b(hik\w+|trek\w*|mountains?|outdoors?|nature)\b/, "nature"], [/\b(history|historic|temples?|museums?|culture|heritage|architecture)\b/, "culture"],
  [/\b(nightlife|bars?|clubs?|party)\b/, "nightlife"], [/\b(photo\w*)\b/, "photography"], [/\b(shopping|markets?|tailor\w*)\b/, "markets"],
  [/\b(relax\w*|spa|wellness|unwind)\b/, "relaxation"], [/\b(coffee|cafes?)\b/, "coffee"],
];
const DIETARY: [RegExp, string][] = [
  [/\bvegan\b/, "vegan"], [/\bvegetarian\b/, "vegetarian"], [/\bhalal\b/, "halal"], [/\bkosher\b/, "kosher"], [/\bgluten[- ]free|celiac|coeliac\b/, "gluten-free"],
  [/\bno pork\b/, "no pork"], [/\b(?:nut|peanut) allerg\w+\b/, "nut allergy"], [/\bshellfish allerg\w+\b/, "shellfish allergy"], [/\bpescatarian\b/, "pescatarian"],
];

function memoryValue(memories: { key: string; value: unknown }[], test: RegExp): unknown {
  return memories.find((m) => test.test(m.key))?.value;
}

function destinationFrom(prompt: string): { query: string; country: string | null; packId: string | null } | null {
  const pack = findPack(prompt);
  if (pack) return { query: pack.destination, country: pack.country, packId: pack.id };
  const gaz = findGazetteer(prompt);
  if (gaz) return { query: gaz.name, country: gaz.country, packId: null };
  const m = prompt.match(/\b(?:to|in|around|visit(?:ing)?|explor(?:e|ing)|see)\s+((?:[A-Z][\p{L}'.-]+)(?:\s+[A-Z][\p{L}'.-]+){0,2})/u);
  if (m && !/^(January|February|March|April|May|June|July|August|September|October|November|December|I|My|The|A)$/.test(m[1]!)) return { query: m[1]!, country: null, packId: null };
  return null;
}

export const mock: MockFn<"intake"> = (input) => {
  const prompt = input.prompt.trim();
  const assumptions: Assumption[] = [];
  const patch: Record<string, unknown> = { rawPrompt: prompt };

  const destination = destinationFrom(prompt);
  if (destination) patch.destination = destination;

  let nights = parseNights(prompt);
  const dates = parseDates(prompt, input.today);
  if (dates.start && dates.end) nights = diffDays(dates.start, dates.end);
  else if (dates.start && nights) dates.end = addDays(dates.start, nights);
  if (dates.start || dates.hint) patch.dates = dates;
  if (nights && nights > 0) patch.nights = nights;

  const travelers = parseTravelers(prompt);
  patch.travelers = travelers ? { adults: travelers.adults, children: travelers.children } : { adults: 1, children: 0 };
  assumptions.push(travelers
    ? { field: "travelers", label: travelers.label, confidence: 0.9, source: "stated" }
    : { field: "travelers", label: "Solo", confidence: 0.55, source: "default" });

  const statedOrigin = parseOrigin(prompt);
  const memAirport = memoryValue(input.memories, /airport|home|origin/i);
  if (statedOrigin) {
    patch.origin = statedOrigin;
    assumptions.push({ field: "origin", label: `From ${statedOrigin.airport ?? statedOrigin.city}`, confidence: 0.9, source: "stated" });
  } else if (typeof memAirport === "string" && memAirport.trim()) {
    const code = /^[A-Za-z]{3}$/.test(memAirport.trim()) ? memAirport.trim().toUpperCase() : airportForCity(memAirport);
    patch.origin = { city: code ? cityForAirport(code) : memAirport, airport: code };
    assumptions.push({ field: "origin", label: `From ${code ?? memAirport}`, confidence: 0.8, source: "memory" });
  } else {
    patch.origin = { city: "New York", airport: "JFK" };
    assumptions.push({ field: "origin", label: "From JFK", confidence: 0.4, source: "default" });
  }

  const budget = parseBudget(prompt);
  const memLevel = memoryValue(input.memories, /budget/i);
  const level = budget.level ?? (memLevel === "low" || memLevel === "mid" || memLevel === "high" ? memLevel : "mid");
  const adults = (patch.travelers as { adults: number }).adults;
  const cap = budget.cap ?? (nights ? defaultCap(nights, adults, level) : null);
  patch.budget = { level, cap, currency: "USD" };
  assumptions.push(budget.cap
    ? { field: "budget", label: `Under $${budget.cap.toLocaleString("en-US")}`, confidence: 0.95, source: "stated" }
    : { field: "budget", label: `${level === "low" ? "Low" : level === "high" ? "High" : "Mid"} budget`, confidence: budget.level ? 0.85 : 0.5, source: budget.level ? "stated" : memLevel ? "memory" : "default" });

  const lower = prompt.toLowerCase();
  if (/\b(relax\w*|slow|chill|easy[- ]going|laid[- ]back|unhurried)\b/.test(lower)) patch.pace = "relaxed";
  else if (/\b(packed|see everything|action[- ]packed|as much as possible|non[- ]?stop)\b/.test(lower)) patch.pace = "packed";

  const interests = INTERESTS.filter(([re]) => re.test(lower)).map(([, tag]) => tag);
  if (interests.length) patch.interests = interests;
  const dietary = DIETARY.filter(([re]) => re.test(lower)).map(([, tag]) => tag);
  const memDiet = memoryValue(input.memories, /diet/i);
  if (typeof memDiet === "string" && memDiet && !dietary.includes(memDiet)) dietary.push(memDiet);
  if (dietary.length) patch.hard = { dietary };

  const blockers: Blocker[] = [];
  if (!destination) blockers.push("destination");
  if (!dates.start) blockers.push("dates");
  if (!nights && !blockers.includes("dates")) blockers.push("nights");

  const place = destination?.query ?? null;
  const title = place ? `${place} · ${nights ? `${nights} night${nights === 1 ? "" : "s"}` : dates.start ? shortDate(dates.start) : "new trip"}` : "New trip";
  const taps = blockers.length === 0 ? "" : blockers.length === 1 ? "; one quick tap while I work" : "; two quick taps while I work";
  const ack = place
    ? `${place}${nights ? ` in ${numberWord(nights)} night${nights === 1 ? "" : "s"}` : ""}, great call. I'm sketching a few ways to do it${taps}.`
    : "Happy to plan this. Where would you like to go?";

  return {
    output: { briefPatch: patch, assumptions, blockers: blockers.slice(0, 2), title, ack },
    notes: ["reading your request", place ? `loading what we know about ${place}` : "working out the destination"],
  };
};
