import { SocialError } from "./db";

/*
 * Pasted Instagram, TikTok and YouTube links. We embed links and never copy media (Meta's Basic Display API is gone,
 * and the creator keeps control of their post). The iframe source is rebuilt from the ID alone, so nothing from
 * the pasted text reaches an iframe. oEmbed is fetched for a title and thumbnail only, and its failure is never an error.
 */

export type EmbedProvider = "instagram" | "tiktok" | "youtube";

export interface EmbedLink {
  provider: EmbedProvider;
  /** Null only for a TikTok short link until oEmbed names the video. */
  id: string | null;
  /** The link to store: canonical when the ID is known, otherwise what was pasted (normalised). */
  url: string;
  iframeSrc: string | null;
}

export interface EmbedInfo { title: string | null; author: string | null; thumbnail: string | null }

export interface ResolvedEmbed extends EmbedLink { info: EmbedInfo; pasted: string }

export interface EmbedFetchOptions {
  fetch?: typeof fetch;
  /** Meta app token for Instagram oEmbed; read from META_OEMBED_TOKEN when not given. */
  metaToken?: string | null;
  timeoutMs?: number;
}

const BAD_LINK = "Paste a link to an Instagram post or reel, a TikTok video or a YouTube video.";
const badLink = () => new SocialError("bad_link", BAD_LINK, 400);

const YT_ID = /^[A-Za-z0-9_-]{11}$/;
const TT_ID = /^\d{8,25}$/;
const TT_SHORT = /^[A-Za-z0-9]{5,20}$/;
const TT_USER = /^@[A-Za-z0-9._]{1,40}$/;
const IG_ID = /^[A-Za-z0-9_-]{5,64}$/;
const IG_USER = /^[A-Za-z0-9._]{1,30}$/;
const GRAPH_VERSION = "v22.0";

const youtube = (id: string, shorts: boolean): EmbedLink => ({
  provider: "youtube", id, url: shorts ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}`,
  iframeSrc: `https://www.youtube-nocookie.com/embed/${id}`,
});
const tiktok = (id: string, user: string | null): EmbedLink => ({
  provider: "tiktok", id, url: user ? `https://www.tiktok.com/${user}/video/${id}` : `https://www.tiktok.com/embed/v2/${id}`,
  iframeSrc: `https://www.tiktok.com/embed/v2/${id}`,
});
const instagram = (id: string, reel: boolean): EmbedLink => {
  const kind = reel ? "reel" : "p";
  return { provider: "instagram", id, url: `https://www.instagram.com/${kind}/${id}/`, iframeSrc: `https://www.instagram.com/${kind}/${id}/embed` };
};

function toUrl(input: string): URL | null {
  const raw = input.trim();
  if (!raw || raw.length > 2048 || /\s/.test(raw)) return null;
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password || u.port) return null;
  return u;
}

/** Parses a pasted link into a provider and ID. Throws a SocialError for anything else. */
export function parseEmbed(input: string): EmbedLink {
  const u = typeof input === "string" ? toUrl(input) : null;
  if (!u) throw badLink();
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  const bare = host.replace(/^(www|m|mobile)\./, "");
  const segs = u.pathname.split("/").filter(Boolean);
  const [a, b, c] = segs;

  if (bare === "youtu.be" && a && YT_ID.test(a)) return youtube(a, false);
  if (bare === "youtube.com" || bare === "music.youtube.com" || bare === "youtube-nocookie.com") {
    const v = u.searchParams.get("v");
    if (a === "watch" && v && YT_ID.test(v)) return youtube(v, false);
    if ((a === "shorts" || a === "embed" || a === "live" || a === "v") && b && YT_ID.test(b)) return youtube(b, a === "shorts");
    throw badLink();
  }

  if (bare === "tiktok.com") {
    if (a && TT_USER.test(a) && b === "video" && c && TT_ID.test(c)) return tiktok(c, a);
    if (a === "embed" && b === "v2" && c && TT_ID.test(c)) return tiktok(c, null);
    if (a === "v" && b && /^\d{8,25}\.html$/.test(b)) return tiktok(b.slice(0, -5), null);
    if (a === "t" && b && TT_SHORT.test(b)) return { provider: "tiktok", id: null, url: `https://www.tiktok.com/t/${b}/`, iframeSrc: null };
    throw badLink();
  }
  // Short links are stored as pasted and named by oEmbed: following the redirect ourselves would fetch user input.
  if ((bare === "vm.tiktok.com" || bare === "vt.tiktok.com") && a && TT_SHORT.test(a) && segs.length === 1) {
    return { provider: "tiktok", id: null, url: `https://${bare}/${a}/`, iframeSrc: null };
  }

  if (bare === "instagram.com" || bare === "instagr.am") {
    const post = (kind: string | undefined, id: string | undefined): EmbedLink | null =>
      (kind === "p" || kind === "tv" || kind === "reel" || kind === "reels") && id && IG_ID.test(id) ? instagram(id, kind === "reel" || kind === "reels") : null;
    const direct = post(a, b);
    if (direct) return direct;
    // Newer share links carry the username first: /{user}/p/{code}/ or /{user}/reel/{code}/.
    if (a && IG_USER.test(a) && a !== "stories") {
      const withUser = post(b, c);
      if (withUser) return withUser;
    }
    throw badLink();
  }
  throw badLink();
}

