import { AIRPORTS } from "@trip/knowledge";
import { AGENT_IO, type AgentOutput } from "@trip/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setClaudeApi, type ClaudeApi } from "../src/claude";
import { AgentOutputError, runAgent } from "../src/index";
import { SourceLedger } from "../src/shared/wire";
import { groundDraft, repairAirports, shapesFromWire, withoutFlying } from "../src/strategist/run";
import stored from "./fixtures/strategist.json";
import { briefFrom, emptyTaste } from "./fixtures";

type Out = AgentOutput<"strategist">;
type StoredTrip = { brief: Record<string, unknown>; recommendedId: string; because: string; caution: string | null; shapes: { id: string; title: string; data: Out["shapes"][number]["data"]; sources: { url: string; title: string }[] }[]; errors: string[] };
const trips = stored as unknown as Record<"awkward" | "goaFamily", StoredTrip>;
const NOW = "2026-11-21T23:20:00.000Z";

/** The stored answer as the model's wire answer, optionally citing other pages. */
const wire = (t: StoredTrip, sources?: (i: number) => { url: string; title: string }[]) => ({
  shapes: t.shapes.map((s, i) => ({
    id: s.id, name: s.data.name, title: s.title, bases: s.data.bases, entryAirport: s.data.entryAirport, exitAirport: s.data.exitAirport, seasonNote: s.data.seasonNote,
    highlights: s.data.highlights, pros: s.data.tradeoffs.pros, cons: s.data.tradeoffs.cons, traitTags: [], sources: sources ? sources(i) : s.sources,
  })),
  recommendedId: t.recommendedId, because: t.because, caution: t.caution ?? "",
});
const ledgerWith = (urls: string[]) => { const l = new SourceLedger(NOW); l.addWeb(urls); return l; };
const SEEN = ["https://www.lonelyplanet.com/articles/rome-or-barcelona", "https://www.skyscanner.com/routes/fco/bcn/rome-fiumicino-to-barcelona.html", "https://radicalstorage.com/travel/how-long-is-a-flight-to-barcelona/"];

describe("strategist: a run that did its research is not thrown away", () => {
  it("the stored failures were all the same dead end", () => {
    expect(trips.awkward.errors).toHaveLength(9);
    for (const e of trips.awkward.errors) expect(e).toMatch(/no source that was returned by web_search in this run/);
  });

  it("a shape citing a page this run never saw stands on the consulted pages that fit it best", () => {
    const t = trips.awkward;
    const { draft, problems } = shapesFromWire(wire(t, () => [{ url: "https://www.example-guide.com/from-memory", title: "From memory" }]), { pack: null, nights: 2, ledger: ledgerWith(SEEN), now: NOW, noFly: false });
    expect(problems).toEqual([]);
    expect(draft!.ungrounded).toEqual([]);
    const byId = Object.fromEntries(draft!.out.shapes.map((s) => [s.id, s.sources.map((x) => x.url)]));
    expect(byId["route-barcelona-single"]![0]).toBe(SEEN[0]); // names Barcelona; first to arrive among those that do
    expect(byId["route-rome-single"]![0]).toBe(SEEN[0]);
    expect(byId["route-rome-barcelona-split"]).toEqual([SEEN[0], SEEN[1]]); // both name Rome and Barcelona
    for (const urls of Object.values(byId)) for (const u of urls) expect(SEEN).toContain(u);
    expect(() => AGENT_IO.strategist.out.parse(draft!.out)).not.toThrow();
  });

  it("a shape with no citation at all gets the consulted pages too", () => {
    const { draft } = shapesFromWire(wire(trips.awkward, () => []), { pack: null, nights: 2, ledger: ledgerWith(SEEN), now: NOW, noFly: false });
    expect(draft!.ungrounded).toEqual([]);
    expect(draft!.out.shapes.every((s) => s.sources.length > 0)).toBe(true);
  });

  it("only a run that consulted nothing leaves shapes ungrounded, and their own map pages can ground them", () => {
    const { draft, problems } = shapesFromWire(wire(trips.awkward, () => []), { pack: null, nights: 2, ledger: new SourceLedger(NOW), now: NOW, noFly: false });
    expect(problems).toEqual([]);
    expect(draft!.ungrounded).toEqual(["route-barcelona-single", "route-rome-single", "route-rome-barcelona-split"]);
    expect(groundDraft(draft!, new Map(), NOW)).toBeNull();
    expect(groundDraft(draft!, new Map([["rome", { url: "https://maps.google.com/?cid=1", name: "Rome" }]]), NOW)).toBeNull();
    const grounded = groundDraft(draft!, new Map([["rome", { url: "https://maps.google.com/?cid=1", name: "Rome" }], ["barcelona", { url: "https://maps.google.com/?cid=2", name: "Barcelona" }]]), NOW)!;
    expect(grounded.shapes.map((s) => s.sources.map((x) => x.title))).toEqual([["Barcelona on Google Maps"], ["Rome on Google Maps"], ["Rome on Google Maps", "Barcelona on Google Maps"]]);
    expect(() => AGENT_IO.strategist.out.parse(grounded)).not.toThrow();
  });
});

