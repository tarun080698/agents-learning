import { beforeEach, describe, expect, it, vi } from "vitest";

const create = vi.fn();
const stream = vi.fn();
const constructed: unknown[] = [];

vi.mock("@anthropic-ai/sdk", () => ({
  default: class FakeAnthropic {
    beta = { messages: { create, stream } };
    constructor(options: unknown) {
      constructed.push(options);
    }
  },
}));

const { runAgent, AgentOutputError, AgentRefusalError, AgentTimeoutError, isRetryable } = await import("../src/index");
const { setClaudeApi, urlsIn } = await import("../src/claude");
const { AGENT_META } = await import("../src/meta");

type Block = Record<string, unknown>;
function message(content: Block[], extra: Record<string, unknown> = {}) {
  return {
    id: "msg_1", type: "message", role: "assistant", model: "claude-haiku-5-5", content, stop_reason: "end_turn", stop_sequence: null, stop_details: null,
    usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, server_tool_use: null, speed: "standard" },
    ...extra,
  };
}
const text = (value: unknown): Block => ({ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) });

const INTAKE_OK = {
  // The compact wire: short keys, nothing code can derive (title, whether the party or the budget was stated).
  dest: "Vietnam", country: "Vietnam", destAirport: "SGN", city: "New York", airport: "JFK", start: "", end: "", hint: "", nights: 4,
  adults: 1, kids: 0, level: "mid", cap: 0, pace: "unknown", interests: [], diet: [], access: [], avoid: [], must: [], passport: "", ack: "Vietnam in four nights, lovely. I'm sketching a few routes now.",
};
const INTAKE_INPUT = { prompt: "Plan a trip for me to Vietnam, 4 nights and 5 days.", today: "2026-11-21", memories: [] };

beforeEach(async () => {
  (await import("../src/meta")).setAgentOverrides({});
  create.mockReset();
  stream.mockReset();
  constructed.length = 0;
  setClaudeApi(null);
  process.env.ANTHROPIC_API_KEY = "test-key";
});

