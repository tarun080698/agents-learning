import type { DayPlan, RefineOp } from "@trip/protocol";

/**
 * What a change to the day plan asks for, as exact operations. A request arrives either already as operations (a
 * Critic fix button) or as words; words are read here by rules, once, into the same operations: remove a stop, move
 * it to a day, make a day lighter or fuller, with alternatives kept in order ("remove X, or move it to day 1").
 * Days are 0-based in operations and 1-based in every sentence written from them, so the two can never disagree.
 */

export type Alt = Omit<RefineOp, "or">;
interface Named { id: string; name: string }

const flat = (t: string): string => ` ${t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
const FILLER = new Set(["the", "a", "an", "of", "on", "in", "at", "to", "and", "by", "for", "with", "my", "our", "some", "that", "this", "visit", "trip", "tour", "day", "please", "one", "stop", "sight", "evening", "morning", "afternoon"]);
const COMMON = new Set([...FILLER, "old", "town", "city", "night", "market", "museum", "beach", "walk", "class", "village", "river", "park", "temple", "fort", "point", "view"]);

/** The stops a phrase names, in the order they appear: whole names first (longest first), else the one stop sharing its particular words. */
export function namesIn(phrase: string, list: Named[]): string[] {
  let rest = flat(phrase);
  const hits: { id: string; at: number }[] = [];
  for (const a of [...list].sort((x, y) => y.name.length - x.name.length || x.id.localeCompare(y.id))) {
    const name = flat(a.name).replace(/^ the /, " ");
    if (name.trim().length < 4) continue;
    const at = rest.indexOf(name);
    if (at < 0) continue;
    hits.push({ id: a.id, at });
    rest = `${rest.slice(0, at)} ${"_".repeat(Math.max(0, name.length - 2))} ${rest.slice(at + name.length)}`;
  }
  if (hits.length > 0) return hits.sort((x, y) => x.at - y.at).map((h) => h.id);
  const byId = list.find((a) => a.id === phrase.trim());
  if (byId) return [byId.id];
  const stem = (w: string): string => (w.length > 3 ? w.replace(/s$/, "") : w);
  const asked = new Set(flat(phrase).trim().split(" ").filter((w) => w.length > 2 && !FILLER.has(w)).map(stem));
  if (asked.size === 0) return [];
  let best: { id: string; score: number } | null = null;
  let tie = false;
  for (const a of list) {
    const own = flat(a.name).trim().split(" ").filter((w) => w.length > 2 && !FILLER.has(w)).map(stem);
    const hit = own.filter((w) => asked.has(w));
    const particular = hit.filter((w) => !COMMON.has(w)).length;
    if (particular === 0) continue;
    const score = particular * 2 + hit.length / Math.max(1, own.length);
    if (best === null || score > best.score + 1e-9) { best = { id: a.id, score }; tie = false; }
    else if (Math.abs(score - best.score) <= 1e-9) tie = true;
  }
  return best && !tie ? [best.id] : [];
}

const VERB = "(?:remove|removing|drop|dropping|skip|skipping|cut|cutting|delete|deleting|take out|taking out|leave out|leaving out|move|moving|shift|shifting|put|push|pushing|bring|reschedule|make|making|keep|keeping|leave|swap|replace)";
const REMOVE = /\b(remove|removing|drop|dropping|skip|skipping|cut|cutting|delete|deleting|take out|taking out|leave out|leaving out|get rid of|lose)\b/i;
const MOVE = /\b(?:move|moving|shift|shifting|put|push|pushing|bring|reschedule)\b\s*(.*?)\s*\b(?:to|on|onto|into)\s+(?:the\s+)?day\s+(\d+)((?:\s*(?:,|or|or to|or on)\s*(?:day\s+)?\d+)*)/i;
const LIGHTER = /\b(lighter|light|easier|easy|slower|slow|relaxed|relax|calmer|calm|less|fewer|rest|too (much|many|packed|busy|full)|overpacked|over-packed)\b/i;
const FULLER = /\b(fuller|busier|more|pack in|add more)\b/i;
const KEEP = /^\s*(?:or\s+)?(?:else\s+)?(?:keep|leave)\b/i;
const RATIONALE = /\s+(?:so that|so|because|since|to (?:leave|give|free|make room|avoid|ease|cut|keep the)|which (?:would|will|leaves|gives)|leaving|giving)\b.*$/i;
const DAY = /\bday\s+(\d+)\b/gi;

/**
 * How the words count days. People (and every sentence the engine writes) call the first day "day 1"; a model that was
 * shown 0-based indexes sometimes calls it "day 0". Read from the text itself: a "day 0", a day number past the end,
 * or a named stop said to be on a day it is only on under one of the two readings. Returns 1 (the first day is
 * "day 1") unless the evidence says 0.
 */
export function dayNumbering(text: string, days: DayPlan[], acts: Named[]): 0 | 1 {
  let zero = 0, one = 0;
  const dayOf = new Map<string, number>();
  for (const d of days) for (const i of d.items) if (i.activityId) dayOf.set(i.activityId, d.index);
  if (/\bday\s+0\b/i.test(text)) zero += 3;
  for (const sentence of text.split(/[;\n]+|(?<=[.!?])\s+/)) {
    // Where a move goes to is not where the stop is now: only the other day numbers of the sentence are evidence.
    const to = new Set([...sentence.matchAll(/\b(?:to|onto|into)\s+(?:the\s+)?day\s+(\d+)((?:\s*(?:,|or)\s*(?:day\s+)?\d+)*)/gi)].flatMap((m) => [m[1], ...(m[2] ?? "").match(/\d+/g) ?? []]).map(Number));
    const nums = [...sentence.matchAll(DAY)].map((m) => Number(m[1]));
    for (const n of nums) if (n === days.length) one += 3;
    const here = nums.filter((n) => !to.has(n));
    if (here.length !== 1) continue;
    const n = here[0] as number;
    for (const id of namesIn(sentence, acts.filter((a) => dayOf.has(a.id)))) {
      const on = dayOf.get(id);
      if (on === n && on !== n - 1) zero += 1;
      else if (on === n - 1) one += 1;
    }
  }
  return zero > one ? 0 : 1;
}

/** Reads one request (possibly several sentences) into operations. `numbering` 0 means the words count days from zero. Pure. */
export function readOps(text: string, days: DayPlan[], acts: Named[], o: { dayIndex?: number | null; numbering?: 0 | 1 } = {}): RefineOp[] {
  const numbering = o.numbering ?? dayNumbering(text, days, acts);
  const idx = (n: string | number | undefined): number | null => {
    const i = Number(n) - numbering;
    return Number.isInteger(i) && days.some((d) => d.index === i) ? i : null;
  };
  const dayOf = new Map<string, number>();
  for (const d of days) for (const i of d.items) if (i.activityId) dayOf.set(i.activityId, d.index);
  const alt = (op: Alt["op"], target: string | null, dayIndex: number | null, toDayIndex: number | null = null): Alt => ({ op, target, with: null, dayIndex, ...(toDayIndex != null ? { toDayIndex } : {}) });
  const out: RefineOp[] = [];
  for (const raw of text.split(/[;\n]+|(?<=[.!?])\s+/)) {
    const clause = raw.trim().replace(/[.!?]+$/, "");
    if (!clause) continue;
    // Alternatives: ", or move it to day 1", " or keep the Riverwalk ...". Each is read on its own; "it" is the stop named before.
    const parts = clause.split(new RegExp(`,?\\s+or\\s+(?:else\\s+)?(?=${VERB}\\b)`, "i"));
    const groups: Alt[][] = []; // each entry: alternatives for one thing asked
    let last: string | null = null;
    const alts: Alt[] = [];
    for (const part of parts) {
      if (KEEP.test(part)) { alts.push(alt("keep", namesIn(part, acts)[0] ?? last, null)); continue; }
      const said = part.replace(RATIONALE, "");
      const here = idx(/\b(?:from|on|of|in)\s+day\s+(\d+)\b/i.exec(said)?.[1] ?? /^\s*(?:make|making)?\s*day\s+(\d+)\b/i.exec(said)?.[1]) ?? null;
      const move = MOVE.exec(said);
      const lighter = LIGHTER.test(said.replace(MOVE, " ")) && !/\b(less|fewer|more) (walk|food|time)/i.test(said);
      const fuller = !lighter && FULLER.test(said.replace(MOVE, " ")) && !/\bmore (walk|food|time|eating|to eat|places)/i.test(said);
      const theDay = idx(/\bday\s+(\d+)\b/i.exec(said.replace(MOVE, " "))?.[1]) ?? o.dayIndex ?? null;
      if (move) {
        const phrase = /\b(it|them|this|that)\b/i.test(move[1] ?? "") && namesIn(move[1] ?? "", acts).length === 0 ? null : move[1] ?? "";
        const ids: string[] = phrase === null ? (last ? [last] : []) : namesIn(phrase, acts);
        const toDays = [move[2], ...((move[3] ?? "").match(/\d+/g) ?? [])].map((n) => idx(n)).filter((n): n is number => n !== null);
        const either = / or /i.test(phrase ?? "");
        const made = ids.flatMap((id) => toDays.filter((to) => dayOf.get(id) !== to || toDays.length === 1).map((to) => alt("move", id, dayOf.get(id) ?? null, to)));
        if (made.length > 0) {
          last = ids[ids.length - 1] ?? last;
          // "Move A or B to day 1" and "to day 1 or day 3" are choices; "Move A and B to day 1" are both asked.
          if (either || ids.length <= 1) alts.push(...made); else for (const m of made) groups.push([m]);
        }
        // "Move A to day 3 alongside B": B is to be on that day too.
        const rest = said.slice((move.index ?? 0) + move[0].length);
        if (/\b(alongside|together with|with|next to|beside)\b/i.test(rest) && toDays[0] !== undefined) for (const id of namesIn(rest, acts)) if (!ids.includes(id)) groups.push([alt("move", id, dayOf.get(id) ?? null, toDays[0])]);
        // "Make day 2 lighter by moving X to day 3": whether or not the move can be made, the day is to end up lighter.
        if (lighter && theDay !== null) groups.push([alt("lighten", null, theDay)]);
        continue;
      }
      if (REMOVE.test(said)) {
        const ids: string[] = /\b(it|them)\b/i.test(said) && namesIn(said, acts).length === 0 ? (last ? [last] : []) : namesIn(said.replace(/\bday\s+\d+\b/gi, " "), acts);
        if (ids.length > 0) {
          last = ids[ids.length - 1] ?? last;
          const either = / or /i.test(said) && ids.length > 1;
          const made = ids.map((id) => alt("remove", id, here ?? dayOf.get(id) ?? null));
          if (either || ids.length === 1) alts.push(...made); else for (const m of made) groups.push([m]);
          // "Make day 2 lighter by removing X": X goes, and the day is not filled up again behind it.
          if (lighter && theDay !== null) groups.push([alt("lighten", null, theDay)]);
          continue;
        }
      }
      if (lighter && theDay !== null) alts.push(alt("lighten", null, theDay));
      else if (fuller && theDay !== null) alts.push(alt("fuller", null, theDay));
    }
    if (alts.length > 0) groups.unshift(alts);
    for (const g of groups) {
      const [first, ...rest] = g;
      if (!first) continue;
      // A lone "keep" asks for nothing.
      if (first.op === "keep" && rest.length === 0) continue;
      const key = (a: Alt): string => `${a.op}:${a.target ?? ""}:${a.dayIndex ?? ""}:${a.toDayIndex ?? ""}`;
      const seen = new Set<string>([key(first)]);
      const or = rest.filter((a) => (seen.has(key(a)) ? false : (seen.add(key(a)), true)));
      if (!out.some((x) => key(x) === key(first) && (x.or ?? []).map(key).join("|") === or.map(key).join("|"))) out.push(or.length > 0 ? { ...first, or } : first);
    }
  }
  return out;
}

/** Operations as they came from elsewhere (a Critic fix, the Composer), made exact against this plan: dates to day indexes, names to ids. What does not resolve is dropped. Pure. */
export function resolveOps(ops: RefineOp[], days: DayPlan[], acts: Named[]): RefineOp[] {
  const dayOf = new Map<string, number>();
  for (const d of days) for (const i of d.items) if (i.activityId) dayOf.set(i.activityId, d.index);
  const byDate = (date: string | null | undefined, index: number | null | undefined): number | null => {
    const d = date ? days.find((x) => x.date === date.slice(0, 10)) : undefined;
    if (d) return d.index;
    return index != null && days.some((x) => x.index === index) ? index : null;
  };
  const one = (a: Alt): Alt | null => {
    const moves = a.op === "remove" || a.op === "move" || a.op === "keep";
    const id = a.target ? (acts.find((x) => x.id === a.target)?.id ?? namesIn(a.target, acts)[0] ?? null) : null;
    if (a.op === "remove" || a.op === "move") { if (!id) return null; }
    const dayIndex = byDate(a.date, a.dayIndex) ?? (id ? dayOf.get(id) ?? null : null);
    const toDayIndex = byDate(a.toDate, a.toDayIndex);
    if (a.op === "move" && toDayIndex === null) return null;
    if ((a.op === "lighten" || a.op === "fuller") && dayIndex === null) return null;
    return { op: a.op, target: moves ? id : a.target, with: a.with ?? null, dayIndex, ...(a.op === "move" ? { toDayIndex } : {}) };
  };
  const out: RefineOp[] = [];
  const key = (a: Alt): string => `${a.op}:${a.target ?? ""}:${a.with ?? ""}:${a.dayIndex ?? ""}:${a.toDayIndex ?? ""}`;
  const seen = new Set<string>();
  for (const op of ops) {
    const alts = [op, ...(op.or ?? [])].map(one).filter((x): x is Alt => x !== null);
    const [first, ...rest] = alts;
    if (!first || (first.op === "keep" && rest.length === 0)) continue;
    // Two buttons that ask for the same thing ("make day 2 lighter", twice) ask for it once.
    const whole = alts.map(key).join("|");
    if (seen.has(whole)) continue;
    seen.add(whole);
    out.push(rest.length > 0 ? { ...first, or: rest } : first);
  }
  return out;
}

const NEW_OPS = new Set<RefineOp["op"]>(["remove", "move", "lighten", "fuller", "keep"]);
export const isPlanOp = (op: Alt): boolean => NEW_OPS.has(op.op);

/** One operation in words, days counted from 1: "Remove Willis Tower from day 2", "Move it to day 1", "Make day 3 lighter". */
export function describeOp(op: Alt, acts: Named[], o: { it?: boolean } = {}): string {
  const name = o.it ? "it" : acts.find((a) => a.id === op.target)?.name ?? op.target ?? "that";
  const day = (i: number | null | undefined): string => (i == null ? "" : `day ${i + 1}`);
  switch (op.op) {
    case "remove": return `Remove ${name}${op.dayIndex != null ? ` from ${day(op.dayIndex)}` : ""}`;
    case "move": return `Move ${name} to ${day(op.toDayIndex)}`;
    case "lighten": return `Make ${day(op.dayIndex)} lighter`;
    case "fuller": return `Make ${day(op.dayIndex)} fuller`;
    case "keep": return `Keep ${name} as it is`;
    case "swap": return `Swap ${name} for ${op.with ?? "something else"}${op.dayIndex != null ? ` on ${day(op.dayIndex)}` : ""}`;
    case "add": return `Add ${op.with ?? op.target ?? "it"}${op.dayIndex != null ? ` to ${day(op.dayIndex)}` : ""}`;
    case "more_time": return `More time at ${name}`;
    case "start_later": return "Start the days later";
    case "earlier_nights": return "Earlier nights";
    case "less_walking": return "Less walking";
    case "more_walking": return "More walking";
    case "more_food": return `More food stops${op.dayIndex != null ? ` on ${day(op.dayIndex)}` : ""}`;
  }
}

/** A whole request in one canonical sentence per thing asked, alternatives joined with ", or": what a fix button says and what it does are the same words. */
export function describeOps(ops: RefineOp[], acts: Named[]): string {
  return ops.map((op) => {
    const alts = [op, ...(op.or ?? [])];
    return alts.map((a, k) => {
      const prev = alts[k - 1];
      const text = describeOp(a, acts, { it: k > 0 && !!a.target && a.target === prev?.target });
      return k === 0 ? text : `${text[0]?.toLowerCase()}${text.slice(1)}`;
    }).join(", or ");
  }).join("; ");
}
