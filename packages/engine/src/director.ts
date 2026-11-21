import { unpriced } from "./faults";
import { DUEL_BANK } from "@trip/knowledge";
import type { AgentId, Trait } from "@trip/protocol";
import { algos } from "./algos";
import type { DuelSpec } from "./contracts";
import { packFor } from "./context";
import { buildReviewCard, rebuildSlotCard } from "./cards";
import { PRIMARY, decide, demoteCard, emitCard, isActive, isDecided, isLocked, isSettled, resetSlot, retireCard, say, showCard } from "./ops";
import { kindOf, routeDecided, workingRoute, STAY } from "./slots";
import type { CardRec, TripState } from "./state";
import { frag, lowerFirst, money, plural, sentence } from "./text";

/**
 * The Director: decides what becomes visible, and when. Result handlers only create candidates.
 *  - exactly one unanswered primary card at a time, released in leverage order among the ones that are ready
 *  - every primary card is preceded by a short Concierge line built from templates (no model call)
 *  - waits are filled with a duel or a discovery; fillers never hold back a primary card
 *  - notices appear at once, but only one that needs a choice at a time
 */

const WAIT_AGENTS: ReadonlySet<AgentId> = new Set<AgentId>(["strategist", "flight_scout", "stay_scout", "experience_curator", "logistics_officer", "composer", "critic", "food_scout"]);
/** Duels are a way to pass a wait, not a questionnaire: few (the `duels.max` flag), spread over the journey, never a burst. */
const MAX_DUELS_PER_CHAPTER = 2;
/** The vibe board shows both sides of this many taste questions as tiles (six to nine, per the card catalog). */
const VIBE_QUESTIONS = 4;

type Readiness = "ready" | "wait" | "gone";

function readiness(s: TripState, c: CardRec): Readiness {
  const t = c.payload.type;
  if (t === "ask" || t === "gate") return "ready";
  const slot = c.slotId ? s.slot(c.slotId) : undefined;
  if (!slot || slot.status !== "options_ready") return "gone";
  if (t === "review") return "ready";
  if (slot.speculative || !isSettled(s.slot("brief"))) return "wait";
  return "ready";
}

function rank(s: TripState, c: CardRec): number {
  if (c.payload.type === "ask") return 0;
  if (c.slotId && c.slotId === s.meta.flags.focus) return 1;
  const kind = c.slotId ? kindOf(c.slotId) : "review";
  switch (kind) {
    case "route": return 10;
    case "flights": return 20;
    case "stay": {
      const i = workingRoute(s)?.data.bases.findIndex((b) => `${STAY}${b.id}` === c.slotId) ?? 0;
      return 30 + Math.max(0, i);
    }
    case "days": return 50;
    case "dining": return 60;
    case "logistics": return 70;
    default: return 90;
  }
}