describe("structuredCall", () => {
  it("sends the persona as a cached system block with effort, adaptive thinking and a JSON schema, and maps the answer to the protocol shape", async () => {
    create.mockResolvedValueOnce(message([{ type: "thinking", thinking: "", signature: "s" }, text(INTAKE_OK)]));
    const result = await runAgent("intake", INTAKE_INPUT, { mock: false });

    expect(create).toHaveBeenCalledTimes(1);
    const [params, options] = create.mock.calls[0]!;
    expect(params.model).toBe("claude-haiku-5-5");
    // Intake gates the first reply: Haiku at low effort, thinking off. Every other agent uses adaptive thinking.
    expect(params.thinking).toEqual({ type: "disabled" });
    expect(params.output_config.effort).toBe("low");
    expect(params.output_config.format.type).toBe("json_schema");
    expect(params.output_config.format.schema.additionalProperties).toBe(false);
    expect(params.system[0].cache_control).toEqual({ type: "ephemeral" });
    expect(params.system[0].text).toContain("Intake Analyst");
    expect(params.tool_choice).toBeUndefined();
    expect(params.speed).toBeUndefined();
    expect(params.fallbacks).toBeUndefined();
    expect(JSON.stringify(params.messages)).toContain("4 nights and 5 days");
    expect(options.signal).toBeInstanceOf(AbortSignal);

    expect(result.output).toMatchObject({
      blockers: ["dates"], title: "Vietnam · 4 nights",
      assumptions: [{ field: "travelers", label: "Solo", source: "stated" }, { field: "origin", label: "From JFK", source: "memory" }, { field: "budget", label: "Mid budget", source: "default" }],
      briefPatch: { destination: { query: "Vietnam", country: "Vietnam", packId: "vietnam" }, origin: { city: "New York", airport: "JFK" }, nights: 4, travelers: { adults: 1, children: 0 }, budget: { level: "mid", cap: 2000 } },
    });
    expect(result.usage).toEqual({ model: "claude-haiku-5-5", inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, searches: 0, apiCalls: 0, usd: 0.0002 });
  });

  it("makes one repair turn carrying the validation error, then succeeds", async () => {
    const bad = { ...INTAKE_OK, level: "lavish", pace: "leisurely" };
    create.mockResolvedValueOnce(message([{ type: "thinking", thinking: "", signature: "sig-1" }, text(bad)])).mockResolvedValueOnce(message([text(INTAKE_OK)]));
    const notes: string[] = [];
    const result = await runAgent("intake", INTAKE_INPUT, { mock: false, onProgress: (n) => void notes.push(n) });

    expect(create).toHaveBeenCalledTimes(2);
    const repair = create.mock.calls[1]![0].messages;
    expect(repair).toHaveLength(3);
    expect(repair[1].role).toBe("assistant");
    expect(repair[1].content[0]).toEqual({ type: "thinking", thinking: "", signature: "sig-1" });
    expect(repair[2].role).toBe("user");
    expect(repair[2].content).toContain("failed validation");
    expect(repair[2].content).toContain("level");
    expect(repair[2].content).toContain("pace");
    expect((result.output as { blockers: string[] }).blockers).toEqual(["dates"]);
    expect(result.usage.inputTokens).toBe(2000);
    expect(notes).toContain("fixing the format of the answer");
  });

  it("repairs a reply that is not JSON or was cut off, and gives up after one repair", async () => {
    create.mockResolvedValueOnce(message([text("Sure! Here is the brief:")])).mockResolvedValueOnce(message([text(INTAKE_OK)]));
    await expect(runAgent("intake", INTAKE_INPUT, { mock: false })).resolves.toBeDefined();
    expect(create.mock.calls[1]![0].messages[2].content).toContain("not valid JSON");

    create.mockReset();
    create.mockResolvedValue(message([text('{"destination": "Viet')], { stop_reason: "max_tokens" }));
    const error = await runAgent("intake", INTAKE_INPUT, { mock: false }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AgentOutputError);
    expect(isRetryable(error)).toBe(true);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("throws a typed, non-retryable error on a refusal", async () => {
    create.mockResolvedValueOnce(message([], { stop_reason: "refusal", stop_details: { type: "refusal", category: "general_harms" } }));
    const error = await runAgent("intake", INTAKE_INPUT, { mock: false }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AgentRefusalError);
    expect(error).toMatchObject({ retryable: false, category: "general_harms" });
    expect(isRetryable(error)).toBe(false);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("applies a Sonnet override with the server-side fallback and no fast mode, and classifies API errors", async () => {
    (await import("../src/meta")).setAgentOverrides({ concierge: { model: "claude-sonnet-5-5" } });
    create.mockResolvedValueOnce(message([text({ reply: "Done.", actions: [{ type: "undo", slotId: "", optionId: "", cardId: "", text: "", dayIndex: -1, choice: "", accept: false, answers: [], briefPatch: { destination: "", startDate: "", endDate: "", nights: -1, adults: -1, children: -1, budgetLevel: "unchanged", budgetCapUsd: -1, pace: "unchanged", originCity: "", originAirport: "", addInterests: [], addAvoid: [], addMustDo: [], addDietary: [] } }] })], { model: "claude-sonnet-5-5", usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 500, cache_creation_input_tokens: 0, server_tool_use: null, speed: "standard" } }));
    const brief = (await import("@trip/protocol")).Brief.parse({});
    const result = await runAgent("concierge", { message: "undo that", brief, slots: [], visibleCards: [], today: "2026-11-21" }, { mock: false });
    const params = create.mock.calls[0]![0];
    expect(params.model).toBe("claude-sonnet-5-5");
    expect(params.speed).toBeUndefined(); // fast mode exists on Opus only
    expect(params.thinking).toEqual({ type: "adaptive" });
    expect(params.betas).toEqual(["server-side-fallback-2026-07-01"]);
    expect(params.fallbacks).toBe("default");
    expect(params.output_config.effort).toBe("low");
    expect(result.output).toEqual({ reply: "Done.", actions: [{ type: "undo" }] });
    // fast mode doubles the rate: (1000*4 + 500*0.2 + 100*20) / 1e6 * 2
    expect(result.usage.usd).toBeCloseTo(0.00305, 5);
    expect(result.usage.cacheReadTokens).toBe(500);

    expect(isRetryable(Object.assign(new Error("rate limited"), { status: 429 }))).toBe(true);
    expect(isRetryable(Object.assign(new Error("overloaded"), { status: 529 }))).toBe(true);
    expect(isRetryable(Object.assign(new Error("bad request"), { status: 400 }))).toBe(false);
    expect(isRetryable(Object.assign(new Error("unauthorized"), { status: 401 }))).toBe(false);
  });

  it("enforces the agent's hard timeout", async () => {
    const original = AGENT_META.intake.timeoutMs;
    AGENT_META.intake.timeoutMs = 30;
    try {
      create.mockImplementationOnce((_params: unknown, options: { signal: AbortSignal }) => new Promise((_, reject) => options.signal.addEventListener("abort", () => reject(new Error("Request was aborted.")))));
      const error = await runAgent("intake", INTAKE_INPUT, { mock: false }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AgentTimeoutError);
      expect(isRetryable(error)).toBe(true);
    } finally {
      AGENT_META.intake.timeoutMs = original;
    }
  });
});

describe("agentLoop", () => {
  function fakeStream(msg: unknown, blocks: Block[] = []) {
    const handlers: ((block: Block) => void)[] = [];
    return {
      on: (_event: string, cb: (block: Block) => void) => void handlers.push(cb),
      finalMessage: async () => {
        for (const b of blocks) for (const h of handlers) h(b);
        return msg;
      },
    };
  }

  it("runs parallel tool calls concurrently, returns all results in one user message, resumes pause_turn and keeps only consulted sources", async () => {
    (await import("../src/meta")).setAgentOverrides({ flight_scout: { model: "claude-sonnet-5-5" } });
    const search: Block = { type: "server_tool_use", id: "srv_1", name: "web_search", input: { query: "JFK to Da Nang flights February 2027" } };
    const results: Block = { type: "web_search_tool_result", tool_use_id: "srv_1", content: [{ type: "web_search_result", url: "https://www.example-fares.com/jfk-dad", title: "JFK to DAD", encrypted_content: "x" }] };
    const paused = message([search], { stop_reason: "pause_turn", model: "claude-sonnet-5-5", usage: { input_tokens: 5000, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, server_tool_use: { web_search_requests: 1, web_fetch_requests: 0 }, speed: "standard" } });
    const toolTurn = message([results, { type: "tool_use", id: "tu_1", name: "fx_rate", input: { from: "USD", to: "USD" }, caller: { type: "direct" } }, { type: "tool_use", id: "tu_2", name: "fx_rate", input: { from: "EUR", to: "EUR" }, caller: { type: "direct" } }], { stop_reason: "tool_use", model: "claude-sonnet-5-5" });
    // Lands on the trip's first day and leaves on its last, with times that add up across the 12-hour difference.
    const leg = { mode: "flight", fromStation: "", toStation: "", via: ["ICN"], departLocal: "2027-02-21T00:50", arriveLocal: "2027-02-22T10:40", durationHours: 21.8, airline: "Korean Air" };
    const back = { mode: "flight", fromStation: "", toStation: "", via: ["ICN"], departLocal: "2027-02-26T12:00", arriveLocal: "2027-02-26T20:40", durationHours: 20.7, airline: "Korean Air" };
    const final = message([text({
      originAirport: "JFK", candidates: [
        { title: "1 stop via Seoul", summary: "1 stop via ICN · about 22 h · typical fare", outbound: leg, inbound: back, priceTotalUsd: 1120, baggageNote: "", frequencyNote: "", sources: [{ url: "https://www.example-fares.com/jfk-dad/", title: "JFK to DAD" }] },
        { title: "Invented", summary: "made up", outbound: leg, inbound: back, priceTotalUsd: 900, baggageNote: "", frequencyNote: "", sources: [{ url: "https://never-seen.example.org/fare", title: "From memory" }] },
      ],
    })], { model: "claude-sonnet-5-5" });
    stream.mockReturnValueOnce(fakeStream(paused, [search])).mockReturnValueOnce(fakeStream(toolTurn)).mockReturnValueOnce(fakeStream(final)).mockReturnValueOnce(fakeStream(final)); // one usable itinerary is not a choice: the scout is asked once for alternatives and may answer that there are none

    const notes: string[] = [];
    const brief = (await import("@trip/protocol")).Brief.parse({ origin: { city: "New York", airport: "JFK" }, dates: { start: "2027-02-22", end: "2027-02-26" }, nights: 4 });
    const route = { kind: "route", name: "Central", bases: [{ id: "hoi-an", name: "Hoi An", nights: 4, lat: 15.88, lng: 108.33, why: "" }], entryAirport: "DAD", exitAirport: "DAD", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} };
    const result = await runAgent("flight_scout", { brief, route, constraints: [] }, { mock: false, onProgress: (n) => void notes.push(n) });

    expect(stream).toHaveBeenCalledTimes(4);
    const first = stream.mock.calls[0]![0];
    expect(first.model).toBe("claude-sonnet-5-5");
    expect(first.tools.map((t: { name: string }) => t.name)).toEqual(["web_search", "web_fetch", "fx_rate"]);
    expect(first.tools[0]).toMatchObject({ type: "web_search_20260209", max_uses: 6 });
    expect(first.tools[2]).toMatchObject({ strict: true, input_schema: { additionalProperties: false, required: ["from", "to"] } });
    expect(first.tool_choice).toBeUndefined();
    expect(first.fallbacks).toBe("default");

    // pause_turn: the paused assistant turn is sent straight back.
    const second = stream.mock.calls[1]![0].messages;
    expect(second).toHaveLength(2);
    expect(second[1]).toMatchObject({ role: "assistant", content: [{ type: "server_tool_use" }] });

    // Both tool results travel in a single user message.
    const third = stream.mock.calls[2]![0].messages;
    expect(third).toHaveLength(4);
    expect(third[3].role).toBe("user");
    expect(third[3].content.map((b: Block) => [b.type, b.tool_use_id])).toEqual([["tool_result", "tu_1"], ["tool_result", "tu_2"]]);
    expect(JSON.parse(third[3].content[0].content)).toMatchObject({ from: "USD", to: "USD", rate: 1 });

    const out = result.output as { candidates: { id: string; data: { price: unknown; outbound: { from: string; to: string; stops: number; departLocal: string | null } }; sources: { url: string; retrievedAt: string }[] }[] };
    expect(out.candidates).toHaveLength(1);
    expect(out.candidates[0]!.id).toBe("flight-jfk-dad-icn-korean-air");
    expect(out.candidates[0]!.data.price).toMatchObject({ amount: 1120, basis: "total", freshness: "estimate" });
    expect(out.candidates[0]!.data.outbound).toMatchObject({ from: "JFK", to: "DAD", stops: 1, via: ["ICN"], departLocal: "2027-02-21T00:50", arriveLocal: "2027-02-22T10:40", durationHours: 21.8, airline: "Korean Air" });
    // The card line is written in code: short, and always in step with the data.
    expect((out.candidates[0]!.data as unknown as { summary: string }).summary).toBe("1 stop via ICN · Korean Air");
    expect(out.candidates[0]!.sources[0]!.url).toBe("https://www.example-fares.com/jfk-dad/");
    expect(Date.parse(out.candidates[0]!.sources[0]!.retrievedAt)).toBeGreaterThan(Date.now() - 60_000);
    expect(result.usage.searches).toBe(1);
    expect(notes).toContain("searching the web: JFK to Da Nang flights February 2027");
    expect(notes).toContain("converting USD to USD");
  });

  it("collects URLs only from web result blocks", () => {
    const urls = urlsIn([
      { type: "web_search_tool_result", tool_use_id: "a", content: [{ type: "web_search_result", url: "https://a.example.org/x", title: "A", encrypted_content: "..." }] },
      { type: "web_fetch_tool_result", tool_use_id: "b", content: { type: "web_fetch_result", url: "https://b.example.org/y", content: { type: "document" } } },
      { type: "text", text: "see https://c.example.org" },
    ] as never);
    expect(urls).toEqual(["https://a.example.org/x", "https://b.example.org/y"]);
  });
});
