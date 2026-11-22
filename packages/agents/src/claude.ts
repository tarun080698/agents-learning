import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { AGENT_IO, type AgentId, type AgentOutput, type AgentRunResult } from "@trip/protocol";
import { trackToolUsage, createToolUsage, type ToolUsage } from "@trip/tools";
import type { z } from "zod";
import { AgentAbortedError, AgentConfigError, AgentOutputError, AgentRefusalError } from "./errors";
import { agentConfig, type ModelId } from "./meta";

type BetaMessage = Anthropic.Beta.BetaMessage;
type BetaMessageParam = Anthropic.Beta.BetaMessageParam;
type BetaContentBlock = Anthropic.Beta.BetaContentBlock;
type BetaContentBlockParam = Anthropic.Beta.BetaContentBlockParam;
type CreateParams = Anthropic.Beta.MessageCreateParamsNonStreaming;
type ToolUnion = NonNullable<CreateParams["tools"]>[number];

/** The slice of the SDK the agents use, so tests can substitute a fake. */
export interface ClaudeApi {
  create(params: CreateParams, opts: { signal?: AbortSignal }): Promise<BetaMessage>;
  /** Streams one response; `onBlock` fires as each content block completes (used for live progress notes). */
  stream(params: CreateParams, opts: { signal?: AbortSignal }, onBlock: (block: BetaContentBlock) => void, onText?: (snapshot: string) => void): Promise<BetaMessage>;
}

/**
 * The Concierge's first sentence can be shown while the rest of the brief is still being written. The host turns this
 * on (the worker does); with it off, nothing streams and nothing is sent early.
 */
let earlyReply = false;
export function setEarlyReply(on: boolean): void {
  earlyReply = on;
}
/** Marks a progress note that is not a note at all but the reply to show at once. */
export const EARLY_PREFIX = "\u0001reply:";

let api: ClaudeApi | null = null;

export function getClaudeApi(): ClaudeApi {
  if (api) return api;
  if (!(process.env.ANTHROPIC_API_KEY ?? "").trim() && !(process.env.ANTHROPIC_AUTH_TOKEN ?? "").trim()) throw new AgentConfigError("ANTHROPIC_API_KEY is not set (set MOCK_AGENTS=true to run without it)");
  const client = new Anthropic({ maxRetries: 1 });
  api = {
    create: (params, opts) => client.beta.messages.create(params, { signal: opts.signal }),
    stream: async (params, opts, onBlock, onText) => {
      const stream = client.beta.messages.stream(params, { signal: opts.signal });
      stream.on("contentBlock", onBlock);
      if (onText) stream.on("text", (_delta: string, snapshot: string) => onText(snapshot));
      return stream.finalMessage();
    },
  };
  return api;
}

/** Tests inject a fake; pass null to go back to the real client. */
export function setClaudeApi(next: ClaudeApi | null): void {
  api = next;
}

/* ------------------------------------------------------------------ */
/* Usage and cost                                                       */
/* ------------------------------------------------------------------ */

/** USD per million tokens. Cache writes cost 1.25x input; fast mode (Opus) doubles every rate. */
const PRICES: Record<ModelId, { input: number; output: number; cacheRead: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
};
const WEB_SEARCH_USD = 0.01;

export interface UsageMeter {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  searches: number;
  fetches: number;
  requests: number;
  modelUsd: number;
  tools: ToolUsage;
}

export const createMeter = (model: string): UsageMeter => ({ model, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, searches: 0, fetches: 0, requests: 0, modelUsd: 0, tools: createToolUsage() });

