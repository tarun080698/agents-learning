import { AIRPORTS, FAR_STOP_KM, ON_THE_WAY, checkFlight, findDate, flightCheckContext, locateTerminal, opFails, requestedOps, statedHops, unreachableMeals } from "@trip/engine";
import { MODE_BUFFER, descriptionOk, isGenericStop, lacksWaypoints, modeBand, modeOf, sameMetro, travelWish, wayMismatches } from "@trip/knowledge";
import { Dossier } from "@trip/protocol";
import type { Activity, ChecklistItem, DayPlan, DiningPick, Finding, FlightData, RouteData, StayData, TripOption, TripView } from "@trip/protocol";
import type { Persona } from "./personas";

/**
 * Deterministic real-world checks on a locked trip. Each check is a fact a careful travel planner would verify
 * before handing the plan over. Severity says what a failure means: blocker = the plan is wrong, major = a person
 * would notice and be let down, minor = polish.
 */

export type Severity = "blocker" | "major" | "minor";
export interface CheckResult { id: string; severity: Severity; pass: boolean; evidence: string }

export interface CheckInput {
  persona: Persona;
  view: TripView;
  dossier: Dossier | null;
  shared: Dossier | null;
  /** The curated activity pool (opening hours live here, not on the scheduled items). */
  activities: Activity[];
  /** HTTP status of the public share page, when it was fetched. */
  shareStatus: number | null;
  failedTasks: { agent: string; error: string | null }[];
  /** What the traveler did and when (ms from the start of the trip), so a refine can be held against the plan before and after it. */
  steps?: { atMs: number; kind: string; detail: string }[];
  startedAt?: string;
  /** How long the journey took and how much of that was the traveler reading and answering (ms), when it was timed. */
  timing?: { lockMs: number | null; thinkMs: number; observed: boolean };
  /** Every day plan the traveler was shown (a replaced card is no longer in the feed), with when and with which findings. */
  plans?: { atMs: number; cardId: string; days: DayPlan[]; findings: Finding[] }[];
}

/** Door-to-door minutes by the way people move: a walk under 1.2 km, otherwise 22 km/h in town or 35 km/h beyond, plus 10. */
export function hopMinutes(distanceKm: number): number {
  if (distanceKm < 1.2) return Math.max(3, Math.round((distanceKm / 5) * 60));
  return Math.round((distanceKm / (distanceKm <= 8 ? 22 : 35)) * 60 + 10);
}

/** The one clock time a find's own words give for it ("the 2:30 pm show"), as minutes; null when none or several. */
export function statedMinute(text: string): number | null {
  const found = new Set<number>();
  for (const m of text.matchAll(/\b(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?)(?![a-z])/gi)) found.add(((Number(m[1]) % 12) + (/^p/i.test(m[3] ?? "") ? 12 : 0)) * 60 + Number(m[2] ?? 0));
  for (const m of text.matchAll(/\b(?:at|from|starts? at|begins? at)\s+([01]?\d|2[0-3]):([0-5]\d)\b/gi)) found.add(Number(m[1]) * 60 + Number(m[2]));
  return found.size === 1 ? [...found][0] ?? null : null;
}

const km = (a: { lat: number; lng: number }, b: { lat: number; lng: number }): number => {
  const rad = (d: number): number => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
};
const toMin = (hhmm: string): number => {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : Number.NaN;
};
const addDays = (iso: string, n: number): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const dow = (iso: string): number => new Date(`${iso}T00:00:00Z`).getUTCDay();
const located = (p: { lat: number | null; lng: number | null }): p is { lat: number; lng: number } =>
  p.lat != null && p.lng != null && Number.isFinite(p.lat) && Number.isFinite(p.lng) && !(p.lat === 0 && p.lng === 0);
const isWeb = (url: string): boolean => /^https?:\/\//i.test(url) && !/example\.(com|org|net)/i.test(url);
const short = (list: string[], n = 4): string => (list.length <= n ? list.join("; ") : `${list.slice(0, n).join("; ")}; +${list.length - n} more`);

export function chosen(view: TripView, slotId: string): TripOption | null {
  const slot = view.slots.find((s) => s.slotId === slotId);
  return slot?.decision?.optionId ? view.options[slot.decision.optionId] ?? null : null;
}

export interface Plan {
  route: RouteData | null;
  flights: FlightData | null;
  stays: StayData[];
  days: DayPlan[];
  dining: DiningPick[];
  logistics: ChecklistItem[];
}

export function planOf(view: TripView): Plan {
  const route = chosen(view, "route")?.data;
  const flights = chosen(view, "flights")?.data;
  const days = chosen(view, "days")?.data;
  const dining = chosen(view, "dining")?.data;
  const logistics = chosen(view, "logistics")?.data;
  const stays: StayData[] = [];
  for (const s of view.slots) {
    if (s.kind !== "stay") continue;
    const d = chosen(view, s.slotId)?.data;
    if (d?.kind === "stay") stays.push(d);
  }
  return {
    route: route?.kind === "route" ? route : null,
    flights: flights?.kind === "flights" ? flights : null,
    stays,
    days: days?.kind === "days" ? days.days : [],
    dining: dining?.kind === "dining" ? dining.picks : [],
    logistics: logistics?.kind === "logistics" ? logistics.items : [],
  };
}

const MEAT = /\b(beef|pork|chicken|lamb|veal|bacon|ham|prosciutto|jam[oó]n|steak|sausage|salami|chorizo|carbonara|amatriciana|guanciale|pancetta|oxtail|tripe|trippa|seafood|fish|anchov|prawn|shrimp|octopus|squid|oyster|mussel|clam|crab|lobster|duck|foie)\w*/i;

