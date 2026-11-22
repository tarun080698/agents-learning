import { AIRPORTS, STATIONS, distanceKm, modeOf } from "@trip/knowledge";
import { AGENT_IO, type AgentOutput } from "@trip/protocol";
import { beforeAll, describe, expect, it } from "vitest";
import { applyPoints, mainStation, onlyAllowed, unlocated, vagueStation, withPoints } from "../src/flight_scout/stations";
import flights from "./fixtures/flights.json";
import logistics from "./fixtures/logistics.json";
import { briefFrom, run } from "./fixtures";

beforeAll(() => {
  process.env.MOCK_DELAY_MS = "0";
});

type Candidate = AgentOutput<"flight_scout">["candidates"][number];
const stored = flights as unknown as Record<"goa" | "goaFamily", Candidate[]>;
const trips = logistics as unknown as Record<"boston" | "goa" | "goaFamily", { brief: Record<string, unknown>; route: unknown }>;
const station = (name: string) => STATIONS.find((s) => s.name === name)!;
const BOM = AIRPORTS.BOM!, GOX = AIRPORTS.GOX!, GOI = AIRPORTS.GOI!;

describe("flight scout: where the stations are", () => {
  it("Goa: the stored train legs get the position of Thivim and of CSMT", () => {
    const train = stored.goa.find((c) => modeOf(c.data.outbound) === "train")!;
    expect(train.data.outbound).toMatchObject({ fromStation: "Chhatrapati Shivaji Maharaj Terminus", toStation: "Thivim railway station" });
    expect(train.data.outbound.toPoint ?? null).toBeNull();
    const out = withPoints(train.data.outbound, BOM, GOX), back = withPoints(train.data.inbound, GOX, BOM);
    expect(out.toPoint).toEqual({ lat: station("Thivim railway station").lat, lng: station("Thivim railway station").lng });
    expect(out.fromPoint).toEqual({ lat: station("Chhatrapati Shivaji Maharaj Terminus").lat, lng: station("Chhatrapati Shivaji Maharaj Terminus").lng });
    expect(back.fromPoint).toEqual(out.toPoint);
    // 19 km from Candolim, not "in the middle of the base".
    expect(Math.round(distanceKm(out.toPoint!, { lat: 15.5178, lng: 73.7626 }))).toBeGreaterThan(10);
  });

  it("Goa with the family: every way the model wrote Madgaon and CSMT resolves", () => {
    const names = new Set<string>();
    for (const c of stored.goaFamily.filter((x) => modeOf(x.data.outbound) === "train")) {
      const out = withPoints(c.data.outbound, BOM, GOI);
      names.add(out.toStation!);
      expect(out.fromPoint, out.fromStation!).toEqual({ lat: 18.9398, lng: 72.8355 });
      const want = /thivim/i.test(out.toStation!) ? station("Thivim railway station") : station("Madgaon Junction");
      expect(out.toPoint, out.toStation!).toEqual({ lat: want.lat, lng: want.lng });
    }
    expect([...names]).toEqual(expect.arrayContaining(["Madgaon Junction", "Madgaon Junction railway station, Goa", "Thivim railway station"]));
  });

  it("a station the table does not know is listed for one lookup, and a found position is filled in", () => {
    const located = stored.goaFamily.map((c) => ({ ...c, data: { ...c.data, outbound: withPoints(c.data.outbound, BOM, GOI), inbound: withPoints(c.data.inbound, GOI, BOM) } }));
    const missing = unlocated(located, BOM, GOI, GOI);
    expect(missing.map((m) => m.name)).toEqual(expect.arrayContaining(["Borivali West bus stop, Mumbai"]));
    expect(missing.some((m) => /Madgaon|Thivim|Chhatrapati/.test(m.name))).toBe(false);
    const filled = applyPoints(located, new Map([["Borivali West bus stop, Mumbai", { lat: 19.23, lng: 72.85 }]]));
    expect(filled.find((c) => c.data.outbound.fromStation === "Borivali West bus stop, Mumbai")!.data.outbound.fromPoint).toEqual({ lat: 19.23, lng: 72.85 });
    for (const c of filled) expect(() => AGENT_IO.flight_scout.out.shape.candidates.element.parse(c)).not.toThrow();
  });

  it("a boarding point that 'varies by operator' is not a station", () => {
    const vague = stored.goaFamily.filter((c) => vagueStation(c.data.outbound.fromStation) || vagueStation(c.data.outbound.toStation));
    expect(vague.map((c) => c.data.outbound.fromStation)).toEqual(["Mumbai, boarding point varies by operator"]);
    expect(vagueStation("Madgaon Junction")).toBe(false);
  });

  it("a flight or a drive never gets a station point", () => {
    const drive = stored.goa.find((c) => modeOf(c.data.outbound) === "drive")!, flight = stored.goa.find((c) => modeOf(c.data.outbound) === "flight")!;
    expect(withPoints(drive.data.outbound, BOM, GOX)).toBe(drive.data.outbound);
    expect(withPoints(flight.data.outbound, BOM, GOX)).toBe(flight.data.outbound);
  });
});

