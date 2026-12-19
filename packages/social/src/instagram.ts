import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { PostMedia } from "@trip/protocol";
import { SocialError, isoOrNull, type Db } from "./db";
import { parseEmbed, type ResolvedEmbed } from "./embed";
import { addEmbed, assertCanAddMedia, thumbHostAllowed } from "./media";

/*
 * Instagram import for Business and Creator accounts (Instagram API with Instagram Login), behind IG_IMPORT=1.
 * The traveler picks posts from their own feed and each becomes an embed: we keep the link, never the media.
 * The access token is sealed with AES-256-GCM (APP_ENCRYPTION_KEY) and bound to the user id, never logged, and
 * only ever sent to Instagram's own hosts.
 */

export const GRAPH_IG = "https://graph.instagram.com";
export const GRAPH_IG_VERSION = "v22.0";
const SCOPES = "instagram_business_basic";
const TIMEOUT_MS = 8000;
/** Instagram lets a long-lived token be refreshed once it is a day old; we refresh in its last ten days. */
const REFRESH_WITHIN_MS = 10 * 24 * 3600 * 1000;

export const igImportEnabled = (): boolean => process.env.IG_IMPORT === "1";

const notConfigured = () => new SocialError("not_configured", "Instagram import is not set up on this server.", 503);
const igFailed = () => new SocialError("ig_failed", "Instagram did not answer. Try again in a moment.", 502);
const igExpired = () => new SocialError("ig_expired", "Your Instagram connection has expired. Connect Instagram again.", 409);

/* ------------------------------------------------------------------ */
/* Sealing secrets                                                      */
/* ------------------------------------------------------------------ */

/** The 32-byte key from APP_ENCRYPTION_KEY (64 hex characters or base64). Nothing runs without it. */
function encryptionKey(): Buffer {
  const raw = process.env.APP_ENCRYPTION_KEY?.trim();
  if (!raw) throw notConfigured();
  const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  if (key.length !== 32) throw notConfigured();
  return key;
}

/** "v1.<iv>.<ciphertext>.<tag>" (base64url). `context` is authenticated, so a sealed value only opens where it was made. */
export function sealSecret(plain: string, context: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  cipher.setAAD(Buffer.from(context, "utf8"));
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), body.toString("base64url"), cipher.getAuthTag().toString("base64url")].join(".");
}

export function openSecret(sealed: string, context: string): string {
  const [v, iv, body, tag] = sealed.split(".");
  if (v !== "v1" || !iv || body === undefined || !tag) throw new SocialError("sealed", "A stored secret could not be read.", 500);
  try {
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "base64url"));
    decipher.setAAD(Buffer.from(context, "utf8"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
  } catch (err) {
    if (err instanceof SocialError) throw err;
    throw new SocialError("sealed", "A stored secret could not be read.", 500);
  }
}

/* ------------------------------------------------------------------ */
/* Configuration and OAuth                                              */
/* ------------------------------------------------------------------ */

interface IgConfig { appId: string; appSecret: string }

/** The app credentials, refusing to run without the flag, either credential or the encryption key. */
export function instagramConfig(): IgConfig {
  if (!igImportEnabled()) throw new SocialError("not_found", "Not found.", 404);
  const appId = process.env.INSTAGRAM_APP_ID?.trim();
  const appSecret = process.env.INSTAGRAM_APP_SECRET?.trim();
  if (!appId || !appSecret) throw notConfigured();
  encryptionKey();
  return { appId, appSecret };
}

export function instagramAuthorizeUrl(o: { redirectUri: string; state: string }): string {
  const { appId } = instagramConfig();
  const u = new URL("https://www.instagram.com/oauth/authorize");
  u.searchParams.set("client_id", appId);
  u.searchParams.set("redirect_uri", o.redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", SCOPES);
  u.searchParams.set("state", o.state);
  return u.toString();
}

export interface IgFetch { fetch?: typeof fetch }

/** Calls Instagram; errors carry our own words only (URLs hold the token and are never repeated). */
async function igJson(url: string, init: RequestInit, o: IgFetch): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await (o.fetch ?? fetch)(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: "application/json", ...init.headers } });
  } catch {
    throw igFailed();
  }
  // Instagram ids are 17+ digit integers and some answers send them as JSON numbers, which lose precision once parsed.
  const text = await res.text().catch(() => "");
  let body: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(text.replace(/"(id|user_id)"\s*:\s*(\d{16,})/g, '"$1":"$2"'));
    if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
  } catch {
    body = null;
  }
  if (res.ok && body) return body;
  const err = (body?.error ?? {}) as { code?: number; type?: string };
  if (res.status === 401 || err.code === 190 || err.type === "OAuthException") throw igExpired();
  throw igFailed();
}