export function meterResponse(meter: UsageMeter, requested: ModelId, message: BetaMessage): void {
  const u = message.usage;
  const input = u.input_tokens ?? 0, output = u.output_tokens ?? 0, read = u.cache_read_input_tokens ?? 0, write = u.cache_creation_input_tokens ?? 0;
  const searches = u.server_tool_use?.web_search_requests ?? 0;
  const price = PRICES[requested];
  const factor = u.speed === "fast" ? 2 : 1;
  meter.requests += 1;
  meter.inputTokens += input + write;
  meter.outputTokens += output;
  meter.cacheReadTokens += read;
  meter.cacheWriteTokens += write;
  meter.searches += searches;
  meter.fetches += u.server_tool_use?.web_fetch_requests ?? 0;
  meter.modelUsd += ((input * price.input + write * price.input * 1.25 + read * price.cacheRead + output * price.output) / 1_000_000) * factor + searches * WEB_SEARCH_USD;
  if (message.model) meter.model = message.model;
}

export function meterToUsage(meter: UsageMeter): AgentRunResult["usage"] {
  return {
    model: meter.model, inputTokens: meter.inputTokens, outputTokens: meter.outputTokens, cacheReadTokens: meter.cacheReadTokens,
    searches: meter.searches, apiCalls: meter.tools.calls, usd: Math.round((meter.modelUsd + meter.tools.usd) * 100_000) / 100_000,
  };
}

/* ------------------------------------------------------------------ */
/* Run context                                                          */
/* ------------------------------------------------------------------ */

export interface RunCtx {
  agent: AgentId;
  signal: AbortSignal;
  meter: UsageMeter;
  /** ISO timestamp stamped on sources and prices produced by this run. */
  now: string;
  startedAt: number;
  note: (text: string) => void;
  /** Sends a reply to the traveler before the run has finished (null when the host has not asked for that). */
  early: ((text: string) => void) | null;
}

export function makeRunCtx(agent: AgentId, signal: AbortSignal, onProgress?: (note: string) => void | Promise<void>): RunCtx {
  let last = "";
  return {
    agent, signal, meter: createMeter(agentConfig(agent).model), now: new Date().toISOString(), startedAt: Date.now(),
    note: (text) => {
      const clean = text.replace(/\s+/g, " ").trim().slice(0, 120);
      if (!clean || clean === last || !onProgress) return;
      last = clean;
      try {
        void Promise.resolve(onProgress(clean)).catch(() => {});
      } catch {
        // progress is best effort
      }
    },
    early: earlyReply && onProgress
      ? (text) => {
          try {
            void Promise.resolve(onProgress(`${EARLY_PREFIX}${text.replace(/\s+/g, " ").trim().slice(0, 400)}`)).catch(() => {});
          } catch {
            // an early reply is a nicety
          }
        }
      : null,
  };
}

/** Runs tool calls so their upstream usage lands on this run's meter. */
export function withRunTools<T>(run: RunCtx, fn: () => Promise<T>): Promise<T> {
  return trackToolUsage(run.meter.tools, fn);
}

/* ------------------------------------------------------------------ */
/* Request building                                                     */
/* ------------------------------------------------------------------ */

const FALLBACK_BETA = "server-side-fallback-2026-07-01";

function baseParams(agent: AgentId, system: string, maxTokens: number, format: z.ZodType): Omit<CreateParams, "messages"> {
  const meta = agentConfig(agent);
  const params: Omit<CreateParams, "messages"> = {
    model: meta.model,
    max_tokens: maxTokens,
    // The persona and rules never change between calls, so they are the cached prefix.
    system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
    thinking: meta.thinking === "off" && meta.model === "claude-haiku-5-5" && process.env.AGENT_INTAKE_THINKING !== "on" ? { type: "disabled" } : { type: "adaptive" },
    output_config: { effort: meta.effort, format: betaZodOutputFormat(format) },
  };
  if (meta.fast && meta.model === "claude-opus-5-5" && process.env.AGENT_FAST_MODE !== "off") params.speed = "fast";
  // A policy decline on Opus or Sonnet is retried server-side on the model's default fallback. Haiku has none.
  if (meta.model !== "claude-haiku-5-5" && process.env.AGENT_FALLBACKS !== "off") {
    params.betas = [FALLBACK_BETA];
    params.fallbacks = "default";
  }
  return params;
}

