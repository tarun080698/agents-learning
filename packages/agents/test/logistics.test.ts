import { AGENT_IO, type AgentInput, type ChecklistItem, type Way } from "@trip/protocol";
import { beforeAll, describe, expect, it } from "vitest";
import { checklistMismatches, fitChecklist } from "../src/logistics_officer/way";
import stored from "./fixtures/logistics.json";
import { briefFrom, run } from "./fixtures";

beforeAll(() => {
  process.env.MOCK_DELAY_MS = "0";
});

type Stored = { brief: Record<string, unknown>; route: unknown; items: ChecklistItem[]; notices: { severity: "info" | "warning" | "critical"; title: string; detail: string; sources: [] }[] };
const trips = stored as unknown as Record<"boston" | "goa" | "goaFamily", Stored>;

const end = (mode: Way["in"]["mode"], name: string, lat: number, lng: number, timeLocal: string, transferMin: number | null = 25, transferConfirmed = true): Way["in"] => ({ mode, code: null, name, lat, lng, timeLocal, transferMin, transferConfirmed });
const way = (i: Way["in"], o: Way["in"], label: string): Way => ({ decided: true, source: "chosen", noFly: false, wanted: null, in: i, out: o, label, fare: 200 });
const BOSTON = way(end("train", "Boston South Station", 42.3519, -71.0552, "2027-04-09T12:10", 12), end("train", "Boston South Station", 42.3519, -71.0552, "2027-04-11T17:05", 12), "Train · Amtrak Northeast Regional");
const GOA = way(end("train", "Thivim railway station", 15.6289, 73.8697, "2026-12-18T08:10", 40), end("train", "Thivim railway station", 15.6289, 73.8697, "2026-12-21T10:08", 40), "Train · Konkan Kanya Express");
const GOA_FAMILY = way(end("train", "Madgaon Junction", 15.2673, 73.9705, "2027-01-15T10:45", 85), end("train", "Madgaon Junction", 15.2673, 73.9705, "2027-01-19T18:00", null, false), "Train · Konkan Railway");

function inputOf(t: Stored, travel: Way | null): AgentInput<"logistics_officer"> {
  return AGENT_IO.logistics_officer.in.parse({ brief: briefFrom(t.brief), route: t.route, travel });
}
const AIR = /\b(flights?|fly(ing)?|airports?|airlines?|boarding pass|TSA|REAL ID|check-?in desk|Logan|Mopa|Dabolim|GOX|GOI|BOS)\b/;
const text = (items: { title: string; detail: string }[]) => items.map((i) => `${i.title}. ${i.detail}`).join("\n");

