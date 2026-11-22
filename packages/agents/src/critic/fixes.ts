import type { ChecklistItem, DayPlan, Finding, RefineOp } from "@trip/protocol";
import { isIsoDate, namedDates } from "../shared/dates";
import { normalize } from "../shared/text";

/**
 * Fixes for the day plan as operations. The model names days by date and stops by name; everything a traveler or the
 * engine reads (day numbers, the instruction, the button label) is written here, in one wording, from what resolved
 * against the plan. Day numbers are always 1-based in text and 0-based in `dayIndex`.
 */

type Days = Pick<DayPlan, "index" | "date" | "items">[];
export type FixOpKind = "remove" | "move" | "lighten" | "fuller" | "swap" | "add";
/** One operation before it is checked: days as plan indexes (0-based) or null. */
export interface RawOp { op: FixOpKind; target: string; with: string; day: number | null; toDay: number | null; or?: RawOp[] }
type Op = NonNullable<NonNullable<Finding["fix"]>["ops"]>[number];

interface Stop { title: string; id: string | null; key: string; days: number[] }

const pad = (s: string) => ` ${normalize(s)} `;

/** Every activity on the plan, with the days it is on. */
export function stopsOf(days: Days): Stop[] {
  const byKey = new Map<string, Stop>();
  for (const d of days) {
    for (const it of d.items) {
      if (it.type !== "activity" && it.type !== "anchor") continue;
      const key = it.activityId ?? normalize(it.title);
      const cur = byKey.get(key) ?? { title: it.title, id: it.activityId ?? null, key: pad(it.title), days: [] };
      if (!cur.days.includes(d.index)) cur.days.push(d.index);
      byKey.set(key, cur);
    }
  }
  return [...byKey.values()];
}

/** The stop a name means: its id, its exact title, or the longest title the words contain (or that contains them). */
export function findStop(name: string, stops: Stop[]): Stop | null {
  const raw = name.trim();
  if (!raw) return null;
  const byId = stops.find((s) => s.id === raw);
  if (byId) return byId;
  const q = pad(raw.replace(/^(the|a|an)\s+/i, ""));
  if (q.trim().length < 3) return null;
  const exact = stops.find((s) => s.key === q);
  if (exact) return exact;
  const hits = stops.filter((s) => s.key.trim().length >= 4 && (q.includes(s.key) || (q.trim().length >= 5 && s.key.includes(q))));
  return hits.sort((a, b) => b.key.length - a.key.length)[0] ?? null;
}

/* ------------------------------------------------------------------ */
/* Which way did the model count the days?                              */
/* ------------------------------------------------------------------ */

const DAY_NO = /\bday[\s-]?(\d{1,2})\b/gi;

/**
 * How a finding's text numbered the days: "zero" when it counts from 0 (it says "day 0", or the stops and dates it
 * names sit on the plan index it calls "day N"), "one" when it counts from 1, null when the text cannot tell.
 */
export function dayBase(text: string, days: Days): "zero" | "one" | null {
  const numbers = [...text.matchAll(DAY_NO)].map((m) => Number(m[1]));
  if (numbers.length === 0) return null;
  const last = Math.max(...days.map((d) => d.index));
  if (numbers.includes(0)) return "zero";
  if (numbers.some((n) => n > last)) return "one";
  const flat = pad(text);
  const evidence = new Set<number>();
  for (const s of stopsOf(days)) if (s.key.trim().length >= 4 && flat.includes(s.key)) for (const d of s.days) evidence.add(d);
  const first = days[0]?.date, end = days[days.length - 1]?.date;
  if (isIsoDate(first) && isIsoDate(end)) {
    const named = namedDates(text, { start: first, end });
    for (const date of [...named.inside, ...named.byWeekday]) {
      const d = days.find((x) => x.date.slice(0, 10) === date);
      if (d) evidence.add(d.index);
    }
  }
  let zero = 0, one = 0;
  for (const n of numbers) {
    if (evidence.has(n)) zero += 1;
    if (evidence.has(n - 1)) one += 1;
  }
  return zero > one ? "zero" : one > zero ? "one" : null;
}

/** "day 0" -> "day 1": rewrites every day number of a text that counted from 0. */
export const shiftDayNumbers = (text: string): string => text.replace(/\b(day)([\s-]?)(\d{1,2})\b/gi, (_, w: string, sep: string, n: string) => `${w}${sep}${Number(n) + 1}`);

/* ------------------------------------------------------------------ */
/* Reading a prose instruction                                          */
/* ------------------------------------------------------------------ */

