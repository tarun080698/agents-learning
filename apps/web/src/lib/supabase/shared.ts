/** One explicit auth cookie name so the browser, the proxy and route handlers agree whichever Supabase URL the browser used. */
export const AUTH_COOKIE_NAME = "sb-trip-auth";

export const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
export const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
