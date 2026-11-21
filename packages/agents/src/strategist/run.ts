import type { AgentInput, AgentOutput, DestinationPack, RouteData, Source } from "@trip/protocol";
import { AIRPORTS, distanceKm } from "@trip/knowledge";
import { places } from "@trip/tools";
import { z } from "zod";
import { agentLoop, structuredCall, userContent, withRunTools, type RunCtx } from "../claude";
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
    taste: Object.fromEntries(Object.entries(taste.traits).map(([k, v]) => [k, { mean: Math.round(v.mean * 100) / 100, uncertainty: Math.round(v.uncertainty * 100) / 100 }])),
  };

  const toOutput = (w: z.infer<typeof Wire>): AgentOutput<"strategist"> => {
    const problems: string[] = [];
    const shapes: Shape[] = [];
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
      const entry = s.entryAirport.trim().toUpperCase(), exit = s.exitAirport.trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(entry) || !/^[A-Z]{3}$/.test(exit)) problems.push(`shape "${s.name}": airports must be IATA codes`);
      if (pack && pack.airports.length && (!pack.airports.some((a) => a.iata === entry) || !pack.airports.some((a) => a.iata === exit))) problems.push(`shape "${s.name}": airports must be in the pack's airports list`);
      // The arrival airport serves the first base and the departure airport the last: not one from the other end of the route.
      const firstBase = bases[0], lastBase = bases[bases.length - 1];
      const near = (code: string, b: { lat: number; lng: number; name: string } | undefined, what: string): void => {
        const ap = AIRPORTS[code];
        if (ap && b && !(b.lat === 0 && b.lng === 0) && distanceKm(ap, b) > 450) problems.push(`shape "${s.name}": ${what} airport ${code} is ${Math.round(distanceKm(ap, b))} km from ${b.name}; use the airport that serves it (or fix the base's coordinates)`);
      };
      near(entry, firstBase, "arrival");
      near(exit, lastBase, "departure");
      let sources: Source[] = ledger.stamp(s.sources);
      if (sources.length === 0 && pack) sources = [...bases.flatMap((b) => sourcesForBase(pack, b.id, 1)), pack.sources[0]!].filter((x, i, all) => all.findIndex((y) => y.url === x.url) === i).map((x) => ({ ...x, retrievedAt: ctx.now }));
      // A shape the model did not cite separately stands on the pages this run consulted for the route as a whole.
      if (sources.length === 0) sources = ledger.consulted(2);
      if (sources.length === 0) {
        problems.push(`shape "${s.name}": no source that was returned by web_search in this run`);
        continue;
      }
      const data: RouteData = {
        kind: "route", name: s.name.trim(), bases, entryAirport: entry, exitAirport: exit, seasonNote: s.seasonNote.trim(), highlights: s.highlights.slice(0, 5),
        tradeoffs: { pros: s.pros.slice(0, 4), cons: s.cons.slice(0, 4) }, traitTags: toTraitTags(s.traitTags),
      };
      const id = s.id.startsWith("route-") ? slug(s.id) : `route-${slug(s.id || s.name)}`;
      shapes.push({ id, title: s.title.trim() || `${data.name} · ${bases.map((b) => `${b.name} ${b.nights}N`).join(" + ")}`, data, sources });
    }
    if (new Set(shapes.map((s) => s.id)).size !== shapes.length) problems.push("shape ids must be unique");
    if (shapes.length < 2) problems.push("at least 2 valid shapes are required");
    if (problems.length) throw new Error(problems.join("\n"));
    const recommended = shapes.find((s) => s.id === w.recommendedId || s.id === `route-${slug(w.recommendedId)}`) ?? shapes[0]!;
    return { shapes, recommendedId: recommended.id, because: w.because.trim(), caution: w.caution.trim() || null };
  };

  if (pack) {
    ctx.note(`reading the ${pack.destination} pack`);
    ledger.allow([...pack.sources, ...pack.experiences.flatMap((e) => e.sources)].map((s) => s.url));
    ctx.note(`fitting bases into ${nights} nights`);
    return structuredCall({ agent: "strategist", run: ctx, system: SYSTEM_WITH_PACK, wire: Wire, toOutput, content: userContent(task, { label: "destination_pack", data: packContext(pack) }) });
  }

  ctx.note(`sketching routes for ${brief.destination?.query ?? "the trip"}`);
  const out = await agentLoop({
    agent: "strategist", run: ctx, system: SYSTEM_NO_PACK, wire: Wire, toOutput, content: userContent(task), maxTurns: 4,
    tools: [climateTool], web: { searches: 2, fetches: 0 }, onUrls: (urls) => ledger.addWeb(urls),
  });

  // Coordinates are facts, so they come from Places rather than from the model's memory.
  if (process.env.GOOGLE_MAPS_API_KEY) {
    // Only a real country narrows the lookup: "Rome, Rome and Barcelona" finds the wrong city.
    const country = brief.destination?.country ?? "";
    const unique = [...new Map(out.shapes.flatMap((s) => s.data.bases).map((b) => [b.id, b])).values()];
    const located = await withRunTools(ctx, () => Promise.all(unique.map(async (b) => {
      try {
        const hit = (await places.searchText({ query: country ? `${b.name}, ${country}` : b.name, near: b.lat || b.lng ? { lat: b.lat, lng: b.lng } : undefined, radiusM: 50_000, maxResults: 1 }, { signal: ctx.signal }))[0];
        // A lookup that lands hundreds of kilometres from where the strategist put the base found a namesake: keep the strategist's.
        if (hit && (b.lat || b.lng) && distanceKm(hit, b) > 250) return null;
        return hit ? ([b.id, { lat: hit.lat, lng: hit.lng }] as const) : null;
      } catch {
        return null;
      }
    })));
    const coords = new Map(located.filter((x): x is readonly [string, { lat: number; lng: number }] => x !== null));
    for (const shape of out.shapes) shape.data.bases = shape.data.bases.map((b) => ({ ...b, ...(coords.get(b.id) ?? {}) }));
  }
  return out;
}
