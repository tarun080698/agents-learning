import { SocialError, deauthorizeInstagram, deleteInstagramData, instagramDeletionCode, openSecret, parseSignedRequest, readInstagramDeletionCode, sealSecret, type Db } from "@trip/social";
import { NextResponse, type NextRequest } from "next/server";

/* OAuth plumbing for the Instagram import routes: redirect URI, the sealed state cookie and where to land after. */

const STATE_COOKIE = "ig_oauth";
const STATE_CONTEXT = "instagram-oauth-state";
const COOKIE_PATH = "/api/instagram";

export const igOff = (): NextResponse => NextResponse.json({ ok: false, error: "Not found." }, { status: 404, headers: { "cache-control": "no-store" } });

/** The origin the visitor used (localhost, or a tunnel in front of it), as the proxy builds it. */
export function publicOrigin(request: NextRequest): string {
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? request.nextUrl.host;
  const proto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || request.nextUrl.protocol.replace(":", "");
  return `${proto}://${host}`;
}

/** Must match the redirect URI registered in the Meta app exactly; INSTAGRAM_REDIRECT_URI pins it in production. */
export const instagramRedirectUri = (request: NextRequest): string =>
  process.env.INSTAGRAM_REDIRECT_URI?.trim() || `${publicOrigin(request)}/api/instagram/callback`;

/** A same-site path to come back to; anything else (other hosts, protocol-relative, backslashes) becomes "/". */
export const safeNext = (raw: string | null): string => (raw && raw.length <= 300 && /^\/(?![/\\])[^\s\\]*$/.test(raw) ? raw : "/");

export interface OAuthState { state: string; next: string; uid: string }

export function setStateCookie(res: NextResponse, request: NextRequest, s: OAuthState): void {
  res.cookies.set(STATE_COOKIE, sealSecret(JSON.stringify(s), STATE_CONTEXT), {
    httpOnly: true, sameSite: "lax", path: COOKIE_PATH, maxAge: 600, secure: publicOrigin(request).startsWith("https:"),
  });
}

/** The state set by /connect, when its cookie is present, unaltered and well formed. */
export function readStateCookie(request: NextRequest): OAuthState | null {
  const raw = request.cookies.get(STATE_COOKIE)?.value;
  if (!raw) return null;
  try {
    const s = JSON.parse(openSecret(raw, STATE_CONTEXT)) as Partial<OAuthState>;
    return typeof s.state === "string" && typeof s.uid === "string" ? { state: s.state, uid: s.uid, next: safeNext(s.next ?? null) } : null;
  } catch {
    return null;
  }
}

/** Back to the page that started the connection, with ?instagram=<outcome>, the state cookie cleared. */
export function backTo(request: NextRequest, next: string, outcome: "connected" | "denied" | "error" | "guest"): NextResponse {
  const url = new URL(safeNext(next), publicOrigin(request));
  url.searchParams.set("instagram", outcome);
  const res = NextResponse.redirect(url, 303);
  res.cookies.set(STATE_COOKIE, "", { httpOnly: true, sameSite: "lax", path: COOKIE_PATH, maxAge: 0 });
  return res;
}

/** Meta's callbacks post `signed_request` as a form field. Null for anything else (or a body over 8 KB). */
export async function signedRequestField(request: Request): Promise<string | null> {
  const text = await request.text().catch(() => "");
  if (!text || text.length > 8192) return null;
  const value = new URLSearchParams(text).get("signed_request");
  return value && value.length <= 4096 ? value : null;
}

/** Where Meta sends people to check a deletion: the pinned production origin when set, else the one in use. */
export const callbackOrigin = (request: NextRequest): string => {
  const pinned = process.env.INSTAGRAM_REDIRECT_URI?.trim();
  if (pinned) {
    try {
      return new URL(pinned).origin;
    } catch {
      /* fall through to the request's own origin */
    }
  }
  return publicOrigin(request);
};

/* ------------------------------------------------------------------ Meta's callbacks */

