import type { Activity, DayItem, DayPlan } from "@trip/protocol";
import { normalize } from "../shared/text";
import type { MockFn } from "../shared/types";

/** Day titles keyed by the activity that defines the day (first match wins, in this order). */
const TITLES: [string, string][] = [
  ["hoi-an-lantern-boat", "Lanterns and a soft landing"],
  ["my-son-sanctuary", "My Son at opening, then the herb gardens"],
  ["cam-thanh-basket-boats", "Basket boats and the beach"],
  ["an-bang-beach", "A slow day by the sea"],
  ["marble-mountains", "Marble Mountains and the river by night"],
  ["han-market", "Han Market, then home"],
  ["hue-imperial-city", "Inside the citadel"],
  ["ha-long-bay-cruise", "Out among the islands"],
  ["trang-an-boat-tour", "Rivers under the karst"],
  ["hanoi-old-quarter-walk", "The Old Quarter on foot"],
  ["cai-rang-floating-market", "Dawn on the river"],
  ["war-remnants-museum", "Saigon, then and now"],
];

const TIPS: Record<string, string> = {
  "hoi-an-lantern-boat": "Go just after sunset; boats leave from the steps by the An Hoi footbridge and the ride is about 20 minutes.",
  "my-son-sanctuary": "Be at the gate for the 06:00 opening: cool air, soft light and an hour before the tour buses.",
  "tra-que-cooking-class": "Booked for the late-morning session so there is time to get back from My Son.",
  "cam-thanh-basket-boats": "Agree the price per boat before you get in, and bring a hat.",
  "an-bang-beach": "Loungers are free if you order a drink; the sea is calmest before the afternoon breeze.",
  "marble-mountains": "Take the lift up and the stairs down; the cave shrines are cooler than the summit.",
  "han-river-night-cruise": "Sit on the upper deck on the left side for the bridges.",
  "dragon-bridge-fire-show": "Stand near the dragon's head on the east bank and expect spray.",
  "han-market": "Dried mango, coffee and chilli jam upstairs make easy gifts; leave for the airport by 10:30.",
  "hoi-an-old-town-walk": "The ticket booths sell a five-sight pass; the Tan Ky house and the Fujian hall are the pick.",
};

const isActivity = (it: DayItem) => it.type === "activity" || it.type === "anchor";
const short = (title: string) => title.replace(/^Demo:\s*/i, "").replace(/\s*\(.*\)/, "").replace(/ on the .*$| at (?:sunrise|sunset|dawn)$| afternoon$| evening$/i, "").replace(/^./, (ch) => ch.toUpperCase());
/** Mid-sentence form: place names keep their capitals; a demo placeholder ("Demo: A museum in ...") starts in lower case. */
const mid = (title: string) => (/^Demo:/i.test(title) ? short(title).replace(/^./, (ch) => ch.toLowerCase()) : short(title));

function titleFor(day: DayPlan, total: number): string {
  const ids = new Set(day.items.map((it) => it.activityId).filter(Boolean));
  for (const [id, title] of TITLES) if (ids.has(id)) return title;
  const acts = day.items.filter(isActivity);
  if (day.index === 0 && day.items.some((it) => it.type === "arrival")) return acts[0] ? `Arrive, then ${mid(acts[0].title)}` : "Arrive and settle in";
  if (day.index === total - 1 && day.items.some((it) => it.type === "departure")) return acts[0] ? `${short(acts[0].title)}, then home` : "One last morning";
  if (acts.length >= 2) return `${short(acts[0]!.title)} and ${mid(acts[1]!.title)}`;
  if (acts.length === 1) return short(acts[0]!.title);
  return "An open day";
}

function summaryFor(day: DayPlan, slower: boolean): string {
  const arrival = day.items.find((it) => it.type === "arrival");
  const departure = day.items.find((it) => it.type === "departure");
  const acts = day.items.filter(isActivity);
  const parts: string[] = [];
  if (arrival) parts.push(`Land at ${arrival.end || arrival.start} and transfer`);
  if (slower) {
    if (acts[0]) parts.push(`${short(acts[0].title)} at ${acts[0].start}`);
    parts.push("a long lunch");
    parts.push(acts.length > 1 ? `${mid(acts[acts.length - 1]!.title)} from ${acts[acts.length - 1]!.start}` : "the afternoon left open");
    return `${parts.join(", ")}. Nothing else changed.`;
  }
  acts.slice(0, 4).forEach((a, i) => parts.push(i === 0 && !arrival ? `${short(a.title)} at ${a.start}` : `${mid(a.title)} at ${a.start}`));
  if (departure) parts.push(`leave for the airport by ${departure.start}`);
  if (parts.length === 0) return "Nothing fixed today; keep it for wandering.";
  const text = parts.join(", ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

export const mock: MockFn<"composer"> = (input) => {
  const { schedule, refine, activities } = input;
  const text = refine?.text.toLowerCase() ?? "";
  const target = refine?.dayIndex ?? null;
  const slower = /\b(slow\w*|relax\w*|easier|easy|lighter|less|calm\w*|rest|chill)\b/.test(text);
  const busier = /\b(more|busier|pack\w*|fuller|add)\b/.test(text) && !slower;

  const days = schedule.map((day) => {
    const itemNotes: Record<string, string> = {};
    for (const it of day.items) if (it.activityId && TIPS[it.activityId]) itemNotes[it.id] = TIPS[it.activityId]!;
    const isTarget = refine !== null && (target === null || target === day.index);
    return { index: day.index, title: isTarget && slower ? `${titleFor(day, schedule.length)}, unhurried` : titleFor(day, schedule.length), summary: summaryFor(day, isTarget && slower), itemNotes };
  });

  let solverHints: { energyBudgetByDay: Record<string, number>; drop: string[]; pin: { activityId: string; dayIndex: number }[] } | null = null;
  if (refine) {
    const energyBudgetByDay: Record<string, number> = {};
    const indexes = target === null ? schedule.map((d) => d.index) : [target];
    if (slower) for (const i of indexes) energyBudgetByDay[String(i)] = 0.35;
    else if (busier) for (const i of indexes) energyBudgetByDay[String(i)] = 0.9;
    const drop: string[] = [];
    const dropMatch = text.match(/\b(?:drop|skip|remove|no|without|cut)\s+(?:the\s+)?(.+?)(?:\.|,|$| on | from )/);
    if (dropMatch) {
      const wanted = normalize(dropMatch[1]!);
      const hit = activities.find((a: Activity) => wanted.length > 3 && (normalize(a.name).includes(wanted) || wanted.split(" ").filter((w) => w.length > 3).some((w) => normalize(a.name).includes(w))));
      if (hit) drop.push(hit.id);
    }
    if (Object.keys(energyBudgetByDay).length > 0 || drop.length > 0) solverHints = { energyBudgetByDay, drop, pin: [] };
  }

  return {
    output: { days, solverHints },
    notes: refine ? [target === null ? "re-reading the whole plan" : `re-planning day ${target + 1}`, "rewriting the day's story"] : ["clustering stops by neighbourhood", "writing each day's story", "adding practical notes"],
  };
};
