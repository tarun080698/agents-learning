import { describe, expect, it } from "vitest";
import { Dossier } from "@trip/protocol";
import { engine, workerApi } from "../src/index";
import { USER, act, db, events, hasMemory, lastOf, newTrip, openPrimary, optionByTitle, primary, runTasks, slotOf, statuses, tasks, types, view } from "./helpers";

describe("guided journey: Vietnam, 4 nights", () => {
  it("goes from one sentence to a locked, shareable trip", async () => {
    const knewWalkable = await hasMemory("stay.walkable");
    const tripId = await newTrip();

    /* 0:00 Spark: the prompt is stored, intake is queued */
    let v = await view(tripId);
    expect(v.trip.status).toBe("draft");
    expect(v.trip.title).toBe("New trip");
    expect(types(v)).toEqual(["user_message"]);
    expect(statuses(v)).toEqual({ brief: "researching" });
    expect((await tasks(tripId)).map((t) => `${t.agent}:${t.status}`)).toEqual(["intake:pending"]);
    expect(v.crew.find((c) => c.id === "intake")?.state).toBe("working");
    expect(v.crew.find((c) => c.id === "director")?.state).toBe("working");

    // The queue message exists and readQueue hands it out.
    const msgs = await workerApi.readQueue(db, { qty: 10, vtSeconds: 1 });
    const intakeTask = (await tasks(tripId))[0];
    const mine = msgs.find((m) => m.taskId === intakeTask?.id);
    expect(mine).toBeDefined();
    if (mine) await workerApi.archiveMessage(db, mine.msgId);

    /* Intake: ack + one ask card with assumption chips; the strategist starts before dates are known */
    expect(await runTasks(tripId, { only: ["intake"] })).toEqual(["intake"]);
    v = await view(tripId);
    expect(v.trip.title).toBe("Vietnam · 4 nights");
    expect(types(v)).toEqual(["user_message", "message", "ask"]);
    const ask = primary(v, "ask");
    expect(ask.payload.assumptions.map((a) => a.label)).toEqual(["Solo", "From JFK", "Mid budget"]);
    expect(ask.payload.questions.map((q) => q.id)).toEqual(["dates", "budget"]);
    // The budget rides along as an optional second question: concrete whole-trip ranges for this trip, and a way out.
    expect(ask.payload.questions[1]?.chips.map((c) => c.value)).toEqual(["under:1700", "range:1700-3500", "range:3500-5500", "skip"]);
    expect(ask.payload.questions[1]?.chips[0]?.label).toBe("Under $1,700");
    expect(ask.payload.questions[0]?.input).toBe("date_range");
    expect(ask.payload.questions[0]?.chips).toHaveLength(6);
    // Shapes and their season notes are written for the travel month, so the strategist waits for the dates answer.
    expect(statuses(v)).toMatchObject({ brief: "options_ready", route: "empty", flights: "empty", days: "empty", logistics: "empty", dining: "empty", review: "empty" });
    expect(v.trip.brief.destination?.packId).toBeTruthy();
    expect(Object.keys(v.taste.traits).length).toBeGreaterThan(0);
    expect((await tasks(tripId, "pending")).map((t) => t.agent)).toEqual([]);

    /* 0:09 Dates in two taps: brief decided; the long-haul notice is computed in code before any agent finishes */
    await act(tripId, { type: "answer", cardId: ask.id, answers: { dates: "2027-02-22..2027-02-26" } });
    v = await view(tripId);
    expect(v.trip.brief.dates).toMatchObject({ start: "2027-02-22", end: "2027-02-26" });
    expect(v.trip.brief.nights).toBe(4);
    expect(v.trip.title).toBe("Vietnam · Feb 22–26");
    expect(slotOf(v, "brief").status).toBe("decided");
    expect(v.trip.status).toBe("draft");
    expect(openPrimary(v)).toHaveLength(0);
    const notice = lastOf(v, "notice");
    expect(notice?.state).toBe("shown");
    expect(notice?.payload.detail).toContain("4 nights there means ~7 days away");
    expect(notice?.payload.choices.map((c) => c.value)).toEqual(["keep", "extend"]);
    expect(types(v).filter((t) => t === "duel")).toHaveLength(0); // one thing at a time: the notice first

    await act(tripId, { type: "notice_choice", cardId: notice!.id, choice: "keep" });
    v = await view(tripId);
    expect(lastOf(v, "notice")?.payload.choice).toBe("keep");
    expect(v.trip.brief.nights).toBe(4);

    /* 0:16 Duels fill the wait while the strategist is still working */
    // Old town over beach, street food over tasting menu, slow mornings over sunrise hikes.
    const asked: string[] = [];
    for (const choice of ["a", "a"] as const) {
      const duel = lastOf(v, "duel");
      expect(duel?.state).toBe("shown");
      asked.push(duel!.payload.a.label);
      await act(tripId, { type: "duel_pick", cardId: duel!.id, choice });
      v = await view(tripId);
    }
    expect(asked).toEqual(["Lantern-lit old town", "Street-food crawl"]);
    expect(v.taste.evidence).toHaveLength(2);
    // Never a burst: two this-or-thats at most before the first real decision, however fast they are answered.
    const duels = v.feed.filter((c) => c.payload.type === "duel");
    expect(duels).toHaveLength(2);
    expect(duels.every((c) => c.state === "answered")).toBe(true);
    expect(openPrimary(v)).toHaveLength(0);

    /* 0:38 Shapes arrive: one options card, preceded by a Concierge line; research for the recommended shape starts speculatively */
    expect(await runTasks(tripId, { only: ["strategist"] })).toEqual(["strategist"]);
    v = await view(tripId);
    const routeCard = primary(v, "options");
    expect(routeCard.payload.slotId).toBe("route");
    expect(routeCard.payload.optionIds).toHaveLength(3);
    const central = optionByTitle(v, routeCard.payload.optionIds, "Central");
    expect(routeCard.payload.pickId).toBe(central.id);
    expect(central.role).toBe("best_fit");
    expect(routeCard.payload.because).toContain("one airport");
    expect(routeCard.payload.optionIds.map((id) => v.options[id]?.role)).toEqual(["best_fit", "best_value", "wildcard"]);
    const before = v.feed[v.feed.indexOf(routeCard) - 1];
    expect(before?.payload.type).toBe("message");
    expect(before?.payload.type === "message" && before.payload.text).toContain("my pick is Central. Warm and mostly dry");
    expect(statuses(v)).toMatchObject({ route: "options_ready", "stay:hoi-an": "researching", "stay:da-nang": "researching", flights: "researching", logistics: "researching", days: "researching" });
    expect(v.slots.filter((s) => s.speculative).map((s) => s.slotId).sort()).toEqual(["days", "dining", "flights", "logistics", "stay:da-nang", "stay:hoi-an"]);
    expect((await tasks(tripId, "pending")).map((t) => t.agent)).toEqual(["discovery_scout", "experience_curator", "flight_scout", "logistics_officer", "stay_scout", "stay_scout"]);
    expect(v.map.filter((f) => f.kind === "pin" && f.role === "candidate").length).toBeGreaterThanOrEqual(6);

    // Everything except flights finishes while the traveler is still looking at the shapes. Nothing new is shown.
    await runTasks(tripId, { except: ["flight_scout"] });
    v = await view(tripId);
    expect(primary(v, "options").id).toBe(routeCard.id);
    expect(statuses(v)).toMatchObject({ "stay:hoi-an": "options_ready", "stay:da-nang": "options_ready", logistics: "options_ready", flights: "researching" });

    /* Choose central: speculation paid off, nothing is cancelled */
    await act(tripId, { type: "choose", slotId: "route", optionId: central.id });
    v = await view(tripId);
    expect(v.trip.status).toBe("planning");
    expect(v.trip.title).toBe("Central Vietnam · Feb 22–26");
    expect(slotOf(v, "route").decision).toMatchObject({ optionId: central.id, by: "user" });
    expect((await tasks(tripId, "cancelled"))).toHaveLength(0);
    expect(v.slots.filter((s) => s.speculative).map((s) => s.slotId).sort()).toEqual(["days", "dining"]);
    expect(v.map.filter((f) => f.kind === "pin" && f.role === "base").map((f) => f.id)).toEqual(["base:hoi-an", "base:da-nang"]);
    expect(v.map.some((f) => f.kind === "path" && f.role === "flight")).toBe(true);

    /* 0:52 Flights are still out, so the wait is filled with the discovery (never a bare spinner) */
    expect(openPrimary(v)).toHaveLength(0);
    const disc = lastOf(v, "discovery");
    expect(disc?.state).toBe("shown");
    expect(disc?.payload.addLabel).toBe("Add to Day 1");
    expect(types(v).filter((t) => t === "duel" ).length).toBeLessThanOrEqual(4);
    await act(tripId, { type: "discovery", cardId: disc!.id, accept: true });

    /* 1:12 Flights */
    await runTasks(tripId, { only: ["flight_scout"] });
    v = await view(tripId);
    const flightsCard = primary(v, "options");
    expect(flightsCard.payload.slotId).toBe("flights");
    expect(flightsCard.payload.title).toBe("Flights · JFK ⇄ DAD");
    const icn = optionByTitle(v, flightsCard.payload.optionIds, "via ICN");
    expect(icn.role).toBe("best_fit");
    // The $940 fare lands at 22:15 and loses day one, so it is the value pick, not the best fit.
    expect(optionByTitle(v, flightsCard.payload.optionIds, "via TPE").role).toBe("best_value");
    // The two-day "Seoul stopover" fails the sanity checks in code and is never stored or shown.
    expect(flightsCard.payload.optionIds.map((id) => v.options[id]?.title)).toEqual(["1 stop via ICN", "1 stop via TPE", "1 stop via HKG"]);
    const dropped = (await events(tripId)).filter((e) => e.type === "flights.rejected");
    expect(dropped).toHaveLength(1);
    expect(JSON.stringify(dropped[0]?.payload)).toContain("Seoul stopover");
    expect((await db`select count(*)::int as n from options where trip_id = ${tripId} and title = 'Seoul stopover'`)[0]?.n).toBe(0);
    expect(icn.sources.length).toBeGreaterThan(0);
    await act(tripId, { type: "choose", slotId: "flights", optionId: flightsCard.payload.pickId });
    v = await view(tripId);
    expect(v.budget.lines.find((l) => l.slotId === "flights")?.amount).toBe(1120);

    /* 1:40 Stay in Hoi An: the card was ready the moment flights were chosen */
    const hoiAn = primary(v, "options");
    expect(hoiAn.payload.slotId).toBe("stay:hoi-an");
    expect(hoiAn.payload.title).toBe("Stays · Hoi An · 3 nights");
    expect(Object.values(v.options).filter((o) => o.slotId === "stay:hoi-an").length).toBe(3);
    const riverside = optionByTitle(v, hoiAn.payload.optionIds, "Riverside boutique");
    await act(tripId, { type: "choose", slotId: "stay:hoi-an", optionId: riverside.id, reason: "The riverside one" });
    v = await view(tripId);
    expect(v.budget.lines.find((l) => l.slotId === "stay:hoi-an")?.amount).toBe(78 * 3);
    // Picking the most walkable option by a clear margin is proposed as a memory, unless the traveler already has it.
    const memory = lastOf(v, "memory_prompt");
    if (knewWalkable) expect(memory).toBeUndefined();
    else expect(memory?.payload.label).toContain("walkable");

    /* 1:58 "You pick" for Da Nang */
    const daNang = primary(v, "options");
    expect(daNang.payload.slotId).toBe("stay:da-nang");
    const myKhe = v.options[daNang.payload.pickId];
    expect(myKhe?.title).toBe("Beachfront, My Khe");
    await act(tripId, { type: "delegate", slotId: "stay:da-nang" });
    v = await view(tripId);
    expect(slotOf(v, "stay:da-nang").decision).toMatchObject({ optionId: myKhe?.id, by: "delegated" });
    expect(slotOf(v, "stay:da-nang").decision?.reason).toBeTruthy();
    expect(lastOf(v, "options")?.payload.delegated).toBe(true);
    expect(lastOf(v, "message")?.payload.text).toMatch(/^Done: .*Easy to change\.$/);
    const stayTotal = (v.budget.lines.find((l) => l.slotId === "stay:da-nang")?.amount ?? 0);
    expect(stayTotal).toBe(65);
    expect(v.budget.total).toBe(1120 + 78 * 3 + 65 + 25); // flights and stays, plus the e-visa fee: entry paperwork is part of the trip as soon as it is known

    if (memory) {
      await act(tripId, { type: "memory_answer", cardId: memory.id, choice: "remember" });
      const walkable = (await engine.listMemories(db, { userId: USER })).find((m) => m.key === "stay.walkable");
      expect(walkable).toMatchObject({ source: "confirmed", hard: false, label: "Remember that you like staying walkable to the center?" });
      if (walkable) await engine.deleteMemory(db, { userId: USER, id: walkable.id }); // this run saved it: leave the user as found
      expect(await hasMemory("stay.walkable")).toBe(false);
    }

    /* 2:20 Five days: solver -> Composer -> Critic -> day plan with the Dragon Bridge finding */
    await runTasks(tripId);
    v = await view(tripId);
    const dayCard = primary(v, "day_plan");
    expect(dayCard.payload.days).toHaveLength(5);
    expect(dayCard.payload.days.map((d) => d.date)).toEqual(["2027-02-22", "2027-02-23", "2027-02-24", "2027-02-25", "2027-02-26"]);
    expect(dayCard.payload.days.map((d) => d.baseId)).toEqual(["hoi-an", "hoi-an", "hoi-an", "da-nang", "da-nang"]);
    expect(dayCard.payload.days[0]?.title).toBe("Lanterns and a soft landing");
    expect(dayCard.payload.days[0]?.items.some((i) => i.activityId === "disc-lantern-boat" && i.type === "anchor")).toBe(true);
    expect(dayCard.payload.days.flatMap((d) => d.items).some((i) => i.activityId === "dragon-bridge")).toBe(false); // Thursday night: weekends only
    expect(dayCard.payload.findings.map((f) => f.id)).toEqual(["dragon-bridge-weekday"]);
    const dayMsg = v.feed[v.feed.indexOf(dayCard) - 1];
    expect(dayMsg?.payload.type === "message" && dayMsg.payload.text).toContain("built around lantern boats on the river");
    expect(slotOf(v, "dining").status).toBe("options_ready"); // food was prefetched for the plan on offer
    await act(tripId, { type: "accept", cardId: dayCard.id });
    v = await view(tripId);
    expect(slotOf(v, "days").status).toBe("decided");
    expect(v.map.filter((f) => f.kind === "path" && f.role === "day").length).toBeGreaterThanOrEqual(3);
    expect(v.map.some((f) => f.kind === "pin" && f.role === "activity")).toBe(true);
    expect(primary(v, "dining").payload.picks).toHaveLength(9); // every lunch and dinner of the plan, the last morning's lunch included

    /* 2:48 "Make day 3 slower": only that day re-runs */
    const beforeDays = dayCard.payload.days;
    await act(tripId, { type: "refine", slotId: "days", text: "make day 3 slower", dayIndex: 2 });
    v = await view(tripId);
    expect(slotOf(v, "days").status).toBe("researching");
    expect((await tasks(tripId, "pending")).map((t) => t.agent)).toEqual(["composer"]);
    await runTasks(tripId);
    v = await view(tripId);
    expect(slotOf(v, "days")).toMatchObject({ status: "decided", decision: { by: "user", reason: "Refined: make day 3 slower" } });
    const refined = lastOf(v, "day_plan");
    expect(refined?.state).toBe("answered");
    expect(refined?.payload.accepted).toBe(true);
    const afterDays = refined!.payload.days;
    for (const i of [0, 1, 3, 4]) expect(afterDays[i]).toEqual(beforeDays[i]);
    expect(afterDays[2]).not.toEqual(beforeDays[2]);
    // The day was re-packed after its story was written, so the story was written again for what the day now holds.
    expect(afterDays[2]?.title).toBeTruthy();
    expect(afterDays[2]?.title).not.toBe("Day 3");
    expect((await tasks(tripId)).filter((t) => t.agent === "composer" && t.key.endsWith("#story")).map((t) => t.status)).toEqual(["done"]);
    const stops = (d: (typeof afterDays)[number] | undefined): number => (d?.items ?? []).filter((i) => i.type === "activity" || i.type === "anchor").length;
    expect(stops(afterDays[2])).toBeLessThanOrEqual(stops(beforeDays[2]));
    expect(v.feed.filter((c) => c.payload.type === "day_plan")).toHaveLength(1); // the old plan card was replaced
    expect(v.feed.some((c) => c.payload.type === "message" && c.payload.text.startsWith("Day 3 now:") && c.payload.text.endsWith("Nothing else changed."))).toBe(true);

    /* 3:10 Food and logistics */
    const dining = primary(v, "dining");
    expect(dining.payload.summary).toContain("9 places");
    await act(tripId, { type: "accept", cardId: dining.id });
    v = await view(tripId);
    const checklist = primary(v, "checklist");
    // The officer's own items, then a "getting around" line for each base it said nothing about, sized to the party.
    expect(checklist.payload.items.map((i) => i.id)).toEqual(["e-visa", "esim", "money", "insurance", "getting-around-hoi-an", "getting-around-da-nang"]);
    const around = checklist.payload.items.find((i) => i.id === "getting-around-hoi-an");
    expect(around).toMatchObject({ category: "transport", title: "Getting around Hoi An", choices: [] });
    expect(around?.detail).toMatch(/Grab/);
    expect(around?.sources.length).toBeGreaterThan(0);
    expect(checklist.payload.items[0]?.deadline).toBe("2027-02-15");
    expect(v.feed.some((c) => c.payload.type === "notice" && c.payload.title === "Clear of Tet")).toBe(true);
    await act(tripId, { type: "checklist_set", cardId: checklist.id, itemId: "e-visa", choice: "remind" });
    await act(tripId, { type: "checklist_set", cardId: checklist.id, itemId: "esim", choice: "add" });
    await act(tripId, { type: "checklist_set", cardId: checklist.id, itemId: "insurance", choice: "skip" });
    await act(tripId, { type: "accept", cardId: checklist.id });
    v = await view(tripId);
    expect(lastOf(v, "checklist")?.payload.items.map((i) => i.choice)).toEqual(["remind", "add", null, "skip", null, null]);
    expect(v.budget.lines.find((l) => l.slotId === "logistics")?.amount).toBe(21 + 25); // the eSIM they added, and the e-visa nobody travels without
    // The final check started while the dining list and the before-you-go list were still on offer (assuming they
    // would be accepted as they were), so the review is there the moment the last card is accepted: no wait.
    expect(slotOf(v, "review").status).toBe("options_ready");
    expect(v.progress).toMatchObject({ required: 8, decided: 7, estSecondsLeft: 30 });
    // One early check was stopped when day 3 was refined (its assumption no longer held); the next one ran to the end.
    expect((await tasks(tripId)).filter((t) => t.agent === "critic" && t.slotId === "review").map((t) => t.status).sort()).toEqual(["cancelled", "done"]);

    /* 3:40 Review and lock */
    expect(await runTasks(tripId)).toEqual([]);
    v = await view(tripId);
    const review = primary(v, "review");
    expect(review.payload.canLock).toBe(true);
    // The Critic's one warning, after whatever the code itself notes (tickets without a price are an info line).
    expect(review.payload.findings.filter((f) => !f.id.startsWith("code:")).map((f) => f.severity)).toEqual(["warning"]);
    expect(review.payload.findings.filter((f) => f.id.startsWith("code:")).every((f) => f.severity !== "blocker")).toBe(true);
    const dayCosts = afterDays.flatMap((d) => d.items).reduce((a, i) => a + (i.cost ?? 0), 0);
    // Dining: four lunches at 6 and four dinners at 14 on the first four days, plus the last morning's lunch (6).
    const expectedTotal = 1120 + 78 * 3 + stayTotal + dayCosts + 8 * 10 + 6 + 21 + 25;
    expect(review.payload.budget.total).toBeCloseTo(expectedTotal, 2);
    expect(v.budget.total).toBeCloseTo(expectedTotal, 2);
    expect(v.budget.total).toBeLessThanOrEqual(v.budget.cap ?? 0);
    expect(v.budget.cap).toBe(2000);
    expect(await engine.getSharedDossier(db, { shareToken: "not-a-real-token" })).toBeNull();

    await act(tripId, { type: "lock" });
    v = await view(tripId);
    expect(v.trip.status).toBe("ready");
    expect(v.trip.version).toBe(1);
    expect(v.trip.shareToken).toMatch(/^[A-Za-z0-9_-]{16,}$/);
    expect(v.slots.every((s) => s.status === "locked")).toBe(true);
    expect(v.progress).toMatchObject({ required: 8, decided: 8, estSecondsLeft: 0 });
    expect(openPrimary(v)).toHaveLength(0);
    const reveal = lastOf(v, "reveal");
    expect(reveal?.payload).toMatchObject({ title: "Central Vietnam · Feb 22–26", subtitle: "2 bases · 5 days", version: 1, currency: "USD", shareToken: v.trip.shareToken });
    expect(reveal?.payload.total).toBeCloseTo(expectedTotal, 2);
    expect(lastOf(v, "review")?.payload.locked).toBe(true);
    expect(v.crew.find((c) => c.id === "budget")?.state).toBe("done");
    expect(v.crew.filter((c) => c.state === "working")).toHaveLength(0);

    // Card order of the whole journey (messages and fillers removed).
    const spine = v.feed.filter((c) => ["ask", "options", "day_plan", "dining", "checklist", "review", "reveal"].includes(c.payload.type)).map((c) => (c.payload.type === "options" ? c.payload.slotId : c.payload.type));
    expect(spine).toEqual(["ask", "route", "flights", "stay:hoi-an", "stay:da-nang", "day_plan", "dining", "checklist", "review", "reveal"]);

    // Locked means locked: nothing is decided or skipped on a locked trip (an explicit edit reopens it; see hardening tests).
    const denied = await engine.dispatch(db, { tripId, userId: USER, action: { type: "waive", slotId: "flights" } });
    expect(denied.ok).toBe(false);
    const stranger = await engine.dispatch(db, { tripId, userId: "00000000-0000-4000-8000-000000000000", action: { type: "undo" } });
    expect(stranger).toEqual({ ok: false, error: "Trip not found." });
    expect(await engine.getTripView(db, { tripId, userId: "00000000-0000-4000-8000-000000000000" })).toBeNull();

    // Dossier: owner view and the public share page (snapshot taken at lock).
    const dossier = await engine.getDossier(db, { tripId, userId: USER });
    expect(Dossier.parse(dossier)).toMatchObject({ tripId, version: 1 });
    const shared = await engine.getSharedDossier(db, { shareToken: v.trip.shareToken ?? "" });
    expect(shared).toMatchObject({ tripId, version: 1, title: "Central Vietnam · Feb 22–26" });
    expect(shared?.budget.total).toBeCloseTo(expectedTotal, 2);

    const list = await engine.listTrips(db, { userId: USER });
    expect(list.find((t) => t.id === tripId)).toMatchObject({ status: "ready", version: 1, dates: { start: "2027-02-22", end: "2027-02-26" }, progress: { required: 8, decided: 8 }, nextAction: null });

    // Ledger: strictly increasing, gapless, and it tells the story.
    const ev = await events(tripId);
    expect(ev.map((e) => e.seq)).toEqual(ev.map((_, i) => i + 1));
    expect(ev[ev.length - 1]?.seq).toBe(v.trip.lastSeq);
    const made = ev.filter((e) => e.type === "decision.made").map((e) => `${e.payload.slotId}:${e.payload.by}`);
    expect(made).toEqual(["brief:user", "route:user", "flights:user", "stay:hoi-an:user", "stay:da-nang:delegated", "days:user", "days:user", "dining:user", "logistics:user", "review:user"]);
    expect(ev.some((e) => e.type === "trip.locked" && e.payload.version === 1)).toBe(true);
    // Nothing was thrown away except the one early final check that the day-3 refine made moot.
    expect(ev.filter((e) => e.type === "task.cancelled").map((e) => e.payload.agent)).toEqual(["critic"]);

    // DEBUG_FEED=1 prints the whole conversation lane, which is the quickest way to read the journey's pacing.
    if (process.env.DEBUG_FEED) {
      console.log(v.feed.map((c) => {
        const p = c.payload;
        const text = p.type === "message" || p.type === "user_message" ? p.text : p.type === "options" ? `${p.title} -> ${v.options[p.chosenId ?? p.pickId]?.title}${p.delegated ? " (delegated)" : ""}` : p.type === "notice" ? `${p.title}: ${p.detail} [${p.choice ?? ""}]` : p.type === "duel" ? `${p.a.label} / ${p.b.label} [${p.picked}]` : p.type === "discovery" ? `${p.title} [${p.accepted}]` : p.type === "day_plan" ? p.days.map((d) => `D${d.index + 1} ${d.title}: ${d.items.map((i) => `${i.start} ${i.title}`).join(", ")}`).join("\n      ") : "";
        return `${c.state.padEnd(8)} ${p.type.padEnd(13)} ${text}`;
      }).join("\n"));
    }

    // Usage reported by the worker is rolled up per run (per-call cost_ledger rows are the worker's job).
    const usage = await db`select trigger, usage from runs where trip_id = ${tripId}`;
    const done = await tasks(tripId, "done");
    expect(usage.reduce((a, r) => a + Number((r.usage as { tasks?: number }).tasks ?? 0), 0)).toBe(done.length);
    expect(usage.reduce((a, r) => a + Number((r.usage as { usd?: number }).usd ?? 0), 0)).toBeCloseTo(done.length * 0.0001, 6);
  }, 120_000);
});
