import type { ChecklistItem, DayPlan, FlightData, TripStatus, TripUpdate } from "@trip/protocol";
import { AIRPORTS } from "./airports";
import { inputsHash } from "./algos";
import { bookableTargets, nameSimilarity } from "./booking";
import type { Db } from "./contracts";
import { flightScoutIn, stayScoutIn } from "./context";
import { addDays, diffDays, fmtDay } from "./dates";
import { isUuid } from "./dossier";
import { EngineError } from "./errors";
import { lifecycleStatus, tripEnd } from "./lifecycle";
import { getForecastLookup, isMock, type WeatherDay } from "./mode";
import { emitCard } from "./ops";
import { chosenOption, daysOf, workingRoute, STAY } from "./slots";
import type { TaskRec, TripState } from "./state";
import { ensureTask, taskKey } from "./tasks";
import { money, plural } from "./text";
import { snapshot, tick } from "./tick";

/**
 * The Trip Monitor: looks at a locked trip between the lock and the journey home. Everything here is code and free
 * (the forecast comes from a keyless public API); the one paid check, re-running the scouts for prices, sits behind
 * the `monitor.price_recheck` flag, which is off by default.
 */
export const MONITOR = {
  /** A trip is looked at again after this long. */
  intervalHours: 6,
  /** Forecasts are only worth reading this close to departure. */
  weatherWindowDays: 10,
  heavyRainMm: 10,
  heavyRainProbability: 80,
  heatC: 35,
  deadlineSoonDays: 7,
  /** Reminders for a required item that is still unbooked: once at each of these many days before departure. */
  unbookedDays: [21, 7, 3],
  checkinHours: 24,
  priceMoveShare: 0.05,
} as const;

export interface MonitorFinding { key: string; kind: TripUpdate["kind"]; severity: TripUpdate["severity"]; title: string; detail: string; slotId: string | null }

const MONITORED: ReadonlySet<TripStatus> = new Set<TripStatus>(["ready", "booked", "traveling"]);

/** Whether a trip should be looked at now: locked and not over, and not looked at within the interval. */
export function monitorDue(a: { status: TripStatus; amending: boolean; end: string | null; lastCheckedAt: string | null; now: Date; intervalHours?: number }): boolean {
  if (!MONITORED.has(a.status) || a.amending) return false;
  const today = a.now.toISOString().slice(0, 10);
  if (a.end && today > a.end) return false;
  if (!a.lastCheckedAt) return true;
  const last = Date.parse(a.lastCheckedAt);
  return !Number.isFinite(last) || a.now.getTime() - last >= (a.intervalHours ?? MONITOR.intervalHours) * 3_600_000;
}

/* ------------------------------------------------------------------ */
/* Rules (pure)                                                          */
/* ------------------------------------------------------------------ */

export interface MonitorDay { index: number; date: string; place: string; outdoor: string[] }

/** Heavy rain on a day with outdoor stops, and heat. Only within ten days of departure, only for days still ahead. */
export function weatherFindings(a: { today: string; start: string | null; days: MonitorDay[]; weather: Record<string, WeatherDay> }): MonitorFinding[] {
  if (!a.start) return [];
  const until = diffDays(a.today, a.start);
  if (until > MONITOR.weatherWindowDays) return [];
  const out: MonitorFinding[] = [];
  for (const d of a.days) {
    const w = a.weather[d.date];
    if (!w || d.date < a.today) continue;
    const mm = w.precipMm ?? 0;
    const heavy = mm >= MONITOR.heavyRainMm || ((w.precipProbability ?? 0) >= MONITOR.heavyRainProbability && mm >= MONITOR.heavyRainMm / 2);
    if (heavy && d.outdoor.length > 0) {
      const stops = d.outdoor.slice(0, 2).join(" and ");
      out.push({
        key: `weather:rain:${d.date}`, kind: "weather", severity: "warning", slotId: "days",
        title: `Heavy rain forecast for Day ${d.index + 1} (${fmtDay(d.date)})`,
        detail: `About ${Math.round(mm)} mm is expected in ${d.place}, and that day is mostly outdoors: ${stops}${d.outdoor.length > 2 ? ` and ${d.outdoor.length - 2} more` : ""}. Pack a rain jacket, or ask me to swap the day around.`,
      });
    }
    if (w.highC != null && w.highC >= MONITOR.heatC) {
      out.push({
        key: `weather:heat:${d.date}`, kind: "weather", severity: "info", slotId: "days",
        title: `A hot day: ${Math.round(w.highC)}°C on Day ${d.index + 1} (${fmtDay(d.date)})`,
        detail: `${d.place} is forecast to reach ${Math.round(w.highC)}°C. ${d.outdoor.length > 0 ? "Do the outdoor stops early, " : "Keep midday easy, "}and pack sun protection and water.`,
      });
    }
  }
  return out;
}

