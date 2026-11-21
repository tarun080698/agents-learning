import type { SessionUser } from "@/lib/supabase/server";

/**
 * Who may open /admin. Local MVP rule: any signed-in account (not a guest session). Set ADMIN_EMAILS to a
 * comma-separated list to narrow it to those addresses.
 */
export function adminAllowed(user: SessionUser | null, env: Record<string, string | undefined> = process.env): boolean {
  if (!user || user.isGuest) return false;
  const list = (env.ADMIN_EMAILS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (list.length === 0) return true;
  return user.email != null && list.includes(user.email.toLowerCase());
}
