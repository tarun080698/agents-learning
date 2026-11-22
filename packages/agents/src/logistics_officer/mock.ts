import { AIRPORTS, locatePlace } from "@trip/knowledge";
import type { ChecklistItem, Source } from "@trip/protocol";
import { addDays, isIsoDate, monthName, monthOf, shortDate } from "../shared/dates";
import { mockNow } from "../shared/mock";
import { resolvePack } from "../shared/pack";
import { DEMO, demoPlaceName, demoSource } from "../shared/demo";
import { source } from "../shared/text";
import type { MockFn } from "../shared/types";
import { fitChecklist, isGround, travelOf } from "./way";

type Notice = { severity: "info" | "warning" | "critical"; title: string; detail: string; sources: Source[] };

/** First day of Tết for the years the mock knows about (the date moves with the lunar calendar). */
const TET: Record<number, string> = { 2026: "2026-02-17", 2027: "2027-02-06", 2028: "2028-01-26" };

export const mock: MockFn<"logistics_officer"> = (input) => {
  const { brief, route } = input;
  const at = mockNow();
  const pack = resolvePack(null, brief, route);
  const start = isIsoDate(brief.dates.start) ? brief.dates.start : null;
  const end = isIsoDate(brief.dates.end) ? brief.dates.end : start && brief.nights ? addDays(start, brief.nights) : null;
  const passport = brief.passportCountry ?? "US";
  const place = brief.destination?.country ?? brief.destination?.query ?? "your destination";
  const stateDept = source("https://travel.state.gov/content/travel/en/international-travel.html", "U.S. Department of State: international travel (official)", at);
  const cdc = source("https://wwwnc.cdc.gov/travel/destinations/list", "CDC Travelers' Health: destinations (official)", at);
  const items: ChecklistItem[] = [];
  const notices: Notice[] = [];

  if (pack?.id === "vietnam") {
    const evisa = source("https://evisa.gov.vn/", "Vietnam National Electronic Visa portal (official)", at);
    const vnAdvisory = source("https://travel.state.gov/content/travel/en/international-travel/International-Travel-Country-Information-Pages/Vietnam.html", "U.S. Department of State: Vietnam country information (official)", at);
    const vnHealth = source("https://wwwnc.cdc.gov/travel/destinations/traveler/none/vietnam", "CDC Travelers' Health: Vietnam (official)", at);
    const deadline = start ? addDays(start, -7) : null;
    items.push(
      { id: "evisa", category: "entry", title: `e-visa${deadline ? ` · apply by ${shortDate(deadline)}` : ""}`,
        detail: `${passport} passport holders need a visa for Vietnam. The official e-visa is applied for online, costs US$25 for single entry and is valid for stays of up to 90 days. Processing takes about three working days, so apply at least a week ahead and enter through the airport you name on the form (${route.entryAirport}). Your passport should be valid for six months beyond arrival.`,
        deadline, cost: 25, choices: ["remind", "done"], choice: null, sources: [evisa, vnAdvisory] },
      { id: "esim", category: "connectivity", title: "eSIM · 10 GB · $21",
        detail: "A 10 GB data eSIM covers maps, ride-hailing and messaging for a week. Install it before you fly and switch it on when you land; airport SIM counters are the fallback.",
        deadline: null, cost: 21, choices: ["add", "skip"], choice: null, sources: [pack.sources[0]!] },
      { id: "money", category: "money", title: "Money · cash for markets, cards elsewhere",
        detail: `${pack.practical.currency} Withdraw dong from an airport ATM on arrival. ${pack.practical.tipping}`,
        deadline: null, cost: null, choices: [], choice: null, sources: [pack.sources[1] ?? pack.sources[0]!] },
      { id: "insurance", category: "insurance", title: "Travel insurance",
        detail: "Medical cover with evacuation is strongly advised; make sure it includes motorbike or scooter passengers if you plan to ride.",
        deadline: start, cost: 45, choices: ["add", "skip"], choice: null, sources: [vnAdvisory] },
      { id: "health", category: "health", title: "Health · routine vaccines up to date",
        detail: "No vaccinations are required for entry unless you arrive from a yellow-fever risk country. Hepatitis A and typhoid are commonly recommended; drink bottled or filtered water and pack repellent.",
        deadline: start ? addDays(start, -28) : null, cost: null, choices: [], choice: null, sources: [vnHealth] },
      { id: "transport-apps", category: "transport", title: `Install ${pack.practical.transportApps.slice(0, 2).join(" and ")}`,
        detail: `Ride-hailing with upfront prices beats street taxis. ${pack.practical.scams[0] ?? ""}`.trim(),
        deadline: null, cost: null, choices: [], choice: null, sources: [pack.sources[1] ?? pack.sources[0]!] },
      { id: "etiquette", category: "etiquette", title: "Temples: shoulders and knees covered",
        detail: pack.practical.etiquette.slice(0, 2).join(" "), deadline: null, cost: null, choices: [], choice: null, sources: [pack.sources[1] ?? pack.sources[0]!] },
    );
    if (start) {
      const region = pack.bases.find((b) => b.id === route.bases[0]?.id)?.region ?? "central";
      const season = pack.seasons.find((s) => s.month === monthOf(start))?.byRegion[region];
      if (season) {
        items.push({ id: "packing", category: "packing", title: `Packing for ${monthName(monthOf(start))}`, detail: `${season} Pack light layers, a rain shell and sandals you can slip off at temples.`, deadline: null, cost: null, choices: [], choice: null, sources: [pack.sources[2] ?? pack.sources[0]!] });
      }
      const tet = TET[Number(start.slice(0, 4))] ?? null;
      const tetSource = pack.sources.find((s) => /T%E1%BA%BFt|Tet/i.test(s.url)) ?? pack.sources[0]!;
      if (tet && end) {
        const overlaps = start <= addDays(tet, 4) && end >= addDays(tet, -3);
        notices.push(overlaps
          ? { severity: "warning", title: "Your dates overlap Tết", detail: `Tết begins on ${tet}. Many restaurants, shops and some sights close for several days around it, and transport sells out early. Book transfers now or move the trip a week.`, sources: [tetSource] }
          : { severity: "info", title: "Clear of Tết closures", detail: `Tết falls on ${tet} that year, so ${shortDate(start)} to ${shortDate(end)} is clear of holiday closures.`, sources: [tetSource] });
      }
    }
  } else {
    // No pack: a generic list shaped by the brief itself (domestic or international), marked as demo data.
    const city = demoPlaceName(brief, route);
    const demo = demoSource(city, at);
    const homeCountry = AIRPORTS[(brief.origin?.airport ?? "").toUpperCase()]?.country ?? null;
    const awayCountry = AIRPORTS[route.entryAirport.toUpperCase()]?.country ?? locatePlace(brief.destination?.query ?? "")?.country ?? null;
    const domestic = !!homeCountry && homeCountry === awayCountry;
    const way = travelOf(input);
    if (domestic && isGround(way)) {
      // No flight on this trip: the list is about the train, coach, ferry or car, and the terminals it really uses.
      const word = way.in.mode === "drive" ? "drive" : way.in.mode;
      items.push(
        ...(way.in.mode === "drive" ? [] : [{ id: "id-check", category: "entry" as const, title: `Photo ID for the ${word}`, detail: `${DEMO}: a domestic trip, so no passport control. Carry the original photo ID you booked with; the ${word} operator can ask for it on board.`, deadline: start ? addDays(start, -7) : null, cost: null, choices: ["remind" as const, "done" as const], choice: null, sources: [demo] }]),
        { id: "book-seats", category: "transport", title: way.in.mode === "drive" ? `Parking in ${city}` : `Book the ${word} seats early`, detail: way.in.mode === "drive" ? `${DEMO}: check that your stay has parking and what it costs per night.` : `${DEMO}: reserved seats for these dates can sell out. Nothing was looked up for ${way.in.name}.`, deadline: null, cost: null, choices: [], choice: null, sources: [demo] },
        { id: "insurance", category: "insurance", title: "Trip cancellation cover", detail: `${DEMO}: optional for a short domestic trip. Useful if the tickets or the stay are non-refundable.`, deadline: start, cost: 25, choices: ["add", "skip"], choice: null, sources: [demo] },
        { id: "packing", category: "packing", title: start ? `Packing for ${monthName(monthOf(start))} in ${city}` : `Packing for ${city}`, detail: `${DEMO}: check the forecast a few days ahead. The weather for these dates was not looked up.`, deadline: null, cost: null, choices: [], choice: null, sources: [demo] },
      );
    } else if (domestic) {
      items.push(
        { id: "id-check", category: "entry", title: "Photo ID for the flight", detail: `${DEMO}: a domestic trip, so no passport control. Check that the ID you fly with is valid and accepted for air travel.`, deadline: start ? addDays(start, -7) : null, cost: null, choices: ["remind", "done"], choice: null, sources: [demo] },
        { id: "airport-transfer", category: "transport", title: `Getting from ${route.entryAirport} into ${city}`, detail: `${DEMO}: decide between public transport and a taxi before you land. Nothing was looked up for this airport.`, deadline: null, cost: null, choices: [], choice: null, sources: [demo] },
        { id: "insurance", category: "insurance", title: "Trip cancellation cover", detail: `${DEMO}: optional for a short domestic trip. Useful if the flights or the stay are non-refundable.`, deadline: start, cost: 25, choices: ["add", "skip"], choice: null, sources: [demo] },
        { id: "packing", category: "packing", title: start ? `Packing for ${monthName(monthOf(start))} in ${city}` : `Packing for ${city}`, detail: `${DEMO}: check the forecast a few days ahead. The weather for these dates was not looked up.`, deadline: null, cost: null, choices: [], choice: null, sources: [demo] },
      );
    } else {
      items.push(
        { id: "entry-rules", category: "entry", title: `Entry rules for ${place}`, detail: `${DEMO}: check visa and passport-validity rules for ${passport} passport holders on the official government page before booking. Most countries want six months of validity beyond arrival.`, deadline: start ? addDays(start, -21) : null, cost: null, choices: ["remind", "done"], choice: null, sources: [stateDept] },
        { id: "esim", category: "connectivity", title: "eSIM or roaming plan", detail: `${DEMO}: install a data eSIM before you fly so maps and messaging work on landing. The price is a placeholder.`, deadline: null, cost: 20, choices: ["add", "skip"], choice: null, sources: [demo] },
        { id: "money", category: "money", title: "Money · a card with no foreign fees plus some cash", detail: `${DEMO}: tell your bank you are travelling and carry a backup card.`, deadline: null, cost: null, choices: [], choice: null, sources: [demo] },
        { id: "insurance", category: "insurance", title: "Travel insurance", detail: `${DEMO}: medical cover with evacuation is strongly advised. The price is a placeholder.`, deadline: start, cost: 45, choices: ["add", "skip"], choice: null, sources: [stateDept] },
        { id: "health", category: "health", title: "Health · check recommended vaccines", detail: `${DEMO}: look up ${place} on the CDC Travelers' Health site at least a month ahead.`, deadline: start ? addDays(start, -28) : null, cost: null, choices: [], choice: null, sources: [cdc] },
      );
    }
  }

  // The same check the real agent runs: nothing about flying on a trip with no flight, the real terminal's ride added.
  const fitted = fitChecklist(items, notices, input, items[0]?.sources.slice(0, 1) ?? []);
  return {
    output: { items: fitted.items, notices: fitted.notices },
    notes: [`checking entry rules for ${passport} passports`, "looking at holidays around your dates", "building the before-you-go list"],
  };
};