/** Checklist items with a date that is close or gone, unless they are done or were skipped. */
export function deadlineFindings(a: { today: string; items: ChecklistItem[] }): MonitorFinding[] {
  const out: MonitorFinding[] = [];
  for (const it of a.items) {
    if (!it.deadline || it.choice === "done" || it.choice === "skip") continue;
    const left = diffDays(a.today, it.deadline.slice(0, 10));
    if (left < 0) {
      out.push({ key: `deadline:${it.id}:passed`, kind: "deadline", severity: "critical", slotId: "logistics", title: `Deadline passed: ${it.title}`, detail: `It was due ${fmtDay(it.deadline.slice(0, 10))}. ${it.detail}` });
    } else if (left <= MONITOR.deadlineSoonDays) {
      out.push({ key: `deadline:${it.id}:soon`, kind: "deadline", severity: "warning", slotId: "logistics", title: `${left === 0 ? "Due today" : `Due in ${plural(left, "day")}`}: ${it.title}`, detail: `Do this by ${fmtDay(it.deadline.slice(0, 10))}. ${it.detail}` });
    }
  }
  return out;
}

/** A local departure time as an instant: the airport's longitude gives the offset to within an hour or so. */
export function departureInstant(local: string | null, airport: string): number | null {
  if (!local || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(local)) return null;
  const naive = Date.parse(`${local.slice(0, 16)}:00Z`);
  if (!Number.isFinite(naive)) return null;
  const lng = AIRPORTS[airport.toUpperCase()]?.lng;
  return naive - (typeof lng === "number" ? Math.round(lng / 15) : 0) * 3_600_000;
}

/** Online check-in opens about a day ahead: one reminder per flight, in its last 24 hours before departure. */
export function checkinFindings(a: { now: Date; flights: FlightData | null; code?: string | null }): MonitorFinding[] {
  if (!a.flights) return [];
  const out: MonitorFinding[] = [];
  for (const [dir, leg] of [["out", a.flights.outbound], ["back", a.flights.inbound]] as const) {
    if ((leg.mode ?? "flight") !== "flight") continue; // online check-in is a flight's ritual
    const at = departureInstant(leg.departLocal, leg.from);
    if (at == null) continue;
    const hours = (at - a.now.getTime()) / 3_600_000;
    if (hours <= 0 || hours > MONITOR.checkinHours) continue;
    const when = `${fmtDay((leg.departLocal as string).slice(0, 10))} at ${(leg.departLocal as string).slice(11, 16)}`;
    out.push({
      key: `checkin:${dir}:${leg.departLocal}`, kind: "checkin", severity: "info", slotId: "flights",
      title: `Check in for your flight to ${leg.to}`,
      detail: `${leg.airline ? `${leg.airline} ` : ""}${leg.from} → ${leg.to} leaves ${when}. Online check-in is usually open by now${a.code ? `; your confirmation is ${a.code}` : ""}.`,
    });
  }
  return out;
}

/** A required flight or stay with no booking as departure gets close: reminded once at 21, 7 and 3 days out. */
export function unbookedFindings(a: { today: string; start: string | null; items: { slotId: string; label: string; required: boolean; booked: boolean }[] }): MonitorFinding[] {
  if (!a.start) return [];
  const left = diffDays(a.today, a.start);
  if (left < 0) return [];
  const bucket = [...MONITOR.unbookedDays].sort((x, y) => x - y).find((n) => left <= n);
  if (bucket === undefined) return [];
  return a.items.filter((i) => i.required && !i.booked).map((i) => ({
    key: `unbooked:${i.slotId}:${bucket}`, kind: "unbooked" as const, severity: bucket <= 7 ? ("warning" as const) : ("info" as const), slotId: i.slotId,
    title: `${i.label}: not booked yet, ${left === 0 ? "and you leave today" : `${plural(left, "day")} before departure`}`,
    detail: "Prices and availability only get worse from here. Book it from the Booking tab, then attach the confirmation so the plan knows.",
  }));
}