describe("strategist: the real loop, with a fake model", () => {
  const input = () => ({ brief: briefFrom(trips.awkward.brief), taste: emptyTaste, pack: null });
  const msg = (content: Record<string, unknown>[]) => ({ id: "m", type: "message", role: "assistant", model: "claude-haiku-5-5", content, stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, server_tool_use: null } });
  const answer = (w: unknown) => ({ type: "text", text: JSON.stringify(w) });
  const search = { type: "web_search_tool_result", tool_use_id: "s1", content: SEEN.map((url) => ({ type: "web_search_result", url, title: "t", encrypted_content: "x" })) };
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.GOOGLE_MAPS_API_KEY;
    delete process.env.GOOGLE_MAPS_API_KEY; // no lookups: nothing outside the process is called
  });
  afterEach(() => {
    setClaudeApi(null);
    if (saved !== undefined) process.env.GOOGLE_MAPS_API_KEY = saved;
  });
  function fake(replies: Record<string, unknown>[][]): { api: ClaudeApi; sent: { messages: { role: string; content: unknown }[] }[] } {
    const sent: { messages: { role: string; content: unknown }[] }[] = [];
    const next = async (params: unknown) => {
      sent.push(params as { messages: { role: string; content: unknown }[] });
      const reply = replies.shift();
      if (!reply) throw new Error("the fake model was asked for more than the test provided");
      return msg(reply) as never;
    };
    return { api: { create: next, stream: next }, sent };
  }

  it("an answer written without searching is sent back with its tools, and the searched answer is accepted", async () => {
    const { api, sent } = fake([[answer(wire(trips.awkward, () => []))], [search, answer(wire(trips.awkward, () => [{ url: SEEN[1]!, title: "Skyscanner" }]))]]);
    setClaudeApi(api);
    const out = (await runAgent("strategist", input(), { mock: false })).output as Out;
    expect(out.shapes).toHaveLength(3);
    expect(out.shapes.every((s) => s.sources.length > 0)).toBe(true);
    expect(sent).toHaveLength(2);
    const repair = String(sent[1]!.messages[sent[1]!.messages.length - 1]!.content);
    expect(repair).toContain("Call web_search once now");
    expect(repair).not.toContain("Do not call tools");
  });

  it("a format problem is still repaired without tools", async () => {
    const short = wire(trips.awkward, () => [{ url: SEEN[1]!, title: "Skyscanner" }]);
    const broken = { ...short, shapes: short.shapes.map((s, i) => (i === 0 ? { ...s, bases: s.bases.map((b) => ({ ...b, nights: 5 })) } : s)) };
    const { api, sent } = fake([[search, answer(broken)], [answer(short)]]);
    setClaudeApi(api);
    await runAgent("strategist", input(), { mock: false });
    expect(String(sent[1]!.messages[sent[1]!.messages.length - 1]!.content)).toContain("Do not call tools");
  });

  it("fails only when nothing at all could be consulted, and without a third model turn", async () => {
    const { api, sent } = fake([[answer(wire(trips.awkward, () => []))], [answer(wire(trips.awkward, () => []))]]);
    setClaudeApi(api);
    await expect(runAgent("strategist", input(), { mock: false })).rejects.toBeInstanceOf(AgentOutputError);
    expect(sent).toHaveLength(2);
  });
});

