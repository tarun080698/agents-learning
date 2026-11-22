import type { AgentInput, AgentOutput, DestinationPack, RouteData, Source } from "@trip/protocol";
import { AIRPORTS, airWording, distanceKm, nearestAirport, sameMetro, travelWish } from "@trip/knowledge";
import { places } from "@trip/tools";
import { z } from "zod";
import { FinalOutputError, NeedsToolsError, agentLoop, structuredCall, userContent, withRunTools, type RunCtx } from "../claude";
import { AgentOutputError } from "../errors";
import { monthName, monthOf } from "../shared/dates";
import { resolvePack, sourcesForBase } from "../shared/pack";
import { slug } from "../shared/text";
import { climateTool } from "../shared/tools";
import { SourceLedger, WireSource, WireTags, toTraitTags } from "../shared/wire";
import { SYSTEM_NO_PACK, SYSTEM_WITH_PACK } from "./prompt";

const WireShape = z.object({
  id: z.string(), name: z.string(), title: z.string(),
  bases: z.array(z.object({ id: z.string(), name: z.string(), nights: z.number(), lat: z.number(), lng: z.number(), why: z.string() })),
  entryAirport: z.string(), exitAirport: z.string(), seasonNote: z.string(), highlights: z.array(z.string()), pros: z.array(z.string()), cons: z.array(z.string()),
  traitTags: WireTags, sources: z.array(WireSource),
});
const Wire = z.object({
  shapes: z.array(WireShape), recommendedId: z.string(), because: z.string(),
  caution: z.string().describe('"" when the request is comfortable. Otherwise one or two plain sentences on why it is a stretch and what the workable alternative is.'),
});
type Shape = AgentOutput<"strategist">["shapes"][number];
type Out = AgentOutput<"strategist">;
type Pt = { lat: number; lng: number };

/**
 * The two ends of a route as real airports. A code the table does not know ("MAO" is Madgaon's railway code), or one
 * far from the base it should serve, becomes the nearest known airport to that base (the pack's own, when there is a
 * pack). A trip that starts and ends in the same place comes and goes through one airport, not two of the same city.
 */
export function repairAirports(entryRaw: string, exitRaw: string, bases: (Pt & { id: string; name: string })[], pack: DestinationPack | null): { entry: string; exit: string; problems: string[] } {
  const first = bases[0], last = bases[bases.length - 1];
  const located = (b: Pt | undefined): b is Pt => !!b && !(b.lat === 0 && b.lng === 0);
  const ok = (code: string, b: Pt | undefined): boolean => {
    if (!/^[A-Z]{3}$/.test(code)) return false;
    if (pack && pack.airports.length && !pack.airports.some((a) => a.iata === code)) return false;
    const ap = pack?.airports.find((a) => a.iata === code) ?? AIRPORTS[code];
    return !!ap && (!located(b) || distanceKm(ap, b) <= 450);
  };
  const nearest = (b: (Pt & { id: string }) | undefined): string | null => {
    if (!b) return null;
    const own = pack?.bases.find((x) => x.id === b.id)?.nearestAirport;
    if (own && (!pack || pack.airports.some((a) => a.iata === own))) return own;
    if (pack && pack.airports.length) return located(b) ? [...pack.airports].sort((x, y) => distanceKm(x, b) - distanceKm(y, b))[0]?.iata ?? null : null;
    return located(b) ? nearestAirport(b, 300)?.iata ?? null : null;
  };
  let entry = entryRaw.trim().toUpperCase(), exit = exitRaw.trim().toUpperCase();
  const entryOk = ok(entry, first), exitOk = ok(exit, last);
  const problems: string[] = [];
  if (!entryOk) entry = nearest(first) ?? (exitOk && bases.length === 1 ? exit : entry);
  if (!exitOk) exit = nearest(last) ?? (entryOk && bases.length === 1 ? entry : exit);
  if (!ok(entry, first)) problems.push(`arrival airport "${entryRaw}" is not a known IATA airport serving ${first?.name ?? "the first base"}`);
  if (!ok(exit, last)) problems.push(`departure airport "${exitRaw}" is not a known IATA airport serving ${last?.name ?? "the last base"}`);
  // One place in and out: one airport. Two airports of one city are one choice too, and the model's own valid one is kept.
  const samePlace = bases.length === 1 || (located(first) && located(last) && distanceKm(first, last) <= 60);
  if (problems.length === 0 && entry !== exit && (samePlace || sameMetro(entry, exit))) {
    if (!entryOk && exitOk) entry = exit;
    else if (samePlace || !exitOk) exit = entry;
  }
  return { entry, exit, problems };
}

