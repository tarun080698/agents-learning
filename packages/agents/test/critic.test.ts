import { AGENT_IO, type AgentInput, type DayPlan, type Finding, type Way } from "@trip/protocol";
import { beforeAll, describe, expect, it } from "vitest";
import { toFindings } from "../src/critic/run";
import { capSeverity, dayBase, fixFromOps, opsFromProse } from "../src/critic/fixes";
import { SourceLedger } from "../src/shared/wire";
import stored from "./fixtures/critic.json";
import { briefFrom, run } from "./fixtures";

beforeAll(() => {
  process.env.MOCK_DELAY_MS = "0";
});

type StoredRun = { days: { index: number; date: string; baseId: string; items: { id: string; type: string; title: string; start: string; end: string; activityId: string | null }[] }[]; findings: { id: string; severity: Finding["severity"]; slotId: string; title: string; detail: string; fix: { label: string; instruction: string } | null }[] };
const NOW = "2026-11-21T23:07:30.381Z";

const daysOf = (r: StoredRun): DayPlan[] => r.days.map((d) => ({ ...d, title: `Day ${d.index + 1}`, summary: "", items: d.items.map((i) => ({ ...i, placeId: null, lat: null, lng: null, travelMinFromPrev: null, note: null, cost: null })) })) as DayPlan[];
function inputFor(r: StoredRun, scope: "days" | "final" = "days", extra: Partial<AgentInput<"critic">> = {}): AgentInput<"critic"> {
  const days = daysOf(r);
  return AGENT_IO.critic.in.parse({
    brief: briefFrom({ destination: { query: "Somewhere" }, dates: { start: days[0]!.date, end: days[days.length - 1]!.date } }),
    route: { kind: "route", name: "Trip", bases: [{ id: r.days[0]!.baseId, name: "Base", nights: days.length - 1, lat: 0, lng: 0, why: "" }], entryAirport: "AAA", exitAirport: "AAA", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} },
    flights: null, stays: [], days, dining: [], logistics: [], budget: { total: 0, cap: null }, scope, ...extra,
  });
}
/** What the model wrote in those runs, replayed as its answer: prose fixes, no operations. */
const replay = (r: StoredRun, scope: "days" | "final" = "days", extra: Partial<AgentInput<"critic">> = {}): Finding[] =>
  toFindings({ findings: r.findings.map((f) => ({ id: f.id, severity: f.severity, slotId: f.slotId, title: f.title, detail: f.detail, fixLabel: f.fix?.label ?? "", fixInstruction: f.fix?.instruction ?? "", sources: [] })) }, inputFor(r, scope, extra), [], new SourceLedger(NOW), NOW);
const byId = (fs: Finding[], id: string) => fs.find((f) => f.id === id)!;
const runs = stored as unknown as Record<"chicago" | "bali" | "awkward" | "goa", StoredRun[]> & { vietnamReview: StoredRun & { logistics: AgentInput<"critic">["logistics"]; now: string } };