/* ------------------------------------------------------------------ */
/* From a trip                                                           */
/* ------------------------------------------------------------------ */

function monitorDays(s: TripState): MonitorDay[] {
  const pool = new Map((s.meta.activities?.items ?? []).map((x) => [x.id, x] as const));
  const bases = new Map((workingRoute(s)?.data.bases ?? []).map((b) => [b.id, b.name] as const));
  return daysOf(chosenOption(s, "days")).map((d: DayPlan) => ({
    index: d.index, date: d.date, place: bases.get(d.baseId) ?? "your base",
    outdoor: d.items.filter((it) => (it.type === "activity" || it.type === "anchor") && !(it.activityId && pool.get(it.activityId)?.indoor)).map((it) => it.title),
  }));
}

/** Every rule against the trip as it stands. `weather` is keyed by date; pass {} when there is no forecast. */
export function monitorFindings(s: TripState, now: Date, weather: Record<string, WeatherDay>): MonitorFinding[] {
  const today = now.toISOString().slice(0, 10);
  const start = s.trip.brief.dates.start;
  const flights = chosenOption(s, "flights");
  const logistics = chosenOption(s, "logistics");
  const code = (s.meta.bookings ?? []).find((b) => b.slotId === "flights" && b.status === "attached")?.booking.confirmationCode ?? null;
  return [
    ...checkinFindings({ now, flights: flights?.data.kind === "flights" ? flights.data : null, code }),
    ...deadlineFindings({ today, items: logistics?.data.kind === "logistics" ? logistics.data.items : [] }),
    ...unbookedFindings({ today, start, items: bookableTargets(s) }),
    ...weatherFindings({ today, start, days: monitorDays(s), weather }),
  ];
}

/** The forecast for every day of the plan, by date, when the trip is close enough for one to exist. Never throws. */
async function tripWeather(s: TripState, now: Date): Promise<Record<string, WeatherDay>> {
  const lookup = getForecastLookup();
  const start = s.trip.brief.dates.start;
  const R = workingRoute(s);
  if (!lookup || !start || !R) return {};
  const today = now.toISOString().slice(0, 10);
  const until = diffDays(today, start);
  if (until > MONITOR.weatherWindowDays) return {};
  const byBase = new Map<string, string[]>();
  for (const d of daysOf(chosenOption(s, "days"))) if (d.date >= today) byBase.set(d.baseId, [...(byBase.get(d.baseId) ?? []), d.date]);
  const out: Record<string, WeatherDay> = {};
  const horizon = addDays(today, 15);
  await Promise.all([...byBase].map(async ([baseId, dates]) => {
    const base = R.data.bases.find((b) => b.id === baseId);
    const sorted = dates.filter((d) => d <= horizon).sort();
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    if (!base || !first || !last) return;
    try {
      const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 6_000));
      const days = await Promise.race([lookup(base.lat, base.lng, first, last), timeout]);
      for (const w of days ?? []) if (dates.includes(w.date)) out[w.date] = w;
    } catch {
      // no forecast: the other checks still run
    }
  }));
  return out;
}

const UPDATES_KEPT = 40;

function record(s: TripState, f: MonitorFinding, at: string): void {
  s.meta.updates = [...(s.meta.updates ?? []), { id: s.uuid(), at, kind: f.kind, severity: f.severity, title: f.title, detail: f.detail, slotId: f.slotId }].slice(-UPDATES_KEPT);
  emitCard(s, { type: "notice", severity: f.severity, title: f.title, detail: f.detail }, { meta: { key: `monitor:${f.key}` }, score: { urgency: f.severity === "critical" ? 1 : f.severity === "warning" ? 0.7 : 0.4 } });
}

