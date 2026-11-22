import { AIRPORTS, MODE_BUFFER, STATIONS, findStation, fitToWay, metroAirports, wayMismatches, type TravelMode, type WayFacts } from "@trip/knowledge";
import type { AgentInput, ChecklistItem, Source, Way } from "@trip/protocol";
import { shortDate } from "../shared/dates";
import { normalize } from "../shared/text";

type In = Pick<AgentInput<"logistics_officer">, "brief" | "route" | "travel">;
type Notice = { severity: "info" | "warning" | "critical"; title: string; detail: string; sources: Source[] };

/** The chosen way in and out, or null when the plan does not say yet how the traveler gets there. */
export const travelOf = (input: In): Way | null => (input.travel && input.travel.source !== "none" ? input.travel : null);
export const isGround = (way: Way | null): way is Way => !!way && way.in.mode !== "flight" && way.out.mode !== "flight";

const WORD: Record<TravelMode, string> = { flight: "flight", train: "train", coach: "coach", ferry: "ferry", drive: "drive" };
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The names airports go by in a text ("Mopa (GOX)", "Logan terminal", "Manohar International Airport at Mopa"), read
 * from the text itself. The trip's own place names are never taken for an airport.
 */
export function airportNames(texts: string[], input: In): string[] {
  const own = new Set([input.brief.destination?.query, input.brief.destination?.country, input.brief.origin?.city, ...input.route.bases.map((b) => b.name)].flatMap((n) => normalize(n ?? "").split(" ")).filter(Boolean));
  const generic = /^(the|a|an|any|each|every|this|that|your|our|new|old|main|nearest|international|domestic|regional|local|city|from|to|at|in|and|or|both|either|north|south|east|west)$/i;
  const names = new Set<string>();
  const take = (n: string | undefined) => {
    const name = (n ?? "").trim();
    if (name.length >= 4 && !generic.test(name) && !own.has(normalize(name))) names.add(name);
  };
  const W = "([A-Z][\\p{L}'’-]{2,})";
  for (const t of texts) {
    for (const m of t.matchAll(new RegExp(`${W}\\s+\\(([A-Z]{3})\\)`, "gu"))) if (AIRPORTS[m[2]!]) take(m[1]);
    for (const m of t.matchAll(new RegExp(`${W}\\s+(?:International\\s+)?(?:[Aa]irport|terminals?\\b)`, "gu"))) take(m[1]);
    for (const m of t.matchAll(new RegExp(`[Aa]irport\\s+(?:at|in|near)\\s+${W}`, "gu"))) take(m[1]);
  }
  return [...names];
}

/** What a checklist can be checked against: the modes of the two ends, their terminals, and every airport name and code in play. */
export function factsOf(way: Way, input: In, texts: string[] = []): WayFacts {
  const modes = [...new Set([way.in.mode, way.out.mode])];
  if (modes.includes("flight")) return { modes, terminals: [way.in.name, way.out.name], airports: [] };
  const codes = [input.route.entryAirport, input.route.exitAirport, input.brief.origin?.airport ?? ""].map((c) => c.toUpperCase()).filter((c) => /^[A-Z]{3}$/.test(c) && AIRPORTS[c]);
  const all = [...new Set(codes.flatMap((c) => [c, ...metroAirports(c)]))];
  return { modes, terminals: [way.in.name, way.out.name], airports: [...all, ...airportNames(texts, input)] };
}

