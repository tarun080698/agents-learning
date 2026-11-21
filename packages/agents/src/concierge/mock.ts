import type { Action } from "@trip/protocol";
import { addDays, parseDates } from "../shared/dates";
import { normalize, wordToNumber } from "../shared/text";
import type { MockFn } from "../shared/types";
import { parseNights } from "../intake/mock";

const STOP = new Set(["the", "one", "a", "an", "please", "that", "this", "i", "ill", "take", "go", "with", "want", "lets", "let", "s", "do", "it", "option", "pick", "choose", "me", "for", "to", "on", "in", "of", "and"]);

/** Deterministic interpreter for free text: maps the common phrases of the journey to typed actions. */
export const mock: MockFn<"concierge"> = (input) => {
  const text = input.message.trim();
  const t = normalize(text);
  const optionCards = input.visibleCards.filter((c) => c.type === "options" && c.slotId && c.options.length > 0);
  const current = optionCards[optionCards.length - 1] ?? null;
  const actions: Action[] = [];
  const done = (reply: string, notes: string[] = ["reading your message"]) => ({ output: { reply, actions }, notes });

  if (/\b(undo|go back|revert)\b/.test(t)) {
    actions.push({ type: "undo" });
    return done("Undone. The previous choice is back on the table.");
  }
  if (/\b(plan it for me|you decide everything|finish (?:it|the rest)|just plan it|express)\b/.test(t)) {
    actions.push({ type: "express" });
    return done("On it. I'll take the best fit for everything that's still open and show you the whole plan.");
  }
  if (/\b(lock (?:it|the plan|this)|book it|looks? (?:great|perfect) lock)\b/.test(t)) {
    actions.push({ type: "lock" });
    return done("Locking it in now.");
  }

  const dayMatch = t.match(/\bday (\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\b/);
  const hasDays = input.slots.some((s) => s.slotId === "days") || input.visibleCards.some((c) => c.type === "day_plan");
  if (dayMatch && hasDays) {
    const n = wordToNumber(dayMatch[1]!) ?? 1;
    actions.push({ type: "refine", slotId: "days", text, dayIndex: Math.max(0, n - 1) });
    return done(`Reworking day ${n} only; nothing else changes.`, ["reading your message", `re-planning day ${n}`]);
  }

  const dates = parseDates(text, input.today);
  if (dates.start) {
    const nights = input.brief.nights ?? parseNights(text);
    const end = dates.end ?? (nights ? addDays(dates.start, nights) : null);
    actions.push({ type: "edit_brief", patch: { dates: { start: dates.start, end, hint: null } }, confirmed: false });
    return done(end ? `Got it: ${dates.start} to ${end}.` : `Got it: starting ${dates.start}.`);
  }

  if (current?.slotId) {
    if (/\b(you pick|you choose|your call|you decide|surprise me|whatever you think|dealers choice)\b/.test(t)) {
      actions.push({ type: "delegate", slotId: current.slotId });
      return done("Done. I've taken the best fit; easy to change.");
    }
    if (/\b(why|how come|explain)\b/.test(t)) {
      actions.push({ type: "explain", slotId: current.slotId });
      return done("Here's the reasoning behind that pick.");
    }
    const role = /\b(best fit|your pick|recommended|first one|top one)\b/.test(t) ? "best_fit" : /\b(value|cheapest|budget one)\b/.test(t) ? "best_value" : /\b(wildcard|wild card|surprise)\b/.test(t) ? "wildcard" : null;
    const byRole = role ? current.options.find((o) => o.role === role) : undefined;
    const words = t.split(" ").filter((w) => w.length > 2 && !STOP.has(w));
    const scored = current.options
      .map((o) => ({ o, score: words.filter((w) => normalize(o.title).split(" ").some((ow) => ow === w || (w.length > 4 && ow.startsWith(w.slice(0, 5))))).length }))
      .sort((a, b) => b.score - a.score);
    const byTitle = scored[0] && scored[0].score > 0 && scored[0].score > (scored[1]?.score ?? 0) ? scored[0].o : undefined;
    const chosen = byRole ?? byTitle;
    if (chosen && !/\b(cheaper|closer|quieter|more|less|instead|different|other options|without|not)\b/.test(t)) {
      actions.push({ type: "choose", slotId: current.slotId, optionId: chosen.optionId, reason: text });
      return done(`${chosen.title} it is.`);
    }
    actions.push({ type: "refine", slotId: current.slotId, text });
    return done("Looking again with that in mind.", ["reading your message", "turning that into a filter"]);
  }

  const lower = t;
  const focus = /\b(hotel|stay|where to sleep)\b/.test(lower) ? input.slots.find((s) => s.slotId.startsWith("stay:"))?.slotId
    : /\b(flight|fly|airline)\b/.test(lower) ? "flights"
    : /\b(food|eat|restaurant|dinner)\b/.test(lower) ? "dining"
    : /\b(visa|sim|insurance|checklist)\b/.test(lower) ? "logistics" : null;
  if (focus && input.slots.some((s) => s.slotId === focus)) {
    actions.push({ type: "focus", slotId: focus });
    return done("Sure, bringing that forward.");
  }
  return done("Noted. I'll keep that in mind as the plan comes together.");
};