/** A sentence that presents flying as the way in has no place on the route of a traveler who will not fly. */
const noAir = (text: string): string => {
  const bad = new Set(airWording(text));
  if (bad.size === 0) return text;
  const kept = text.split(/(?<=[.!?;])\s+/).filter((x) => !bad.has(x.trim()) && airWording(x).length === 0);
  return kept.join(" ").trim();
};
export function withoutFlying(out: Out): Out {
  const list = (items: string[]) => items.filter((x) => airWording(x).length === 0);
  return {
    ...out, because: noAir(out.because) || out.because, caution: out.caution ? noAir(out.caution) || null : out.caution,
    shapes: out.shapes.map((s) => ({ ...s, data: { ...s.data, seasonNote: noAir(s.data.seasonNote), highlights: list(s.data.highlights), tradeoffs: { pros: list(s.data.tradeoffs.pros), cons: list(s.data.tradeoffs.cons) }, bases: s.data.bases.map((b) => ({ ...b, why: noAir(b.why) })) } })),
  };
}

export interface ShapeCtx { pack: DestinationPack | null; nights: number; ledger: SourceLedger; now: string; noFly: boolean }
/** What `shapesFromWire` could build when the only thing missing is a page to cite for some shapes. */
export interface Draft { out: Out; ungrounded: string[] }

/**
 * The model's shapes as route options. Structure problems (nights, bases) are returned as `problems` for a repair
 * turn. Sources are repaired, not policed: a shape that cites a page this run never saw stands on the pages the run
 * did consult that fit it best (or the pack's). Only a run that consulted nothing leaves a shape `ungrounded`.
 */
export function shapesFromWire(w: z.infer<typeof Wire>, c: ShapeCtx): { draft: Draft | null; problems: string[] } {
  const { pack, nights, ledger } = c;
  const problems: string[] = [];
  const shapes: Shape[] = [];
  const ungrounded: string[] = [];
  for (const s of w.shapes.slice(0, 3)) {
    const bases = s.bases.map((b) => {
      const known = pack?.bases.find((pb) => pb.id === b.id || slug(pb.name) === slug(b.name));
      if (pack && !known) problems.push(`shape "${s.name}": base "${b.name}" is not in the destination pack`);
      return { id: known?.id ?? (slug(b.id || b.name) || slug(b.name)), name: known?.name ?? b.name.trim(), nights: Math.round(b.nights), lat: known?.lat ?? b.lat, lng: known?.lng ?? b.lng, why: b.why.trim() };
    });
    const total = bases.reduce((n, b) => n + b.nights, 0);
    if (total !== nights) problems.push(`shape "${s.name}": nights add up to ${total}, must be ${nights}`);
    if (bases.some((b) => b.nights < 1)) problems.push(`shape "${s.name}": every base needs at least 1 night`);
    if (new Set(bases.map((b) => b.id)).size !== bases.length) problems.push(`shape "${s.name}": a base appears twice`);
    const ends = repairAirports(s.entryAirport, s.exitAirport, bases, pack);
    for (const p of ends.problems) problems.push(`shape "${s.name}": ${p}; give the IATA code of the airport that serves it (an airport, even when the traveler goes by train)`);
    let sources: Source[] = ledger.stamp(s.sources);
    if (sources.length === 0 && pack) sources = [...bases.flatMap((b) => sourcesForBase(pack, b.id, 1)), pack.sources[0]!].filter((x, i, all) => all.findIndex((y) => y.url === x.url) === i).map((x) => ({ ...x, retrievedAt: c.now }));
    // A shape the model did not cite (or cited from memory) stands on the pages this run consulted, best fit first.
    if (sources.length === 0) sources = ledger.matching([s.name, ...bases.map((b) => b.name)], 2);
    const data: RouteData = {
      kind: "route", name: s.name.trim(), bases, entryAirport: ends.entry, exitAirport: ends.exit, seasonNote: s.seasonNote.trim(), highlights: s.highlights.slice(0, 5),
      tradeoffs: { pros: s.pros.slice(0, 4), cons: s.cons.slice(0, 4) }, traitTags: toTraitTags(s.traitTags),
    };
    const id = s.id.startsWith("route-") ? slug(s.id) : `route-${slug(s.id || s.name)}`;
    if (sources.length === 0) ungrounded.push(id);
    shapes.push({ id, title: s.title.trim() || `${data.name} · ${bases.map((b) => `${b.name} ${b.nights}N`).join(" + ")}`, data, sources });
  }
  if (new Set(shapes.map((s) => s.id)).size !== shapes.length) problems.push("shape ids must be unique");
  if (shapes.length < 2) problems.push("at least 2 shapes are required");
  if (problems.length) return { draft: null, problems };
  const recommended = shapes.find((s) => s.id === w.recommendedId || s.id === `route-${slug(w.recommendedId)}`) ?? shapes[0]!;
  const out: Out = { shapes, recommendedId: recommended.id, because: w.because.trim(), caution: w.caution.trim() || null };
  return { draft: { out: c.noFly ? withoutFlying(out) : out, ungrounded }, problems: [] };
}

