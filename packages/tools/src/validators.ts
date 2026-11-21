import type { Source } from "@trip/protocol";

export interface SourceCheck { ok: boolean; problems: string[]; officialCount: number }

function parseUrl(url: unknown): URL | null {
  if (typeof url !== "string") return null;
  try {
    const u = new URL(url.trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u : null;
  } catch {
    return null;
  }
}

/** Government domain patterns across countries (.gov, .gov.vn, .gob.mx, .gouv.fr, .go.jp, .govt.nz, .gc.ca, ...). */
const GOV_PATTERNS = [/(^|\.)gov$/, /(^|\.)gov\.[a-z]{2,3}$/, /(^|\.)gob\.[a-z]{2}$/, /(^|\.)gouv\.[a-z]{2}$/, /(^|\.)go\.[a-z]{2}$/, /(^|\.)govt\.[a-z]{2}$/, /(^|\.)gc\.ca$/, /(^|\.)mil$/, /(^|\.)admin\.ch$/, /(^|\.)bund\.de$/, /(^|\.)government\.[a-z]{2,3}$/];

/** Official bodies that do not sit on a government TLD. */
const OFFICIAL_HOSTS = [
  "europa.eu", "who.int", "un.org", "unesco.org", "iata.org", "icao.int", "gov.uk", "canada.ca", "international.gc.ca", "auswaertiges-amt.de",
  "smartraveller.gov.au", "safetravel.govt.nz", "mfa.gov.sg", "diplomatie.gouv.fr", "travel.state.gov", "cdc.gov", "evisa.gov.vn", "immigration.gov.vn",
  "xuatnhapcanh.gov.vn", "vietnam.travel", "japan.travel", "tourismthailand.org", "visitportugal.com", "nhs.uk", "fitfortravel.nhs.uk", "travelhealthpro.org.uk",
];

/** True for government sites and a short allow-list of official bodies. Entry, visa and health rules must cite one of these. */
export function isOfficialSource(url: string): boolean {
  const u = parseUrl(url);
  if (!u) return false;
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  if (GOV_PATTERNS.some((re) => re.test(host))) return true;
  return OFFICIAL_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

/** Grounding check: at least one source, each with an http(s) URL, a title and a parseable retrieval time. */
export function checkSources(sources: unknown, opts: { requireOfficial?: boolean } = {}): SourceCheck {
  const problems: string[] = [];
  if (!Array.isArray(sources) || sources.length === 0) return { ok: false, problems: ["no sources"], officialCount: 0 };
  let officialCount = 0;
  const seen = new Set<string>();
  sources.forEach((raw, i) => {
    const s = raw as Partial<Source> | null;
    const u = parseUrl(s?.url);
    if (!u) problems.push(`source ${i + 1}: url is not http(s)`);
    else {
      const host = u.hostname.toLowerCase();
      if (host === "localhost" || /^(127\.|10\.|192\.168\.|0\.)/.test(host) || host.endsWith(".example.com") || host === "example.com") problems.push(`source ${i + 1}: placeholder or private host`);
      if (seen.has(u.href)) problems.push(`source ${i + 1}: duplicate url`);
      seen.add(u.href);
      if (isOfficialSource(u.href)) officialCount += 1;
    }
    if (typeof s?.title !== "string" || !s.title.trim()) problems.push(`source ${i + 1}: missing title`);
    if (typeof s?.retrievedAt !== "string" || Number.isNaN(Date.parse(s.retrievedAt))) problems.push(`source ${i + 1}: retrievedAt is not a date`);
  });
  if (opts.requireOfficial && officialCount === 0) problems.push("no official source");
  return { ok: problems.length === 0, problems, officialCount };
}

const NOISE = /\b(the|hotel|hostel|resort|spa|boutique|villa|villas|homestay|restaurant|cafe|and)\b/g;

/** Comparison key for a venue name: lowercase, no diacritics or punctuation, generic words removed. */
export function nameKey(name: string): string {
  const base = name.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/gi, "d").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
  const stripped = base.replace(NOISE, " ").replace(/\s+/g, " ").trim();
  return stripped || base;
}

/** Removes later duplicates of the same venue (by normalized name), keeping the first occurrence. */
export function dedupeByName<T extends { name: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const key = nameKey(item.name);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}