describe("critic: day numbers and fixes from the stored trips", () => {
  it("Chicago (counted from 1): alternatives in prose become one canonical instruction with ops", () => {
    const out = replay(runs.chicago[0]!);
    const f = byId(out, "day1-crosses-loop-twice");
    expect(f.title).toBe("Day 2 crosses the city twice");
    expect(f.fix?.instruction).toBe("Remove Willis Tower from day 2, or move it to day 1");
    expect(f.fix?.ops).toEqual([expect.objectContaining({ op: "remove", dayIndex: 1, date: "2027-03-13", or: [expect.objectContaining({ op: "move", dayIndex: 1, toDayIndex: 0, toDate: "2027-03-12" })] })]);
    expect(byId(out, "day3-outdoor-rain-exposure").fix?.instruction).toBe("Move Navy Pier to day 1, or move Millennium Park to day 1");
  });

  it("Chicago, second run: a fix that counted Saturday as day 1 is corrected from the date in the finding", () => {
    const out = replay(runs.chicago[1]!);
    expect(byId(out, "day-two-pace").fix).toMatchObject({ label: "Make day 2 lighter", instruction: "Make day 2 lighter", ops: [{ op: "lighten", dayIndex: 1, date: "2027-03-13" }] });
    expect(byId(out, "river-dyeing-dawn-label").detail).toMatch(/^Day 2 \(Saturday 13 March\)/);
  });

  it("Bali (counted from 0): every day number moves up by one and the ops point at the real days", () => {
    const first = replay(runs.bali[0]!);
    expect(byId(first, "day-2-harbour-long")).toMatchObject({ title: "Six-hour harbour block on day 3", fix: { instruction: "Make day 3 lighter", ops: [{ op: "lighten", dayIndex: 2, date: "2027-07-05" }] } });
    expect(byId(first, "day-6-turtles-then-safari").fix?.instruction).toBe("Make day 7 lighter");
    // No stop is named here; it follows the rest of the answer, which counted from 0. Day 8 is the departure day.
    expect(byId(first, "departure-airport-tight").detail).toMatch(/^Day 8 has the transfer ending at DPS/);
    const second = replay(runs.bali[1]!);
    expect(byId(second, "day0-after-long-haul").detail).toMatch(/^Day 1 starts at 10:50/);
    expect(byId(second, "day0-after-long-haul").fix).toMatchObject({ instruction: "Remove Taman Inspirasi Mertasari from day 1", ops: [{ op: "remove", dayIndex: 0, date: "2027-07-03" }] });
    expect(byId(second, "night-market-overlap-day2").fix).toMatchObject({ instruction: "Move Sindhu Night Market to day 2", ops: [{ op: "move", dayIndex: 2, toDayIndex: 1, toDate: "2027-07-04" }] });
    expect(byId(second, "day5-long-safari-afternoon").fix?.instruction).toBe("Make day 6 lighter");
    // Arriving four minutes after a market opens was a "blocker"; one tap fixes it, so it cannot stop a lock.
    expect(runs.bali[1]!.findings.find((f) => f.id === "night-market-overlap-day2")!.severity).toBe("blocker");
    expect(byId(second, "night-market-overlap-day2").severity).toBe("warning");
    for (const f of [...first, ...second]) expect(`${f.title} ${f.detail} ${f.fix?.instruction ?? ""}`).not.toMatch(/\bday 0\b/i);
  });

  it("the awkward trip: one run counted from 0, the next from 1, and both come out 1-based", () => {
    const first = replay(runs.awkward[0]!);
    expect(byId(first, "day1-museu-travel-too-short")).toMatchObject({ title: "Day 2 museum leg has too little travel time", fix: { instruction: "Make day 2 lighter" } });
    expect(byId(first, "day1-too-many-stops").fix?.instruction).toBe("Make day 2 lighter");
    expect(byId(first, "day2-park-guell-to-checkout-gap").title).toBe("Day 3 has no trip back to the guesthouse");
    const second = replay(runs.awkward[1]!);
    expect(byId(second, "day-one-heavy-pace")).toMatchObject({ title: "Day 2 packs four major sites in one day", fix: { instruction: "Make day 2 lighter", ops: [{ op: "lighten", dayIndex: 1 }] } });
  });

  it("Goa: a stop named with the wrong day number is fixed on the day it is really on", () => {
    const first = replay(runs.goa[0]!);
    expect(byId(first, "day3-vagator-twice").fix).toMatchObject({ instruction: "Remove Vagator Beach Sunset Point from day 3", ops: [{ op: "remove", dayIndex: 2, date: "2026-12-20" }] });
    expect(byId(first, "day2-packed-after-arrival").fix?.instruction).toBe("Make day 2 lighter");
    const second = replay(runs.goa[1]!);
    expect(byId(second, "day1-dinner-market-overlap").fix).toMatchObject({ instruction: "Remove Arpora Saturday night market from day 2", ops: [{ op: "remove", dayIndex: 1, date: "2026-12-19" }] });
    const packed = byId(second, "day2-overloaded-crosses-map");
    expect(packed.title).toBe("Day 3 packs four areas into one day");
    expect(packed.fix?.instruction).toBe("Remove Shri Shantadurga Devasthan from day 3; Remove Mapusa Municipal Market from day 3");
    expect(packed.fix?.ops).toHaveLength(2);
  });

  it("every fix on the day plan carries ops and an instruction written from them", () => {
    for (const p of ["chicago", "bali", "awkward", "goa"] as const) {
      for (const r of runs[p]) {
        for (const f of replay(r)) {
          if (!f.fix) continue;
          expect(f.fix.ops?.length).toBeGreaterThan(0);
          expect(f.fix.instruction).toMatch(/^(Remove .+ from day \d+|Move .+ to day \d+|Make day \d+ (lighter|fuller))/);
          for (const op of f.fix.ops!) expect(r.days.some((d) => d.index === op.dayIndex && d.date === op.date)).toBe(true);
        }
      }
    }
  });
});