/** A sentence that sends the traveler through a rail or coach terminal that is not one of this trip's. */
function namesOtherTerminal(sentence: string, way: Way): boolean {
  if (!/\b(station|terminus|junction|terminal|bus stand|railway|train|coach|bus)\b/i.test(sentence)) return false;
  const mine = new Set([way.in.name, way.out.name].map((n) => findStation(n)?.name ?? n));
  const near = way.in.lat !== null && way.in.lng !== null ? { lat: way.in.lat, lng: way.in.lng } : null;
  const flat = ` ${normalize(sentence)} `;
  // Only a terminal near the destination can be mistaken for the one the traveler uses; a transit hub of the city they
  // arrive in (the same place as their terminal) is not another way in.
  return STATIONS.some((st) => !mine.has(st.name) && [st.name, ...st.aliases].some((k) => normalize(k).length >= 6 && flat.includes(` ${normalize(k)} `)) && /\b(station|terminus|junction|bus stand|railway)\b/i.test(sentence) && (!near || findStation(st.name, near) !== null) && !mentionsAny(sentence, [...mine]));
}
const mentionsAny = (sentence: string, names: string[]) => names.some((n) => findStation(sentence)?.name === n || new RegExp(esc(n), "i").test(sentence));

const hhmm = (local: string | null): string | null => local?.match(/T(\d{2}:\d{2})/)?.[1] ?? null;
const dateOf = (local: string | null): string | null => (local && /^\d{4}-\d{2}-\d{2}/.test(local) ? shortDate(local.slice(0, 10)) : null);
function minus(local: string | null, minutes: number): string | null {
  const t = hhmm(local);
  if (!t) return null;
  const total = Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) - minutes;
  if (total < 0) return null;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

/** The ride between the terminal and the stay, written from the way's own figures. Null for a car, which has no terminal. */
export function terminalItems(way: Way, input: In, sources: Source[]): ChecklistItem[] {
  const first = input.route.bases[0]!, last = input.route.bases[input.route.bases.length - 1]!;
  const party = input.brief.travelers.adults + input.brief.travelers.children;
  const car = party >= 4 || input.brief.travelers.children > 0 ? "a pre-booked car" : "a taxi or app cab";
  const base = { category: "transport" as const, deadline: null, cost: null, choices: [], choice: null, sources };
  const out: ChecklistItem[] = [];
  // A terminal inside the base it serves ("Boston South Station" for Boston) is a ride to the stay, not to the city.
  const stayIn = (terminal: string, b: { name: string }) => (normalize(terminal).includes(normalize(b.name)) ? "your stay" : b.name);
  const timed = (e: Way["in"]) => e.transferConfirmed && e.transferMin !== null && e.transferMin > 0;
  if (way.in.mode !== "flight" && way.in.mode !== "drive") {
    const at = [hhmm(way.in.timeLocal) ? `at ${hhmm(way.in.timeLocal)}` : "", dateOf(way.in.timeLocal) ? `on ${dateOf(way.in.timeLocal)}` : ""].filter(Boolean).join(" ");
    out.push({
      ...base, id: "arrival-transfer",
      title: timed(way.in) ? `${way.in.name} to ${stayIn(way.in.name, first)}: about ${Math.round(way.in.transferMin!)} min` : `${way.in.name} to ${stayIn(way.in.name, first)}: transfer time not confirmed`,
      detail: `Your ${WORD[way.in.mode]} arrives at ${way.in.name}${at ? ` ${at}` : ""}. ${timed(way.in) ? `Allow about ${Math.round(way.in.transferMin!)} minutes to ${stayIn(way.in.name, first)} by ${car}; agree the fare before you set off.` : `The ride from ${way.in.name} to ${first.name} could not be timed, so check the distance and book ${car} before you travel.`}`,
    });
  }
  if (way.out.mode !== "flight" && way.out.mode !== "drive") {
    const lead = timed(way.out) ? Math.round(way.out.transferMin!) + MODE_BUFFER[way.out.mode].before : null;
    const leaveBy = lead !== null ? minus(way.out.timeLocal, lead) : null;
    const dep = [hhmm(way.out.timeLocal), WORD[way.out.mode]].filter(Boolean).join(" ");
    out.push({
      ...base, id: "departure-transfer",
      title: timed(way.out) ? `${stayIn(way.out.name, last) === "your stay" ? "Your stay" : last.name} to ${way.out.name}: about ${Math.round(way.out.transferMin!)} min` : `${stayIn(way.out.name, last) === "your stay" ? "Your stay" : last.name} to ${way.out.name}: transfer time not confirmed`,
      detail: `Your ${dep} home leaves from ${way.out.name}${dateOf(way.out.timeLocal) ? ` on ${dateOf(way.out.timeLocal)}` : ""}. ${timed(way.out) ? `The ride from ${stayIn(way.out.name, last)} takes about ${Math.round(way.out.transferMin!)} minutes${leaveBy ? `, so leave by ${leaveBy}` : ""}; be on the platform ${MODE_BUFFER[way.out.mode].before} minutes before departure.` : `The ride from ${last.name} to ${way.out.name} could not be timed, so check it and book ${car} the day before.`}`,
    });
  }
  return out;
}

