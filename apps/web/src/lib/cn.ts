export type ClassValue = string | number | false | null | undefined;

/** Joins class names, dropping falsy values. */
export function cn(...values: ClassValue[]): string {
  let out = "";
  for (const v of values) {
    if (!v) continue;
    out += (out ? " " : "") + v;
  }
  return out;
}