/** Gives every shape still without a page the map pages of its own bases, looked up in this run. Null when one stays bare. */
export function groundDraft(draft: Draft, pages: Map<string, { url: string; name: string }>, now: string): Out | null {
  const shapes = draft.out.shapes.map((s) => {
    if (s.sources.length > 0) return s;
    const sources = s.data.bases.map((b) => pages.get(b.id)).filter((p): p is { url: string; name: string } => !!p).map((p) => ({ url: p.url, title: `${p.name} on Google Maps`, retrievedAt: now }));
    return { ...s, sources: sources.filter((x, i, all) => all.findIndex((y) => y.url === x.url) === i).slice(0, 2) };
  });
  return shapes.every((s) => s.sources.length > 0) ? { ...draft.out, shapes } : null;
}

function packContext(pack: DestinationPack): Record<string, unknown> {
  return {
    id: pack.id, destination: pack.destination, summary: pack.summary, airports: pack.airports,
    bases: pack.bases.map((b) => ({ id: b.id, name: b.name, region: b.region, lat: b.lat, lng: b.lng, character: b.character, idealNights: b.idealNights, nearestAirport: b.nearestAirport, traitTags: b.traitTags })),
    routeTemplates: pack.routes, transfers: pack.transfers, seasons: pack.seasons,
    // Highlights only: the four strongest experiences per base are enough to judge a shape.
    highlightsByBase: Object.fromEntries(pack.bases.map((b) => [b.id, pack.experiences.filter((e) => e.baseId === b.id).sort((x, y) => y.priority - x.priority).slice(0, 4).map((e) => e.name)])),
    events: pack.events,
    sources: pack.sources.map((s) => ({ url: s.url, title: s.title })),
  };
}