describe("strategist: the two ends are real airports", () => {
  const candolim = [{ id: "candolim", name: "Candolim", lat: 15.51, lng: 73.77 }];
  it("Goa: the stored route left through MAO, which is a railway code", () => {
    const t = trips.goaFamily;
    expect(t.shapes.map((s) => s.data.exitAirport)).toEqual(["MAO", "MAO"]);
    expect(AIRPORTS.MAO).toBeUndefined();
    const { draft, problems } = shapesFromWire(wire(t), { pack: null, nights: 4, ledger: ledgerWith(t.shapes.flatMap((s) => s.sources.map((x) => x.url))), now: NOW, noFly: true });
    expect(problems).toEqual([]);
    for (const s of draft!.out.shapes) {
      expect(AIRPORTS[s.data.entryAirport]?.country).toBe("IN");
      expect(AIRPORTS[s.data.exitAirport]?.country).toBe("IN");
    }
    // One base: one airport both ways, the one the model named that is real.
    expect(draft!.out.shapes[0]!.data).toMatchObject({ entryAirport: "GOI", exitAirport: "GOI" });
    // North then south: the way out is the airport nearest Palolem.
    expect(draft!.out.shapes[1]!.data).toMatchObject({ entryAirport: "GOI", exitAirport: "GOI" });
  });
  it("repairs each end from the base it serves and keeps one metro's airports together", () => {
    expect(repairAirports("GOI", "MAO", candolim, null)).toEqual({ entry: "GOI", exit: "GOI", problems: [] });
    expect(repairAirports("MAO", "GOX", candolim, null)).toEqual({ entry: "GOX", exit: "GOX", problems: [] });
    expect(repairAirports("GOI", "GOX", candolim, null)).toEqual({ entry: "GOI", exit: "GOI", problems: [] });
    expect(repairAirports("xx", "JFK", [{ id: "chicago", name: "Chicago", lat: 41.88, lng: -87.63 }], null)).toMatchObject({ problems: [] });
    expect(repairAirports("JFK", "JFK", [{ id: "chicago", name: "Chicago", lat: 41.88, lng: -87.63 }], null).entry).not.toBe("JFK");
    // A real open jaw is left alone.
    expect(repairAirports("HND", "KIX", [{ id: "tokyo", name: "Tokyo", lat: 35.68, lng: 139.65 }, { id: "kyoto", name: "Kyoto", lat: 35.01, lng: 135.77 }], null)).toEqual({ entry: "HND", exit: "KIX", problems: [] });
    // Nowhere near any airport the table knows: the model is asked again.
    expect(repairAirports("ZZZ", "ZZZ", [{ id: "nowhere", name: "Nowhere", lat: -48.9, lng: -123.4 }], null).problems).toHaveLength(2);
  });
});

describe("strategist: a traveler who will not fly", () => {
  it("Goa: no route note presents a flight as the way in, and what was said about the train stays", () => {
    const t = trips.goaFamily;
    const base: Out = { shapes: t.shapes.map((s) => ({ ...s, sources: s.sources.map((x) => ({ ...x, retrievedAt: NOW })) })), recommendedId: t.recommendedId, because: t.because, caution: t.caution };
    const withFlight: Out = { ...base, shapes: base.shapes.map((s, i) => (i === 0 ? { ...s, data: { ...s.data, tradeoffs: { ...s.data.tradeoffs, cons: [...s.data.tradeoffs.cons, "Flying BOM to GOI takes about 1 hour 15 minutes and costs around $80 round trip"] }, seasonNote: `${s.data.seasonNote} Flights into Dabolim are busiest that week.` } } : s)) };
    const out = withoutFlying(withFlight);
    const text = JSON.stringify(out.shapes.map((s) => [s.data.seasonNote, s.data.highlights, s.data.tradeoffs, s.data.bases.map((b) => b.why)]));
    expect(text).not.toMatch(/Flying BOM|Flights into Dabolim/);
    expect(out.shapes[0]!.data.tradeoffs.cons).toEqual(base.shapes[0]!.data.tradeoffs.cons);
    expect(out.shapes[0]!.data.seasonNote).toBe(base.shapes[0]!.data.seasonNote);
    expect(out.shapes[0]!.data.tradeoffs.pros).toContain("Train from CSMT to Madgaon is about 8 hours, with no airport or flight needed");
    expect(out.because).toBe(base.because);
  });
});