export function runChecks(input: CheckInput): CheckResult[] {
  const { persona, view } = input;
  const t = persona.truth;
  const out: CheckResult[] = [];
  const add = (id: string, severity: Severity, pass: boolean, evidence: string): void => {
    out.push({ id, severity, pass, evidence });
  };
  const brief = view.trip.brief;
  const plan = planOf(view);
  const { route, flights, stays, days, dining, logistics } = plan;
  const people = Math.max(1, brief.travelers.adults + brief.travelers.children);

  /* ---- state ---- */
  add("locked", "blocker", view.trip.status === "ready", `status ${view.trip.status}, v${view.trip.version}; slots: ${view.slots.map((s) => `${s.slotId}=${s.status}`).join(", ")}`);
  add("real_mode", "blocker", view.mock === false, `view.mock=${view.mock}`);
  const bad = view.slots.filter((s) => s.required && (s.status === "failed" || s.status === "waived" || s.decision?.by === "external"));
  add("no_failed_slots", "blocker", bad.length === 0, bad.length ? bad.map((s) => `${s.slotId}=${s.status}/${s.decision?.by ?? "-"}`).join(", ") : "every required slot was researched and decided");
  add("no_failed_tasks", "minor", input.failedTasks.length === 0, input.failedTasks.length ? short(input.failedTasks.map((f) => `${f.agent}: ${(f.error ?? "").slice(0, 120)}`)) : "no task failed");

  /* ---- brief ---- */
  const oa = (brief.origin?.airport ?? "").toUpperCase();
  add("brief.origin", "blocker", t.originAirports.some((a) => a === oa || sameMetro(a, oa)), `origin ${brief.origin?.city ?? "?"}/${oa || "?"}, expected one of ${t.originAirports.join("/")}`);
  const dest = `${brief.destination?.query ?? ""} ${brief.destination?.country ?? ""}`;
  add("brief.destination", "blocker", t.destination.test(dest), `destination "${brief.destination?.query ?? ""}" (${brief.destination?.country ?? "?"})`);
  add("brief.dates", "blocker", brief.dates.start === t.start && brief.dates.end === t.end, `dates ${brief.dates.start}..${brief.dates.end}, expected ${t.start}..${t.end}`);
  add("brief.nights", "blocker", brief.nights != null && brief.nights >= t.nights[0] && brief.nights <= t.nights[1], `nights ${brief.nights}, expected ${t.nights[0]}${t.nights[1] !== t.nights[0] ? `-${t.nights[1]}` : ""}`);
  add("brief.travelers", "major", brief.travelers.adults === t.adults && brief.travelers.children === t.children, `${brief.travelers.adults} adults + ${brief.travelers.children} children, expected ${t.adults}+${t.children}`);
  if (t.dietary.length > 0) {
    const have = brief.hard.dietary.join(" ").toLowerCase();
    add("brief.dietary", "major", t.dietary.every((d) => have.includes(d)), `dietary [${brief.hard.dietary.join(", ")}], expected ${t.dietary.join(", ")}`);
  }

  /* ---- route ---- */
  if (!route) add("route.present", "blocker", false, "no route decided");
  else {
    const nights = route.bases.reduce((s, b) => s + b.nights, 0);
    add("route.nights_add_up", "blocker", nights === brief.nights, `${route.bases.map((b) => `${b.name} ${b.nights}N`).join(" + ")} = ${nights}, brief says ${brief.nights}`);
    add("route.bases", "major", route.bases.length >= t.bases.min && route.bases.length <= t.bases.max && t.bases.mustInclude.every((re) => route.bases.some((b) => re.test(b.name)) || (route.bases.length === 1 && re.test(`${route.name} ${brief.destination?.query ?? ""}`))),
      `${route.bases.length} bases (${route.bases.map((b) => b.name).join(", ")}), expected ${t.bases.min}-${t.bases.max}${t.bases.mustInclude.length ? ` incl. ${t.bases.mustInclude.map(String).join(", ")}` : ""}`);
    add("route.airports", "major", t.entryAirports.includes(route.entryAirport) && t.exitAirports.includes(route.exitAirport), `in ${route.entryAirport}, out ${route.exitAirport}; expected in ${t.entryAirports.join("/")} out ${t.exitAirports.join("/")}`);
    const zero = route.bases.filter((b) => b.nights < 1);
    add("route.every_base_has_a_night", "major", zero.length === 0, zero.length ? `bases with no night: ${zero.map((b) => b.name).join(", ")}` : "every base has at least one night");
    const first = route.bases[0];
    const entry = AIRPORTS[route.entryAirport];
    if (first && entry) {
      const d = km(entry, first);
      add("route.entry_airport_near_first_base", "major", d <= 250, `${route.entryAirport} is ${Math.round(d)} km from ${first.name}`);
    }
    const last = route.bases[route.bases.length - 1];
    const exit = AIRPORTS[route.exitAirport];
    if (last && exit) {
      const d = km(exit, last);
      add("route.exit_airport_near_last_base", "major", d <= 250, `${route.exitAirport} is ${Math.round(d)} km from ${last.name}`);
    }
  }

  /* ---- flights ---- */
  if (!flights) add("flights.present", "blocker", false, "no flights decided");
  else if (route) {
    const verdict = checkFlight(flights, flightCheckContext(brief, route));
    add("flights.validator", "blocker", verdict.ok, verdict.ok ? `${flights.outbound.from}->${flights.outbound.to} ${flights.outbound.durationHours ?? "?"} h / ${flights.inbound.from}->${flights.inbound.to} ${flights.inbound.durationHours ?? "?"} h` : verdict.reasons.join(" / "));
    const o = flights.outbound;
    const i = flights.inbound;
    add("flights.times_present", "major", !!o.departLocal && !!o.arriveLocal && !!i.departLocal && !!i.arriveLocal, `out ${o.departLocal ?? "?"} -> ${o.arriveLocal ?? "?"}; back ${i.departLocal ?? "?"} -> ${i.arriveLocal ?? "?"}`);
    const start = brief.dates.start ?? t.start;
    const end = brief.dates.end ?? t.end;
    if (o.departLocal && o.arriveLocal) {
      const dep = o.departLocal.slice(0, 10);
      const arr = o.arriveLocal.slice(0, 10);
      const arrMin = toMin(o.arriveLocal.slice(11, 16));
      // A landing just after midnight still belongs to the first night (the hotel is booked from the day before).
      const overnight = arr === addDays(start, 1) && arrMin <= 120;
      add("flights.outbound_dates", "blocker", (arr === start || overnight) && dep <= arr && dep >= addDays(start, -2), `outbound departs ${o.departLocal}, lands ${o.arriveLocal}; the first night is ${start}`);
      add("flights.arrive_before_first_night", "minor", arr === start && arrMin <= 22 * 60 + 30, `lands ${o.arriveLocal} for a first night on ${start}`);
    }
    if (i.departLocal) {
      const dep = i.departLocal.slice(0, 10);
      add("flights.return_dates", "blocker", dep === end || (dep === addDays(end, 1) && toMin(i.departLocal.slice(11, 16)) <= 180), `return departs ${i.departLocal}; checkout day is ${end}`);
      const lastDay = days[days.length - 1];
      if (lastDay && dep === lastDay.date) {
        const before = lastDay.items.filter((it) => it.type !== "departure" && it.type !== "transfer" && !/at the airport/i.test(it.title));
        const lastEnd = Math.max(0, ...before.map((it) => toMin(it.end)).filter(Number.isFinite));
        const depMin = toMin(i.departLocal.slice(11, 16));
        // A flight needs two and a half hours from the last thing done; a train or a coach needs the ride to the station and to be there in time.
        const needBuffer = modeOf(i) === "flight" ? 150 : modeOf(i) === "drive" ? 15 : MODE_BUFFER[modeOf(i)].before + 30;
        const beforeGround = before.filter((it) => !ON_THE_WAY.test(it.id) && !/at the (airport|station)/i.test(it.title));
        const lastGround = Math.max(0, ...beforeGround.map((it) => toMin(it.end)).filter(Number.isFinite));
        add("flights.return_buffer", "major", beforeGround.length === 0 || depMin - lastGround >= needBuffer, beforeGround.length === 0 ? "nothing scheduled before the journey home" : `last item ends ${Math.floor(lastGround / 60)}:${String(lastGround % 60).padStart(2, "0")}, the ${modeOf(i)} home departs ${i.departLocal.slice(11, 16)} (${depMin - lastGround} min; needs ${needBuffer})`);
      }
    }
    const each = flights.price.basis === "per_person" ? flights.price.amount : flights.price.amount / people;
    const groundMode = modeOf(o) !== "flight" && modeOf(o) === modeOf(i) ? modeOf(o) : null;
    const home = AIRPORTS[(brief.origin?.airport ?? "").toUpperCase()];
    const firstBase = route.bases[0];
    if (groundMode && groundMode !== "flight" && home && firstBase) {
      // A train, a coach or a car is held to what that way of travelling costs over this distance, not to an air fare.
      const band = modeBand(groundMode, km(home, firstBase), AIRPORTS[route.entryAirport]?.country ?? home.country);
      const unit = groundMode === "drive" ? flights.price.amount : each;
      add("flights.fare_band", "major", flights.price.currency === "USD" && unit >= band.minFare * 0.6 && unit <= band.maxFare * 1.4, `${flights.price.currency} ${Math.round(unit)} ${groundMode === "drive" ? "for the car" : "per traveler"} by ${groundMode} (${flights.price.amount} ${flights.price.basis}, ${flights.price.freshness}); believable band $${Math.round(band.minFare * 0.6)}-$${Math.round(band.maxFare * 1.4)}`);
    } else add("flights.fare_band", "major", flights.price.currency === "USD" && each >= t.farePerPersonUsd[0] && each <= t.farePerPersonUsd[1], `${flights.price.currency} ${Math.round(each)} per traveler (${flights.price.amount} ${flights.price.basis}, ${flights.price.freshness}); believable band $${t.farePerPersonUsd[0]}-$${t.farePerPersonUsd[1]}`);
    if (t.earliestDepartureHour != null) {
      const early = [o.departLocal, i.departLocal].filter((d): d is string => !!d && toMin(d.slice(11, 16)) < (t.earliestDepartureHour ?? 0) * 60);
      add("flights.no_early_departures", "major", early.length === 0, early.length ? `departures before ${t.earliestDepartureHour}:00: ${early.join(", ")}` : `no departure before ${t.earliestDepartureHour}:00`);
    }
    const vague = [o.airline, i.airline].filter((a) => !a || /^(varies|various|mixed|multiple|several|unknown)\b/i.test(a));
    add("flights.concrete", "major", vague.length === 0 && o.durationHours != null && i.durationHours != null && flights.summary.length <= 90, `airlines ${o.airline ?? "?"} / ${i.airline ?? "?"}; durations ${o.durationHours ?? "?"} / ${i.durationHours ?? "?"} h; summary "${flights.summary.slice(0, 100)}"`);
    if (t.domestic) add("flights.domestic_nonstop_or_one_stop", "major", o.stops <= 1 && i.stops <= 1, `stops out ${o.stops}, back ${i.stops}`);
  }
  /* ---- the way in and out: what the traveler said, and one description of it everywhere ---- */
  {
    const wish = travelWish(brief, (input.steps ?? []).filter((st) => st.kind === "refine").map((st) => /"([\s\S]*)"/.exec(st.detail)?.[1] ?? ""));
    const legs = flights ? [modeOf(flights.outbound), modeOf(flights.inbound)] : [];
    const flies = legs.includes("flight");
    const airportOnPlan = days.flatMap((d) => d.items).filter((it) => (it.type === "arrival" || it.type === "departure") && /\b[A-Z]{3}\b/.test(it.title) && Object.keys(AIRPORTS).some((c) => new RegExp(`\\b${c}\\b`).test(it.title)));
    if (wish.noFly) add("way.no_fly_respected", "blocker", !flies && airportOnPlan.length === 0, flies ? `the traveler asked not to fly and the plan flies (${flights?.outbound.from} to ${flights?.outbound.to})` : airportOnPlan.length ? `the traveler asked not to fly and the day plan still uses an airport: ${short(airportOnPlan.map((it) => it.title))}` : "no flight anywhere in a plan for a traveler who will not fly");
    if (flights && !flies) {
      const way = view.way;
      const facts = { modes: [...new Set(legs)], terminals: [flights.outbound.toStation ?? "", flights.inbound.fromStation ?? ""].filter(Boolean), airports: route ? [route.entryAirport, route.exitAirport] : [] };
      const wrong = logistics.flatMap((it) => wayMismatches(it, facts).slice(0, 1).map((why) => `"${it.title}" ${why}`));
      add("way.checklist_matches_mode", "blocker", wrong.length === 0, wrong.length ? short(wrong, 3) : `the checklist says nothing of flights or airports on a journey by ${legs.join(" and ")}`);
      // The ride between the station and the stay is timed from where the station really is.
      const problems: string[] = [];
      for (const [end, item] of [["in", days[0]?.items.find((it) => it.id === "d0-transfer")], ["out", days[days.length - 1]?.items.find((it) => /-to-airport$/.test(it.id))]] as const) {
        // The way as the view gives it; for a plan recorded before the view carried one, the station named by the journey, located the same way.
        const leg = end === "in" ? flights.outbound : flights.inbound;
        const baseAt = end === "in" ? route?.bases[0] : route?.bases[route.bases.length - 1];
        const name = (end === "in" ? leg.toStation : leg.fromStation) ?? "";
        const at = way ? null : locateTerminal(name, end === "in" ? leg.toPoint : leg.fromPoint, baseAt ?? null, input.activities);
        const e = way?.[end] ?? { mode: modeOf(leg), name, lat: at?.lat ?? null, lng: at?.lng ?? null };
        if (!item || e.mode === "drive") continue;
        const took = toMin(item.end) - toMin(item.start);
        const stay = stays.find((x) => x.baseId === (end === "in" ? route?.bases[0]?.id : route?.bases[route.bases.length - 1]?.id));
        if (e.lat != null && e.lng != null && stay) {
          const need = hopMinutes(km({ lat: e.lat, lng: e.lng }, stay));
          if (took < need * 0.7 - 5) problems.push(`${e.name} is ${km({ lat: e.lat, lng: e.lng }, stay).toFixed(1)} km from ${stay.name}: about ${need} min, and the plan allows ${took}`);
        } else if (!/not confirmed/i.test(item.note ?? "")) problems.push(`${e.name} could not be located and the plan does not say the ${took}-minute transfer is unconfirmed`);
      }
      add("way.station_transfer_time", "major", problems.length === 0, problems.length ? short(problems) : "station transfers are timed from where the station is (or said to be unconfirmed)");
    }
  }

  /* ---- stays ---- */
  if (route) {
    const missing = route.bases.filter((b) => !stays.some((s) => s.baseId === b.id));
    add("stays.one_per_base", "blocker", missing.length === 0, missing.length ? `no stay for ${missing.map((b) => b.name).join(", ")}` : `${stays.length} stays for ${route.bases.length} bases`);
    const far: string[] = [];
    const band: string[] = [];
    const ungrounded: string[] = [];
    const noPhoto: string[] = [];
    for (const s of stays) {
      const base = route.bases.find((b) => b.id === s.baseId);
      if (base) {
        const d = km(base, s);
        if (d > 60) far.push(`${s.name} is ${Math.round(d)} km from ${base.name}`);
      }
      if (s.price.currency !== "USD" || s.price.basis !== "per_night" || s.price.amount < t.nightlyUsd[0] || s.price.amount > t.nightlyUsd[1]) band.push(`${s.name}: ${s.price.currency} ${s.price.amount} ${s.price.basis} (${s.price.freshness})`);
      const opt = Object.values(view.options).find((o) => o.data.kind === "stay" && o.data.name === s.name && o.status === "chosen");
      const cited = (opt?.sources ?? []).some((src) => isWeb(src.url) && !/google\.[a-z.]+\/(search|maps)/i.test(src.url));
      if (!s.placeId && !cited) ungrounded.push(s.name);
      if (s.photos.length === 0) noPhoto.push(s.name);
    }
    add("stays.near_base", "blocker", far.length === 0, far.length ? short(far) : "every stay is within 60 km of its base");
    add("stays.nightly_band", "major", band.length === 0, band.length ? `${short(band)}; believable band $${t.nightlyUsd[0]}-$${t.nightlyUsd[1]}` : `nightly rates ${stays.map((s) => `$${Math.round(s.price.amount)}`).join(", ")} are in the believable band $${t.nightlyUsd[0]}-$${t.nightlyUsd[1]}`);
    add("stays.grounded", "major", ungrounded.length === 0, ungrounded.length ? `no Google place id and no cited page: ${short(ungrounded)}` : "every stay has a Google place id or a cited page");
    add("stays.photos", "minor", noPhoto.length === 0, noPhoto.length ? `no photo: ${short(noPhoto)}` : "every stay has a photo");
  }

  /* ---- days ---- */
  if (days.length === 0) add("days.present", "blocker", false, "no day plan decided");
  else if (route) {
    const start = brief.dates.start ?? t.start;
    const datesOk = days.every((d, idx) => d.date === addDays(start, idx));
    add("days.dates", "blocker", days.length === (brief.nights ?? 0) + 1 && datesOk, `${days.length} days ${days[0]?.date}..${days[days.length - 1]?.date}; trip is ${brief.dates.start}..${brief.dates.end} (${brief.nights} nights)`);

    // Each day's base should follow the route's nights.
    const expectedBase: string[] = [];
    for (const b of route.bases) for (let n = 0; n < b.nights; n++) expectedBase.push(b.id);
    const lastBase = route.bases[route.bases.length - 1];
    if (lastBase) expectedBase.push(lastBase.id);
    const wrongBase = days.filter((d, idx) => expectedBase[idx] && d.baseId !== expectedBase[idx] && d.baseId !== expectedBase[idx - 1]);
    add("days.base_sequence", "major", wrongBase.length === 0, wrongBase.length ? `day base does not follow the route: ${wrongBase.map((d) => `day ${d.index + 1}=${d.baseId}`).join(", ")}` : "each day sits in the base the route puts it in");

    const actById = new Map(input.activities.map((a) => [a.id, a] as const));
    const far: string[] = [];
    const warnFar: string[] = [];
    const closed: string[] = [];
    const overlap: string[] = [];
    const unreachable: string[] = [];
    const hours: string[] = [];
    const noMeals: string[] = [];
    const empty: string[] = [];
    const heavy: string[] = [];
    for (const d of days) {
      const base = route.bases.find((b) => b.id === d.baseId);
      const prevBase = d.index > 0 ? route.bases.find((b) => b.id === days[d.index - 1]?.baseId) : undefined;
      const isFirst = d.index === 0;
      const isLast = d.index === days.length - 1;
      let prev: (typeof d.items)[number] | null = null;
      for (const it of d.items) {
        const s = toMin(it.start);
        const e = toMin(it.end);
        if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) hours.push(`day ${d.index + 1} "${it.title}" has times ${it.start}-${it.end}`);
        const personal = it.type === "activity" || it.type === "meal" || it.type === "anchor" || it.type === "free";
        // A sunrise outing is the one thing that may start before 07:00, and never on the day of the flight home.
        const dawn = (it.activityId ? actById.get(it.activityId)?.bestTime : null) === "sunrise" && !isLast && s >= 5 * 60;
        if (personal && ((s < 7 * 60 && !dawn) || e > 23 * 60)) hours.push(`day ${d.index + 1} "${it.title}" runs ${it.start}-${it.end}`);
        if (located(it) && base && (it.type === "activity" || it.type === "meal" || it.type === "anchor")) {
          const dist = Math.min(km(base, it), prevBase ? km(prevBase, it) : Number.POSITIVE_INFINITY);
          if (dist > 80) far.push(`day ${d.index + 1} "${it.title}" is ${Math.round(dist)} km from ${base.name}`);
          else if (dist > 25) warnFar.push(`day ${d.index + 1} "${it.title}" is ${Math.round(dist)} km from ${base.name}`);
        }
        const a = it.activityId ? actById.get(it.activityId) : undefined;
        if (a) {
          if (a.openDays && !a.openDays.includes(dow(d.date))) closed.push(`day ${d.index + 1} (${d.date}) "${it.title}" is closed that weekday`);
          if (a.openHours) {
            const open = toMin(a.openHours.open);
            let close = toMin(a.openHours.close);
            if (Number.isFinite(open) && Number.isFinite(close)) {
              if (close <= open) close += 24 * 60;
              if (s < open - 1 || e > close + 1) closed.push(`day ${d.index + 1} "${it.title}" ${it.start}-${it.end} is outside its hours ${a.openHours.open}-${a.openHours.close}`);
            }
          }
        }
        if (ON_THE_WAY.test(it.id)) continue; // eaten during the ride it sits inside
        if (prev) {
          const pe = toMin(prev.end);
          if (s < pe - 1) overlap.push(`day ${d.index + 1} "${prev.title}" (ends ${prev.end}) overlaps "${it.title}" (starts ${it.start})`);
          else if (located(prev) && located(it) && prev.type !== "arrival" && it.type !== "departure" && prev.type !== "transfer" && it.type !== "transfer") {
            const dist = km(prev, it);
            const need = hopMinutes(dist);
            if (s - pe + 5 < need) unreachable.push(`day ${d.index + 1} "${prev.title}" -> "${it.title}": ${dist.toFixed(1)} km needs ~${Math.round(need)} min, the plan allows ${s - pe}`);
          }
        }
        prev = it;
      }
      const things = d.items.filter((it) => it.type === "activity" || it.type === "anchor");
      const meals = d.items.filter((it) => it.type === "meal").length + dining.filter((p) => p.dayIndex === d.index && p.meal !== "snack").length;
      if (!isFirst && !isLast) {
        if (meals < 2) noMeals.push(`day ${d.index + 1} has ${meals} meal${meals === 1 ? "" : "s"}`);
        if (things.length === 0 && !d.items.some((it) => it.type === "transfer" || it.type === "free")) empty.push(`day ${d.index + 1} has nothing planned`);
        const limit = brief.pace === "packed" ? 7 : brief.pace === "relaxed" ? 4 : 5;
        if (things.length > limit) heavy.push(`day ${d.index + 1} has ${things.length} activities at a ${brief.pace ?? "moderate"} pace`);
      }
    }
    add("days.near_base", "blocker", far.length === 0, far.length ? short(far) : "every stop is within 80 km of its day's base");
    const wrongBase60 = days.flatMap((d) => {
      const base = route.bases.find((b) => b.id === d.baseId);
      const prevBase = d.index > 0 ? route.bases.find((b) => b.id === days[d.index - 1]?.baseId) : undefined;
      return d.items.filter((it) => (it.type === "activity" || it.type === "anchor") && located(it) && base && Math.min(km(base, it), prevBase ? km(prevBase, it) : Number.POSITIVE_INFINITY) > FAR_STOP_KM).map((it) => `day ${d.index + 1} "${it.title}" is ${Math.round(km(base as { lat: number; lng: number }, it as { lat: number; lng: number }))} km from ${base?.name}`);
    });
    add("days.stops_belong_to_their_base", "blocker", wrongBase60.length === 0, wrongBase60.length ? short(wrongBase60) : `every stop is within ${FAR_STOP_KM} km of the base its day is in`);
    add("days.far_stops", "minor", warnFar.length === 0, warnFar.length ? short(warnFar) : "no stop is more than 25 km from its base");
    add("days.opening_hours", "major", closed.length === 0, closed.length ? short(closed) : `no item is scheduled outside its known opening days or hours (${input.activities.filter((a) => a.openHours || a.openDays).length} of ${input.activities.length} activities carry hours)`);
    add("days.no_overlaps", "major", overlap.length === 0, overlap.length ? short(overlap) : "no overlapping items");
    add("days.reachable", "major", unreachable.length === 0, unreachable.length ? short(unreachable) : "consecutive stops are reachable in the scheduled gaps");
    add("days.sane_hours", "major", hours.length === 0, hours.length ? short(hours) : "every activity and meal sits between 07:00 and 23:00");
    add("days.meals_on_full_days", "major", noMeals.length === 0, noMeals.length ? short(noMeals) : "every full day has lunch and dinner");
    add("days.no_empty_days", "major", empty.length === 0, empty.length ? short(empty) : "every full day has something planned");
    add("days.not_overpacked", "minor", heavy.length === 0, heavy.length ? short(heavy) : "no day is overpacked for the pace");

    const first = days[0];
    if (first && flights?.outbound.arriveLocal && flights.outbound.arriveLocal.slice(0, 10) === first.date) {
      const arr = toMin(flights.outbound.arriveLocal.slice(11, 16));
      const early = first.items.filter((it) => (it.type === "activity" || it.type === "meal" || it.type === "anchor") && toMin(it.start) < arr + 60);
      add("days.nothing_before_landing", "blocker", early.length === 0, early.length ? `scheduled before the traveler could be there (lands ${flights.outbound.arriveLocal.slice(11, 16)}): ${short(early.map((it) => `${it.start} ${it.title}`))}` : `day 1 starts after the ${flights.outbound.arriveLocal.slice(11, 16)} landing`);
      if (t.longHaul) {
        const acts = first.items.filter((it) => it.type === "activity" || it.type === "anchor");
        const minutes = acts.reduce((sum, it) => sum + (toMin(it.end) - toMin(it.start)), 0);
        add("days.light_arrival_day", "major", acts.length <= 2 && minutes <= 240, `arrival day after a long-haul flight has ${acts.length} activities, ${minutes} min`);
      }
    }
    const last = days[days.length - 1];
    if (last && flights?.inbound.departLocal && flights.inbound.departLocal.slice(0, 10) === last.date) {
      const dep = toMin(flights.inbound.departLocal.slice(11, 16));
      const lead = modeOf(flights.inbound) === "flight" ? 120 : modeOf(flights.inbound) === "drive" ? 0 : MODE_BUFFER[modeOf(flights.inbound)].before + 20;
      const late = last.items.filter((it) => (it.type === "activity" || it.type === "meal" || it.type === "anchor") && !ON_THE_WAY.test(it.id) && !/at the (airport|station)/i.test(it.title) && toMin(it.end) > dep - lead);
      add("days.nothing_after_departure", "blocker", late.length === 0, late.length ? `scheduled too close to (or after) the ${flights.inbound.departLocal.slice(11, 16)} ${modeOf(flights.inbound)} home: ${short(late.map((it) => `${it.start}-${it.end} ${it.title}`))}` : "the last day ends in time for the flight home");
    }
    /* ---- rules no planner breaks, each found broken on more than one real trip ---- */
    const isStop = (it: DayPlan["items"][number]): boolean => it.type === "activity" || it.type === "anchor";
    const stopCount = (d: DayPlan | undefined): number => (d ? d.items.filter(isStop).length : 0);
    // The day plans the traveler was shown, in order: recorded by the trial traveler, else whatever the feed still holds.
    const t00 = input.startedAt ? Date.parse(input.startedAt) : Number.NaN;
    const shownPlans: { atMs: number; days: DayPlan[]; findings: Finding[] }[] = input.plans && input.plans.length > 0 ? input.plans
      : view.feed.flatMap((c) => (c.payload.type === "day_plan" && c.shownAt && Number.isFinite(t00) ? [{ atMs: Date.parse(c.shownAt) - t00, days: c.payload.days, findings: c.payload.findings }] : []));
    // (Plans recorded by the traveler share its clock with the steps; ones read back from the feed carry the database's, so they get half a second of slack.)
    const slack = input.plans && input.plans.length > 0 ? 0 : 500;
    const planBefore = (ms: number): { days: DayPlan[]; findings: Finding[] } | undefined => shownPlans.filter((x) => x.atMs <= ms + slack).pop();
    const planAfter = (ms: number, until = Number.POSITIVE_INFINITY): { days: DayPlan[]; findings: Finding[] } | undefined => shownPlans.filter((x) => x.atMs > ms + slack && x.atMs <= until + slack).pop();
    const lightened = new Map<number, { atMs: number; text: string }>();
    for (const st of input.steps ?? []) {
      if (st.kind !== "refine" || !/^days\b/.test(st.detail)) continue;
      for (const clause of st.detail.split(/[;\n]+/)) {
        const day = /\bday\s+(\d+)\b/i.exec(clause);
        if (day && /\b(lighter|light|easier|slower|relaxed|calmer|fewer|less|too (much|many|packed|busy|full)|overpacked)\b/i.test(clause) && !/\bmove\b/i.test(clause)) lightened.set(Number(day[1]) - 1, { atMs: st.atMs, text: clause.trim() });
      }
    }

    // 1. The day of the flight home: a meal, check-out, a ride with a real duration, the airport in good time, nothing run up against the ride.
    if (last && flights?.inbound.departLocal) {
      const depDay = flights.inbound.departLocal.slice(0, 10);
      const depMin = toMin(flights.inbound.departLocal.slice(11, 16)) + (depDay > last.date ? 24 * 60 : 0);
      // The ride to where the journey home starts: the airport for a flight, the station or pier otherwise; a car leaves from the door.
      const outMode = modeOf(flights.inbound);
      const ride = last.items.find((it) => it.type === "transfer" && (/-to-airport$/.test(it.id) || /airport/i.test(it.title)));
      const problems: string[] = [];
      if (!last.items.some((it) => it.type === "transfer" && /check out/i.test(it.title))) problems.push("no item for checking out and collecting bags");
      if (!ride && outMode !== "drive") problems.push(`no transfer to the ${outMode === "flight" ? "airport" : "station"} on the plan`);
      else if (ride) {
        if (toMin(ride.end) - toMin(ride.start) <= 0 && toMin(ride.end) < 23 * 60 + 55) problems.push("the transfer has no duration");
        const need = outMode === "flight" ? ((flights.inbound.durationHours ?? 0) >= 7 ? 180 : 120) : MODE_BUFFER[outMode].before;
        const ahead = depMin - toMin(ride.end);
        if (ahead < need - 5) problems.push(`at the ${outMode === "flight" ? "airport" : "station"} ${ahead} min before the ${flights.inbound.departLocal.slice(11, 16)} ${outMode} (needs ${need})`);
        const tight = last.items.filter((it) => (isStop(it) || it.type === "meal") && toMin(it.start) < toMin(ride.start) && toMin(it.end) > toMin(ride.start) - 15);
        if (tight.length) problems.push(`runs up against the ride to the airport (${ride.start}): ${short(tight.map((it) => `${it.title} until ${it.end}`))}`);
      }
      if (!last.items.some((it) => it.type === "meal")) problems.push("no meal on the day");
      add("days.departure_day", "major", problems.length === 0, problems.length ? `day ${last.index + 1}: ${problems.join("; ")}` : "the last day has a meal, check-out, a timed ride and the airport in good time");
    }

    // 2. Every hop leaves the minutes its distance needs; no more than two big sights begin before 14:00.
    const hops: string[] = [];
    const bigMornings: string[] = [];
    for (const d of days) {
      let prev: DayPlan["items"][number] | null = null;
      for (const it of d.items) {
        if (it.type === "transfer" && !located(it)) { prev = null; continue; } // a ride line is the travel itself
        if (!located(it)) continue;
        if (prev && located(prev) && it.type !== "transfer" && it.type !== "arrival" && it.type !== "departure" && prev.type !== "arrival") {
          const dist = km(prev, it);
          const need = hopMinutes(dist);
          const gap = toMin(it.start) - toMin(prev.end);
          if (gap + 5 < need) hops.push(`day ${d.index + 1} "${prev.title}" -> "${it.title}": ${dist.toFixed(1)} km needs about ${need} min, the plan leaves ${gap}`);
        }
        prev = it;
      }
      const big = d.items.filter((it) => isStop(it) && toMin(it.end) - toMin(it.start) >= 120 && toMin(it.start) < 14 * 60);
      if (big.length > 2) bigMornings.push(`day ${d.index + 1} starts ${big.length} long visits before 14:00: ${big.map((it) => it.title).join(", ")}`);
    }
    add("days.travel_between", "major", hops.length === 0, hops.length ? short(hops) : "every hop between places leaves the minutes its distance needs");
    add("days.major_sights_morning", "major", bigMornings.length === 0, bigMornings.length ? short(bigMornings) : "no morning holds more than two long visits");

    // 3. No full day is empty: two real stops at least (unless the traveler asked for rest), one "free" block at most.
    const restAsked = /\b(rest day|day off|do nothing|free days?|lazy days?|days? by the pool)\b/i.test(brief.rawPrompt);
    const thinDays = days.filter((d, idx) => idx > 0 && idx < days.length - 1 && !d.items.some((it) => it.type === "transfer" && located(it) && !/^Ride back to /.test(it.title)) && stopCount(d) < 2 && !lightened.has(d.index) && !d.items.some((it) => isStop(it) && toMin(it.end) - toMin(it.start) >= 240));
    add("days.full_days_have_stops", "major", restAsked || thinDays.length === 0, thinDays.length ? `full days with fewer than two real stops: ${short(thinDays.map((d) => `day ${d.index + 1} (${stopCount(d)})`))}` : "every full day has at least two real stops");
    const manyFree = days.filter((d) => d.items.filter((it) => it.type === "free").length > 1);
    add("days.one_free_block", "major", manyFree.length === 0, manyFree.length ? `more than one "free" block: ${manyFree.map((d) => `day ${d.index + 1}`).join(", ")}` : "no day has more than one free block");

    // 4. A find the traveler accepted keeps the hour its own words give.
    const moved: string[] = [];
    for (const c of view.feed) {
      const pl = c.payload;
      if (pl.type !== "discovery" || pl.accepted !== true) continue;
      const at = statedMinute(`${pl.title}. ${pl.detail}`);
      if (at === null) continue;
      const on = days.flatMap((d) => d.items).find((it) => it.title.toLowerCase() === pl.title.toLowerCase() || it.activityId === pl.discoveryId);
      const told = view.feed.some((n) => n.payload.type === "notice" && n.payload.title.includes(pl.title));
      if (!on) { if (!told) moved.push(`"${pl.title}" was accepted and is neither on the plan nor explained`); }
      else if (toMin(on.start) !== at) moved.push(`"${pl.title}" is at ${on.start}; the find said ${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}`);
    }
    add("discovery.time_kept", "major", moved.length === 0, moved.length ? short(moved) : "accepted finds keep the hour they named");

    // 5. "Make day N lighter" is honoured measurably: a stop fewer than before, two rides at most, nothing of the planner's after 21:00.
    const notLighter: string[] = [];
    for (const [dayIndex, ask] of lightened) {
      const before = planBefore(ask.atMs)?.days.find((d) => d.index === dayIndex);
      const after = days.find((d) => d.index === dayIndex);
      if (!after) continue;
      if (before && stopCount(before) >= 2 && stopCount(after) > stopCount(before) - 1) notLighter.push(`day ${dayIndex + 1} had ${stopCount(before)} stops before "${ask.text}" and has ${stopCount(after)} after`);
      const rides = after.items.filter((it) => it.type === "transfer" && !located(it)).length;
      if (rides > 2) notLighter.push(`day ${dayIndex + 1} still has ${rides} rides`);
      const lateOnes = after.items.filter((it) => it.type === "activity" && toMin(it.end) > 21 * 60);
      if (lateOnes.length) notLighter.push(`day ${dayIndex + 1} still runs past 21:00: ${lateOnes.map((it) => `${it.title} until ${it.end}`).join(", ")}`);
    }
    add("days.lighter_honoured", "major", notLighter.length === 0, notLighter.length ? short(notLighter) : lightened.size ? "the lightened day has fewer stops and ends by 21:00" : "no day was asked to be lighter");

    // 6. Prices: a ride is its own line (never folded into a ticket), and a fee for the party shows its arithmetic.
    const folded = days.flatMap((d) => d.items).filter((it) => isStop(it) && /of the price is the (car|train)/i.test(it.note ?? ""));
    const bare = people > 1 ? logistics.filter((i) => i.category === "entry" && (i.cost ?? 0) > 0 && Number.isInteger(Math.round(((i.cost ?? 0) / people) * 100)) && !/\d\s*[x×]\s*\$?\d/i.test(`${i.title} ${i.detail}`)) : [];
    add("prices.rides_and_party", "major", folded.length === 0 && bare.length === 0, [folded.length ? `a ride is folded into a ticket price: ${short(folded.map((it) => it.title))}` : "", bare.length ? `a fee for ${people} travelers shows only its total: ${short(bare.map((i) => `${i.title} ($${i.cost})`))}` : ""].filter(Boolean).join("; ") || "rides are their own lines and party fees show their arithmetic");

    // 8. A last base hours from the airport home is said on the route, not discovered on the last morning.
    if (last) {
      const ride = last.items.find((it) => it.type === "transfer" && (/airport/i.test(it.title) || /-to-airport$/.test(it.id)));
      const minutes = ride ? toMin(ride.end) - toMin(ride.start) : 0;
      const said = route.tradeoffs.cons.some((c) => /fly home|from the airport|to the airport/i.test(c)) || view.feed.some((c) => c.payload.type === "notice" && /airport on the last day/i.test(c.payload.title));
      add("route.long_exit_flagged", "major", minutes <= 150 || said, minutes > 150 ? `the last day's ride to the airport is ${minutes} min${said ? " and the route says so" : " and the route never said so"}` : "the last base is within reach of the airport");
    }

    // 9. The airports (or stations) on the day plan are those of the journey that was chosen, and a carrier is a name, not a remark.
    if (flights) {
      const arrivalItem = first?.items.find((it) => it.type === "arrival");
      const leaving = last ? last.items.filter((it) => it.type === "departure" || (it.type === "transfer" && (/airport/i.test(it.title) || /-to-airport$/.test(it.id)))) : [];
      // A flight is held to its airport code, a train or coach to the station it names; a car has no terminal to get wrong.
      const expects = (leg: FlightData["outbound"], end: "to" | "from"): string | null => (modeOf(leg) === "flight" ? (end === "to" ? leg.to : leg.from).toUpperCase() : modeOf(leg) === "drive" ? null : ((end === "to" ? leg.toStation : leg.fromStation) ?? "").trim().toUpperCase() || null);
      const inAt = expects(flights.outbound, "to"), outAt = expects(flights.inbound, "from");
      const wrong = [arrivalItem && inAt && !arrivalItem.title.toUpperCase().includes(inAt) ? `day 1 says "${arrivalItem.title}" but the journey arrives at ${inAt}` : "", ...(outAt ? leaving.filter((it) => !it.title.toUpperCase().includes(outAt)).map((it) => `the last day says "${it.title}" but the journey home leaves from ${outAt}`) : [])].filter(Boolean);
      add("flights.airports_match_plan", "blocker", wrong.length === 0, wrong.length ? short(wrong) : "the day plan uses the airports or stations of the journey that was chosen");
      const remarks = [flights.outbound.airline, flights.inbound.airline].filter((a): a is string => !!a && (/[()]/.test(a) || /\bnot\b|\bnonstop\b|\bfrom\b/i.test(a)));
      const contradicts = [flights.outbound, flights.inbound].filter((l) => new RegExp(`\\bnot\\s+(?:from\\s+)?(${l.from}|${l.to})\\b`, "i").test(l.airline ?? ""));
      add("flights.airline_is_a_name", contradicts.length ? "blocker" : "major", remarks.length === 0, remarks.length ? `the airline field carries a remark${contradicts.length ? " that contradicts the leg's own airport" : ""}: ${short(remarks)}` : "airlines are plain names");
    }

    // 10. A ride to a place comes before the first thing done there (a lunch by the beach is after the ride to the beach).
    const lateRides: string[] = [];
    for (const d of days) {
      d.items.forEach((it, k) => {
        if (it.type !== "transfer" || !/^Ride to /.test(it.title)) return;
        const target = d.items[k + 1];
        if (!target || !located(target)) return;
        for (let b = k - 1; b >= 0; b--) {
          const earlier = d.items[b];
          if (!earlier || earlier.type === "transfer") break;
          if (located(earlier) && km(earlier, target) <= 1.5) lateRides.push(`day ${d.index + 1}: "${earlier.title}" (${earlier.start}) is already at the place that "${it.title}" (${it.start}) rides to afterwards`);
        }
      });
    }
    add("days.ride_before_place", "major", lateRides.length === 0, lateRides.length ? short(lateRides) : "every ride comes before the first thing at its destination");

    // 11. A total with unpriced tickets in it says so: never "all in".
    const openTickets = days.flatMap((d) => d.items).filter((it) => isStop(it) && it.cost == null && /price not confirmed/i.test(it.note ?? ""));
    const allIn = view.feed.filter((c) => c.payload.type === "message" && /\ball in\b/i.test(c.payload.text)).length;
    const partialSaid = (view.budget.unpricedCount ?? 0) > 0;
    add("budget.partial_total_labelled", "major", openTickets.length === 0 || (partialSaid && allIn === 0), openTickets.length === 0 ? "every scheduled ticket has a price" : `${openTickets.length} tickets have no price${partialSaid ? "" : ", the budget does not say so"}${allIn ? ', and a message calls the total "all in"' : ""}`);

    // 12. A plan more than 5% over the traveler's own budget is locked only after they were asked.
    if (view.budget.cap != null && view.budget.cap > 0 && view.trip.status === "ready") {
      const overBy = view.budget.total - view.budget.cap;
      const askedGate = view.feed.some((c) => c.payload.type === "gate" && c.payload.gate === "lock" && c.payload.accepted === true);
      add("budget.over_cap_was_asked", "major", overBy <= view.budget.cap * 0.05 || askedGate, overBy > view.budget.cap * 0.05 ? `locked $${Math.round(overBy)} over the $${view.budget.cap} budget${askedGate ? " after the traveler chose to" : " without asking"}` : "the total is within the budget (or within 5% of it)");
    }

    // 13. A move between bases takes what the distance takes: not a crawl, not a teleport.
    const moves: string[] = [];
    for (let idx = 1; idx < days.length; idx++) {
      const d = days[idx];
      const prevDay = days[idx - 1];
      if (!d || !prevDay || d.baseId === prevDay.baseId) continue;
      const a = route.bases.find((b) => b.id === prevDay.baseId);
      const b = route.bases.find((x) => x.id === d.baseId);
      const move = d.items.find((it) => it.type === "transfer" && located(it));
      if (!a || !b || !move) continue;
      const dist = km(a, b);
      const took = toMin(move.end) - toMin(move.start);
      if (dist > 60 && (took > (dist / 45) * 60 + 90 || took < (dist / 300) * 60 + 20)) moves.push(`day ${d.index + 1}: ${a.name} to ${b.name} is ${Math.round(dist)} km and is timed at ${took} min`);
      if (dist > 60 && (move.cost ?? 0) > dist * 0.45 * people + 80) moves.push(`day ${d.index + 1}: ${a.name} to ${b.name} is priced at $${move.cost} for ${people}`);
    }
    add("days.intercity_transfer_sane", "major", moves.length === 0, moves.length ? short(moves) : "moves between bases are timed and priced like the journeys they are");

    // 14. A day is named stops that say what you do there; meals have tables; words agree with times; what was accepted is there.
    const allStops = days.flatMap((d) => d.items.filter(isStop).map((it) => ({ d, it })));
    const blank = allStops.filter(({ it }) => !(it.description ?? "").trim());
    add("days.stops_say_what_you_do", "major", blank.length === 0, blank.length ? `${blank.length} of ${allStops.length} stops have no line on what you do there: ${short(blank.map(({ d, it }) => `day ${d.index + 1} ${it.title}`))}` : "every stop says what you do there");
    // 14a. What the description says is specific: not the name again, not praise with nothing in it.
    const thin = allStops.filter(({ it }) => (it.description ?? "").trim() !== "" && !descriptionOk(it.title, it.description));
    add("days.description_quality", "major", thin.length <= Math.floor(allStops.length * 0.1), thin.length ? `${thin.length} of ${allStops.length} stops have a description that says nothing specific (the name again, or empty praise): ${short(thin.map(({ d, it }) => `day ${d.index + 1} ${it.title}: "${(it.description ?? "").slice(0, 70)}"`))}` : "every description says what to see or do, how long and a tip");
    // 14b. No bare "walk" or "explore": a generic stop, or one over 2.5 h, names two to four places inside it.
    const bareWalks = allStops.filter(({ it }) => isGenericStop(it.title) && lacksWaypoints({ title: it.title, minutes: toMin(it.end) - toMin(it.start), waypoints: it.waypoints }));
    add("days.no_generic_unwaypointed", "major", bareWalks.length === 0, bareWalks.length ? `generic stops with no named waypoints: ${short(bareWalks.map(({ d, it }) => `day ${d.index + 1} ${it.title}`))}` : "no stop is a bare walk, stroll or \"explore\"");
    const long = allStops.filter(({ it }) => !isGenericStop(it.title) && lacksWaypoints({ title: it.title, minutes: toMin(it.end) - toMin(it.start), waypoints: it.waypoints }));
    add("days.long_stops_have_waypoints", "major", long.length === 0, long.length ? `stops over 2.5 h with no named waypoints: ${short(long.map(({ d, it }) => `day ${d.index + 1} ${it.title} (${toMin(it.end) - toMin(it.start)} min)`))}` : "no long stop is left as one block");
    // 14c. Every change asked of the days (by the traveler or a Critic fix button) is true of the final plan at its
    // first choice or one of its alternatives ("remove X, or move it to day 1"), or the traveler was told it was not
    // made and acknowledged that. Read with the same reader and the same test the engine uses, against the plan the
    // traveler was looking at when they asked.
    const notDone: string[] = [];
    let opsAsked = 0;
    const t0 = input.startedAt ? Date.parse(input.startedAt) : Number.NaN;
    const toldAfter = (ms: number): string => view.feed.filter((c) => (c.payload.type === "message" || c.payload.type === "notice") && c.shownAt && Number.isFinite(t0) && Date.parse(c.shownAt) - t0 >= ms - 500).map((c) => (c.payload.type === "message" ? c.payload.text : c.payload.type === "notice" ? `${c.payload.title} ${c.payload.detail}` : "")).join("\n");
    const refines = (input.steps ?? []).filter((st) => st.kind === "refine" && /^days\b/.test(st.detail));
    refines.forEach((st, n) => {
      const text = /"([\s\S]*)"/.exec(st.detail)?.[1] ?? st.detail;
      // (A trip read back from its record no longer holds the plan that was replaced: then only what can be judged
      // from the plan that followed is judged, a removal or a move, and a lighter day is left to its own check.)
      const seenThen = planBefore(st.atMs);
      const card = seenThen ?? { days: planAfter(st.atMs)?.days ?? days, findings: [] as Finding[] };
      const then = card.days;
      // A fix button carries its operations; a typed request is read by the rules.
      const fromFix = card.findings.filter((f) => f.fix?.ops?.length && text.includes(f.fix.instruction)).flatMap((f) => f.fix?.ops ?? []);
      const ops = requestedOps(text, then, input.activities, null, fromFix.length > 0 ? fromFix : null).filter((op) => seenThen || [op, ...(op.or ?? [])].every((a) => a.op === "remove" || a.op === "move" || a.op === "keep"));
      if (ops.length === 0) return;
      opsAsked += ops.length;
      // The plan the request produced: the one shown next (a later request may rightly change it again).
      const nextAt = refines[n + 1]?.atMs ?? Number.POSITIVE_INFINITY;
      // (For the last request that plan is the final one: read from the plan itself, so a trip re-solved in memory is judged on its new days.)
      const after = refines[n + 1] ? planAfter(st.atMs, nextAt)?.days ?? days : days;
      const told = toldAfter(st.atMs);
      for (const op of ops) {
        const alts = [op, ...(op.or ?? [])];
        const reasons = alts.map((alt) => opFails(alt, then, after, input.activities));
        if (reasons.some((r) => r === null)) continue;
        const why = reasons.find((r): r is string => r !== null) ?? "not done";
        // What could not be done counts as handled only when it was put to the traveler as its own note and they
        // answered it (a line in passing while the plan is shown as updated is not that), or when something they
        // named could not be found at all.
        const acknowledged = view.feed.some((c) => c.payload.type === "notice" && /asked for (was|were) not made/i.test(c.payload.title) && c.payload.choice != null && c.shownAt != null && Number.isFinite(t0) && Date.parse(c.shownAt) - t0 >= st.atMs - 500);
        if (!acknowledged && !/could not find it/i.test(told)) notDone.push(`"${text.slice(0, 70)}": ${why}`);
      }
    });
    add("days.refine_ops_honoured", "major", notDone.length === 0, notDone.length ? short(notDone) : opsAsked ? `${opsAsked} change${opsAsked === 1 ? "" : "s"} asked of the days carried out (at the first choice or an alternative) or explained` : "no change was asked of the days");
    const openUnmet = view.unmet ?? [];
    add("days.unmet_acknowledged", "blocker", view.trip.status !== "ready" || openUnmet.length === 0, openUnmet.length ? `locked with ${openUnmet.length} unanswered: ${short(openUnmet.map((u) => `${u.asked}: ${u.reason}`))}` : "nothing the traveler asked for is left unanswered");
    // Every fix button on the days is made of exact operations (the words are written from them).
    const proseFixes = view.feed.flatMap((c) => (c.payload.type === "day_plan" || c.payload.type === "review" ? c.payload.findings : [])).filter((f) => f.slotId === "days" && f.fix && !(f.fix.ops ?? []).length);
    add("critic.fixes_are_operations", "major", proseFixes.length === 0, proseFixes.length ? `fix buttons on the days with words only: ${short(proseFixes.map((f) => `"${f.fix?.instruction.slice(0, 60)}"`))}` : "every fix on the days carries its operations");

    // 15. Meals in the order a person eats them: reached from where the traveler really is (after a ride back to the
    // stay that is the stay), a lunch and a dinner on every full day (or the stop that includes one says so), and a
    // meal on the way when a long ride runs through lunch.
    const cannotReach = unreachableMeals(days);
    add("meals.reachable_in_sequence", "major", cannotReach.length === 0, cannotReach.length ? short(cannotReach.map((m) => `day ${m.dayIndex + 1}: "${m.title}" is about ${m.needs} min from "${m.from}", the plan leaves ${Math.max(0, m.gap)}`)) : "every meal is where the traveler is when it starts");
    const hungry: string[] = [];
    days.forEach((d, idx) => {
      const has = (meal: string): boolean => d.items.some((it) => (it.type === "meal" && new RegExp(`^${meal}\\b`, "i").test(it.title)) || new RegExp(`\\b${meal} is part of\\b`, "i").test(it.note ?? ""));
      if (idx > 0 && idx < days.length - 1) for (const meal of ["lunch", "dinner"]) if (!has(meal)) hungry.push(`day ${d.index + 1} has no ${meal}`);
      // A ride of two hours or more that runs through lunch: lunch is on the plan (before it, on the way, or at the terminal).
      for (const ride of d.items.filter((it) => it.type === "transfer" && toMin(it.end) - toMin(it.start) >= 120)) {
        if (toMin(ride.start) <= 12 * 60 + 30 && toMin(ride.end) >= 13 * 60 + 30 && !has("lunch") && !d.items.some((it) => it.type === "meal" && toMin(it.start) >= 11 * 60 && toMin(it.start) <= 16 * 60 + 30)) hungry.push(`day ${d.index + 1}: "${ride.title}" runs ${ride.start}-${ride.end} with no lunch on the plan`);
      }
    });
    add("meals.every_day_covered", "major", hungry.length === 0, hungry.length ? short(hungry, 5) : "every full day has lunch and dinner, and a long ride through lunch has a meal on it");

    // 16. The day of arriving. A family or a relaxed traveler after a real journey: check-in, a meal nearby and one
    // short, easy stop at most. A traveler who keeps slow mornings: nothing optional before 10:00 or within two and
    // a half hours of arriving (the transfer and dropping the bags are logistics, not a morning's plan).
    if (first) {
      const arrivalItem = first.items.find((it) => it.type === "arrival");
      const addedByTraveler = new Set(view.feed.flatMap((c) => (c.payload.type === "discovery" && c.payload.accepted === true ? [c.payload.title.toLowerCase()] : [])));
      const optional = first.items.filter((it) => isStop(it) && !addedByTraveler.has(it.title.toLowerCase()));
      const problems: string[] = [];
      const journeyHours = flights?.outbound.durationHours ?? null;
      const gentle = (brief.travelers.children > 0 || brief.pace === "relaxed") && arrivalItem && (journeyHours === null || journeyHours >= 4);
      if (gentle && (optional.length > 1 || optional.some((it) => toMin(it.end) - toMin(it.start) > 60))) problems.push(`${brief.travelers.children > 0 ? "with children" : "at a relaxed pace"} after a ${journeyHours ?? "?"} h journey, day 1 has ${optional.map((it) => `${it.title} ${it.start}-${it.end}`).join(", ")}`);
      const slow = /slow morning|late start|lazy morning|sleep(ing)? in|lie[- ]ins?|no early (start|morning)|nothing (too )?early/i.test(`${brief.rawPrompt} ${brief.interests.join(" ")}`);
      if (slow && arrivalItem) {
        const floor = Math.max(10 * 60, toMin(arrivalItem.start) + 150);
        const early = optional.filter((it) => toMin(it.start) < floor - 1);
        if (early.length) problems.push(`slow mornings were asked for and ${early.map((it) => `${it.title} is at ${it.start}`).join(", ")} (landing ${arrivalItem.start})`);
      }
      add("days.arrival_day_for_this_party", "major", problems.length === 0, problems.length ? short(problems) : "the day of arriving suits who is travelling");
    }

    // 17. A find that happens on one date is on that date, or the traveler was told why it is not on the plan.
    const wrongDate: string[] = [];
    for (const c of view.feed) {
      const pl = c.payload;
      if (pl.type !== "discovery" || pl.accepted !== true) continue;
      const date = findDate({ title: pl.title, detail: pl.detail }, brief.dates.start, brief.dates.end);
      if (!date) continue;
      const on = days.find((d) => d.items.some((it) => it.activityId === pl.discoveryId || it.title.toLowerCase() === pl.title.toLowerCase()));
      const told = view.feed.some((n) => n.payload.type === "notice" && n.payload.title.includes(pl.title.slice(0, 40))) || (input.steps ?? []).some((st) => st.kind === "refine" && new RegExp(`\\b(remove|drop|skip|cut)\\b[^;]*${pl.title.slice(0, 30).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(st.detail));
      if (on && on.date !== date) wrongDate.push(`"${pl.title}" happens on ${date} and is planned on ${on.date}`);
      else if (!on && !told) wrongDate.push(`"${pl.title}" (${date}) was added and is neither on the plan nor explained`);
    }
    add("discovery.on_its_date", "blocker", wrongDate.length === 0, wrongDate.length ? short(wrongDate) : "every dated find is on its date (or the traveler was told why not)");

    // 18. Numbers agree with each other: a move between bases is not shorter than the ride the route's own notes give.
    const hopsSaid = statedHops(route);
    const contradict: string[] = [];
    for (let idx = 1; idx < days.length; idx++) {
      const d = days[idx], p = days[idx - 1];
      if (!d || !p || d.baseId === p.baseId) continue;
      const said = hopsSaid[`${p.baseId}>${d.baseId}`];
      const move = d.items.find((it) => it.type === "transfer" && located(it));
      if (typeof said === "number" && move && toMin(move.end) - toMin(move.start) < said - 5) contradict.push(`day ${d.index + 1} "${move.title}" is ${toMin(move.end) - toMin(move.start)} min door to door; the route says the ride alone is about ${said} min`);
    }
    add("consistency.transfer_matches_route", "major", contradict.length === 0, contradict.length ? short(contradict) : "transfers between bases agree with the times the route gives");
    const mealItems = days.flatMap((d) => d.items.filter((it) => it.type === "meal" && /^(lunch|dinner)/i.test(it.title)).map((it) => ({ ...it, dayIndex: d.index })));
    const picked = (it: { dayIndex: number; title: string }): boolean => dining.some((x) => x.dayIndex === it.dayIndex && x.meal === (/^dinner/i.test(it.title) ? "dinner" : "lunch"));
    const placeless = mealItems.filter((it) => /your pick/i.test(it.title) || (!it.placeId && !it.title.includes("·") && !picked(it)));
    const share = mealItems.length ? placeless.length / mealItems.length : 0;
    add("dining.placeless_meal_ratio", "major", share <= 0.1, `${placeless.length} of ${mealItems.length} lunches and dinners have no restaurant (${Math.round(share * 100)}%; at most 10% allowed)`);
    const lies: string[] = [];
    for (const d of days) {
      const clock = new Set(d.items.flatMap((it) => [it.start, it.end]).map((x) => x.replace(/^0/, "")));
      for (const x of `${d.title} ${d.summary}`.match(/\b([01]?\d|2[0-3]):[0-5]\d\b/g) ?? []) if (!clock.has(x.replace(/^0/, ""))) lies.push(`day ${d.index + 1} says ${x}, which is no item's time`);
    }
    add("days.summary_matches_times", "major", lies.length === 0, lies.length ? short(lies) : "every time a summary mentions is a time on that day");
    const lost: string[] = [];
    for (const c of view.feed) {
      const pl = c.payload;
      if (pl.type !== "discovery" || pl.accepted !== true) continue;
      const on = days.flatMap((d) => d.items).some((it) => it.activityId === pl.discoveryId || it.title.toLowerCase() === pl.title.toLowerCase() || (it.type === "anchor" && it.title.toLowerCase().split(" ").filter((w) => w.length > 3 && pl.title.toLowerCase().includes(w)).length >= 2));
      // A find the journey left no room for is not lost when the traveler was told so (and chose, or was told why).
      const told = view.feed.some((n) => n.payload.type === "notice" && n.payload.title.includes(pl.title.slice(0, 40))) || (input.steps ?? []).some((st) => st.kind === "refine" && new RegExp(`\\b(remove|drop|skip|cut)\\b[^;]*${pl.title.slice(0, 30).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(st.detail));
      if (!on && !told) lost.push(pl.title);
    }
    add("discovery.accepted_on_plan", "major", lost.length === 0, lost.length ? `accepted and not on the plan: ${short(lost)}` : "every accepted find is on the plan");
    if (first && flights?.outbound.arriveLocal && (flights.outbound.durationHours ?? 0) >= 8) {
      const reached = first.items.find((it) => it.type === "transfer");
      const firstStops = first.items.filter(isStop);
      const bad = reached ? firstStops.filter((it) => toMin(it.start) < toMin(reached.end) + 150 || (it.type === "activity" && toMin(it.end) > 21 * 60)) : [];
      const evening = reached && toMin(reached.end) >= 16 * 60 ? firstStops.filter((it) => it.type === "activity").length > 1 : false;
      add("days.arrival_day_rule", "major", bad.length === 0 && !evening, bad.length || evening ? `after a ${flights.outbound.durationHours} h flight: ${[...bad.map((it) => `${it.title} at ${it.start} (the stay is reached at ${reached?.end})`), evening ? "more than one stop on an evening arrival" : ""].filter(Boolean).join("; ")}` : "the day of landing leaves time to rest and ends by 21:00");
    }

    if (route.bases.length > 1) {
      const missingTransfer: string[] = [];
      for (let idx = 1; idx < days.length; idx++) {
        const d = days[idx];
        const p = days[idx - 1];
        if (d && p && d.baseId !== p.baseId && !d.items.some((it) => it.type === "transfer") && !p.items.some((it) => it.type === "transfer")) missingTransfer.push(`day ${d.index + 1} moves ${p.baseId} -> ${d.baseId} with no transfer`);
      }
      add("days.base_change_has_transfer", "major", missingTransfer.length === 0, missingTransfer.length ? short(missingTransfer) : "every base change has a transfer on the plan");
    }
  }

  /* ---- dining ---- */
  if (dining.length > 0 && route) {
    const far: string[] = [];
    const ungrounded: string[] = [];
    const offDay: string[] = [];
    const meat: string[] = [];
    const diningSig = chosen(view, "dining");
    for (const p of dining) {
      const day = days.find((d) => d.index === p.dayIndex);
      if (!day) { offDay.push(`${p.name} is on day ${p.dayIndex + 1}, which does not exist`); continue; }
      const base = route.bases.find((b) => b.id === day.baseId);
      if (base && located(p)) {
        const d = km(base, p);
        if (d > 80) far.push(`${p.name} is ${Math.round(d)} km from ${base.name}`);
      }
      if (!p.placeId && !p.sources.some((s) => isWeb(s.url)) && !(diningSig?.sources ?? []).some((s) => isWeb(s.url))) ungrounded.push(p.name);
      if (t.dietary.includes("vegetarian") && MEAT.test(`${p.dish ?? ""}`)) meat.push(`${p.name}: ${p.dish}`);
    }
    const unfilled: string[] = [];
    const openMeals: string[] = [];
    for (const d of days) for (const it of d.items) {
      if (it.type !== "meal") continue;
      const meal = /dinner/i.test(it.title) ? "dinner" : /breakfast/i.test(it.title) ? "breakfast" : "lunch";
      if (/at the (airport|station)|on the way/i.test(it.title)) continue; // eaten airside, at the station or during the ride: no table to choose
      if (/your pick/i.test(it.title)) { openMeals.push(`day ${d.index + 1} ${meal}`); continue; }
      if (meal !== "breakfast" && !dining.some((p) => p.dayIndex === d.index && p.meal === meal)) unfilled.push(`day ${d.index + 1} ${meal}`);
    }
    add("dining.open_meals_said", "minor", openMeals.length === 0, openMeals.length ? `meals marked as the traveler's own pick (no table within reach was found): ${short(openMeals, 6)}` : "no meal is left for the traveler to find");
    // What a meal costs a head is believable for the place and the budget.
    const dear = dining.filter((p) => (p.estCost ?? 0) / people > (brief.budget.level === "low" ? 60 : 250));
    add("dining.estimates_sane", "major", dear.length === 0, dear.length ? `meal estimates out of range for a ${brief.budget.level}-budget trip: ${short(dear.map((p) => `${p.name} $${Math.round((p.estCost ?? 0) / people)} each`))}` : "meal estimates are in a believable range per person");
    add("dining.covers_every_meal", "major", unfilled.length === 0, unfilled.length ? `meals on the day plan with no place chosen: ${short(unfilled, 6)}` : "every lunch and dinner on the day plan has a place");
    // The destination's signature dishes are each eaten at least once, as far as there are meals for them.
    const diningOpt = chosen(view, "dining");
    const sigs = diningOpt && diningOpt.data.kind === "dining" ? diningOpt.data.signatureDishes ?? null : null;
    if (sigs === null) add("dining.signature_dishes", "minor", false, "no signature dishes were proposed for this trip (planned before the matcher covered them, or the proposal failed)");
    else {
      const meals = dining.filter((x) => x.meal === "lunch" || x.meal === "dinner").length;
      const due = sigs.slice(0, Math.max(1, Math.min(sigs.length, meals)));
      const eaten = (d: { dish: string; placeId: string | null }): boolean => dining.some((x) => (d.placeId != null && (x.placeId === d.placeId || x.id === d.placeId)) || (x.dish ?? "").toLowerCase().includes(d.dish.toLowerCase().split(" (")[0] ?? d.dish.toLowerCase()));
      const missed = due.filter((d) => !eaten(d));
      add("dining.signature_dishes", "major", sigs.length > 0 && missed.length <= Math.floor(due.length / 3), sigs.length === 0 ? "the list of signature dishes is empty" : missed.length ? `not on any table: ${missed.map((d) => d.dish).join(", ")} (of ${due.map((d) => d.dish).join(", ")})` : `each of ${due.map((d) => d.dish).join(", ")} is eaten at least once`);
    }
    const ids = dining.map((p) => p.id);
    const dupIds = ids.filter((id, idx) => ids.indexOf(id) !== idx);
    add("dining.unique_ids", "major", dupIds.length === 0, dupIds.length ? `duplicate ids: ${[...new Set(dupIds)].join(", ")}` : "dining ids are unique");
    const alsoStops = dining.filter((p) => days.some((d) => d.items.some((it) => (it.type === "activity" || it.type === "anchor") && (it.placeId != null && it.placeId === p.placeId))));
    add("dining.not_also_an_activity", "major", alsoStops.length === 0, alsoStops.length ? `both a stop and a meal: ${short(alsoStops.map((p) => p.name))}` : "no restaurant is also an activity");
    add("dining.near_base", "blocker", far.length === 0, far.length ? short(far) : "every dining pick is within 80 km of its day's base");
    add("dining.valid_days", "major", offDay.length === 0, offDay.length ? short(offDay) : "every dining pick is on a day of the trip");
    add("dining.grounded", "major", ungrounded.length === 0, ungrounded.length ? `no place id and no cited page: ${short(ungrounded)}` : "every dining pick has a Google place id or a cited page");
    if (t.dietary.includes("vegetarian")) add("dining.vegetarian", "major", meat.length === 0, meat.length ? `recommended dishes with meat or fish: ${short(meat)}` : "no recommended dish names meat or fish");
  }

  /* ---- logistics ---- */
  if (logistics.length === 0) add("logistics.present", "blocker", false, "no checklist decided");
  else {
    const text = (i: ChecklistItem): string => `${i.title} ${i.detail}`;
    if (t.domestic) {
      void text;
      // Judged on what the item is about (its title and category), not on a sentence that says "no roaming needed".
      const visa = logistics.filter((i) => /\b(e-?visa|visa|immigration|customs|currency exchange|exchange rate|esim|roaming)\b/i.test(i.title) || (i.category === "entry" && /\b(visa|entry requirements|immigration|could not be confirmed)\b/i.test(`${i.title} ${i.detail}`) && !/\b(no|not|without|never|n't)\b[^.;]{0,60}\b(visa|immigration|passport|entry requirements)\b/i.test(`${i.title} ${i.detail}`)) || i.category === "connectivity");
      add("logistics.domestic", "major", visa.length === 0, visa.length ? `a domestic trip was given international advice: ${short(visa.map((i) => i.title))}` : "no visa, currency or roaming advice on a domestic trip");
    } else {
      const entry = logistics.filter((i) => i.category === "entry");
      add("logistics.entry_rules", "major", entry.length > 0 && entry.some((i) => i.sources.some((s) => isWeb(s.url))), entry.length ? `entry items: ${short(entry.map((i) => `${i.title} [${i.sources.map((s) => { try { return new URL(s.url).hostname; } catch { return s.url; } }).join(", ") || "no source"}]`))}` : "no entry or visa item for an international trip");
    }
    // The traveler decides each item; one the checklist itself calls essential is not left at "skip".
    const essentialSkipped = logistics.filter((i) => i.category === "insurance" && i.choice === "skip" && /\b(essential|required|mandatory|must|do not travel without)\b/i.test(`${i.title} ${i.detail}`));
    add("logistics.essential_not_skipped", "major", essentialSkipped.length === 0, essentialSkipped.length ? `called essential and set to skip: ${short(essentialSkipped.map((i) => i.title))}` : "nothing the checklist calls essential is set to skip");
    const lateDeadlines = logistics.filter((i) => i.deadline && brief.dates.start && i.deadline > brief.dates.start);
    add("logistics.deadlines_before_trip", "minor", lateDeadlines.length === 0, lateDeadlines.length ? short(lateDeadlines.map((i) => `${i.title} due ${i.deadline}`)) : "every deadline falls before departure");
  }

  /* ---- a stated must-have for a stay is confirmed, or visibly not ---- */
  {
    const warned = view.feed.flatMap((c) => (c.payload.type === "review" ? c.payload.findings : [])).map((f) => f.id);
    const silent = stays.filter((st) => (st.unconfirmed ?? []).length > 0 && !warned.some((id) => id.includes(`stay-unconfirmed:${st.baseId}`)));
    add("stays.must_haves_confirmed_or_flagged", "major", silent.length === 0, silent.length ? `not confirmed and not flagged at the review: ${short(silent.map((st) => `${st.name}: ${(st.unconfirmed ?? []).join(", ")}`))}` : stays.some((st) => (st.unconfirmed ?? []).length > 0) ? "an unconfirmed must-have is flagged at the review, not counted as met" : "no stated must-have is left unconfirmed");
  }

  /* ---- time to lock: five minutes of the engine's own time at most ---- */
  if (input.timing && input.timing.lockMs != null && !input.timing.observed) {
    const own = input.timing.lockMs - input.timing.thinkMs;
    add("journey.time_to_lock", "major", own <= 300_000, `${Math.round(own / 1000)} s from request to lock without the traveler's reading time (limit 300 s)`);
  }

  /* ---- budget ---- */
  const b = view.budget;
  const sum = b.lines.reduce((s, l) => s + l.amount, 0);
  add("budget.adds_up", "blocker", Math.abs(sum - b.total) <= 0.01 && b.total > 0, `${b.lines.map((l) => `${l.label} ${Math.round(l.amount)}`).join(" + ")} = ${Math.round(sum)}, total says ${Math.round(b.total)} ${b.currency}`);
  if (flights) {
    const line = b.lines.find((l) => l.slotId === "flights");
    const want = flights.price.basis === "per_person" ? flights.price.amount * people : flights.price.amount;
    add("budget.flights_line", "major", !!line && Math.abs(line.amount - want) <= Math.max(1, want * 0.01), `flights line ${line?.amount ?? "missing"}, the chosen fare is ${want} for ${people}`);
  }
  if (route && stays.length > 0) {
    const rooms = Math.max(1, Math.ceil(brief.travelers.adults / 2));
    const want = stays.reduce((s, st) => s + st.price.amount * (route.bases.find((x) => x.id === st.baseId)?.nights ?? 0) * (st.price.basis === "per_night" ? rooms : 1), 0);
    const got = b.lines.filter((l) => l.slotId.startsWith("stay:")).reduce((s, l) => s + l.amount, 0);
    add("budget.stays_line", "major", Math.abs(got - want) <= Math.max(1, want * 0.01), `stay lines ${Math.round(got)}, nightly rate x nights is ${Math.round(want)}`);
  }
  if (b.cap != null) {
    const share = b.total / b.cap;
    const flagged = view.feed.some((c) => (c.payload.type === "review" && c.payload.findings.some((f) => /\bbudget\b|\bover (the |your )?(cap|limit)\b/i.test(`${f.title} ${f.detail}`))) || (c.payload.type === "notice" && /\bbudget\b|\bover\b/i.test(c.payload.title)));
    add("budget.within_cap", "major", (share >= 0.6 && share <= 1.3) || flagged, `total ${Math.round(b.total)} is ${Math.round(share * 100)}% of the ${b.cap} cap${flagged ? " (flagged to the traveler)" : ""}`);
  }

  const homeCurrency: Record<string, string> = { IN: "INR", AU: "AUD", GB: "GBP" };
  const wantCurrency = homeCurrency[t.passport];
  if (wantCurrency) add("budget.home_currency", "minor", b.display?.currency === wantCurrency && (b.display?.rate ?? 0) > 0, b.display ? `amounts can be shown in ${b.display.currency} at ${b.display.rate} per ${b.currency}` : `no display rate for ${wantCurrency}: the traveler sees US dollars only`);

  /* ---- grounding and leaks ---- */
  const unsourced = Object.values(view.options).filter((o) => !o.sources.some((s) => isWeb(s.url)));
  add("sources.every_option", "major", unsourced.length === 0, unsourced.length ? `no http(s) source: ${short(unsourced.map((o) => `${o.slotId} "${o.title}" [${o.sources.map((s) => s.url).join(", ")}]`))}` : `${Object.keys(view.options).length} options, each with at least one web source`);
  const allText = JSON.stringify([view.options, view.feed.map((c) => c.payload), view.trip.title]);
  const leaks = t.leakWords.filter((w) => new RegExp(`(^|[^\\p{L}])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\p{L}]|$)`, "iu").test(allText));
  add("no_leaks", "major", leaks.length === 0, leaks.length ? `words from another trip appear: ${leaks.join(", ")}` : "nothing from another destination appears");
  const demo = /\bdemo\b/i.test(allText);
  add("no_demo_strings", "blocker", !demo, demo ? `"Demo" appears in real mode: ${Object.values(view.options).filter((o) => /\bdemo\b/i.test(JSON.stringify(o))).map((o) => o.title).slice(0, 3).join("; ")}` : 'no "Demo" strings');

  /* ---- dossier ---- */
  const d = input.dossier;
  const parsed = d ? Dossier.safeParse(d) : null;
  add("dossier.builds", "blocker", !!parsed?.success, parsed?.success ? `${d?.days.length} days, ${d?.stays.length} stays, ${d?.bookingLinks.length} booking links, ${d?.packing.length} packing items` : "the dossier did not build");
  if (d) {
    const ics = d.ics;
    const events = ics.match(/BEGIN:VEVENT/g)?.length ?? 0;
    const ends = ics.match(/END:VEVENT/g)?.length ?? 0;
    const starts = [...ics.matchAll(/^DTSTART[^:\r\n]*:(\S+)\r?$/gm)].map((m) => m[1] ?? "");
    const badStart = starts.filter((s) => !/^\d{8}(T\d{6}Z?)?$/.test(s));
    add("dossier.ics", "major", /^BEGIN:VCALENDAR/.test(ics.trim()) && /END:VCALENDAR\s*$/.test(ics) && events > 0 && events === ends && starts.length >= events && badStart.length === 0, `${events} events, ${starts.length} start times${badStart.length ? `, malformed: ${badStart.slice(0, 3).join(", ")}` : ""}`);
    // A property's own site may still be plain http; what matters is that every link is a real web address.
    const badLinks = d.bookingLinks.filter((l) => { try { return !/^https?:$/.test(new URL(l.url).protocol); } catch { return true; } });
    add("dossier.booking_links", "major", d.bookingLinks.length > 0 && badLinks.length === 0, badLinks.length ? `malformed: ${short(badLinks.map((l) => `${l.label} ${l.url}`))}` : `${d.bookingLinks.length} well-formed booking links`);
    if (t.domestic) {
      const passport = d.packing.filter((x) => /passport/i.test(x));
      add("dossier.packing_domestic", "minor", passport.length === 0, passport.length ? `packing list for a domestic trip says: ${passport.join("; ")}` : "packing list fits a domestic trip");
    }
  }
  add("share.token", "major", !!view.trip.shareToken && !!input.shared, view.trip.shareToken ? (input.shared ? "the share token resolves to the locked dossier" : "the share token does not resolve") : "no share token");
  if (input.shareStatus != null) add("share.page", "minor", input.shareStatus === 200, `GET /share/<token> returned ${input.shareStatus}`);

  return out;
}

export const failures = (results: CheckResult[], severities: Severity[] = ["blocker", "major"]): CheckResult[] => results.filter((r) => !r.pass && severities.includes(r.severity));