export async function run(input: AgentInput<"strategist">, ctx: RunCtx): Promise<AgentOutput<"strategist">> {
  const { brief, taste } = input;
  const pack = resolvePack(input.pack, brief);
  const nights = Math.max(1, brief.nights ?? 4);
  const month = brief.dates.start ? monthOf(brief.dates.start) : null;
  const ledger = new SourceLedger(ctx.now);
  const task = {
    brief: { ...brief, nights }, travelMonth: month ? monthName(month) : null,
    // Decided in code from the traveler's own words: when true they do not fly, and no text may present flying as the way in.
    travelerWillNotFly: travelWish(brief).noFly,
    taste: Object.fromEntries(Object.entries(taste.traits).map(([k, v]) => [k, { mean: Math.round(v.mean * 100) / 100, uncertainty: Math.round(v.uncertainty * 100) / 100 }])),
  };

  const noFly = travelWish(brief).noFly;
  let searchAsked = false;
  let draft: Draft | null = null;
  const toOutput = (w: z.infer<typeof Wire>): Out => {
    const built = shapesFromWire(w, { pack, nights, ledger, now: ctx.now, noFly });
    if (!built.draft) throw new Error(built.problems.join("\n"));
    if (built.draft.ungrounded.length === 0) return built.draft.out;
    // Nothing was consulted, so nothing can be cited. The first time, the model gets its search back; after that the
    // route itself is kept and grounded in code rather than thrown away.
    if (!searchAsked) {
      searchAsked = true;
      throw new NeedsToolsError(`No page was consulted in this run, so the shapes cite nothing. Call web_search once now for an overview of ${brief.destination?.query ?? "the destination"} (areas to stay, travel times, the season), then return the complete JSON again and cite the pages it returned on every shape.`);
    }
    draft = built.draft;
    throw new FinalOutputError(built.draft.ungrounded.map((id) => `shape "${id}": no page was consulted in this run that it could cite`).join("\n"));
  };

  if (pack) {
    ctx.note(`reading the ${pack.destination} pack`);
    ledger.allow([...pack.sources, ...pack.experiences.flatMap((e) => e.sources)].map((s) => s.url));
    ctx.note(`fitting bases into ${nights} nights`);
    return structuredCall({ agent: "strategist", run: ctx, system: SYSTEM_WITH_PACK, wire: Wire, toOutput, content: userContent(task, { label: "destination_pack", data: packContext(pack) }) });
  }

  ctx.note(`sketching routes for ${brief.destination?.query ?? "the trip"}`);
  type Page = { id: string; lat: number; lng: number; url: string | null; name: string };
  /** Coordinates are facts, so they come from Places rather than from the model's memory; the map page comes with them. */
  const locate = async (shapes: Shape[]): Promise<Map<string, Page>> => {
    if (!process.env.GOOGLE_MAPS_API_KEY) return new Map();
    // Only a real country narrows the lookup: "Rome, Rome and Barcelona" finds the wrong city.
    const country = brief.destination?.country ?? "";
    const unique = [...new Map(shapes.flatMap((s) => s.data.bases).map((b) => [b.id, b])).values()];
    const located = await withRunTools(ctx, () => Promise.all(unique.map(async (b): Promise<Page | null> => {
      try {
        const hit = (await places.searchText({ query: country ? `${b.name}, ${country}` : b.name, near: b.lat || b.lng ? { lat: b.lat, lng: b.lng } : undefined, radiusM: 50_000, maxResults: 1 }, { signal: ctx.signal }))[0];
        // A lookup that lands hundreds of kilometres from where the strategist put the base found a namesake: keep the strategist's.
        if (!hit || ((b.lat || b.lng) && distanceKm(hit, b) > 250)) return null;
        return { id: b.id, lat: hit.lat, lng: hit.lng, url: hit.googleMapsUri, name: b.name };
      } catch {
        return null;
      }
    })));
    return new Map(located.filter((x): x is Page => x !== null).map((x) => [x.id, x]));
  };

  let out: Out;
  let pages: Map<string, Page> | null = null;
  try {
    out = await agentLoop({
      agent: "strategist", run: ctx, system: SYSTEM_NO_PACK, wire: Wire, toOutput, content: userContent(task), maxTurns: 4,
      tools: [climateTool], web: { searches: 2, fetches: 0 }, onUrls: (urls) => ledger.addWeb(urls),
    });
  } catch (error) {
    // The route was sound and only lacked a page to cite: it stands on the map pages of its own bases, looked up now.
    const kept = draft as Draft | null;
    if (!(error instanceof AgentOutputError) || !kept) throw error;
    pages = await locate(kept.out.shapes);
    const grounded = groundDraft(kept, new Map([...pages.values()].filter((p) => p.url).map((p) => [p.id, { url: p.url!, name: p.name }])), ctx.now);
    if (!grounded) throw error;
    out = grounded;
  }
  pages ??= await locate(out.shapes);
  for (const shape of out.shapes) shape.data.bases = shape.data.bases.map((b) => { const p = pages!.get(b.id); return p ? { ...b, lat: p.lat, lng: p.lng } : b; });
  return out;
}
