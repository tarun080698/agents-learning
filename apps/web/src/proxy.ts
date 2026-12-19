import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { devRoutesEnabled, isDevRoute } from "@/lib/devRoutes";
import { AUTH_COOKIE_NAME, SUPABASE_ANON_KEY, SUPABASE_URL } from "@/lib/supabase/shared";

const PUBLIC_PAGES = [/^\/$/, /^\/login(\/|$)/, /^\/share\//, /^\/timeline(\/|$)/, /^\/u\//, /^\/go\//, /^\/sw\.js$/, /^\/join\//, /^\/from\//, /^\/to\//, /^\/dev(\/|$)/];

export async function proxy(request: NextRequest) {
  // Fixture routes do not exist in production unless they are switched on deliberately.
  if (isDevRoute(request.nextUrl.pathname) && !devRoutesEnabled()) {
    if (request.nextUrl.pathname.startsWith("/api/")) return NextResponse.json({ ok: false, error: "Not found." }, { status: 404, headers: { "cache-control": "no-store" } });
    return NextResponse.rewrite(new URL("/_not-found", request.url), { status: 404 });
  }

  let response = NextResponse.next({ request });

  const supabase = createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    cookieOptions: { name: AUTH_COOKIE_NAME },
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list) => {
        for (const { name, value } of list) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of list) response.cookies.set(name, value, options);
      },
    },
  });

  // Refreshes an expiring session and writes the new cookies onto the response.
  let signedIn = false;
  try {
    const { data } = await supabase.auth.getUser();
    signedIn = Boolean(data.user);
  } catch {
    signedIn = false;
  }

  const { pathname, search } = request.nextUrl;
  if (pathname.startsWith("/api/")) return response; // route handlers answer 401 themselves

  if (!signedIn && !PUBLIC_PAGES.some((re) => re.test(pathname))) {
    // Build the redirect from the host the visitor actually used (localhost, or a tunnel in front of it),
    // never from the address the dev server happens to be bound to.
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? request.nextUrl.host;
    const proto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || request.nextUrl.protocol.replace(":", "");
    let target: URL;
    try {
      target = new URL(`/login?next=${encodeURIComponent(pathname + search)}`, `${proto}://${host}`);
    } catch {
      target = new URL(`/login?next=${encodeURIComponent(pathname + search)}`, request.url);
    }
    const redirect = NextResponse.redirect(target, 307);
    for (const c of response.cookies.getAll()) redirect.cookies.set(c);
    return redirect;
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|sb/|favicon.ico|icon.svg|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|map)$).*)"],
};