function finalText(message: BetaMessage): string {
  for (let i = message.content.length - 1; i >= 0; i--) {
    const block = message.content[i]!;
    if (block.type === "text" && block.text.trim()) return block.text;
  }
  return "";
}

function checkStop(agent: AgentId, signal: AbortSignal, message: BetaMessage): void {
  if (signal.aborted) throw new AgentAbortedError(agent);
  if (message.stop_reason === "refusal") throw new AgentRefusalError(agent, message.stop_details?.category ?? null);
}

function issuesOf(error: z.ZodError): string {
  return error.issues.slice(0, 12).map((i) => `- ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
}

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string; tools?: boolean; final?: boolean };

/**
 * Thrown by an agent's `toOutput` when the answer can only be put right by using a tool (it cites nothing because it
 * never searched). The repair turn then leaves the tools available instead of forbidding them.
 */
export class NeedsToolsError extends Error {}
/** Thrown by `toOutput` when another turn cannot help: the run ends at once and the agent decides what to do with what it has. */
export class FinalOutputError extends Error {}

/** Parses the model's JSON, applies the wire schema, converts to the protocol shape and validates with AGENT_IO[agent].out. */
function parseOutput<A extends AgentId, W extends z.ZodType>(agent: A, message: BetaMessage, wire: W, toOutput: (data: z.infer<W>) => unknown, partial = false): Parsed<AgentOutput<A>> {
  if (message.stop_reason === "max_tokens") return { ok: false, error: "The answer was cut off before the JSON was complete. Return a shorter, complete JSON object." };
  const text = finalText(message);
  if (!text) return { ok: false, error: "There was no JSON answer in the reply." };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { ok: false, error: `The reply was not valid JSON (${error instanceof Error ? error.message : "parse error"}).` };
  }
  const wired = wire.safeParse(raw);
  if (!wired.success) return { ok: false, error: issuesOf(wired.error) };
  let converted: unknown;
  try {
    converted = toOutput(wired.data);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), tools: error instanceof NeedsToolsError, final: error instanceof FinalOutputError };
  }
  // A step inside an agent's run (its answer is not the agent's output yet) is checked by its own wire schema only.
  if (partial) return { ok: true, value: converted as AgentOutput<A> };
  const out = AGENT_IO[agent].out.safeParse(converted);
  if (!out.success) return { ok: false, error: issuesOf(out.error) };
  return { ok: true, value: out.data as AgentOutput<A> };
}

const REPAIR = (error: string) => `Your answer failed validation:\n${error}\n\nReturn the complete corrected JSON object now, with nothing else.`;

/** A user turn: an optional stable block (cached, e.g. a destination pack) followed by the task context as JSON. */
export function userContent(context: unknown, stable?: { label: string; data: unknown }): BetaContentBlockParam[] {
  const blocks: BetaContentBlockParam[] = [];
  if (stable) blocks.push({ type: "text", text: `<${stable.label}>\n${JSON.stringify(stable.data)}\n</${stable.label}>`, cache_control: { type: "ephemeral" } });
  blocks.push({ type: "text", text: `<input>\n${JSON.stringify(context)}\n</input>` });
  return blocks;
}

/* ------------------------------------------------------------------ */
/* structuredCall: one request, typed output, one repair turn           */
/* ------------------------------------------------------------------ */

export interface StructuredCallOptions<A extends AgentId, W extends z.ZodType> {
  agent: A;
  run: RunCtx;
  system: string;
  content: BetaContentBlockParam[];
  /** The schema the model fills (kept simple for structured outputs). */
  wire: W;
  /** Maps the wire shape to AGENT_IO[agent].out. Throwing an Error here triggers the repair turn with its message. */
  toOutput: (data: z.infer<W>) => unknown;
  maxTokens?: number;
  /** When given, the first attempt is streamed and this sees the text so far (the JSON as it is being written). */
  onText?: (snapshot: string) => void;
  /** A step inside a longer run: `toOutput` returns that step's own result, which is not held to the agent's output contract. */
  partial?: boolean;
}

export async function structuredCall<A extends AgentId, W extends z.ZodType>(o: StructuredCallOptions<A, W>): Promise<AgentOutput<A>> {
  const claude = getClaudeApi();
  const meta = agentConfig(o.agent);
  const base = baseParams(o.agent, o.system, o.maxTokens ?? 16_000, o.wire);
  const messages: BetaMessageParam[] = [{ role: "user", content: o.content }];

  for (let attempt = 0; attempt < 2; attempt++) {
    if (o.run.signal.aborted) throw new AgentAbortedError(o.agent);
    const message = o.onText && attempt === 0
      ? await claude.stream({ ...base, messages: [...messages] }, { signal: o.run.signal }, () => {}, o.onText)
      : await claude.create({ ...base, messages: [...messages] }, { signal: o.run.signal });
    meterResponse(o.run.meter, meta.model, message);
    checkStop(o.agent, o.run.signal, message);
    const parsed = parseOutput(o.agent, message, o.wire, o.toOutput, o.partial);
    if (parsed.ok) return parsed.value;
    if (attempt === 1) throw new AgentOutputError(o.agent, parsed.error.slice(0, 600));
    o.run.note("fixing the format of the answer");
    messages.push({ role: "assistant", content: message.content as BetaContentBlockParam[] }, { role: "user", content: REPAIR(parsed.error) });
  }
  throw new AgentOutputError(o.agent, "no valid answer");
}

/* ------------------------------------------------------------------ */
/* agentLoop: tool-using research with a typed final answer             */
/* ------------------------------------------------------------------ */

export interface LocalTool {
  name: string;
  description: string;
  /** JSON Schema for the input; sent with strict: true, so every property is required and additionalProperties is false. */
  inputSchema: { type: "object"; properties: Record<string, unknown>; required: string[]; additionalProperties: false };
  run: (input: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;
  /** Short human phrase for the crew bar, e.g. "searching stays near An Hoi". */
  note?: (input: Record<string, unknown>) => string;
}

export interface AgentLoopOptions<A extends AgentId, W extends z.ZodType> extends StructuredCallOptions<A, W> {
  tools: LocalTool[];
  /** Model turns before the loop tells the model to answer (default 6). */
  maxTurns?: number;
  /** After this much wall time the next tool round is the last (default 55% of the agent's timeout). */
  softDeadlineMs?: number;
  /** Receives every URL seen in web search and fetch results, as they arrive. */
  onUrls?: (urls: string[]) => void;
  /** Caps for the server web tools in this run (defaults to the agent's AGENT_META caps). */
  web?: { searches: number; fetches: number };
}

/** Haiku takes the basic web tool versions; Sonnet and Opus take the newer ones with built-in result filtering. */
function serverTools(model: ModelId, searches: number, fetches: number): ToolUnion[] {
  const basic = model === "claude-haiku-5-5";
  const tools: ToolUnion[] = [];
  if (searches > 0) tools.push({ type: basic ? "web_search_20250305" : "web_search_20260209", name: "web_search", max_uses: searches } as ToolUnion);
  if (fetches > 0) tools.push({ type: basic ? "web_fetch_20250910" : "web_fetch_20260209", name: "web_fetch", max_uses: fetches, max_content_tokens: 6_000 } as ToolUnion);
  return tools;
}

/** Pulls result URLs out of server-tool result blocks (web_search_tool_result, web_fetch_tool_result). */
export function urlsIn(content: BetaContentBlock[]): string[] {
  const urls: string[] = [];
  const walk = (value: unknown, depth: number): void => {
    if (!value || typeof value !== "object" || depth > 6) return;
    if (Array.isArray(value)) return value.forEach((v) => walk(v, depth + 1));
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (key === "url" && typeof v === "string" && /^https?:\/\//.test(v)) urls.push(v);
      else if (key !== "encrypted_content" && key !== "data") walk(v, depth + 1);
    }
  };
  for (const block of content) if (block.type === "web_search_tool_result" || block.type === "web_fetch_tool_result") walk(block.content, 0);
  return urls;
}

function noteForServerTool(block: BetaContentBlock): string | null {
  if (block.type !== "server_tool_use") return null;
  const input = (block.input ?? {}) as Record<string, unknown>;
  if (block.name === "web_search" && typeof input.query === "string") return `searching the web: ${input.query}`;
  if (block.name === "web_fetch" && typeof input.url === "string") {
    try {
      return `reading ${new URL(input.url).hostname.replace(/^www\./, "")}`;
    } catch {
      return "reading a page";
    }
  }
  return null;
}

export async function agentLoop<A extends AgentId, W extends z.ZodType>(o: AgentLoopOptions<A, W>): Promise<AgentOutput<A>> {
  const claude = getClaudeApi();
  const meta = agentConfig(o.agent);
  const maxTurns = o.maxTurns ?? 6;
  const softDeadline = o.softDeadlineMs ?? meta.timeoutMs * 0.55;
  const byName = new Map(o.tools.map((t) => [t.name, t]));
  const tools: ToolUnion[] = [
    ...serverTools(meta.model, o.web?.searches ?? meta.maxSearches, o.web?.fetches ?? meta.maxFetches),
    ...o.tools.map((t): ToolUnion => ({ name: t.name, description: t.description, input_schema: t.inputSchema, strict: true })),
  ];
  const base = { ...baseParams(o.agent, o.system, o.maxTokens ?? 16_000, o.wire), tools, cache_control: { type: "ephemeral" as const } };
  const messages: BetaMessageParam[] = [{ role: "user", content: o.content }];
  let repaired = false;
  let toolRounds = 0;

  for (let step = 0; step < maxTurns + 6; step++) {
    if (o.run.signal.aborted) throw new AgentAbortedError(o.agent);
    const message = await claude.stream({ ...base, messages: [...messages] }, { signal: o.run.signal }, (block) => {
      const note = noteForServerTool(block);
      if (note) o.run.note(note);
    });
    meterResponse(o.run.meter, meta.model, message);
    checkStop(o.agent, o.run.signal, message);
    const urls = urlsIn(message.content);
    if (urls.length) o.onUrls?.(urls);
    messages.push({ role: "assistant", content: message.content as BetaContentBlockParam[] });

    // A long server-tool turn can pause; sending the turn back resumes it.
    if (message.stop_reason === "pause_turn") continue;

    const uses = message.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    if (message.stop_reason === "tool_use" && uses.length > 0) {
      toolRounds += 1;
      const results = await withRunTools(o.run, () => Promise.all(uses.map(async (use): Promise<Anthropic.Beta.BetaToolResultBlockParam> => {
        const tool = byName.get(use.name);
        const input = (use.input ?? {}) as Record<string, unknown>;
        if (!tool) return { type: "tool_result", tool_use_id: use.id, is_error: true, content: `Unknown tool ${use.name}` };
        if (tool.note) o.run.note(tool.note(input));
        try {
          const value = await tool.run(input, o.run.signal);
          return { type: "tool_result", tool_use_id: use.id, content: JSON.stringify(value) };
        } catch (error) {
          if (o.run.signal.aborted) throw new AgentAbortedError(o.agent);
          return { type: "tool_result", tool_use_id: use.id, is_error: true, content: error instanceof Error ? error.message.slice(0, 300) : "tool failed" };
        }
      })));
      const content: BetaContentBlockParam[] = [...results];
      // A call made from inside code execution must be answered with tool results only.
      const direct = uses.every((u) => !u.caller || u.caller.type === "direct");
      if (direct && (toolRounds >= maxTurns - 1 || Date.now() - o.run.startedAt > softDeadline)) {
        content.push({ type: "text", text: "Time is nearly up. Do not call any more tools. Give your final JSON answer now, using what you have." });
      }
      messages.push({ role: "user", content });
      continue;
    }

    const parsed = parseOutput(o.agent, message, o.wire, o.toOutput);
    if (parsed.ok) return parsed.value;
    if (repaired || parsed.final) throw new AgentOutputError(o.agent, parsed.error.slice(0, 600));
    repaired = true;
    if (process.env.AGENT_DEBUG) console.error(`[${o.agent}] repair: ${parsed.error.slice(0, 500)}`);
    o.run.note(parsed.tools ? "looking it up before answering" : "fixing the format of the answer");
    // An answer that failed for want of research gets its tools back for one round; any other repair is format only.
    messages.push({ role: "user", content: parsed.tools ? `Your answer failed validation:\n${parsed.error}` : `${REPAIR(parsed.error)} Do not call tools.` });
  }
  throw new AgentOutputError(o.agent, "no final answer within the turn limit");
}

/* ------------------------------------------------------------------ */
/* plainStructuredCall: one typed request outside the agent registry    */
/* ------------------------------------------------------------------ */

export interface PlainCallOptions<W extends z.ZodType> {
  model: ModelId;
  effort: "low" | "medium" | "high";
  system: string;
  content: BetaContentBlockParam[];
  schema: W;
  maxTokens?: number;
  signal?: AbortSignal;
}

/**
 * The same client, request shape, metering and repair turn as `structuredCall`, for callers that are not one of the
 * trip agents (the eval judge). Returns the parsed value with what the call cost.
 */
export async function plainStructuredCall<W extends z.ZodType>(o: PlainCallOptions<W>): Promise<{ value: z.infer<W>; usage: AgentRunResult["usage"] }> {
  const claude = getClaudeApi();
  const meter = createMeter(o.model);
  const signal = o.signal ?? new AbortController().signal;
  const base: Omit<CreateParams, "messages"> = {
    model: o.model,
    max_tokens: o.maxTokens ?? 16_000,
    system: [{ type: "text", text: o.system, cache_control: { type: "ephemeral" } }],
    thinking: { type: "adaptive" },
    output_config: { effort: o.effort, format: betaZodOutputFormat(o.schema) },
  };
  const messages: BetaMessageParam[] = [{ role: "user", content: o.content }];
  let lastError = "no valid answer";
  for (let attempt = 0; attempt < 2; attempt++) {
    const message = await claude.create({ ...base, messages: [...messages] }, { signal });
    meterResponse(meter, o.model, message);
    if (message.stop_reason === "refusal") throw new Error("the model declined the request");
    const text = message.stop_reason === "max_tokens" ? "" : finalText(message);
    let parsed: ReturnType<W["safeParse"]> | null = null;
    try {
      parsed = o.schema.safeParse(JSON.parse(text)) as ReturnType<W["safeParse"]>;
    } catch (error) {
      lastError = message.stop_reason === "max_tokens" ? "The answer was cut off. Return a shorter, complete JSON object." : `The reply was not valid JSON (${error instanceof Error ? error.message : "parse error"}).`;
    }
    if (parsed?.success) return { value: parsed.data as z.infer<W>, usage: meterToUsage(meter) };
    if (parsed && !parsed.success) lastError = issuesOf(parsed.error);
    messages.push({ role: "assistant", content: message.content as BetaContentBlockParam[] }, { role: "user", content: REPAIR(lastError) });
  }
  throw new Error(`structured call failed: ${lastError.slice(0, 400)}`);
}

/**
 * One request that asks for a single token: opens the authenticated connection the agents will use and warms the
 * route to the model. Costs a fraction of a cent on Haiku.
 */
export async function warmModel(model: ModelId): Promise<void> {
  try {
    await getClaudeApi().create({ model, max_tokens: 1, messages: [{ role: "user", content: "ok" }] }, { signal: AbortSignal.timeout(8_000) });
  } catch {
    // only a warm-up
  }
}
