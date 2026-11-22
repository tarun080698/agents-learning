/**
 * A whole trip in mock mode, driven the way a traveler would drive it: the worker loop runs in-process on its own
 * queue while this script answers each card (dates, the recommended option, the day plan, dining, the checklist)
 * and locks. It then checks that the plan makes sense: flights pass the engine's sanity checks, the total adds up.
 *
 *   pnpm --filter @trip/worker journey                      # the Vietnam walkthrough
 *   pnpm --filter @trip/worker journey "JFK to Chicago for a weekend"
 *
 * Nothing here calls a model or an external API. The trip and the temporary queue are removed afterwards.
 */
import { AGENT_META, isRetryable, runAgent } from "@trip/agents";
import { checkFlight, createDb, engine, flightCheckContext, workerApi } from "@trip/engine";
import type { Action, FlightData, RouteData, TripView } from "@trip/protocol";
import { runWorker } from "../src/loop";

const prompt = process.argv.slice(2).join(" ").trim() || "Plan a trip for me to Vietnam, 4 nights and 5 days.";
const queue = `agent_tasks_journey_${process.pid}`;
process.env.AGENT_TASKS_QUEUE = queue;
process.env.MOCK_AGENTS = "true";
process.env.MOCK_DELAY_MS = process.env.MOCK_DELAY_MS ?? "30";

const db = createDb();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const money = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
let tripId: string | null = null;
const problems: string[] = [];

