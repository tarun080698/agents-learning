import type { AgentInput, AgentOutput } from "@trip/protocol";
import type { MockFn } from "../shared/types";

type In = AgentInput<"booking_assistant">;
type Booking = AgentOutput<"booking_assistant">["booking"];

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const pad = (n: number): string => String(n).padStart(2, "0");

/** Every date in the text, in order of appearance: ISO, "22 Feb 2027", "Feb 22, 2027" (year optional: the next such date from today). */
export function datesIn(text: string, today: string): { at: number; iso: string }[] {
  const out: { at: number; iso: string }[] = [];
  const year = (m: number, d: number, y: string | undefined): number => {
    if (y) return Number(y.length === 2 ? `20${y}` : y);
    const base = Number(today.slice(0, 4));
    return `${base}-${pad(m)}-${pad(d)}` >= today ? base : base + 1;
  };
  for (const m of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) out.push({ at: m.index, iso: `${m[1]}-${m[2]}-${m[3]}` });
  const name = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";
  for (const m of text.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${name}(?:,?\\s+(\\d{4}))?`, "gi"))) {
    const mo = MONTHS.indexOf((m[2] as string).toLowerCase()) + 1;
    out.push({ at: m.index, iso: `${year(mo, Number(m[1]), m[3])}-${pad(mo)}-${pad(Number(m[1]))}` });
  }
  for (const m of text.matchAll(new RegExp(`\\b${name}\\s+(\\d{1,2})(?!\\d)(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?`, "gi"))) {
    const mo = MONTHS.indexOf((m[1] as string).toLowerCase()) + 1;
    out.push({ at: m.index, iso: `${year(mo, Number(m[2]), m[3])}-${pad(mo)}-${pad(Number(m[2]))}` });
  }
  return out.filter((d) => !Number.isNaN(Date.parse(`${d.iso}T00:00:00Z`))).sort((a, b) => a.at - b.at);
}

const after = (text: string, label: RegExp, dates: { at: number; iso: string }[]): string | null => {
  const m = label.exec(text);
  if (!m) return null;
  return dates.find((d) => d.at >= m.index && d.at - m.index < 60)?.iso ?? null;
};

const words = (s: string): string[] => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter((w) => w.length > 2);

/** Reads a pasted confirmation with plain pattern matching. Deterministic, no network; good enough for demo data. */
export function readConfirmation(text: string, today: string): Booking {
  const flightish = /\b(flight|airline|airways|boarding|e-?ticket|pnr|itinerary receipt|depart(ure|s)?)\b/i.test(text);
  const stayish = /\b(hotel|check-?in|check-?out|nights?|room|resort|homestay|villa|hostel|property|reservation at)\b/i.test(text);
  const activityish = /\b(tour|class|ticket|admission|activity|experience|workshop|cruise)\b/i.test(text);
  const kind: Booking["kind"] = flightish && !/\bcheck-?out\b/i.test(text) ? "flight" : stayish ? "stay" : activityish ? "activity" : "other";

  const code = /\b(?:confirmation|booking|reservation|record locator|pnr|reference|ref)\b[^\n]{0,24}?[:#]\s*([A-Z0-9][A-Z0-9-]{3,15})\b/i.exec(text)?.[1] ?? null;
  const dates = datesIn(text, today);
  const start = after(text, /\b(check-?in|depart(?:ure|s|ing)?|outbound|date)\b/i, dates) ?? dates[0]?.iso ?? null;
  const end = after(text, /\b(check-?out|return(?:ing|s)?|inbound)\b/i, dates) ?? dates.find((d) => d.iso !== start && d.iso > (start ?? ""))?.iso ?? null;
  const pair = /\b([A-Z]{3})\s*(?:→|->|–|—|-|to)\s*([A-Z]{3})\b/.exec(text);
  const flightNumbers = kind === "flight" ? [...new Set([...text.matchAll(/\b([A-Z]{2}|[A-Z]\d|\d[A-Z])\s?(\d{2,4})\b/g)].map((m) => `${m[1]}${m[2]}`))].filter((n) => n !== code).slice(0, 6) : [];
  const property = /\b(?:hotel|property|accommodation|stay|reservation at|activity|tour|experience)\s*[:\-]\s*([^\n]{3,80})/i.exec(text)?.[1]?.trim() ?? null;
  const address = /\baddress\s*[:\-]\s*([^\n]{5,140})/i.exec(text)?.[1]?.trim() ?? null;
  const paid = /\b(?:total(?: paid| price| amount)?|amount paid|paid|price)\b[^\n\d$€£]{0,16}?(USD|EUR|GBP|VND|\$|€|£)?\s?([\d][\d,]*(?:\.\d{1,2})?)\s?(USD|EUR|GBP|VND)?/i.exec(text);
  const symbol: Record<string, string> = { $: "USD", "€": "EUR", "£": "GBP" };
  const currency = paid ? symbol[paid[1] ?? ""] ?? paid[1] ?? paid[3] ?? null : null;
  const traveler = /\b(?:[Gg]uest|[Pp]assenger|[Tt]raveller|[Tt]raveler|[Nn]ame)s?\s*[:\-]\s*([A-Z][\p{L}'-]+(?: [A-Z][\p{L}'-]+){1,3})/u.exec(text)?.[1] ?? null;
  const provider = /\b(?:airline|booked with|provider|operated by|from)\s*[:\-]\s*([^\n]{2,60})/i.exec(text)?.[1]?.trim() ?? (kind === "flight" ? /\b([A-Z][a-z]+(?: [A-Z][a-z]+)? (?:Air(?:lines|ways)?|Airlines|Airways))\b/.exec(text)?.[1] ?? null : null);
  const cancellation = text.split(/\n|(?<=\.)\s/).find((l) => /cancel|refund/i.test(l))?.trim().slice(0, 200) ?? null;

  return {
    kind, provider, confirmationCode: code ? code.toUpperCase() : null, travelerNames: traveler ? [traveler] : [], startDate: start, endDate: end,
    startTime: /\b([01]?\d|2[0-3]):[0-5]\d\b/.exec(text)?.[0]?.padStart(5, "0") ?? null, endTime: null, flightNumbers,
    fromAirport: pair?.[1] ?? null, toAirport: pair?.[2] ?? null, propertyName: kind === "flight" ? null : property, address,
    pricePaid: paid ? Number((paid[2] as string).replace(/,/g, "")) : null, currency, cancellation,
  };
}

/** Which candidate the booking is for: the dropped-on item when it is the right kind, else the best name or date match of that kind. */
function place(b: Booking, text: string, input: In): { slotId: string | null; itemId: string | null; confidence: number } {
  const ofKind = input.candidates.filter((c) => c.kind === b.kind);
  if (b.kind === "other" || ofKind.length === 0) return { slotId: null, itemId: null, confidence: 0.1 };
  const hinted = ofKind.find((c) => c.slotId === input.hintSlotId);
  const haystack = new Set(words(`${b.propertyName ?? ""} ${text}`));
  const scored = ofKind.map((c) => {
    const name = words((c.kind === "activity" ? c.label : c.summary.split("·")[0]) ?? "");
    const hits = name.filter((w) => haystack.has(w)).length;
    return { c, score: name.length > 0 ? hits / name.length : 0 };
  }).sort((x, y) => y.score - x.score);
  const best = scored[0];
  if (best && best.score >= 0.5 && (!hinted || best.c === hinted || best.score > (scored.find((s) => s.c === hinted)?.score ?? 0))) return { slotId: best.c.slotId, itemId: best.c.itemId ?? null, confidence: 0.9 };
  if (hinted) return { slotId: hinted.slotId, itemId: hinted.itemId ?? null, confidence: 0.75 };
  const only = ofKind.length === 1 ? ofKind[0] : undefined;
  if (only) return { slotId: only.slotId, itemId: only.itemId ?? null, confidence: 0.8 };
  return { slotId: ofKind[0]?.slotId ?? null, itemId: ofKind[0]?.itemId ?? null, confidence: 0.45 };
}

const EMPTY: Booking = {
  kind: "other", provider: null, confirmationCode: null, travelerNames: [], startDate: null, endDate: null, startTime: null, endTime: null, flightNumbers: [],
  fromAirport: null, toAirport: null, propertyName: null, address: null, pricePaid: null, currency: null, cancellation: null,
};

export const mock: MockFn<"booking_assistant"> = (input) => {
  const text = (input.text ?? "").trim();
  // Demo agents do not read PDFs or images: without text there is nothing to go on, and the engine says so.
  if (!text) return { output: { booking: EMPTY, slotId: null, itemId: null, confidence: 0, note: "No readable text in demo mode." }, notes: ["reading the confirmation"] };
  const booking = readConfirmation(text, input.today);
  return { output: { booking, ...place(booking, text, input), note: null }, notes: ["reading the confirmation", "matching it to your plan"] };
};
