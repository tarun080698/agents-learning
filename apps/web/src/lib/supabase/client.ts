"use client";

import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AUTH_COOKIE_NAME, SUPABASE_ANON_KEY, SUPABASE_URL } from "./shared";

let client: SupabaseClient | null = null;

/**
 * On localhost the browser talks to Supabase directly. Anywhere else (a tunnel, another device) it goes through
 * the same-origin `/sb` rewrite, because 127.0.0.1 would point at the visitor's own machine.
 */
export function browserSupabaseUrl(): string {
  if (typeof window === "undefined") return SUPABASE_URL;
  const host = window.location.hostname;
  if (host === "localhost" || host === "127.0.0.1") return SUPABASE_URL;
  return `${window.location.origin}/sb`;
}

export function supabaseBrowser(): SupabaseClient {
  if (client) return client;
  client = createBrowserClient(browserSupabaseUrl(), SUPABASE_ANON_KEY, {
    cookieOptions: { name: AUTH_COOKIE_NAME },
  });
  return client;
}