/** Concierge line that leads into a primary card: the pick and its reason, two sentences at most. */
function preMessage(s: TripState, c: CardRec): string | null {
  const p = c.payload;
  switch (p.type) {
    case "ask":
      if (p.questions.length === 1 && p.questions[0]?.id === "budget") return "One optional question while I sketch the routes: a rough budget lets me pitch the stays right. Skip it if you'd rather not say.";
      return s.cards.some((x) => x.payload.type === "ask" && x.state === "answered") ? "One more thing I need before I can search properly." : null;
    case "options": {
      // Sentence one names the pick, sentence two is its reason, exactly as ranked or as the strategist put it.
      const pick = s.option(p.pickId)?.title ?? "the first one";
      const why = sentence(p.because);
      const kind = kindOf(p.slotId);
      if (kind === "route") {
        const nights = s.trip.brief.nights;
        return `${plural(p.optionIds.length, "way")} to spend ${nights != null ? plural(nights, "night") : "this trip"}; my pick is ${pick}. ${why}`.trim();
      }
      if (kind === "flights") return `${s.slotMeta(p.slotId).label === "Getting there" ? "Ways to get there" : "Flights"} are in; my pick is ${pick}. ${why}`.trim();
      const base = workingRoute(s)?.data.bases.find((b) => `${STAY}${b.id}` === p.slotId)?.name;
      return `Stays${base ? ` in ${base}` : ""} are ready; my pick is ${pick}. ${why}`.trim();
    }
    case "day_plan": {
      // "Built around X" only when X is really on the plan.
      const anchored = p.days.some((d) => d.items.some((i) => i.type === "anchor"));
      const anchor = anchored ? s.meta.discovery.accepted[0]?.title : undefined;
      const flagged = p.findings.filter((f) => f.severity !== "info").length;
      const lead = `Your ${plural(p.days.length, "day")}${anchor ? `, built around ${/^[A-Z][\p{L}'-]* [A-Z]/u.test(anchor) ? anchor : lowerFirst(anchor)}` : ""}.`; // a name ("Chicago River ...") keeps its capital
      return flagged > 0 ? `${lead} The Critic flagged ${plural(flagged, "thing")} worth a look.` : lead;
    }
    case "dining":
      return p.summary ? `Food is sorted. ${p.summary}` : "Food is sorted, with places close to each day's route.";
    case "checklist": {
      const open = p.items.filter((i) => i.choices.length > 0 && i.choice == null).length;
      return open > 0 ? `A short before-you-go list. ${open} ${open === 1 ? "item needs" : "items need"} a quick call from you.` : "A short before-you-go list, nothing urgent.";
    }
    case "review": {
      const blockers = p.findings.filter((f) => f.severity === "blocker").length;
      const warnings = p.findings.filter((f) => f.severity === "warning").length;
      const total = `${money(p.budget.total, p.budget.currency)}${p.budget.cap != null ? ` of ${money(p.budget.cap, p.budget.currency)}` : ""}`;
      if (blockers > 0) return `Almost there: ${plural(blockers, "blocker")} to clear before this can lock. The total stands at ${total}.`;
      const open = unpriced(s).length;
      return `Everything is decided: ${total}${open > 0 ? ` plus ${plural(open, "ticket")} not priced yet` : ""}, ${warnings > 0 ? plural(warnings, "warning") : "no warnings"}. Ready to lock when you are.`;
    }
    default:
      return null;
  }
}

function release(s: TripState, c: CardRec): void {
  const pre = c.meta.pre ?? preMessage(s, c);
  c.meta.pre = null;
  if (pre) c.meta.preId = say(s, pre).id;
  showCard(s, c);
  if (c.payload.type === "review") s.meta.flags.express = false;
  if (c.slotId && s.meta.flags.focus === c.slotId) s.meta.flags.focus = null;
}

/** Express lane: take the recommendation as soon as it is ready. Returns false when the card needs the traveler. */
function autoAccept(s: TripState, c: CardRec): boolean {
  const p = c.payload;
  const slot = c.slotId ? s.slot(c.slotId) : undefined;
  if (!slot) return false;
  if (p.type === "options") decide(s, slot, { optionId: p.pickId, by: "express", reason: frag(p.because) || "Best fit", card: c });
  else if (p.type === "day_plan" || p.type === "dining" || p.type === "checklist") decide(s, slot, { optionId: p.optionId, by: "express", reason: "Accepted as proposed", card: c });
  else return false;
  return true;
}

function releaseNotices(s: TripState): void {
  for (const c of s.cards) {
    if (c.state !== "candidate" || c.payload.type !== "notice") continue;
    // A notice raised by speculative research waits until that research is for the chosen path.
    if (c.slotId && s.slot(c.slotId)?.speculative) continue;
    if (c.payload.choices.length === 0) { showCard(s, c); continue; }
    if (s.meta.flags.express && c.meta.defaultChoice) {
      c.payload.choice = c.meta.defaultChoice;
      c.shownAt = s.clock();
      c.state = "answered";
      continue;
    }
    const open = s.cards.some((x) => x.state === "shown" && x.payload.type === "notice" && x.payload.choices.length > 0 && x.payload.choice == null);
    if (!open) showCard(s, c);
  }
}

const chapterOf = (s: TripState): string => {
  if (!routeDecided(s)) return "shape";
  if (!isSettled(s.slot("flights"))) return "bookends";
  if (!s.slots.filter((x) => x.kind === "stay").every((x) => isSettled(x))) return "beds";
  if (!isDecided(s.slot("days"))) return "days";
  return "details";
};

/** A quiet acknowledgement when a chapter closes and the next card is still cooking. At most one per chapter. */
function chapterAck(s: TripState): void {
  if (!routeDecided(s)) return;
  const stays = s.slots.filter((x) => x.kind === "stay");
  const open = (slotId: string): boolean => { const x = s.slot(slotId); return !!x && !isSettled(x) && x.status !== "failed"; };
  let key: string;
  let line: string;
  const ground = s.slotMeta("flights").label === "Getting there";
  if (open("flights")) { key = "flights"; line = `${workingRoute(s)?.data.name ?? "That route"} it is. I'm lining up ${ground ? "how to get there" : "flights"} and stays now.`; }
  else if (stays.some((x) => open(x.slotId))) { key = "stays"; line = `${ground ? "Getting there is" : "Flights are"} set. Stays are next.`; }
  else if (open("days")) { key = "days"; line = `${ground ? "The journey" : "Flights"} and beds are set. I'm composing your days around them.`; }
  else if (open("dining") || open("logistics")) { key = "details"; line = "Days are set. Food and the before-you-go list are next."; }
  else { key = "review"; line = "That's every decision made. One last check before you lock."; }
  // Passing a chapter without a wait uses up its acknowledgement too.
  const order = ["flights", "stays", "days", "details", "review"];
  const already = s.meta.acked.includes(key);
  for (const k of order.slice(0, order.indexOf(key) + 1)) if (!s.meta.acked.includes(k)) s.meta.acked.push(k);
  const last = [...s.cards].filter((c) => c.state === "shown" || c.state === "answered").sort((a, b) => (a.shownAt ?? "").localeCompare(b.shownAt ?? "")).pop();
  if (already || last?.payload.type === "message") return;
  say(s, line);
}

function tryDiscovery(s: TripState): boolean {
  if (!s.flags["discoveries.enabled"] || !routeDecided(s) || isDecided(s.slot("days"))) return false;
  const dm = s.meta.discovery;
  const chapter = chapterOf(s);
  if (dm.chapters.includes(chapter)) return false;
  const d = dm.pool.find((x) => !dm.shown.includes(x.id));
  if (!d) return false;
  emitCard(
    s,
    { type: "discovery", discoveryId: d.id, title: d.title, detail: d.detail, image: d.image, addLabel: `Add to Day ${d.suggestedDayIndex + 1}`, sources: d.sources },
    { state: "shown", score: { infoGain: 0.5 } },
  );
  dm.shown.push(d.id);
  dm.chapters.push(chapter);
  return true;
}

/** The duel bank for this trip (the destination's own duels first) and what the open options would be separated by. */
function duelContext(s: TripState): { bank: DuelSpec[]; candidateTags: Partial<Record<Trait, number>>[] } {
  const pack = packFor(s.trip.brief);
  const bank: DuelSpec[] = [...(pack?.duels ?? []), ...DUEL_BANK];
  const candidateTags: Partial<Record<Trait, number>>[] = [];
  for (const o of s.options) {
    if (o.status !== "proposed" || !("traitTags" in o.data) || isDecided(s.slot(o.slotId))) continue;
    candidateTags.push(o.data.traitTags);
  }
  return { bank, candidateTags };
}

/**
 * The vibe board (`duels.style` = "vibe_board"): one grid of photo tiles to tap, served once in place of every duel.
 * The tiles are the two sides of the most informative taste questions, so each tap is the same evidence a duel gives.
 */
function tryVibeBoard(s: TripState): boolean {
  if (s.meta.vibeShown || s.meta.duels.skipsInRow >= 2) return false;
  const { bank, candidateTags } = duelContext(s);
  const asked: Trait[] = [...s.meta.duels.asked];
  const tiles: { id: string; label: string; image: string | null; trait: Trait; delta: number }[] = [];
  for (let i = 0; i < VIBE_QUESTIONS; i++) {
    const pick = algos.pickDuel({ taste: s.taste, bank, asked, candidateTags });
    if (!pick) break;
    asked.push(pick.trait);
    tiles.push({ id: `${pick.trait}:a`, label: pick.a.label, image: pick.a.image, trait: pick.trait, delta: pick.a.delta });
    tiles.push({ id: `${pick.trait}:b`, label: pick.b.label, image: pick.b.image, trait: pick.trait, delta: pick.b.delta });
  }
  if (tiles.length < 4) return false;
  emitCard(s, { type: "vibe_board", tiles }, { state: "shown", score: { infoGain: 0.6 } });
  s.meta.vibeShown = true;
  s.meta.duels.asked = asked;
  s.event("engagement.vibe_board", { tiles: tiles.length });
  return true;
}

function tryDuel(s: TripState): boolean {
  const dm = s.meta.duels;
  if (!s.flags["duels.enabled"]) return false;
  if (s.flags["duels.style"] === "vibe_board") return tryVibeBoard(s);
  // Two skips in a row: the traveler is not here for quizzes. No more duels on this trip; memory and defaults carry it.
  if (dm.shown >= s.flags["duels.max"] || dm.skipsInRow >= 2) return false;
  // At most two per chapter (so at most two before the first options card), however fast they are answered.
  const chapter = chapterOf(s);
  const inChapter = dm.chapters?.[chapter] ?? 0;
  if (inChapter >= MAX_DUELS_PER_CHAPTER) return false;
  const { bank, candidateTags } = duelContext(s);
  const pick = algos.pickDuel({ taste: s.taste, bank, asked: dm.asked, candidateTags });
  if (!pick) return false;
  emitCard(s, { type: "duel", trait: pick.trait, infoGain: pick.infoGain, a: pick.a, b: pick.b }, { state: "shown", score: { infoGain: pick.infoGain } });
  dm.shown++;
  dm.chapters = { ...(dm.chapters ?? {}), [chapter]: inChapter + 1 };
  dm.asked.push(pick.trait);
  return true;
}

function fillers(s: TripState): void {
  if (s.meta.flags.express || !isSettled(s.slot("brief"))) return;
  if (s.cards.some((c) => c.state === "shown" && PRIMARY.has(c.payload.type))) return;
  if (!s.tasks.some((t) => isActive(t) && WAIT_AGENTS.has(t.agent))) return;
  chapterAck(s);
  const openNotice = s.cards.some((c) => c.state === "shown" && c.payload.type === "notice" && c.payload.choices.length > 0 && c.payload.choice == null);
  const openFiller = s.cards.some((c) => c.state === "shown" && (c.payload.type === "duel" || c.payload.type === "discovery" || c.payload.type === "vibe_board"));
  if (openNotice || openFiller) return;
  if (!tryDiscovery(s)) tryDuel(s);
}

/**
 * Leverage order: ask -> route -> flights -> each stay (route order) -> days -> dining -> checklist -> review.
 * The order is strict while research is running: if the next card in line is still being prepared, later cards
 * wait and fillers cover the gap. A slot that is stuck (nothing running for it) never holds the queue.
 */
function nextPrimary(s: TripState, ready: CardRec[]): CardRec | null {
  const ask = ready.find((c) => c.payload.type === "ask");
  if (ask) return ask;
  const focus = s.meta.flags.focus;
  const stays = workingRoute(s)?.data.bases.map((b) => `${STAY}${b.id}`) ?? [];
  const order = [...(focus ? [focus] : []), "route", "flights", ...stays, "days", "dining", "logistics", "review"];
  const working = s.tasks.some((t) => isActive(t) && WAIT_AGENTS.has(t.agent));
  const seen = new Set<string>();
  for (const slotId of order) {
    if (seen.has(slotId)) continue;
    seen.add(slotId);
    const slot = s.slot(slotId);
    if (!slot) continue;
    const card = ready.find((c) => c.slotId === slotId);
    if (card) return card;
    const coming = slot.status === "empty" || slot.status === "researching" || slot.status === "stale" || slot.status === "options_ready";
    if (slotId !== focus && coming && working) return null;
  }
  return ready.find((c) => !c.slotId || !seen.has(c.slotId)) ?? null;
}

/** One pass. Returns true when it made a decision itself (express lane), so the tick plans again. */
export function direct(s: TripState): boolean {
  if (!s.meta.intakeDone) return false;
  releaseNotices(s);
  if (isLocked(s)) return false;

  // Cards whose slot moved on are pulled; cards that became speculative again go back in the queue.
  for (const c of s.cards) {
    if (!PRIMARY.has(c.payload.type) || !(c.state === "shown" || c.state === "candidate")) continue;
    const r = readiness(s, c);
    if (r === "gone") retireCard(s, c);
    else if (r === "wait" && c.state === "shown") demoteCard(s, c);
  }
  if (isDecided(s.slot("days"))) for (const c of s.cards) if (c.payload.type === "discovery" && c.state === "shown") c.state = "retired";
  // Self-heal: a slot that has options but no card to answer gets its card back.
  for (const slot of [...s.slots]) {
    if (slot.status !== "options_ready" || slot.kind === "brief") continue;
    if (s.cards.some((c) => c.slotId === slot.slotId && PRIMARY.has(c.payload.type) && c.payload.type !== "gate" && (c.state === "candidate" || c.state === "shown"))) continue;
    const rebuilt = slot.kind === "review" ? buildReviewCard(s, s.meta.findings.final) : rebuildSlotCard(s, slot.slotId);
    if (!rebuilt) resetSlot(s, slot, { remove: false });
  }

  const shown = (): CardRec[] => s.cards.filter((c) => c.state === "shown" && PRIMARY.has(c.payload.type));

  // A gate pre-empts everything else: one consequential step at a time.
  const gate = s.cards.find((c) => c.payload.type === "gate" && (c.state === "shown" || c.state === "candidate"));
  if (gate) {
    for (const c of shown()) if (c !== gate) demoteCard(s, c);
    if (gate.state === "candidate") showCard(s, gate);
    return false;
  }

  let open = shown().sort((a, b) => rank(s, a) - rank(s, b));
  for (const extra of open.slice(1)) demoteCard(s, extra);
  open = open.slice(0, 1);

  const ready = s.cards
    .filter((c) => c.state === "candidate" && PRIMARY.has(c.payload.type) && readiness(s, c) === "ready")
    .sort((a, b) => rank(s, a) - rank(s, b));

  // "Show me hotels first": the focused slot jumps the queue once its card is ready.
  const focus = s.meta.flags.focus;
  const current = open[0];
  if (focus && current && current.slotId !== focus && current.payload.type !== "ask" && ready.some((c) => c.slotId === focus)) {
    demoteCard(s, current);
    ready.push(current);
    ready.sort((a, b) => rank(s, a) - rank(s, b));
    open = [];
  }

  const target = open[0] ?? nextPrimary(s, ready);
  if (target && s.meta.flags.express && autoAccept(s, target)) return true;
  if (open.length === 0 && target) release(s, target);

  fillers(s);
  return false;
}

/** Short label for trip lists: what the traveler is expected to do next. */
export function nextActionLabel(s: TripState): string | null {
  if (isLocked(s)) return null;
  const c = s.cards.find((x) => x.state === "shown" && PRIMARY.has(x.payload.type));
  if (c) {
    switch (c.payload.type) {
      case "ask": return "Answer a quick question";
      case "options": return `Pick: ${s.slotMeta(c.payload.slotId).label}`;
      case "day_plan": return "Review your days";
      case "dining": return "Review dining picks";
      case "checklist": return "Go through the before-you-go list";
      case "review": return "Review and lock";
      case "gate": return "Confirm the change";
      default: return null;
    }
  }
  if (s.tasks.some((t) => isActive(t))) return "Researching";
  return null;
}