try {
  const users = await db<{ id: string }[]>`select id from auth.users where email = 'test@trip.local' limit 1`;
  const ownerId = users[0]?.id;
  if (!ownerId) throw new Error("seeded user test@trip.local not found");
  await db`select pgmq.create(${queue})`;

  const controller = new AbortController();
  const failures: string[] = [];
  const worker = runWorker({
    db, api: workerApi, runAgent, isMock: () => true, isRetryable, timeoutMs: (agent) => AGENT_META[agent].timeoutMs, signal: controller.signal, concurrency: 8, pollMs: 40, vtSeconds: 180,
    log: (event, fields) => {
      if (event === "task.failed") failures.push(`${fields.agent}: ${fields.error}`);
    },
  });

  tripId = (await engine.createTrip(db, { ownerId, prompt })).tripId;
  const id = tripId;
  const act = async (action: Action): Promise<void> => {
    const r = await engine.dispatch(db, { tripId: id, userId: ownerId, action });
    if (!r.ok) throw new Error(`${action.type} was refused: ${r.error}`);
  };
  const view = async (): Promise<TripView> => {
    const v = await engine.getTripView(db, { tripId: id, userId: ownerId });
    if (!v) throw new Error("trip view not found");
    return v;
  };

  const steps: string[] = [];

  const fixed = new Set<string>();
  const deadline = Date.now() + 60_000;
  let v = await view();
  while (Date.now() < deadline && v.trip.status !== "ready") {
    await sleep(60);
    v = await view();
    const open = v.feed.filter((c) => c.state === "shown");
    const notice = open.find((c) => c.payload.type === "notice" && c.payload.choices.length > 0 && c.payload.choice == null);
    if (notice && notice.payload.type === "notice") {
      const choice = notice.payload.choices.some((c) => c.value === "keep") ? "keep" : notice.payload.choices[0]?.value ?? "";
      steps.push(`notice "${notice.payload.title}" -> ${choice}`);
      await act({ type: "notice_choice", cardId: notice.id, choice });
      continue;
    }
    const filler = open.find((c) => c.payload.type === "duel" || c.payload.type === "discovery");
    if (filler?.payload.type === "discovery") { steps.push(`discovery "${filler.payload.title}" -> add`); await act({ type: "discovery", cardId: filler.id, accept: true }); continue; }
    if (filler?.payload.type === "duel") { await act({ type: "duel_pick", cardId: filler.id, choice: "skip" }); continue; }
    const card = open.find((c) => ["ask", "options", "day_plan", "dining", "checklist", "review", "gate"].includes(c.payload.type));
    if (!card) continue;
    const p = card.payload;
    if (p.type === "ask") {
      const answers: Record<string, string> = {};
      // A Monday start for the Vietnam walkthrough; any other trip starts on a Friday and lasts as long as the brief says.
      const n = v.trip.brief.nights ?? 4;
      const startDate = v.trip.brief.destination?.packId === "vietnam" ? "2027-02-22" : "2027-03-12";
      const endDate = new Date(Date.parse(`${startDate}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
      for (const q of p.questions) {
        if (q.answer != null) continue;
        // The optional budget question gets the middle range on offer (a mid budget for this trip).
        answers[q.id] = q.id === "dates" ? `${startDate}..${endDate}` : q.id === "origin" ? "JFK" : q.id === "nights" ? "4" : q.id === "budget" ? q.chips[1]?.value ?? "skip" : "Lisbon";
      }
      steps.push(`ask ${Object.entries(answers).map(([k, a]) => `${k}=${a}`).join(", ")}`);
      await act({ type: "answer", cardId: card.id, answers });
    } else if (p.type === "options") {
      const pick = v.options[p.pickId];
      steps.push(`${p.title ?? p.slotId}: ${p.optionIds.map((oid) => `${v.options[oid]?.role ?? "-"}="${v.options[oid]?.title}"`).join(" | ")} -> ${pick?.title}`);
      await act({ type: "choose", slotId: p.slotId, optionId: p.pickId });
    } else if (p.type === "day_plan" || p.type === "dining") {
      await act({ type: "accept", cardId: card.id });
    } else if (p.type === "checklist") {
      // As in the walkthrough: add the eSIM, set a reminder for the entry paperwork, leave the rest.
      for (const item of p.items) {
        if (item.id === "esim" && item.choices.includes("add")) await act({ type: "checklist_set", cardId: card.id, itemId: item.id, choice: "add" });
        else if (item.category === "entry" && item.choices.includes("remind")) await act({ type: "checklist_set", cardId: card.id, itemId: item.id, choice: "remind" });
        else if (item.category === "insurance" && item.choices.includes("skip")) await act({ type: "checklist_set", cardId: card.id, itemId: item.id, choice: "skip" });
      }
      await act({ type: "accept", cardId: card.id });
    } else if (p.type === "review") {
      if (!p.canLock) {
        // What stops the lock comes with its fix: take it once, as a traveler would tap it, and look again.
        const blockers = p.findings.filter((f) => f.severity === "blocker");
        const fixable = blockers.find((f) => f.fix && !fixed.has(f.id));
        if (!fixable?.fix) throw new Error(`review has blockers: ${blockers.map((f) => `${f.title} (${f.detail.slice(0, 300)})`).join("; ")}`);
        fixed.add(fixable.id);
        steps.push(`review blocker "${fixable.title}": ${fixable.detail.slice(0, 200)} -> fix "${fixable.fix.instruction}"`);
        await act({ type: "refine", slotId: fixable.slotId, text: fixable.fix.instruction, ...(fixable.fix.ops ? { ops: fixable.fix.ops } : {}) });
        continue;
      }
      steps.push(`review: ${p.findings.map((f) => `[${f.severity}] ${f.title}`).join("; ") || "no findings"}`);
      await act({ type: "lock" });
    } else if (p.type === "gate") {
      await act({ type: "gate", cardId: card.id, accept: true });
    }
  }
  controller.abort();
  await worker;
  v = await view();

  const brief = v.trip.brief;
  const chosen = (slotId: string) => v.options[v.slots.find((s) => s.slotId === slotId)?.decision?.optionId ?? ""];
  const route = chosen("route")?.data as RouteData | undefined;
  const flights = chosen("flights")?.data as FlightData | undefined;
  console.log(`prompt:      ${prompt}`);
  console.log(`title:       ${v.trip.title} (status ${v.trip.status}, v${v.trip.version}, mock=${v.mock})`);
  console.log(`brief:       ${brief.destination?.query} (${brief.destination?.country ?? "?"}) from ${brief.origin?.city}/${brief.origin?.airport}, ${brief.dates.start}..${brief.dates.end}, ${brief.nights} nights, ${brief.travelers.adults}+${brief.travelers.children} travelers`);
  console.log(steps.map((s) => `  - ${s}`).join("\n"));
  if (route) console.log(`route:       ${route.bases.map((b) => `${b.name} ${b.nights}N @${b.lat.toFixed(3)},${b.lng.toFixed(3)}`).join(" + ")} | ${route.entryAirport} in, ${route.exitAirport} out`);
  if (flights) {
    const leg = (l: FlightData["outbound"]) => `${l.from}->${l.to} ${l.stops === 0 ? "nonstop" : `via ${l.via.join(",")}`} ${l.departLocal ?? "?"} -> ${l.arriveLocal ?? "?"} (${l.durationHours ?? "?"} h)`;
    console.log(`flights:     ${leg(flights.outbound)} | ${leg(flights.inbound)} | ${money(flights.price.amount)}`);
  }
  for (const s of v.slots.filter((x) => x.kind === "stay")) {
    const o = chosen(s.slotId);
    if (o?.data.kind === "stay") console.log(`${s.label.padEnd(12)} ${o.data.name} | ${money(o.data.price.amount)}/night | ${o.sources[0]?.url}`);
  }
  const days = chosen("days");
  if (days?.data.kind === "days") for (const d of days.data.days) console.log(`day ${d.index + 1}:       ${d.title} :: ${d.items.map((i) => `${i.start} ${i.title}${i.cost ? ` (${money(i.cost)})` : ""}`).join(", ")}`);
  const dining = chosen("dining");
  if (dining?.data.kind === "dining") console.log(`dining:      ${dining.data.picks.map((x) => `${x.name}${x.estCost ? ` ${money(x.estCost)}` : ""}`).join("; ")}`);
  console.log(`budget:      ${v.budget.lines.map((l) => `${l.label} ${money(l.amount)}`).join(" + ")} = ${money(v.budget.total)} of ${v.budget.cap != null ? money(v.budget.cap) : "no cap"}`);

  // Checks: locked, flights believable for this trip, nothing borrowed from another destination, totals add up.
  if (v.trip.status !== "ready") problems.push(`trip did not lock (status ${v.trip.status}); waiting on: ${v.slots.filter((s) => s.status !== "locked").map((s) => `${s.slotId}=${s.status}`).join(", ")}`);
  if (failures.length > 0) problems.push(`failed tasks: ${failures.join(" | ")}`);
  if (route && flights) {
    const verdict = checkFlight(flights, flightCheckContext(brief, route));
    if (!verdict.ok) problems.push(`chosen flight fails the sanity checks: ${verdict.reasons.join(" / ")}`);
  }
  const lineSum = v.budget.lines.reduce((s, l) => s + l.amount, 0);
  if (Math.abs(lineSum - v.budget.total) > 0.01) problems.push(`budget lines add up to ${lineSum}, total says ${v.budget.total}`);
  const story = brief.destination?.packId === "vietnam";
  if (!story) {
    const text = JSON.stringify([v.options, v.feed]);
    for (const word of ["Vietnam", "Hoi An", "Da Nang", "Hanoi", "e-visa", "dong", "Tết", "Dragon Bridge"]) {
      if (text.includes(word)) problems.push(`"${word}" appears in a trip to ${brief.destination?.query}`);
    }
    for (const o of Object.values(v.options)) {
      if ((o.data.kind === "route" || o.data.kind === "flights" || o.data.kind === "stay") && !/demo/i.test(o.title)) problems.push(`option "${o.title}" is not labelled as demo data`);
    }
  }
  console.log(problems.length === 0 ? "\nOK: locked, flights pass the sanity checks, totals add up." : `\nPROBLEMS:\n${problems.map((x) => `  - ${x}`).join("\n")}`);
  if (problems.length > 0) process.exitCode = 1;
} finally {
  if (tripId) await db`delete from trips where id = ${tripId}`.catch(() => {});
  await db`select pgmq.drop_queue(${queue})`.catch(() => {});
  await db.end({ timeout: 5 });
}
