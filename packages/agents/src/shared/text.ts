import type { Source } from "@trip/protocol";

export function slug(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function normalize(text: string): string {
  return slug(text).replace(/-/g, " ");
}

const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen"];
export const numberWord = (n: number): string => WORDS[n] ?? String(n);
export function wordToNumber(word: string): number | null {
  const i = WORDS.indexOf(word.toLowerCase());
  if (i >= 0) return i;
  if (word.toLowerCase() === "a" || word.toLowerCase() === "an") return 1;
  const n = Number(word);
  return Number.isFinite(n) ? n : null;
}

export const source = (url: string, title: string, retrievedAt: string): Source => ({ url, title, retrievedAt });

export function uniqueBy<T>(items: T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const k = key(item);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(item);
  }
  return out;
}

export function money(amount: number): string {
  return `$${Math.round(amount).toLocaleString("en-US")}`;
}

export function joinList(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}