describe("critic: operations from the model", () => {
  const r = runs.chicago[0]!;
  const one = (fixOps: unknown[]) => toFindings({ findings: [{ id: "x", severity: "warning", slotId: "days", title: "Day 2 (Sat 13 Mar) crosses the city twice", detail: "d", fixLabel: "ignored", fixInstruction: "ignored", fixOps: fixOps as never, sources: [] }] }, inputFor(r), [], new SourceLedger(NOW), NOW)[0]!;
  it("days are read from dates, alternatives become `or`, and the wording is written in code", () => {
    const f = one([{ op: "remove", target: "Willis Tower", with: "", date: "2027-03-13", toDate: "", or: [{ op: "move", target: "Willis Tower", with: "", date: "2027-03-13", toDate: "2027-03-12" }] }]);
    expect(f.fix).toMatchObject({ label: "Remove Willis Tower from day 2, or move it to day 1", instruction: "Remove Willis Tower from day 2, or move it to day 1", ops: [{ op: "remove", dayIndex: 1, or: [{ op: "move", toDayIndex: 0 }] }] });
  });
  it("drops an operation whose stop or date is not on the plan", () => {
    expect(one([{ op: "remove", target: "Eiffel Tower", with: "", date: "2027-03-13", toDate: "", or: [] }]).fix).toBeNull();
    expect(one([{ op: "lighten", target: "", with: "", date: "2027-03-20", toDate: "", or: [] }]).fix).toBeNull();
    expect(one([{ op: "move", target: "Willis Tower", with: "", date: "2027-03-13", toDate: "2027-04-01", or: [{ op: "lighten", target: "", with: "", date: "2027-03-13", toDate: "", or: [] }] }]).fix?.instruction).toBe("Make day 2 lighter");
  });
  it("a stop's real day wins over the date written next to it", () => {
    expect(one([{ op: "remove", target: "Field Museum", with: "", date: "2027-03-12", toDate: "", or: [] }]).fix?.ops?.[0]).toMatchObject({ dayIndex: 1, date: "2027-03-13" });
  });
  it("helpers: which way a text counted, and prose into operations", () => {
    const days = daysOf(runs.bali[1]!);
    expect(dayBase("Day 0 starts at 10:50", days)).toBe("zero");
    expect(dayBase("Day 8 is the departure day", days)).toBe("one");
    expect(dayBase("The day is long", days)).toBeNull();
    expect(fixFromOps(opsFromProse("Make day 9 lighter", days, false), days)).toBeNull();
  });
});