/* ------------------------------------------------------------------ */
/* oEmbed                                                               */
/* ------------------------------------------------------------------ */

const clip = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const httpsUrl = (v: unknown): string | null => {
  if (typeof v !== "string" || v.length > 2048) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !u.username && !u.password ? u.toString() : null;
  } catch {
    return null;
  }
};

function oembedRequest(link: EmbedLink, token: string | null): { url: string; headers: Record<string, string> } | null {
  const target = encodeURIComponent(link.url);
  if (link.provider === "youtube") return { url: `https://www.youtube.com/oembed?format=json&url=${target}`, headers: {} };
  if (link.provider === "tiktok") return { url: `https://www.tiktok.com/oembed?url=${target}`, headers: {} };
  // Instagram oEmbed needs a Meta app token. It goes in a header so it never sits in a URL that might be logged.
  if (!token) return null;
  return { url: `https://graph.facebook.com/${GRAPH_VERSION}/instagram_oembed?omitscript=true&url=${target}`, headers: { authorization: `Bearer ${token}` } };
}

/**
 * Parses the link and asks the provider's oEmbed for a title and thumbnail (3 s budget). A TikTok short link gets
 * its video ID (and so its iframe) from the answer. Throws only for a link we do not embed.
 */
export async function resolveEmbed(input: string, o: EmbedFetchOptions = {}): Promise<ResolvedEmbed> {
  const link = parseEmbed(input);
  const pasted = link.url;
  const empty: EmbedInfo = { title: null, author: null, thumbnail: null };
  const token = o.metaToken === undefined ? (process.env.META_OEMBED_TOKEN?.trim() || null) : o.metaToken;
  const req = oembedRequest(link, token);
  const doFetch = o.fetch ?? globalThis.fetch;
  if (!req || typeof doFetch !== "function") return { ...link, info: empty, pasted };
  try {
    const res = await doFetch(req.url, { headers: { accept: "application/json", ...req.headers }, signal: AbortSignal.timeout(o.timeoutMs ?? 3000) });
    if (!res.ok) { await res.body?.cancel().catch(() => undefined); return { ...link, info: empty, pasted }; }
    const body = (await res.json()) as Record<string, unknown>;
    const info: EmbedInfo = { title: clip(body.title, 200), author: clip(body.author_name, 100), thumbnail: httpsUrl(body.thumbnail_url) };
    if (link.provider === "tiktok" && !link.id) {
      const id = typeof body.embed_product_id === "string" && TT_ID.test(body.embed_product_id) ? body.embed_product_id : null;
      const user = typeof body.author_unique_id === "string" && TT_USER.test(`@${body.author_unique_id}`) ? `@${body.author_unique_id}` : null;
      if (id) return { ...tiktok(id, user), info, pasted };
    }
    return { ...link, info, pasted };
  } catch {
    return { ...link, info: empty, pasted };
  }
}

/* ------------------------------------------------------------------ */
/* oEmbed, with the reason it failed (for the background thumbnail refresh) */
/* ------------------------------------------------------------------ */

export type OembedOutcome =
  /** The provider answered. `info.thumbnail` is null when it named none (or a URL that is not https). */
  | { state: "ok"; info: EmbedInfo }
  /** The post is deleted, private or not embeddable (404, 410, or YouTube's 401/403): a link card is all that is left. */
  | { state: "gone"; status: number }
  /** Nothing usable came back (timeout, network, rate limit, server error, bad JSON): worth trying again later. */
  | { state: "error"; status: number | null }
  /** Nothing to ask: Instagram's oEmbed needs a Meta token. */
  | { state: "skipped" };

/**
 * Like `resolveEmbed` for a link already stored, but says why an answer is missing, so a background job can tell a
 * removed post from a provider that is down. Never throws.
 */
export async function fetchOembed(input: string, o: EmbedFetchOptions = {}): Promise<OembedOutcome> {
  let link: EmbedLink;
  try {
    link = parseEmbed(input);
  } catch {
    return { state: "gone", status: 400 };
  }
  const token = o.metaToken === undefined ? (process.env.META_OEMBED_TOKEN?.trim() || null) : o.metaToken;
  const req = oembedRequest(link, token);
  const doFetch = o.fetch ?? globalThis.fetch;
  if (!req) return { state: "skipped" };
  if (typeof doFetch !== "function") return { state: "error", status: null };
  try {
    const res = await doFetch(req.url, { headers: { accept: "application/json", ...req.headers }, signal: AbortSignal.timeout(o.timeoutMs ?? 5000) });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      const gone = res.status === 404 || res.status === 410 || (link.provider === "youtube" && (res.status === 401 || res.status === 403));
      return gone ? { state: "gone", status: res.status } : { state: "error", status: res.status };
    }
    const body = (await res.json()) as Record<string, unknown>;
    return { state: "ok", info: { title: clip(body.title, 200), author: clip(body.author_name, 100), thumbnail: httpsUrl(body.thumbnail_url) } };
  } catch {
    return { state: "error", status: null };
  }
}
