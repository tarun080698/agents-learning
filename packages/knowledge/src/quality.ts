/**
 * What a stop on a day plan has to say for itself. Pure checks shared by the Experience Curator (which validates what
 * the model wrote and falls back to what the listing says), the solver and the plan checks: a stop is never a bare
 * "walk", a long stop names what is inside it, and every stop says what you actually do there.
 */

export interface Waypoint { name: string; note: string }

/** A stop longer than this needs named waypoints. */
export const LONG_STOP_MIN = 150;
export const MIN_WAYPOINTS = 2;
export const MAX_WAYPOINTS = 4;

const GENERIC = /\b(walk|walks|walking|stroll|strolling|wander|wandering|explore|exploring|roam|roaming|on foot|free time|at leisure)\b/i;
/** Kinds of place that are as long as you make them: without waypoints they are held to two and a half hours. */
const OPEN_ENDED = /\b(beach|park|garden|gardens|neighbou?rhood|district|quarter|old town|old city|market|bazaar|promenade|waterfront|riverwalk|riverfront|boardwalk|museum|gallery|zoo|village|island)\b/i;
/** Things with a fixed running time: a class, a tour, a show. Their length is not the traveler's to fill. */
const FIXED_FORMAT = /\b(class|lesson|workshop|tour|cruise|show|concert|performance|game|match|safari|trek|hike|dive|diving|snorkel\w*|kayak\w*|rafting|spa|massage|tasting|ceremony|ride|flight|excursion|day trip|cable car|boat)\b/i;

/** "Old Town walk", "Explore the harbour", "Evening stroll": a stop that names an activity, not a place. */
export const isGenericStop = (title: string): boolean => GENERIC.test(title);
export const isOpenEnded = (title: string): boolean => OPEN_ENDED.test(title) && !FIXED_FORMAT.test(title);
export const isFixedFormat = (title: string): boolean => FIXED_FORMAT.test(title);

/** Whether a stop of this name and length should carry named waypoints. */
export function needsWaypoints(a: { name: string; durationMin: number }): boolean {
  return isGenericStop(a.name) || (a.durationMin > LONG_STOP_MIN && !isFixedFormat(a.name));
}

const words = (t: string): string[] => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
const VAGUE_NAME = /^(the )?(local |nearby |various |some |many |several )?(area|shops?|stalls?|streets?|cafes?|restaurants?|sights?|beach|market|park|viewpoints?|temples?|buildings?|surroundings|neighbou?rhood|alleys?|lanes?|waterfront|old town|city cent(er|re)|downtown|main square|harbou?r)s?$/i;

/** True when a waypoint names one particular thing: a proper name, not "local shops" or the stop itself. */
export function isNamedThing(name: string, stopName = ""): boolean {
  const n = name.trim();
  if (n.length < 3 || n.length > 70 || VAGUE_NAME.test(n)) return false;
  if (stopName && words(n).join(" ") === words(stopName).join(" ")) return false;
  // A capital letter or a digit somewhere marks a name ("Japanese Covered Bridge", "Pier 39", "An Hoi").
  return /[A-Z0-9À-ɏ]/.test(n);
}

/** The usable waypoints of a stop: named things with a note, no repeats, four at most. */
export function cleanWaypoints(given: Waypoint[] | null | undefined, stopName = ""): Waypoint[] {
  const out: Waypoint[] = [];
  const seen = new Set<string>();
  for (const w of given ?? []) {
    const name = (w?.name ?? "").trim().replace(/\s+/g, " ");
    const note = (w?.note ?? "").trim().replace(/\s+/g, " ");
    const key = words(name).join(" ");
    if (!isNamedThing(name, stopName) || note.length < 4 || seen.has(key)) continue;
    seen.add(key);
    out.push({ name, note: note.length > 140 ? `${note.slice(0, 137).trimEnd()}…` : note });
    if (out.length >= MAX_WAYPOINTS) break;
  }
  return out;
}

/** A stop that needs waypoints and has fewer than two: the fault the plan checks look for. */
export function lacksWaypoints(item: { title: string; minutes: number; waypoints?: Waypoint[] | null }): boolean {
  if (cleanWaypoints(item.waypoints, item.title).length >= MIN_WAYPOINTS) return false;
  return needsWaypoints({ name: item.title, durationMin: item.minutes });
}

