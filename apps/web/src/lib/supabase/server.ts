import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { AUTH_COOKIE_NAME, SUPABASE_ANON_KEY, SUPABASE_URL } from "./shared";

/** Server-side client bound to the request cookies (route handlers and server components). */
export async function supabaseServer(): Promise<SupabaseClient> {
  const store = await cookies();
  return createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    cookieOptions: { name: AUTH_COOKIE_NAME },
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        try {
          for (const { name, value, options } of list) store.set(name, value, options);
        } catch {
          /* server components cannot write cookies; the proxy refreshes the session instead */
        }
      },
    },
  });
}

export interface SessionUser { id: string; email: string | null; isGuest: boolean }

/** The signed-in user, or null. Verified against the auth server, never trusted from the cookie alone. */
export async function getSessionUser(): Promise<SessionUser | null> {
  try {
    const supabase = await supabaseServer();
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) return null;
    return { id: data.user.id, email: data.user.email ?? null, isGuest: Boolean(data.user.is_anonymous) };
  } catch {
    return null;
  }
}

/** The signed-in user's id, or null. */
export async function getUserId(): Promise<string | null> {
  return (await getSessionUser())?.id ?? null;
}