/** Paid, and off unless the flag says otherwise: the scouts look again at flights and stays nobody has booked yet. */
function startPriceRechecks(s: TripState, today: string): number {
  const R = workingRoute(s);
  if (!R || !s.flags["monitor.price_recheck"] || (s.meta.mock ?? isMock()) !== isMock()) return 0;
  let n = 0;
  const jobs = { ...(s.meta.monitor?.price ?? {}) };
  for (const t of bookableTargets(s)) {
    if (!t.required || t.booked) continue;
    const slot = s.slot(t.slotId);
    if (!slot || !chosenOption(s, t.slotId)) continue;
    const hash = inputsHash({ monitor: today, inputs: slot.inputsHash });
    const agent = t.kind === "flight" ? "flight_scout" : "stay_scout";
    const input = t.kind === "flight" ? flightScoutIn(s, R.data) : stayScoutIn(s, R.data, t.slotId.slice(STAY.length));
    if (!input) continue;
    const r = ensureTask(s, { agent, slotId: t.slotId, hash, input, trigger: "monitor" });
    if (r === "created" || r === "revived") { jobs[taskKey(agent, t.slotId, hash)] = t.slotId; n++; }
  }
  if (n > 0) s.meta.monitor = { lastCheckedAt: s.meta.monitor?.lastCheckedAt ?? null, seen: s.meta.monitor?.seen ?? [], price: jobs };
  return n;
}

/** True when the finished task was a monitor price re-check (its result never touches the slot's options). */
export const isMonitorPriceTask = (s: TripState, task: TaskRec): boolean => Boolean(s.meta.monitor?.price?.[task.key]);

/** A price re-check came back: say so only when the price of what was picked moved by more than five percent. */
export function onMonitorPrice(s: TripState, task: TaskRec, output: unknown): void {
  const slotId = s.meta.monitor?.price?.[task.key];
  if (!slotId || !s.meta.monitor) return;
  const { [task.key]: _done, ...rest } = s.meta.monitor.price ?? {};
  s.meta.monitor = { ...s.meta.monitor, price: rest };
  const opt = chosenOption(s, slotId);
  const cands = (output as { candidates?: { id: string; title: string; data: { kind: string; price?: { amount: number; currency?: string }; name?: string } }[] } | null)?.candidates ?? [];
  if (!opt || (opt.data.kind !== "flights" && opt.data.kind !== "stay") || cands.length === 0) return;
  const priced = cands.filter((c) => typeof c.data.price?.amount === "number");
  const same = priced.find((c) => c.id === opt.srcId)
    ?? (opt.data.kind === "stay" ? priced.find((c) => nameSimilarity(c.data.name ?? c.title, (opt.data as { name: string }).name) >= 0.6) : [...priced].sort((x, y) => (x.data.price?.amount ?? 0) - (y.data.price?.amount ?? 0))[0]);
  const now = same?.data.price?.amount;
  const was = opt.data.price.amount;
  if (now == null || was <= 0 || Math.abs(now - was) / was <= MONITOR.priceMoveShare) return;
  const label = s.slotMeta(slotId).label;
  const cur = opt.data.price.currency;
  const up = now > was;
  record(s, {
    key: `price:${slotId}:${task.key}`, kind: "price", severity: up ? "warning" : "info", slotId,
    title: `${label}: now ${money(now, cur)} (was ${money(was, cur)})`,
    detail: up ? `${opt.title} has gone up by ${money(now - was, cur)} since you locked the plan and it is still unbooked. Book it soon, or reopen it to look again.` : `${opt.title} is ${money(was - now, cur)} cheaper than when you locked the plan. A good moment to book it.`,
  }, s.clock());
}

/* ------------------------------------------------------------------ */
/* Running a check                                                       */
/* ------------------------------------------------------------------ */

export interface MonitorResult { ran: boolean; reason?: "not_found" | "disabled" | "not_due" | "not_locked"; added: number; checkedAt: string | null }

/**
 * One monitor pass over one trip. `force` is "Check now": it ignores the interval and always leaves a line in the
 * Updates list. Without it the pass only runs when the trip is due, so opening a trip twice costs nothing.
 */