describe("logistics officer: the stored checklists against a train journey", () => {
  it("Boston by train: what the run wrote was a flight checklist", () => {
    const input = inputOf(trips.boston, BOSTON);
    expect(trips.boston.items.map((i) => i.title)).toEqual(expect.arrayContaining(["Photo ID for the flight · REAL ID or passport", "Logan to downtown · free Silver Line SL1 · about 20–30 min"]));
    expect(checklistMismatches(trips.boston.items, input).length).toBeGreaterThan(0);
  });

  it.each([["boston", BOSTON, "Boston South Station"], ["goa", GOA, "Thivim railway station"], ["goaFamily", GOA_FAMILY, "Madgaon Junction"]] as const)("%s: nothing about flying survives and the real terminal's ride is added", (key, travel, terminal) => {
    const input = inputOf(trips[key], travel);
    const { items, notices, removed } = fitChecklist(trips[key].items, trips[key].notices, input);
    expect(removed.length).toBeGreaterThan(0);
    expect(checklistMismatches(items, input)).toEqual([]);
    expect(checklistMismatches(notices, input)).toEqual([]);
    expect(text(items)).not.toMatch(AIR);
    expect(text(notices)).not.toMatch(AIR);
    const ride = items.find((i) => i.id === "arrival-transfer")!;
    expect(ride.title.startsWith(`${terminal} to `)).toBe(true);
    expect(items.every((i) => i.choice === null)).toBe(true);
    // What was true of the trip either way is kept.
    expect(items.some((i) => i.category === "packing")).toBe(true);
    expect(items.find((i) => i.category === "entry")?.title).toBe("Photo ID for the train");
    expect(() => AGENT_IO.logistics_officer.out.parse({ items, notices })).not.toThrow();
  });

  it("writes the ride from the way's own figures, and says so when it could not be timed", () => {
    const goa = fitChecklist(trips.goa.items, [], inputOf(trips.goa, GOA)).items;
    expect(goa.find((i) => i.id === "arrival-transfer")).toMatchObject({ title: "Thivim railway station to Candolim: about 40 min", category: "transport" });
    expect(goa.find((i) => i.id === "arrival-transfer")!.detail).toContain("Your train arrives at Thivim railway station at 08:10 on Dec 18.");
    // 10:08 train, 40 minutes away, 25 minutes on the platform.
    expect(goa.find((i) => i.id === "departure-transfer")!.detail).toContain("leave by 09:03");
    const family = fitChecklist(trips.goaFamily.items, [], inputOf(trips.goaFamily, GOA_FAMILY)).items;
    expect(family.find((i) => i.id === "departure-transfer")!.title).toBe("Candolim to Madgaon Junction: transfer time not confirmed");
    expect(family.find((i) => i.id === "arrival-transfer")!.detail).toContain("a pre-booked car");
  });

  it("drops a sentence that sends the traveler through a station that is not theirs", () => {
    const items: ChecklistItem[] = [{ id: "getting-around-candolim", category: "transport", title: "Getting around Candolim", detail: "Autos and app cabs cover the beach strip. From Madgaon Junction railway station a prepaid taxi takes 90 minutes.", deadline: null, cost: null, choices: [], choice: null, sources: [] }];
    const out = fitChecklist(items, [], inputOf(trips.goa, GOA)).items.find((i) => i.id === "getting-around-candolim")!;
    expect(out.detail).toBe("Autos and app cabs cover the beach strip.");
  });

  it("leaves a flight checklist alone, and never keeps a preset choice", () => {
    const preset = trips.goaFamily.items.map((i) => (i.category === "insurance" ? { ...i, choice: "skip" as const } : i));
    const flying = way({ ...end("flight", "GOX", 15.74, 73.86, "2027-01-15T10:00", 60), code: "GOX" }, { ...end("flight", "GOX", 15.74, 73.86, "2027-01-19T18:00", 60), code: "GOX" }, "Flights · IndiGo");
    for (const travel of [flying, null, GOA_FAMILY]) {
      const out = fitChecklist(preset, [], inputOf(trips.goaFamily, travel)).items;
      expect(out.find((i) => i.category === "insurance")).toMatchObject({ choice: null, choices: ["add", "skip"] });
      if (travel !== GOA_FAMILY) expect(out.map((i) => i.title)).toEqual(preset.map((i) => i.title));
    }
  });
});

describe("mock logistics officer honours the way", () => {
  it("New York to Boston by train: no flight wording, South Station named", async () => {
    const out = await run("logistics_officer", inputOf(trips.boston, BOSTON));
    expect(text(out.items)).not.toMatch(AIR);
    expect(text(out.items)).toContain("Boston South Station");
    expect(out.items.find((i) => i.id === "id-check")?.title).toBe("Photo ID for the train");
    expect(out.items.every((i) => i.choice === null)).toBe(true);
  });
  it("Mumbai to Goa by train: Thivim or Madgaon, never an airport", async () => {
    for (const [travel, name] of [[GOA, "Thivim railway station"], [GOA_FAMILY, "Madgaon Junction"]] as const) {
      const out = await run("logistics_officer", inputOf(trips.goa, travel));
      expect(text(out.items)).not.toMatch(AIR);
      expect(text(out.items)).toContain(name);
    }
  });
  it("by air, and with no way chosen, the list is the flight list as before", async () => {
    const out = await run("logistics_officer", inputOf(trips.goa, null));
    expect(out.items.map((i) => i.id)).toEqual(["id-check", "airport-transfer", "insurance", "packing"]);
    expect(out.items.every((i) => i.choice === null)).toBe(true);
  });
});