const STOP = new Set(["the", "a", "an", "of", "on", "in", "at", "to", "and", "by", "for", "with", "is", "are", "it", "this", "that", "its", "your", "you", "from", "as", "or", "be", "here", "there", "visit", "see", "time", "about", "allow"]);
const EMPTY_PRAISE = /\b(must[- ]see|must[- ]visit|popular (attraction|spot|destination|place)|great place|nice place|famous (attraction|landmark|place)|worth a visit|well[- ]known|iconic (attraction|landmark)|something for everyone|hidden gem|rated \d(\.\d)? by)\b/i;

/**
 * Whether a description says what you do at a stop: long enough to carry a specific and a tip, not the name said
 * again, and not praise with nothing in it. (40 to 320 characters; at least six words that are not in the name.)
 */
export function descriptionOk(name: string, text: string | null | undefined): boolean {
  const t = (text ?? "").trim().replace(/\s+/g, " ");
  if (t.length < 40 || t.length > 320) return false;
  const own = new Set(words(name));
  const fresh = new Set(words(t).filter((w) => !own.has(w) && !STOP.has(w) && w.length > 2));
  if (fresh.size < 6) return false;
  const stripped = t.replace(EMPTY_PRAISE, "").trim();
  return new Set(words(stripped).filter((w) => !own.has(w) && !STOP.has(w) && w.length > 2)).size >= 6;
}

const KIND: [RegExp, string, string][] = [
  [/museum|gallery/, "Walk the main galleries", "Start with the highlights floor and leave the shop for the end."],
  [/market|bazaar/, "Browse the stalls and try what is being cooked", "Carry small notes; the best stalls are busiest early."],
  [/beach/, "Swim, walk the sand and find a spot in the shade", "Bring water and sun cover; mornings are calmer."],
  [/park|garden/, "Walk the paths and stop at the viewpoints", "Go early or late in the day, when it is cooler."],
  [/temple|shrine|church|cathedral|mosque|pagoda|monastery|basilica/, "Go inside, see the main hall and the details of the building", "Cover shoulders and knees, and check for services before you go in."],
  [/viewpoint|tower|observat|lookout|skydeck|hill|peak|summit/, "Go up for the view over the city", "Clear days and the hour before sunset are best; expect a queue then."],
  [/zoo|aquarium/, "See the main enclosures and catch a feeding time", "Check the feeding schedule at the gate and plan around it."],
  [/palace|castle|fort|citadel|ruins|sanctuary|historic|heritage|monument|landmark/, "Walk the grounds and the main rooms or ruins", "A guide or the audio guide makes the history make sense."],
  [/bridge|square|plaza|street|pier|promenade|harbou?r|waterfront/, "Walk it end to end and stop for the views and photos", "It is at its best in the morning or after dark, when it is lit."],
];

/**
 * A description built in code from what the listing says, when the written one is missing or says nothing: the
 * listing's own summary (when it has one), what a visit to that kind of place consists of, how long to allow and a
 * practical tip for the kind.
 */
export function fallbackDescription(a: { name: string; summary?: string | null; types?: string[]; durationMin: number; needsBooking?: boolean }): string {
  const kind = `${(a.types ?? []).join(" ").replace(/_/g, " ")} ${a.name}`.toLowerCase();
  const [, does, tip] = KIND.find(([re]) => re.test(kind)) ?? [null, "See what it is known for at your own pace", "Check the opening hours on the day before you set out."];
  const hours = a.durationMin >= 90 ? `about ${Math.round(a.durationMin / 30) / 2} h` : `about ${Math.max(15, a.durationMin)} min`;
  const first = (a.summary ?? "").trim().replace(/\s+/g, " ").match(/^(.+?[.!?])(\s|$)/)?.[1] ?? "";
  const lead = first && first.length >= 20 && first.length <= 150 ? `${first} ` : "";
  return `${lead}${does}; allow ${hours}. ${a.needsBooking ? "Book ahead: it sells out. " : ""}${tip}`.trim();
}

/** The description to show for a stop: the written one when it passes, else one built from the listing. Never blank. */
export function describeStop(a: { name: string; description?: string | null; blurb?: string | null; summary?: string | null; types?: string[]; durationMin: number; needsBooking?: boolean }): string {
  const written = (a.description ?? "").trim().replace(/\s+/g, " ");
  if (descriptionOk(a.name, written)) return written;
  const blurb = (a.blurb ?? "").trim().replace(/\s+/g, " ");
  // A blurb that already says a good deal (two sentences, or a long one) stands; a one-line listing summary is only the lead-in.
  if (descriptionOk(a.name, blurb) && (blurb.length >= 110 || /[.!?]\s+\S/.test(blurb))) return blurb.length > 300 ? `${blurb.slice(0, 297).trimEnd()}…` : blurb;
  return fallbackDescription({ ...a, summary: a.summary ?? blurb });
}