export interface IgToken { token: string; expiresAt: Date; igUserId: string; scopes: string }

/** The OAuth code for a long-lived (60-day) token. */
export async function exchangeInstagramCode(code: string, redirectUri: string, o: IgFetch = {}): Promise<IgToken> {
  const { appId, appSecret } = instagramConfig();
  if (!/^[\w.#-]{10,2048}$/.test(code)) throw new SocialError("bad_code", "Instagram sent back something we could not use. Try again.", 400);
  const short = await igJson("https://api.instagram.com/oauth/access_token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: appId, client_secret: appSecret, grant_type: "authorization_code", redirect_uri: redirectUri, code: code.replace(/#_$/, "") }).toString(),
  }, o);
  // The answer is { data: [{ access_token, user_id, permissions }] }, or flat in older responses.
  const first = (Array.isArray(short.data) ? short.data[0] : short) as { access_token?: unknown; user_id?: unknown; permissions?: unknown } | undefined;
  const shortToken = typeof first?.access_token === "string" ? first.access_token : null;
  const igUserId = first?.user_id != null ? String(first.user_id) : null;
  if (!shortToken || !igUserId) throw igFailed();
  const scopes = Array.isArray(first?.permissions) ? first.permissions.join(",") : typeof first?.permissions === "string" ? first.permissions : SCOPES;
  const long = await igJson(`${GRAPH_IG}/access_token?${new URLSearchParams({ grant_type: "ig_exchange_token", client_secret: appSecret, access_token: shortToken })}`, {}, o);
  const token = typeof long.access_token === "string" ? long.access_token : null;
  const expiresIn = typeof long.expires_in === "number" ? long.expires_in : 0;
  if (!token || expiresIn <= 0) throw igFailed();
  return { token, expiresAt: new Date(Date.now() + expiresIn * 1000), igUserId, scopes };
}

export async function refreshInstagramToken(token: string, o: IgFetch = {}): Promise<{ token: string; expiresAt: Date }> {
  const body = await igJson(`${GRAPH_IG}/refresh_access_token?${new URLSearchParams({ grant_type: "ig_refresh_token", access_token: token })}`, {}, o);
  if (typeof body.access_token !== "string" || typeof body.expires_in !== "number") throw igFailed();
  return { token: body.access_token, expiresAt: new Date(Date.now() + body.expires_in * 1000) };
}

export interface IgProfile { igUserId: string; username: string; accountType: string | null }

export async function instagramProfile(token: string, o: IgFetch = {}): Promise<IgProfile> {
  const body = await igJson(`${GRAPH_IG}/${GRAPH_IG_VERSION}/me?${new URLSearchParams({ fields: "user_id,username,account_type", access_token: token })}`, {}, o);
  const username = typeof body.username === "string" ? body.username : null;
  const id = body.user_id ?? body.id;
  if (!username || id == null) throw igFailed();
  return { igUserId: String(id), username, accountType: typeof body.account_type === "string" ? body.account_type : null };
}

/* ------------------------------------------------------------------ */
/* Media                                                                */
/* ------------------------------------------------------------------ */

export interface InstagramMediaItem {
  id: string;
  permalink: string;
  /** Instagram's CDN image (the video cover for a reel), or null when its host is not one we know. */
  thumbnail: string | null;
  caption: string;
  timestamp: string | null;
  type: "IMAGE" | "VIDEO" | "CAROUSEL_ALBUM";
}

const MEDIA_FIELDS = "id,caption,media_type,media_url,permalink,thumbnail_url,timestamp,username";
const MEDIA_ID = /^\d{5,30}$/;

function toItem(raw: Record<string, unknown>): (InstagramMediaItem & { username: string | null }) | null {
  const id = typeof raw.id === "string" ? raw.id : null;
  const permalink = typeof raw.permalink === "string" ? raw.permalink : null;
  if (!id || !MEDIA_ID.test(id) || !permalink) return null;
  try {
    if (parseEmbed(permalink).provider !== "instagram") return null;
  } catch {
    return null;
  }
  const type = raw.media_type === "VIDEO" || raw.media_type === "CAROUSEL_ALBUM" ? raw.media_type : "IMAGE";
  const thumb = type === "VIDEO" ? raw.thumbnail_url : raw.media_url;
  return {
    id, permalink, type,
    thumbnail: typeof thumb === "string" && thumbHostAllowed(thumb) ? thumb : null,
    caption: typeof raw.caption === "string" ? raw.caption.slice(0, 2200) : "",
    timestamp: typeof raw.timestamp === "string" && !Number.isNaN(Date.parse(raw.timestamp)) ? isoOrNull(new Date(raw.timestamp)) : null,
    username: typeof raw.username === "string" ? raw.username : null,
  };
}

/** The account's recent posts, newest first. */
export async function fetchInstagramMedia(token: string, o: IgFetch & { limit?: number } = {}): Promise<InstagramMediaItem[]> {
  const limit = String(Math.min(Math.max(o.limit ?? 30, 1), 50));
  const body = await igJson(`${GRAPH_IG}/${GRAPH_IG_VERSION}/me/media?${new URLSearchParams({ fields: MEDIA_FIELDS, limit, access_token: token })}`, {}, o);
  const list = Array.isArray(body.data) ? (body.data as Record<string, unknown>[]) : [];
  return list.flatMap((raw) => { const item = toItem(raw); if (!item) return []; const { username: _u, ...rest } = item; return [rest]; });
}

/** One post, fetched with the account's own token: Instagram only answers for media the account owns. */
export async function fetchInstagramItem(token: string, mediaId: string, o: IgFetch = {}): Promise<(InstagramMediaItem & { username: string | null }) | null> {
  if (!MEDIA_ID.test(mediaId)) return null;
  try {
    const body = await igJson(`${GRAPH_IG}/${GRAPH_IG_VERSION}/${mediaId}?${new URLSearchParams({ fields: MEDIA_FIELDS, access_token: token })}`, {}, o);
    return toItem(body);
  } catch (err) {
    if (err instanceof SocialError && err.code === "ig_expired") throw err;
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* The stored connection                                                */
/* ------------------------------------------------------------------ */

export interface InstagramConnection { igUserId: string; username: string; accountType: string | null; expiresAt: string; connectedAt: string }

interface ConnectionRow { ig_user_id: string; ig_scoped_id: string | null; username: string; account_type: string | null; token_sealed: string; token_expires_at: Date; created_at: Date; updated_at: Date }

const tokenContext = (userId: string): string => `instagram-token:${userId}`;

export async function saveInstagramConnection(db: Db, userId: string, t: IgToken, p: IgProfile): Promise<InstagramConnection> {
  const sealed = sealSecret(t.token, tokenContext(userId));
  // ig_scoped_id is the token exchange's app-scoped id: the one Meta's deauthorize and deletion callbacks name.
  const rows = await db<ConnectionRow[]>`
    insert into instagram_connections (user_id, ig_user_id, ig_scoped_id, username, account_type, token_sealed, token_expires_at, scopes)
    values (${userId}, ${p.igUserId}, ${t.igUserId}, ${p.username}, ${p.accountType}, ${sealed}, ${t.expiresAt}, ${t.scopes})
    on conflict (user_id) do update set ig_user_id = excluded.ig_user_id, ig_scoped_id = excluded.ig_scoped_id, username = excluded.username,
      account_type = excluded.account_type, token_sealed = excluded.token_sealed, token_expires_at = excluded.token_expires_at, scopes = excluded.scopes,
      updated_at = now()
    returning *`;
  return toConnection(rows[0]!);
}

const toConnection = (r: ConnectionRow): InstagramConnection => ({
  igUserId: r.ig_user_id, username: r.username, accountType: r.account_type, expiresAt: r.token_expires_at.toISOString(), connectedAt: r.created_at.toISOString(),
});

export async function instagramConnection(db: Db, userId: string): Promise<InstagramConnection | null> {
  const rows = await db<ConnectionRow[]>`select * from instagram_connections where user_id = ${userId}`;
  return rows[0] ? toConnection(rows[0]) : null;
}

export async function disconnectInstagram(db: Db, userId: string): Promise<boolean> {
  const rows = await db`delete from instagram_connections where user_id = ${userId} returning 1`;
  return rows.length > 0;
}

/** The usable token, refreshed in its last ten days. An expired or rejected token removes the connection. */
export async function instagramToken(db: Db, userId: string, o: IgFetch & { now?: Date } = {}): Promise<{ token: string; username: string; igUserId: string; igScopedId: string | null }> {
  const rows = await db<ConnectionRow[]>`select * from instagram_connections where user_id = ${userId}`;
  const r = rows[0];
  if (!r) throw new SocialError("ig_not_connected", "Connect your Instagram account first.", 409);
  const now = o.now ?? new Date();
  if (r.token_expires_at <= now) { await disconnectInstagram(db, userId); throw igExpired(); }
  let token = openSecret(r.token_sealed, tokenContext(userId));
  const dayOld = now.getTime() - r.updated_at.getTime() > 24 * 3600 * 1000;
  if (dayOld && r.token_expires_at.getTime() - now.getTime() < REFRESH_WITHIN_MS) {
    try {
      const fresh = await refreshInstagramToken(token, o);
      token = fresh.token;
      await db`update instagram_connections set token_sealed = ${sealSecret(token, tokenContext(userId))}, token_expires_at = ${fresh.expiresAt}, updated_at = now() where user_id = ${userId}`;
    } catch (err) {
      if (err instanceof SocialError && err.code === "ig_expired") { await disconnectInstagram(db, userId); throw err; }
      // A failed refresh leaves the current (still valid) token in use.
    }
  }
  return { token, username: r.username, igUserId: r.ig_user_id, igScopedId: r.ig_scoped_id };
}

export async function listInstagramMedia(db: Db, userId: string, o: IgFetch & { limit?: number } = {}): Promise<{ username: string; items: InstagramMediaItem[] }> {
  const { token, username } = await instagramToken(db, userId, o);
  try {
    return { username, items: await fetchInstagramMedia(token, o) };
  } catch (err) {
    if (err instanceof SocialError && err.code === "ig_expired") await disconnectInstagram(db, userId);
    throw err;
  }
}

/**
 * Adds the chosen Instagram posts to a trip post as embeds, in the order given. Each one is re-read with the
 * traveler's own token, so only their own posts can be added. Ones already on the post are skipped.
 */
export async function importInstagramMedia(db: Db, args: { userId: string; postId: string; mediaIds: readonly string[] } & IgFetch): Promise<{ added: PostMedia[]; skipped: string[] }> {
  const ids = [...new Set(args.mediaIds)];
  if (ids.length === 0 || ids.length > 20 || !ids.every((id) => MEDIA_ID.test(id))) throw new SocialError("invalid", "Pick between 1 and 20 Instagram posts.", 400);
  await assertCanAddMedia(db, args.userId, args.postId);
  const { token, username, igUserId, igScopedId } = await instagramToken(db, args.userId, args);
  const added: PostMedia[] = [];
  const skipped: string[] = [];
  for (const id of ids) {
    const item = await fetchInstagramItem(token, id, args);
    if (!item || (item.username && item.username !== username)) { skipped.push(id); continue; }
    const link: ResolvedEmbed = {
      ...parseEmbed(item.permalink),
      info: { title: item.caption ? item.caption.replace(/\s+/g, " ").trim().slice(0, 200) : null, author: username, thumbnail: item.thumbnail },
      pasted: item.permalink,
    };
    try {
      // Marked as imported, so a data-deletion request from Meta can find it.
      added.push(await addEmbed(db, { userId: args.userId, postId: args.postId, link, imported: { from: "instagram", igUser: igUserId, igScoped: igScopedId, media: id } }));
    } catch (err) {
      if (err instanceof SocialError && err.code === "duplicate") { skipped.push(id); continue; }
      if (err instanceof SocialError && err.code === "media_full") { skipped.push(...ids.slice(ids.indexOf(id))); break; }
      throw err;
    }
  }
  return { added, skipped };
}

/* ------------------------------------------------------------------ */
/* Meta's deauthorize and data-deletion callbacks                       */
/* ------------------------------------------------------------------ */

/**
 * The app secret alone (the callbacks need nothing else). Deliberately not behind IG_IMPORT: Meta's deauthorize and
 * data-deletion requests must still be honoured after the import is switched off, while connections and imported
 * embeds exist. With no secret the endpoints are not there (404 while import is off, 503 when it is on but unset).
 */
function appSecret(): string {
  const secret = process.env.INSTAGRAM_APP_SECRET?.trim();
  if (!secret) throw igImportEnabled() ? notConfigured() : new SocialError("not_found", "Not found.", 404);
  return secret;
}

/**
 * Meta's `signed_request`: "<signature>.<payload>", both base64url, where the signature is HMAC-SHA256 of the
 * payload string keyed with the app secret, and the payload is JSON naming the (app-scoped) user. Null unless
 * the signature matches and the payload is well formed.
 */
export function parseSignedRequest(signed: unknown, secret = appSecret()): { userId: string; issuedAt: number | null } | null {
  if (typeof signed !== "string" || signed.length > 4096) return null;
  const parts = signed.split(".");
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]+={0,2}$/.test(parts[0]!) || !/^[A-Za-z0-9_-]+={0,2}$/.test(parts[1]!)) return null;
  const [sig, payload] = parts as [string, string];
  const given = Buffer.from(sig, "base64url");
  const expected = createHmac("sha256", secret).update(payload).digest();
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  type Payload = { algorithm?: unknown; user_id?: unknown; issued_at?: unknown } | null;
  let data: Payload;
  try {
    // Quote long numeric ids before parsing, as for the Graph API answers.
    data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8").replace(/"(user_id)"\s*:\s*(\d{16,})/g, '"$1":"$2"')) as Payload;
  } catch {
    return null;
  }
  if (!data || String(data.algorithm ?? "").toUpperCase() !== "HMAC-SHA256") return null;
  const userId = typeof data.user_id === "string" || typeof data.user_id === "number" ? String(data.user_id) : "";
  if (!/^\d{1,30}$/.test(userId)) return null;
  return { userId, issuedAt: typeof data.issued_at === "number" ? data.issued_at : null };
}

/** The traveler removed our app in Instagram: forget the connection (and its sealed token). */
export async function deauthorizeInstagram(db: Db, igId: string): Promise<{ connections: number }> {
  if (!/^\d{1,30}$/.test(igId)) return { connections: 0 };
  const rows = await db`delete from instagram_connections where ig_scoped_id = ${igId} or ig_user_id = ${igId} returning 1`;
  return { connections: rows.length };
}

/**
 * A data-deletion request: removes the connection and every embed imported through it (marked at import), even
 * when the connection was already removed by a deauthorize callback.
 */
export async function deleteInstagramData(db: Db, igId: string): Promise<{ connections: number; embeds: number }> {
  if (!/^\d{1,30}$/.test(igId)) return { connections: 0, embeds: 0 };
  return db.begin(async (tx) => {
    const embeds = await tx`
      delete from post_media where kind = 'embed' and embed->'imported'->>'from' = 'instagram'
        and (embed->'imported'->>'igScoped' = ${igId} or embed->'imported'->>'igUser' = ${igId})
      returning 1`;
    const conns = await tx`delete from instagram_connections where ig_scoped_id = ${igId} or ig_user_id = ${igId} returning 1`;
    return { connections: conns.length, embeds: embeds.length };
  });
}

/*
 * The confirmation code Meta shows the person: when the deletion ran and how much it removed, signed so our status
 * page can vouch for it without keeping any record of the Instagram user. Alphanumeric, as Meta asks.
 */
const codeSig = (body: string, secret: string): string =>
  createHmac("sha256", createHmac("sha256", secret).update("ig-deletion-code/v1").digest()).update(body).digest("hex").slice(0, 20);

export function instagramDeletionCode(r: { at: Date; removed: number }, secret = appSecret()): string {
  const body = `d${Math.floor(r.at.getTime() / 1000).toString(36)}n${Math.max(0, Math.min(r.removed, 9999)).toString(36)}`;
  return `${body}s${codeSig(body, secret)}`;
}

export function readInstagramDeletionCode(code: unknown, secret = appSecret()): { at: Date; removed: number } | null {
  const m = typeof code === "string" ? /^(d([0-9a-z]{5,8})n([0-9a-z]{1,3}))s([0-9a-f]{20})$/.exec(code) : null;
  if (!m) return null;
  const a = Buffer.from(m[4]!), b = Buffer.from(codeSig(m[1]!, secret));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return { at: new Date(parseInt(m[2]!, 36) * 1000), removed: parseInt(m[3]!, 36) };
}