/**
 * The operations a prose fix asks for ("Remove the Willis Tower visit from day 2 or move it to day 1 so ..."). Only
 * what names a stop on the plan or a day survives; day numbers are read 0-based when `zeroBased`.
 */
export function opsFromProse(instruction: string, days: Days, zeroBased: boolean): RawOp[] {
  const stops = stopsOf(days);
  const idx = (n: string | undefined): number | null => (n === undefined ? null : zeroBased ? Number(n) : Number(n) - 1);
  const groups: RawOp[][] = [];
  let lastTarget: string | null = null;
  let pendingMove: string[] = [];
  const target = (phrase: string): string | null => (/^(it|that|this|them)$/i.test(phrase.trim()) ? lastTarget : findStop(phrase, stops)?.title ?? null);
  for (const chunk of instruction.split(/,?\s+or\s+/i)) {
    const made: RawOp[] = [];
    const pace = chunk.match(/\bmake\s+day\s+(\d{1,2})\s+(lighter|fuller|slower|easier|busier)\b/i);
    const remove = chunk.match(/\b(?:remove|drop|cut|skip)\s+(.+?)(?:\s+(?:from|on)\s+day\s+(\d{1,2})\b|$)/i);
    const move = chunk.match(/\b(?:move|shift)\s+(.+?)(?:\s+(?:from\s+day\s+\d{1,2}\s+)?to\s+day\s+(\d{1,2})\b|$)/i);
    const bare = chunk.match(/^\s*(.+?)\s+to\s+day\s+(\d{1,2})\b/i);
    if (pace) {
      made.push({ op: /fuller|busier/i.test(pace[2]!) ? "fuller" : "lighten", target: "", with: "", day: idx(pace[1]), toDay: null });
    } else if (remove) {
      for (const phrase of remove[1]!.split(/\s+and\s+|,\s*/)) {
        const t = target(phrase);
        if (t) { made.push({ op: "remove", target: t, with: "", day: idx(remove[2]), toDay: null }); lastTarget = t; }
      }
    } else if (move) {
      const t = target(move[1]!);
      if (t && move[2] !== undefined) { made.push({ op: "move", target: t, with: "", day: null, toDay: idx(move[2]) }); lastTarget = t; }
      else if (t) pendingMove.push(t);
    } else if (bare && pendingMove.length > 0) {
      const t = target(bare[1]!);
      // "Move A or B to day 1": the destination belongs to both.
      for (const p of pendingMove) groups.push([{ op: "move", target: p, with: "", day: null, toDay: idx(bare[2]) }]);
      pendingMove = [];
      if (t) made.push({ op: "move", target: t, with: "", day: null, toDay: idx(bare[2]) });
    }
    if (made.length > 0) groups.push(made);
  }
  const [first, ...rest] = groups;
  if (!first) return [];
  if (first.length > 1) return first;
  return [{ ...first[0]!, or: rest.map((g) => g[0]!) }];
}

/* ------------------------------------------------------------------ */
/* Checking operations against the plan and writing them out            */
/* ------------------------------------------------------------------ */

function settleOne(raw: RawOp, days: Days, stops: Stop[]): { op: Op; name: string } | null {
  const has = (i: number | null): i is number => i !== null && days.some((d) => d.index === i);
  const dateOf = (i: number | null) => (i === null ? null : days.find((d) => d.index === i)?.date.slice(0, 10) ?? null);
  const base = { with: null, toDayIndex: null, toDate: null };
  if (raw.op === "lighten" || raw.op === "fuller") {
    if (!has(raw.day)) return null;
    return { op: { op: raw.op, target: null, ...base, dayIndex: raw.day, date: dateOf(raw.day) }, name: "" };
  }
  if (raw.op === "add") {
    const what = (raw.with || raw.target).trim();
    if (!what) return null;
    const day = has(raw.day) ? raw.day : null;
    return { op: { op: "add", target: null, ...base, with: what, dayIndex: day, date: dateOf(day) }, name: what };
  }
  const stop = findStop(raw.target, stops);
  if (!stop) return null;
  // Where the stop really is wins over the day the model wrote next to it.
  const day = has(raw.day) && stop.days.includes(raw.day) ? raw.day : stop.days.length === 1 ? stop.days[0]! : null;
  if (day === null) return null;
  const ref = stop.id ?? stop.title;
  if (raw.op === "remove") return { op: { op: "remove", target: ref, ...base, dayIndex: day, date: dateOf(day) }, name: stop.title };
  if (raw.op === "move") {
    if (!has(raw.toDay) || raw.toDay === day) return null;
    return { op: { op: "move", target: ref, ...base, dayIndex: day, date: dateOf(day), toDayIndex: raw.toDay, toDate: dateOf(raw.toDay) }, name: stop.title };
  }
  const incoming = raw.with.trim();
  if (!incoming) return null;
  const known = findStop(incoming, stops);
  return { op: { op: "swap", target: ref, ...base, with: known?.id ?? known?.title ?? incoming, dayIndex: day, date: dateOf(day) }, name: `${stop.title}\u0000${known?.title ?? incoming}` };
}