/**
 * Makes a checklist true of the journey that was chosen. On a trip with no flight every sentence about flying, an
 * airport or a terminal that is not this trip's goes (an item that was only about that goes entirely), and the ride
 * between the real terminal and the stay is added from the way's own figures. No item ever comes back with a choice
 * already made: the traveler decides.
 */
export function fitChecklist<N extends Notice>(items: ChecklistItem[], notices: N[], input: In, sources: Source[] = []): { items: ChecklistItem[]; notices: N[]; removed: string[] } {
  const open = items.map((i) => ({ ...i, choice: null }));
  const way = travelOf(input);
  if (!isGround(way)) return { items: open, notices, removed: [] };
  const facts = factsOf(way, input, [...items, ...notices].flatMap((i) => [i.title, i.detail]));
  const fitted = fitToWay(open, facts);
  const removed = [...fitted.removed];
  const kept: ChecklistItem[] = [];
  for (const it of fitted.items) {
    if (it.id === "arrival-transfer" || it.id === "departure-transfer") continue;
    if (namesOtherTerminal(it.title, way)) { removed.push(it.title); continue; }
    const sentences = it.detail.split(/(?<=[.!?])\s+/);
    const good = sentences.filter((s) => !namesOtherTerminal(s, way));
    if (good.length === 0) { removed.push(it.title); continue; }
    if (good.length < sentences.length) removed.push(`${it.title} (part)`);
    kept.push(good.length < sentences.length ? { ...it, detail: good.join(" ") } : it);
  }
  // The flight's ID item went with the flight; the train or coach still wants the ID the ticket was booked with.
  const hadId = items.find((i) => i.category === "entry" && /\bID\b/.test(i.title) && !/visa|passport control|border/i.test(i.title) && !kept.some((k) => k.id === i.id));
  if (hadId && !kept.some((k) => k.category === "entry") && way.in.mode !== "drive") {
    kept.unshift({ id: hadId.id, category: "entry", title: `Photo ID for the ${WORD[way.in.mode]}`, detail: `Carry the original photo ID the tickets were booked with; ${WORD[way.in.mode]} staff can ask for it on board.`, deadline: null, cost: null, choices: ["done"], choice: null, sources });
  }
  const own = terminalItems(way, input, sources);
  // The ride from the terminal goes where a transfer item would sit: before the first transport item, else at the end.
  const at = kept.findIndex((i) => i.category === "transport");
  const merged = at < 0 ? [...kept, ...own] : [...kept.slice(0, at), ...own, ...kept.slice(at)];
  return { items: merged, notices: fitToWay(notices, facts).items, removed };
}

/** What still does not fit the way, per item. Empty for a checklist that is true of the journey. */
export function checklistMismatches(items: Pick<ChecklistItem, "title" | "detail">[], input: In): string[] {
  const way = travelOf(input);
  if (!way) return [];
  const facts = factsOf(way, input, items.flatMap((i) => [i.title, i.detail]));
  return items.flatMap((i) => [...wayMismatches(i, facts), ...(isGround(way) && [i.title, ...i.detail.split(/(?<=[.!?])\s+/)].some((s) => namesOtherTerminal(s, way)) ? [`names a terminal that is not ${way.in.name}`] : [])]);
}
