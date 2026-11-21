import type { AgentInput, AgentOutput, ChecklistItem, Source } from "@trip/protocol";
import { fx, isOfficialSource, weather } from "@trip/tools";
import { z } from "zod";
import { agentLoop, userContent, withRunTools, type RunCtx } from "../claude";
import { addDays, isIsoDate, monthName, monthOf } from "../shared/dates";
import { resolvePack } from "../shared/pack";
import { slug } from "../shared/text";
import { climateTool, fxRateTool } from "../shared/tools";
import { SourceLedger, WireSource } from "../shared/wire";
import { SYSTEM } from "./prompt";

const Category = z.enum(["entry", "health", "money", "connectivity", "insurance", "transport", "safety", "packing", "etiquette"]);
const Choice = z.enum(["remind", "add", "skip", "done"]);
const Wire = z.object({
  items: z.array(z.object({ id: z.string(), category: Category, title: z.string(), detail: z.string(), deadline: z.string(), costUsd: z.number(), choices: z.array(Choice), sources: z.array(WireSource) })),
  notices: z.array(z.object({ severity: z.enum(["info", "warning", "critical"]), title: z.string(), detail: z.string(), sources: z.array(WireSource) })),
});

/** Government travel-advice home pages, used only for the "could not confirm" fallback item. */
const ADVICE: Record<string, [string, string]> = {
  us: ["https://travel.state.gov/content/travel/en/international-travel.html", "U.S. Department of State: international travel"],
  uk: ["https://www.gov.uk/foreign-travel-advice", "GOV.UK foreign travel advice"],
  ca: ["https://travel.gc.ca/travelling/advisories", "Government of Canada travel advice"],
  au: ["https://www.smartraveller.gov.au/destinations", "Smartraveller (Australian Government)"],
};
function adviceFor(passport: string | null): [string, string] {
  const p = (passport ?? "").toLowerCase();
  if (/united kingdom|\buk\b|britain|british/.test(p)) return ADVICE.uk!;
  if (/canad/.test(p)) return ADVICE.ca!;
  if (/austral/.test(p)) return ADVICE.au!;
  return ADVICE.us!;
}

export async function run(input: AgentInput<"logistics_officer">, ctx: RunCtx): Promise<AgentOutput<"logistics_officer">> {
  const { brief, route } = input;
  const pack = resolvePack(null, brief, route);
  const start = isIsoDate(brief.dates.start) ? brief.dates.start : null;
  const end = isIsoDate(brief.dates.end) ? brief.dates.end : start && brief.nights ? addDays(start, brief.nights) : null;
  const first = route.bases[0]!;
  const ledger = new SourceLedger(ctx.now);
  ctx.note(`checking entry rules for ${brief.passportCountry ?? "your"} passport`);

  const localCurrency = pack?.practical.currency.match(/\(([A-Z]{3})\)/)?.[1] ?? null;
  // Weather and exchange rate are looked up in code so the model spends its searches on entry rules.
  const [climate, forecast, rate] = await withRunTools(ctx, () => Promise.all([
    start ? weather.climate(first.lat, first.lng, monthOf(start), { signal: ctx.signal }).catch(() => null) : Promise.resolve(null),
    start && end ? weather.forecast(first.lat, first.lng, start, end, { signal: ctx.signal }).catch(() => null) : Promise.resolve(null),
    localCurrency ? fx.rate("USD", localCurrency, { signal: ctx.signal }).catch(() => null) : Promise.resolve(null),
  ]));
  if (pack) ledger.allow(pack.sources.map((s) => s.url));
  ledger.allow([climate?.source, forecast?.source, rate?.source]);

  const packSource: Source | null = pack?.sources[0] ? { ...pack.sources[0], retrievedAt: ctx.now } : null;

  return agentLoop({
    agent: "logistics_officer", run: ctx, system: SYSTEM, wire: Wire, maxTurns: 5, tools: [climateTool, fxRateTool], onUrls: (urls) => ledger.addWeb(urls),
    content: userContent(
      {
        destination: brief.destination, passportCountry: brief.passportCountry, originAirport: brief.origin?.airport ?? null, originCity: brief.origin?.city ?? null,
        tripStart: start, tripEnd: end, travelMonth: start ? monthName(monthOf(start)) : null, travelers: brief.travelers, arrivalAirport: route.entryAirport, departureAirport: route.exitAirport,
        bases: route.bases.map((b) => ({ name: b.name, nights: b.nights })), hard: brief.hard,
        typicalWeather: climate ? { place: first.name, ...climate } : null, forecast: forecast?.days ?? null, exchangeRate: rate,
      },
      pack ? { label: "destination_pack", data: { destination: pack.destination, practical: pack.practical, events: pack.events, seasons: pack.seasons, sources: pack.sources.map((s) => ({ url: s.url, title: s.title })) } } : undefined,
    ),
    toOutput: (w) => {
      const items: ChecklistItem[] = [];
      const ids = new Set<string>();
      let entryConfirmed = false;
      for (const it of w.items) {
        const official = it.category === "entry" || it.category === "health";
        let sources = ledger.stamp(it.sources, { strict: ledger.sawWebResults || official });
        if (official) {
          // Entry and health rules stand only on official pages; anything else is dropped rather than softened.
          sources = sources.filter((s) => isOfficialSource(s.url));
          if (sources.length === 0) continue;
          if (it.category === "entry") entryConfirmed = true;
        } else if (sources.length === 0 && packSource) sources = [packSource];
        if (sources.length === 0) continue;
        let id = slug(it.id) || slug(it.title);
        for (let n = 2; ids.has(id); n++) id = `${slug(it.id) || slug(it.title)}-${n}`;
        ids.add(id);
        items.push({
          id, category: it.category, title: it.title.trim(), detail: it.detail.trim(), deadline: isIsoDate(it.deadline) ? it.deadline.slice(0, 10) : null,
          cost: it.costUsd >= 0 ? Math.round(it.costUsd * 100) / 100 : null, choices: [...new Set(it.choices)], choice: null, sources,
        });
      }
      if (!entryConfirmed) {
        const [url, title] = adviceFor(brief.passportCountry);
        items.unshift({
          id: "entry-rules", category: "entry", title: "Entry rules · check before booking",
          detail: `Entry requirements for ${brief.destination?.country ?? brief.destination?.query ?? "this destination"} could not be confirmed from an official page during planning. Check your government's travel advice and the destination's immigration site before you book.`,
          deadline: start ? addDays(start, -21) : null, cost: null, choices: ["remind", "done"], choice: null, sources: [{ url, title, retrievedAt: ctx.now }],
        });
      }
      if (items.length === 0) throw new Error("No usable items: every item needs at least one source URL from the input or from web_search / web_fetch results in this run.");
      const notices = w.notices.slice(0, 3).map((n) => ({ severity: n.severity, title: n.title.trim(), detail: n.detail.trim(), sources: ledger.stamp(n.sources) })).filter((n) => n.sources.length > 0 || n.severity === "info");
      return { items, notices };
    },
  });
}