function phrase(op: Op, name: string, sameAs: string | null): string {
  const n = (i: number | null | undefined) => (i === null || i === undefined ? "" : `day ${i + 1}`);
  const [a, b] = name.split("\u0000");
  const what = sameAs !== null && sameAs === a ? "it" : a ?? "";
  switch (op.op) {
    case "remove": return `Remove ${what} from ${n(op.dayIndex)}`;
    case "move": return `Move ${what} to ${n(op.toDayIndex)}`;
    case "lighten": return `Make ${n(op.dayIndex)} lighter`;
    case "fuller": return `Make ${n(op.dayIndex)} fuller`;
    case "swap": return `Swap ${what} for ${b ?? ""} on ${n(op.dayIndex)}`;
    default: return op.dayIndex === null ? `Add ${a}` : `Add ${a} on ${n(op.dayIndex)}`;
  }
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/**
 * Checks operations against the plan (the stop must be on it, the days must be days of it) and writes the fix from
 * what is left: "Remove Willis Tower from day 2, or move it to day 1". Null when nothing resolves.
 */
export function fixFromOps(raws: RawOp[], days: Days): NonNullable<Finding["fix"]> | null {
  const stops = stopsOf(days);
  const ops: RefineOp[] = [];
  const texts: string[] = [];
  let label = "";
  for (const raw of raws) {
    const chain = [raw, ...(raw.or ?? [])].map((r) => settleOne(r, days, stops)).filter((x): x is { op: Op; name: string } => x !== null);
    const [head, ...alts] = chain.filter((c, i) => chain.findIndex((x) => JSON.stringify(x.op) === JSON.stringify(c.op)) === i);
    if (!head) continue;
    const headName = head.name.split("\u0000")[0] ?? "";
    const first = phrase(head.op, head.name, null);
    if (!label) label = first;
    texts.push([first, ...alts.map((a) => lowerFirst(phrase(a.op, a.name, headName || null)))].join(", or "));
    ops.push(alts.length > 0 ? { ...head.op, or: alts.map((a) => a.op) } : head.op);
  }
  if (ops.length === 0) return null;
  // Several steps are separate sentences joined by "; ", the same way a traveler's own list of changes is written.
  const instruction = texts.join("; ");
  return { label: instruction.length <= 60 ? instruction : label, instruction, ops };
}

/* ------------------------------------------------------------------ */
/* Severity                                                             */
/* ------------------------------------------------------------------ */

const PAPERWORK = /\b(e-?visa|visa|e-?voa|eta|esta|k-eta|entry (card|form|paperwork|permit|requirements?|rules?)|arrival card|authori[sz]ation|insurance|vaccin\w*|permit|deadline|apply by|applied for|to-?do)\b/i;
const IMPOSSIBLE = /\b(refused|denied|expired|expires before|too late|(has|have|already) passed|missed|no longer possible|not possible|impossible|ineligible|cannot be (issued|obtained|granted))\b/i;

/**
 * A blocker is for a trip that cannot work. Something still to do before a deadline that has not passed (an e-visa
 * to apply for, insurance to buy) is a warning: it must not stop the plan from being locked.
 */
export function capSeverity(f: Pick<Finding, "severity" | "slotId" | "title" | "detail">, ctx: { today: string; logistics: Pick<ChecklistItem, "category" | "deadline">[] }): Finding["severity"] {
  if (f.severity !== "blocker") return f.severity;
  const text = `${f.title}. ${f.detail}`;
  if (f.slotId !== "logistics" && !PAPERWORK.test(text)) return "blocker";
  const today = ctx.today.slice(0, 10);
  const listed = ctx.logistics.filter((l) => (l.category === "entry" || l.category === "insurance") && isIsoDate(l.deadline)).map((l) => l.deadline!.slice(0, 10));
  // The checklist's own deadlines decide; only without one are the dates in the text read.
  const deadlines = listed.length > 0 ? listed : [...text.matchAll(/\b\d{4}-\d{2}-\d{2}\b/g)].map((m) => m[0]);
  const allPassed = deadlines.length > 0 && deadlines.every((d) => d < today);
  return allPassed || (deadlines.length === 0 && IMPOSSIBLE.test(text)) ? "blocker" : "warning";
}