describe("critic: what may block a lock", () => {
  it("Vietnam: an e-visa still to apply for before a future deadline is a warning, not a blocker", () => {
    const v = runs.vietnamReview;
    const stored = v.findings.find((f) => f.id === "evisa-deadline-open")!;
    expect(stored.severity).toBe("blocker");
    const out = replay(v, "final", { logistics: AGENT_IO.critic.in.shape.logistics.parse(v.logistics.map((l) => ({ ...l, sources: [] }))) });
    expect(byId(out, "evisa-deadline-open").severity).toBe("warning");
    expect(out.some((f) => f.severity === "blocker")).toBe(false);
  });
  it("keeps a blocker when the deadline has passed, and for things that are not paperwork", () => {
    const item = { category: "entry" as const, deadline: "2027-02-01" };
    const f = { severity: "blocker" as const, slotId: "logistics", title: "e-visa must be applied for by Feb 1", detail: "Not yet handled." };
    expect(capSeverity(f, { today: "2026-11-21", logistics: [item] })).toBe("warning");
    expect(capSeverity(f, { today: "2027-02-10", logistics: [item] })).toBe("blocker");
    expect(capSeverity({ ...f, title: "Insurance not bought", detail: "Buy cover before you go." }, { today: "2026-11-21", logistics: [] })).toBe("warning");
    expect(capSeverity({ severity: "blocker", slotId: "days", title: "Lands after the tour starts", detail: "The flight lands at 15:00; the tour is at 14:00." }, { today: "2026-11-21", logistics: [] })).toBe("blocker");
  });
});

describe("critic: the chosen way", () => {
  const end = (name: string, timeLocal: string) => ({ mode: "train" as const, code: null, name, lat: 15.63, lng: 73.87, timeLocal, transferMin: 40, transferConfirmed: true });
  const way: Way = { decided: true, source: "chosen", noFly: true, wanted: "train", in: end("Thivim railway station", "2026-12-18T08:10"), out: end("Thivim railway station", "2026-12-21T10:08"), label: "Train · Mandovi Express", fare: 60 };
  it("never speaks of flights on a train journey, and keeps findings that are about the train", () => {
    const r = runs.goa[0]!;
    const out = toFindings({ findings: [
      { id: "avoid-flying-conflict", severity: "warning", slotId: "flights", title: "Plan requires flying, which brief avoids", detail: "The route is Mumbai (BOM) to Goa (GOI) with a flight each way.", fixLabel: "", fixInstruction: "", sources: [] },
      { id: "thivim-transfer", severity: "warning", slotId: "days", title: "Station transfers look too short", detail: "Day 4 has 13 minutes back to Thivim for a 10:08 train. Allow more than the airport transfer would need.", fixLabel: "", fixInstruction: "", sources: [] },
    ] }, inputFor(r, "days", { way }), [], new SourceLedger(NOW), NOW);
    expect(out.map((f) => f.id)).toEqual(["thivim-transfer"]);
    expect(out[0]!.detail).toBe("Day 4 has 13 minutes back to Thivim for a 10:08 train.");
  });
  it("mock: with no way chosen and a traveler who will not fly, it does not ask for flights", async () => {
    const r = runs.goa[0]!;
    const input = inputFor(r, "final");
    const out = await run("critic", { ...input, brief: { ...input.brief, hard: { ...input.brief.hard, avoid: ["flying"] } }, logistics: [{ id: "insurance", category: "insurance", title: "Travel insurance", detail: "Optional.", deadline: null, choice: null, choices: ["add", "skip"], sources: [] }] });
    expect(out.findings.find((f) => f.id === "flights-open")).toMatchObject({ title: "How you get there is not chosen yet" });
    // Not decided is not "skipped".
    expect(out.findings.find((f) => f.id === "insurance-skipped")).toMatchObject({ title: "Insurance not decided yet", severity: "warning" });
  });

  it("mock: reports a day plan and a checklist written for a flight, with ops on its own fixes", async () => {
    const r = runs.goa[0]!;
    const days = daysOf(r);
    days[0]!.items[0]!.title = "Arrive at GOI airport";
    const logistics = [{ id: "id", category: "entry", title: "Photo ID for the flight", detail: "Carry it to the airport.", deadline: null, choice: null, sources: [] }];
    const out = await run("critic", { ...inputFor(r, "final", { way }), days, logistics });
    expect(out.findings.map((f) => f.id)).toEqual(expect.arrayContaining(["way-days-mismatch", "way-checklist-mismatch"]));
    expect(out.findings.some((f) => f.severity === "blocker")).toBe(false);
  });
});
