/** Lowercase ASCII words joined by dashes: "Hội An" -> "hoi-an", "Lisbon, Portugal" -> "lisbon-portugal". */
export function slugKey(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

/** The key a destination is matched by (wishlist, "trips to this place"): its first words, without "trip" and the like. */
export function destinationKey(text: string): string {
  const cleaned = text.replace(/\b(trip|holiday|vacation|getaway|break|weekend)s?\b/gi, " ").split(",")[0] ?? text;
  return slugKey(cleaned) || slugKey(text);
}

/** "vietnam" -> "Vietnam"; keeps the rest of the words as written. */
export function titleCase(text: string): string {
  const t = text.trim();
  return t ? t[0]!.toUpperCase() + t.slice(1) : t;
}

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** Handles: 3 to 24 of a-z, 0-9 and "_". */
export const HANDLE = /^[a-z0-9_]{3,24}$/;

/** Addresses the app uses for itself, or that would mislead. */
const RESERVED = new Set([
  "admin", "api", "app", "about", "help", "support", "login", "logout", "signin", "signup", "settings", "me", "u", "share", "trips", "trip",
  "timeline", "feed", "explore", "wallet", "checkout", "notifications", "dev", "koolee", "tripstudio", "trip_studio", "official", "staff",
  "team", "null", "undefined", "root", "system", "moderator", "mod",
]);
export const isReservedHandle = (h: string): boolean => RESERVED.has(h.toLowerCase());

/** A handle built from a name or an email's local part: "Maya.Lee+trips" -> "maya_lee". */
export function handleFrom(text: string): string {
  const base = text
    .split("@")[0]!
    .split("+")[0]!
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 18);
  const h = base.length >= 3 ? base : `${base}${base ? "_" : ""}traveler`.slice(0, 18);
  return isReservedHandle(h) ? `${h}_1` : h;
}

/** "maya_lee" -> "Maya Lee". */
export function nameFrom(handle: string): string {
  return handle.split("_").filter(Boolean).map((w) => titleCase(w)).join(" ").slice(0, 60) || "Traveler";
}