export async function runMonitor(db: Db, args: { tripId: string; userId?: string; force?: boolean; now?: Date; weather?: Record<string, WeatherDay> }): Promise<MonitorResult> {
  const none = (reason: MonitorResult["reason"]): MonitorResult => ({ ran: false, reason, added: 0, checkedAt: null });
  if (!isUuid(args.tripId)) return none("not_found");
  const now = args.now ?? new Date();
  const before = await snapshot(db, args.tripId);
  if (!before || (args.userId && before.trip.ownerId !== args.userId)) return none("not_found");
  const eligible = (s: TripState): MonitorResult["reason"] | null => {
    if (!s.flags["monitor.enabled"]) return "disabled";
    const status = lifecycleStatus(s, now.toISOString().slice(0, 10));
    if (!MONITORED.has(status) || s.meta.flags.amending) return "not_locked";
    if (!args.force && !monitorDue({ status, amending: false, end: tripEnd(s.trip.brief), lastCheckedAt: s.meta.monitor?.lastCheckedAt ?? null, now })) return "not_due";
    return null;
  };
  const skip = eligible(before);
  if (skip) {
    // A trip the scheduler picked up but that has nothing to check is not picked up again straight away.
    if (!args.userId && skip !== "not_due") await db`update trips set monitor_checked_at = ${now.toISOString()} where id = ${args.tripId}`;
    return none(skip);
  }
  const weather = args.weather ?? (await tripWeather(before, now));
  try {
    const { value } = await tick(db, args.tripId, { kind: "system", id: "monitor" }, async (s, tx) => {
      const again = eligible(s);
      if (again) return none(again);
      const at = now.toISOString();
      const seen = new Set(s.meta.monitor?.seen ?? []);
      const fresh = monitorFindings(s, now, weather).filter((f) => !seen.has(f.key));
      for (const f of fresh) { record(s, f, at); seen.add(f.key); }
      s.meta.monitor = { ...(s.meta.monitor ?? {}), lastCheckedAt: at, seen: [...seen].slice(-200) };
      const rechecks = startPriceRechecks(s, at.slice(0, 10));
      if (args.force && fresh.length === 0) {
        // "Check now" always answers: one all-clear line, replacing the previous one.
        const kept = (s.meta.updates ?? []).filter((u) => u.kind !== "all_clear");
        s.meta.updates = [...kept, { id: s.uuid(), at, kind: "all_clear" as const, severity: "info" as const, title: "All clear", detail: rechecks > 0 ? "Nothing new needs your attention. Prices are being re-checked." : "Nothing new needs your attention.", slotId: null }].slice(-UPDATES_KEPT);
      }
      if (fresh.length > 0) {
        const run = s.run("monitor");
        if (rechecks === 0) run.status = "done";
      }
      s.event("monitor.checked", { findings: fresh.map((f) => f.key), forced: Boolean(args.force), rechecks });
      await tx`update trips set monitor_checked_at = ${at} where id = ${args.tripId}`;
      return { ran: true, added: fresh.length, checkedAt: at } satisfies MonitorResult;
    });
    return value;
  } catch (err) {
    if (err instanceof EngineError && err.code === "not_found") return none("not_found");
    throw err;
  }
}

/**
 * Trips the scheduler should look at now: locked, not over, not being amended, and not checked within the interval.
 * `mock` keeps a demo worker and the real one to their own trips.
 */
export async function monitorDueTrips(db: Db, args: { now?: Date; intervalHours?: number; limit?: number; mock: boolean; /** Trips touched more recently than this are left to the session that is using them (default two minutes). */ idleSeconds?: number }): Promise<string[]> {
  const now = args.now ?? new Date();
  const cutoff = new Date(now.getTime() - (args.intervalHours ?? MONITOR.intervalHours) * 3_600_000).toISOString();
  const today = now.toISOString().slice(0, 10);
  const rows = await db`
    select id from trips
    where status in ('ready', 'booked', 'traveling')
      and coalesce((next_action->'flags'->>'amending')::boolean, false) = false
      and (monitor_checked_at is null or monitor_checked_at < ${cutoff})
      and coalesce(brief->'dates'->>'end', brief->'dates'->>'start', '9999-12-31') >= ${today}
      and coalesce((next_action->>'mock')::boolean, false) = ${args.mock}
      and updated_at < now() - make_interval(secs => ${Math.max(0, args.idleSeconds ?? 120)}::double precision)
    order by monitor_checked_at nulls first
    limit ${Math.max(1, Math.min(200, args.limit ?? 25))}`;
  return rows.map((r) => r.id as string);
}