describe("flight scout: the ways that may be offered", () => {
  it("Goa: with no flight in the list the stored nonstop is thrown out, with no list it stays", () => {
    expect(stored.goa.map((c) => modeOf(c.data.outbound))).toEqual(["train", "coach", "drive", "flight"]);
    expect(onlyAllowed(stored.goa, ["train", "coach", "drive"]).map((c) => modeOf(c.data.outbound))).toEqual(["train", "coach", "drive"]);
    expect(onlyAllowed(stored.goa, ["train", "coach"]).map((c) => modeOf(c.data.outbound))).toEqual(["train", "coach"]);
    expect(onlyAllowed(stored.goa, undefined)).toHaveLength(4);
    expect(onlyAllowed(stored.goa, [])).toHaveLength(4);
  });
  it("both directions count", () => {
    const train = stored.goa[0]!;
    const mixed = { ...train, data: { ...train.data, inbound: { ...train.data.inbound, mode: "flight" as const } } };
    expect(onlyAllowed([mixed], ["train"])).toEqual([]);
  });
});

describe("mock flight scout", () => {
  const input = (k: "boston" | "goa" | "goaFamily", modes?: string[]) => ({ brief: briefFrom(trips[k].brief), route: trips[k].route, constraints: [], ...(modes ? { modes } : {}) });
  it("Mumbai to Goa, no flying: train and coach only, from CSMT to Thivim with their positions", async () => {
    const out = await run("flight_scout", input("goaFamily", ["train", "coach", "drive"]));
    expect(out.candidates.map((c) => modeOf(c.data.outbound))).toEqual(["train", "coach", "drive"]);
    expect(out.candidates.some((c) => modeOf(c.data.outbound) === "flight" || modeOf(c.data.inbound) === "flight")).toBe(false);
    const train = out.candidates[0]!.data;
    expect(train.outbound).toMatchObject({ fromStation: "Chhatrapati Shivaji Maharaj Terminus", toStation: "Thivim railway station", toPoint: { lat: 15.6289, lng: 73.8697 }, fromPoint: { lat: 18.9398, lng: 72.8355 } });
    expect(train.inbound).toMatchObject({ fromStation: "Thivim railway station", toStation: "Chhatrapati Shivaji Maharaj Terminus", fromPoint: { lat: 15.6289, lng: 73.8697 } });
    expect(out.candidates[1]!.data.outbound.toStation).toBe("Mapusa bus stand");
    expect(["Thivim railway station", "Madgaon Junction"]).toContain(train.outbound.toStation);
  });
  it("New York to Boston by train: Penn Station to South Station", async () => {
    const out = await run("flight_scout", input("boston", ["train"]));
    expect(out.candidates).toHaveLength(1);
    expect(out.candidates[0]!.data.outbound).toMatchObject({ mode: "train", fromStation: "New York Penn Station", toStation: "Boston South Station", fromPoint: { lat: 40.7506, lng: -73.9935 }, toPoint: { lat: 42.3519, lng: -71.0552 } });
    expect(out.candidates[0]!.data.inbound).toMatchObject({ fromStation: "Boston South Station", toStation: "New York Penn Station" });
  });
  it("the order of the list is kept, and without a list nothing changes", async () => {
    const coachFirst = await run("flight_scout", input("goa", ["coach", "train"]));
    expect(coachFirst.candidates.map((c) => modeOf(c.data.outbound))).toEqual(["coach", "train"]);
    const free = await run("flight_scout", input("goa"));
    expect(free.candidates.some((c) => modeOf(c.data.outbound) === "flight")).toBe(true);
    const flightOnly = await run("flight_scout", input("goa", ["flight"]));
    expect(flightOnly.candidates.every((c) => modeOf(c.data.outbound) === "flight")).toBe(true);
  });
  it("picks a city's main terminal, a bus stand for a coach", () => {
    expect(mainStation({ lat: 42.3601, lng: -71.0589 }, "train")?.name).toBe("Boston South Station");
    expect(mainStation(AIRPORTS.JFK!, "coach")?.name).toBe("Port Authority Bus Terminal");
    expect(mainStation({ lat: 0, lng: 0 }, "train")).toBeNull();
  });
});
