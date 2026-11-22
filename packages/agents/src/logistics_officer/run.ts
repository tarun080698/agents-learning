import type { AgentInput, AgentOutput, ChecklistItem, Source } from "@trip/protocol";
import { fx, isOfficialSource, weather } from "@trip/tools";
import { z } from "zod";
import { agentLoop, userContent, withRunTools, type RunCtx } from "../claude";
import { addDays, isIsoDate, monthName, monthOf } from "../shared/dates";
import { AIRPORTS, nearestAirport } from "@trip/knowledge";
import { resolvePack } from "../shared/pack";
import { slug } from "../shared/text";
import { climateTool, fxRateTool } from "../shared/tools";
import { SourceLedger, WireSource } from "../shared/wire";
import { SYSTEM } from "./prompt";
import { fitChecklist, isGround, travelOf } from "./way";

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
  in: ["https://www.mea.gov.in/", "Ministry of External Affairs, Government of India"],
  ie: ["https://www.ireland.ie/en/dfa/overseas-travel/advice/", "Ireland Department of Foreign Affairs travel advice"],
  nz: ["https://www.safetravel.govt.nz/destinations", "SafeTravel (New Zealand Government)"],
};
/** A checklist speaks about the trip, not about the research: sentences on what could not be opened or read are dropped. */
export function plain(detail: string): string {
  const kept = detail.trim().split(/(?<=[.!?])\s+/).filter((sentence) => !/\bI (could not|couldn't|was unable to|did not manage to) (open|read|load|fetch|access|reach)\b/i.test(sentence) && !/\bthe (page|text|site) I (could|fetched|read|opened)\b/i.test(sentence));
  return (kept.join(" ") || detail.trim()).trim();
}

/**
 * The traveler's own government's page for this destination, where its address follows a fixed pattern (UK, US).
 * It states in one place whether a visa is needed, for how long one may stay and how long the passport must be valid.
 */
function adviceUrlFor(passport: string | null, destination: string | null): string | null {
  const p = (passport ?? "").toLowerCase();
  const d = (destination ?? "").trim();
  if (!d) return null;
  if (/united kingdom|\buk\b|\bgb\b|britain|british/.test(p)) return `https://www.gov.uk/foreign-travel-advice/${d.toLowerCase().replace(/[^a-z]+/g, "-").replace(/^-|-$/g, "")}/entry-requirements`;
  if (/united states|\busa?\b|america/.test(p)) return `https://travel.state.gov/content/travel/en/international-travel/International-Travel-Country-Information-Pages/${d.replace(/[^A-Za-z]+/g, "")}.html`;
  return null;
}

function adviceFor(passport: string | null): [string, string] {
  const p = (passport ?? "").toLowerCase();
  if (/united kingdom|\buk\b|\bgb\b|britain|british/.test(p)) return ADVICE.uk!;
  if (/canad|\bca\b/.test(p)) return ADVICE.ca!;
  if (/austral|\bau\b/.test(p)) return ADVICE.au!;
  if (/\bindia\b|\bin\b/.test(p)) return ADVICE.in!;
  if (/ireland|\bie\b/.test(p)) return ADVICE.ie!;
  if (/new zealand|\bnz\b/.test(p)) return ADVICE.nz!;
  return ADVICE.us!;
}

/**
 * A fee charged per traveler is shown as its sum with the sum spelled out ("4 x $35"), so a party's total is never
 * read as one person's price. Only for entry fees (visas, levies), where the charge is per head.
 */
export function perHead(detail: string, category: string, costUsd: number, people: number): string {
  if (category !== "entry" || people < 2 || !(costUsd > 0) || /\d\s*[x×]\s*\$?\d/i.test(detail)) return detail;
  const each = costUsd / people;
  if (Math.abs(each - Math.round(each * 100) / 100) > 1e-9) return detail;
  return `${detail.trim()} The $${Math.round(costUsd * 100) / 100} is for your party: ${people} × $${Math.round(each * 100) / 100}.`;
}

export async function run(input: AgentInput<"logistics_officer">, ctx: RunCtx): Promise<AgentOutput<"logistics_officer">> {
  const { brief, route } = input;
  const pack = resolvePack(null, brief, route);
  const start = isIsoDate(brief.dates.start) ? brief.dates.start : null;
  const tripEnd = isIsoDate(brief.dates.end) ? brief.dates.end : start && brief.nights ? addDays(start, brief.nights) : null;
  const first = route.bases[0]!;
  // Domestic is decided in code from the airports: same country at both ends means no border is crossed.
  const homeCountry = AIRPORTS[(brief.origin?.airport ?? "").toUpperCase()]?.country ?? null;
  // An airport the table does not know still sits in a country: the nearest one we do know tells us which.
  const countryAt = (code: string, base: { lat: number; lng: number } | undefined): string | null =>
    AIRPORTS[code.toUpperCase()]?.country ?? (base ? AIRPORTS[nearestAirport(base, 300)?.iata ?? ""]?.country ?? null : null);
  const destCountry = countryAt(route.entryAirport, first);
  const exitCountry = countryAt(route.exitAirport, route.bases[route.bases.length - 1]);
  const domestic = !!homeCountry && !!destCountry && homeCountry === destCountry;
  const regionName = (iso: string | null): string | null => (iso ? new Intl.DisplayNames(["en"], { type: "region" }).of(iso) ?? null : null);
  const destName = regionName(destCountry) ?? brief.destination?.country ?? null;
  const countries = [...new Set([destCountry, exitCountry].filter((c): c is string => !!c && c !== homeCountry))].map((c) => regionName(c) ?? c);
  const ledger = new SourceLedger(ctx.now);
  // How the traveler gets there decides what the list is about: a train trip has no airport, no boarding pass, no TSA.
  const way = travelOf(input);
  const byAir = !!way && (way.in.mode === "flight" || way.out.mode === "flight");
  const ground = isGround(way);
  const end = (e: NonNullable<typeof way>["in"]) => ({ mode: e.mode, terminal: e.name, timeLocal: e.timeLocal, minutesToStay: e.transferConfirmed ? e.transferMin : null, transferConfirmed: e.transferConfirmed });
  ctx.note(`checking entry rules for ${brief.passportCountry ?? "your"} passport`);

  const localCurrency = pack?.practical.currency.match(/\(([A-Z]{3})\)/)?.[1] ?? null;
  // Weather and exchange rate are looked up in code so the model spends its searches on entry rules.
  const [climate, forecast, rate] = await withRunTools(ctx, () => Promise.all([
    start ? weather.climate(first.lat, first.lng, monthOf(start), { signal: ctx.signal }).catch(() => null) : Promise.resolve(null),
    start && tripEnd ? weather.forecast(first.lat, first.lng, start, tripEnd, { signal: ctx.signal }).catch(() => null) : Promise.resolve(null),
    localCurrency ? fx.rate("USD", localCurrency, { signal: ctx.signal }).catch(() => null) : Promise.resolve(null),
  ]));
  if (pack) ledger.allow(pack.sources.map((s) => s.url));
  ledger.allow([climate?.source, forecast?.source, rate?.source]);

  const packSource: Source | null = pack?.sources[0] ? { ...pack.sources[0], retrievedAt: ctx.now } : null;

  return agentLoop({
    agent: "logistics_officer", run: ctx, system: SYSTEM, wire: Wire, maxTurns: 5, tools: [climateTool, fxRateTool], onUrls: (urls) => ledger.addWeb(urls),
    content: userContent(
      {
        tripType: domestic ? "domestic" : "international", homeCountry, destinationCountry: destCountry,
        destination: brief.destination, passportCountry: brief.passportCountry, passportAssumed: brief.assumptions.some((a) => a.field === "passportCountry" && a.source === "default"),
        officialAdvice: domestic ? null : adviceFor(brief.passportCountry ?? homeCountry),
        countriesEntered: domestic ? [] : countries,
        adviceUrl: domestic ? null : adviceUrlFor(brief.passportCountry ?? homeCountry, destName),
        adviceUrls: domestic ? [] : countries.map((c) => adviceUrlFor(brief.passportCountry ?? homeCountry, c)).filter((u): u is string => !!u), originCity: brief.origin?.city ?? null, ...(ground ? {} : { originAirport: brief.origin?.airport ?? null }),
        tripStart: start, tripEnd, travelMonth: start ? monthName(monthOf(start)) : null, travelers: brief.travelers,
        // The journey that was chosen. With no flight in it the airports are left out entirely, so nothing can be written for them.
        travel: way ? { decided: way.decided, label: way.label, byAir, noFly: way.noFly, arrive: end(way.in), leave: end(way.out) } : null,
        ...(ground ? {} : { arrivalAirport: route.entryAirport, departureAirport: route.exitAirport }),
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
        // A domestic trip crosses no border: visa, customs, currency-exchange and roaming items do not belong on its list.
        if (domestic && (/\b(e-?visa|visa|immigration|customs|passport validity|exchange rate|currency exchange|esim|roaming)\b/i.test(it.title) || it.category === "connectivity")) continue;
        const official = !domestic && (it.category === "entry" || it.category === "health");
        let sources = ledger.stamp(it.sources, { strict: ledger.sawWebResults || official });
        if (official) {
          // Entry and health rules stand only on official pages; anything else is dropped rather than softened.
          sources = sources.filter((s) => isOfficialSource(s.url));
          if (sources.length === 0) continue;
          if (it.category === "entry") entryConfirmed = true;
        } else if (sources.length === 0) sources = packSource ? [packSource] : ledger.consulted(1);
        if (sources.length === 0) continue;
        let id = slug(it.id) || slug(it.title);
        for (let n = 2; ids.has(id); n++) id = `${slug(it.id) || slug(it.title)}-${n}`;
        ids.add(id);
        items.push({
          id, category: it.category, title: it.title.trim(), detail: perHead(plain(it.detail), it.category, it.costUsd, Math.max(1, brief.travelers.adults + brief.travelers.children)), deadline: isIsoDate(it.deadline) && it.deadline.slice(0, 10) >= ctx.now.slice(0, 10) ? it.deadline.slice(0, 10) : null,
          cost: it.costUsd >= 0 ? Math.round(it.costUsd * 100) / 100 : null, choices: [...new Set(it.choices)], choice: null, sources,
        });
      }
      if (!entryConfirmed && !domestic) {
        const [url, title] = adviceFor(brief.passportCountry);
        items.unshift({
          id: "entry-rules", category: "entry", title: "Entry rules · check before booking",
          detail: `Entry requirements for ${countries.join(" and ") || brief.destination?.country || brief.destination?.query || "this destination"} could not be confirmed from an official page during planning. Check your government's travel advice and the destination's immigration site before you book.`,
          deadline: start && addDays(start, -21) > ctx.now.slice(0, 10) ? addDays(start, -21) : null, cost: null, choices: ["remind", "done"], choice: null, sources: [{ url, title, retrievedAt: ctx.now }],
        });
      }
      // The list is checked against the way in code: whatever cannot be true of this journey is taken out, and the ride
      // from the real terminal is written from the way's own figures.
      const fitted = fitChecklist(items, w.notices.slice(0, 3).map((n) => ({ severity: n.severity, title: n.title.trim(), detail: n.detail.trim(), sources: ledger.stamp(n.sources) })), input, packSource ? [packSource] : ledger.consulted(1));
      if (fitted.removed.length > 0) ctx.note(`rewrote the list for the ${way?.in.mode ?? "journey"}`);
      items.splice(0, items.length, ...fitted.items);
      if (items.length === 0) throw new Error("No usable items: every item needs at least one source URL from the input or from web_search / web_fetch results in this run.");
      const notices = fitted.notices.filter((n) => n.sources.length > 0 || n.severity === "info");
      return { items, notices };
    },
  });
}