/*
 * The deauthorize and data-deletion handlers live here (the route files only wire them up) so tests can run them with
 * a plain Request. They answer whenever the app secret is set, whether or not IG_IMPORT is on: a deletion request
 * must be honoured even after the import is switched off.
 */

const noStore = { "cache-control": "no-store" } as const;

function refused(err: unknown): Response {
  if (err instanceof SocialError) return Response.json({ ok: false, error: err.message, code: err.code }, { status: err.status, headers: noStore });
  console.error("[instagram] callback failed:", err instanceof Error ? err.name : "unexpected");
  return Response.json({ ok: false, error: "Something went wrong on our side." }, { status: 500, headers: noStore });
}

/** Someone removed our app in Instagram: their connection and sealed token go. Imported embeds stay until they ask for deletion. */
export async function handleDeauthorize(request: Request, getDb: () => Db): Promise<Response> {
  try {
    const signed = parseSignedRequest(await signedRequestField(request));
    if (!signed) return Response.json({ ok: false, error: "The request could not be verified." }, { status: 400, headers: noStore });
    await deauthorizeInstagram(getDb(), signed.userId);
    return Response.json({ ok: true }, { headers: noStore });
  } catch (err) {
    return refused(err);
  }
}

/** A data-deletion request: connection and imported embeds are deleted now; Meta gets `{ url, confirmation_code }`. */
export async function handleDataDeletion(request: Request, getDb: () => Db, origin: string, now = new Date()): Promise<Response> {
  try {
    const signed = parseSignedRequest(await signedRequestField(request));
    if (!signed) return Response.json({ ok: false, error: "The request could not be verified." }, { status: 400, headers: noStore });
    const removed = await deleteInstagramData(getDb(), signed.userId);
    const code = instagramDeletionCode({ at: now, removed: removed.embeds });
    return Response.json({ url: `${origin}/api/instagram/data-deletion/status?code=${code}`, confirmation_code: code }, { headers: noStore });
  } catch (err) {
    return refused(err);
  }
}

const statusPage = (status: number, title: string, body: string): Response =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title} · Trip Studio</title>
<style>body{margin:0;font:16px/1.55 -apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif;background:#f6f1e7;color:#1b1915}main{max-width:34rem;margin:12vh auto;padding:0 24px}p.k{font:500 12px/1 ui-monospace,Menlo,monospace;letter-spacing:.16em;text-transform:uppercase;color:#d2391d;margin:0 0 14px}h1{font:400 30px/1.15 Georgia,serif;margin:0 0 14px}code{font:13px ui-monospace,Menlo,monospace;background:#ece5d6;padding:2px 6px;border-radius:4px;word-break:break-all}.s{color:#57524a}</style></head>
<body><main><p class="k">Trip Studio · Instagram data</p>${body}</main></body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" } },
  );

/**
 * The page Meta links people to after a deletion request. It opens without signing in and vouches for the signed
 * confirmation code (when the deletion ran, what it removed); an unknown or altered code is a 404.
 */
export function deletionStatusPage(code: string): Response {
  let found: ReturnType<typeof readInstagramDeletionCode> = null;
  try {
    found = readInstagramDeletionCode(code);
  } catch {
    found = null;
  }
  if (!found) {
    return statusPage(404, "Unknown code", `<h1>We do not recognise that code.</h1><p class="s">Check the confirmation code Instagram showed you, or write to us and we will look it up.</p>`);
  }
  const when = found.at.toLocaleString("en-US", { dateStyle: "long", timeStyle: "short", timeZone: "UTC" });
  const items = found.removed === 1 ? "1 imported Instagram post" : `${found.removed} imported Instagram posts`;
  return statusPage(200, "Deletion complete",
    `<h1>Your Instagram data has been deleted.</h1><p>On ${when} UTC we removed your Instagram connection and its access token, and ${items} from your trip posts.</p><p class="s">Confirmation code: <code>${code}</code></p><p class="s">Links you pasted into a post yourself were not affected; you can remove those from the post editor.</p>`);
}
