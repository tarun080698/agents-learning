import { AIRPORTS, checkFlight, flightCheckContext } from "@trip/engine";
import { sameMetro } from "@trip/knowledge";
import { Dossier } from "@trip/protocol";
import type { Activity, ChecklistItem, DayPlan, DiningPick, FlightData, RouteData, StayData, TripOption, TripView } from "@trip/protocol";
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
        const before = lastDay.items.filter((it) => it.type !== "departure" && it.type !== "transfer");
        const lastEnd = Math.max(0, ...before.map((it) => toMin(it.end)).filter(Number.isFinite));
        const depMin = toMin(i.departLocal.slice(11, 16));
        add("flights.return_buffer", "major", before.length === 0 || depMin - lastEnd >= 150, before.length === 0 ? "nothing scheduled before the flight home" : `last item ends ${Math.floor(lastEnd / 60)}:${String(lastEnd % 60).padStart(2, "0")}, flight departs ${i.departLocal.slice(11, 16)} (${depMin - lastEnd} min)`);
      }
    }
    const each = flights.price.basis === "per_person" ? flights.price.amount : flights.price.amount / people;
    add("flights.fare_band", "major", flights.price.currency === "USD" && each >= t.farePerPersonUsd[0] && each <= t.farePerPersonUsd[1], `${flights.price.currency} ${Math.round(each)} per traveler (${flights.price.amount} ${flights.price.basis}, ${flights.price.freshness}); believable band $${t.farePerPersonUsd[0]}-$${t.farePerPersonUsd[1]}`);
    if (t.earliestDepartureHour != null) {
      const early = [o.departLocal, i.departLocal].filter((d): d is string => !!d && toMin(d.slice(11, 16)) < (t.earliestDepartureHour ?? 0) * 60);
      add("flights.no_early_departures", "major", early.length === 0, early.length ? `departures before ${t.earliestDepartureHour}:00: ${early.join(", ")}` : `no departure before ${t.earliestDepartureHour}:00`);
    }
    const vague = [o.airline, i.airline].filter((a) => !a || /^(varies|various|mixed|multiple|several|unknown)\b/i.test(a));
    add("flights.concrete", "major", vague.length === 0 && o.durationHours != null && i.durationHours != null && flights.summary.length <= 90, `airlines ${o.airline ?? "?"} / ${i.airline ?? "?"}; durations ${o.durationHours ?? "?"} / ${i.durationHours ?? "?"} h; summary "${flights.summary.slice(0, 100)}"`);
    if (t.domestic) add("flights.domestic_nonstop_or_one_stop", "major", o.stops <= 1 && i.stops <= 1, `stops out ${o.stops}, back ${i.stops}`);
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
        if (prev) {
          const pe = toMin(prev.end);
          if (s < pe - 1) overlap.push(`day ${d.index + 1} "${prev.title}" (ends ${prev.end}) overlaps "${it.title}" (starts ${it.start})`);
          else if (located(prev) && located(it) && prev.type !== "arrival" && it.type !== "departure" && prev.type !== "transfer" && it.type !== "transfer") {
            const dist = km(prev, it);
            const need = (dist / 30) * 60 + (dist > 0.5 ? 10 : 0);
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
      const late = last.items.filter((it) => (it.type === "activity" || it.type === "meal" || it.type === "anchor") && toMin(it.end) > dep - 120);
      add("days.nothing_after_departure", "blocker", late.length === 0, late.length ? `scheduled too close to (or after) the ${flights.inbound.departLocal.slice(11, 16)} flight home: ${short(late.map((it) => `${it.start}-${it.end} ${it.title}`))}` : "the last day ends in time for the flight home");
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
    const diningOpt = chosen(view, "dining");
    for (const p of dining) {
      const day = days.find((d) => d.index === p.dayIndex);
      if (!day) { offDay.push(`${p.name} is on day ${p.dayIndex + 1}, which does not exist`); continue; }
      const base = route.bases.find((b) => b.id === day.baseId);
      if (base && located(p)) {
        const d = km(base, p);
        if (d > 80) far.push(`${p.name} is ${Math.round(d)} km from ${base.name}`);
      }
      if (!p.placeId && !p.sources.some((s) => isWeb(s.url)) && !(diningOpt?.sources ?? []).some((s) => isWeb(s.url))) ungrounded.push(p.name);
      if (t.dietary.includes("vegetarian") && MEAT.test(`${p.dish ?? ""}`)) meat.push(`${p.name}: ${p.dish}`);
    }
    const unfilled: string[] = [];
    for (const d of days) for (const it of d.items) {
      if (it.type !== "meal") continue;
      const meal = /dinner/i.test(it.title) ? "dinner" : /breakfast/i.test(it.title) ? "breakfast" : "lunch";
      if (meal !== "breakfast" && !dining.some((p) => p.dayIndex === d.index && p.meal === meal)) unfilled.push(`day ${d.index + 1} ${meal}`);
    }
    add("dining.covers_every_meal", "major", unfilled.length === 0, unfilled.length ? `meals on the day plan with no place chosen: ${short(unfilled, 6)}` : "every lunch and dinner on the day plan has a place");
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
      const visa = logistics.filter((i) => /\b(e-?visa|visa|immigration|customs|currency exchange|exchange rate|esim|roaming)\b/i.test(i.title) || (i.category === "entry" && /\b(visa|entry requirements|immigration|could not be confirmed)\b/i.test(`${i.title} ${i.detail}`)) || i.category === "connectivity");
      add("logistics.domestic", "major", visa.length === 0, visa.length ? `a domestic trip was given international advice: ${short(visa.map((i) => i.title))}` : "no visa, currency or roaming advice on a domestic trip");
    } else {
      const entry = logistics.filter((i) => i.category === "entry");
      add("logistics.entry_rules", "major", entry.length > 0 && entry.some((i) => i.sources.some((s) => isWeb(s.url))), entry.length ? `entry items: ${short(entry.map((i) => `${i.title} [${i.sources.map((s) => { try { return new URL(s.url).hostname; } catch { return s.url; } }).join(", ") || "no source"}]`))}` : "no entry or visa item for an international trip");
    }
    const lateDeadlines = logistics.filter((i) => i.deadline && brief.dates.start && i.deadline > brief.dates.start);
    add("logistics.deadlines_before_trip", "minor", lateDeadlines.length === 0, lateDeadlines.length ? short(lateDeadlines.map((i) => `${i.title} due ${i.deadline}`)) : "every deadline falls before departure");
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
    const flagged = view.feed.some((c) => (c.payload.type === "review" && c.payload.findings.some((f) => /budget|over|cap/i.test(`${f.title} ${f.detail}`))) || (c.payload.type === "notice" && /budget|over/i.test(c.payload.title)));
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
