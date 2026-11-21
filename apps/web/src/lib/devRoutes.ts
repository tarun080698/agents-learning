type Env = Record<string, string | undefined>;

/**
 * Fixture pages (/dev/*) and their echo API (/api/dev/*) exist for development and tests. In a production
 * build they answer 404 unless ENABLE_DEV_ROUTES=1 turns them on deliberately (a preview deployment, say).
 */
export function devRoutesEnabled(env: Env = process.env): boolean {
  return env.NODE_ENV !== "production" || env.ENABLE_DEV_ROUTES === "1";
}

export function isDevRoute(pathname: string): boolean {
  return /^\/(api\/)?dev(\/|$)/.test(pathname);
}
