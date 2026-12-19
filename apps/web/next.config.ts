import { existsSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

// The monorepo keeps one env file at the repo root. Load it before Next reads NEXT_PUBLIC_* values.
const rootEnv = path.resolve(process.cwd(), "../../.env.local");
if (existsSync(rootEnv)) {
  try {
    process.loadEnvFile(rootEnv);
  } catch {
    /* an unreadable env file is treated the same as a missing one */
  }
}

const supabaseTarget = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321").replace(/\/+$/, "");

const config: NextConfig = {
  reactStrictMode: true,
  agentRules: false,
  devIndicators: false,
  transpilePackages: ["@trip/protocol", "@trip/engine", "@trip/tools", "@trip/knowledge", "@trip/agents", "@trip/ui", "@trip/social", "@trip/commerce"],
  serverExternalPackages: ["postgres"],
  // Post media uploads go up to 50 MB (videos); the proxy's default body limit is 10 MB.
  experimental: { proxyClientMaxBodySize: 52 * 1024 * 1024 },
  // Lets `next dev` serve assets and HMR to a tunnel host (another device testing through Cloudflare).
  allowedDevOrigins: ["*.trycloudflare.com"],
  async rewrites() {
    // Same-origin path to Supabase so a browser that cannot reach 127.0.0.1:54321 still gets auth + REST.
    return [{ source: "/sb/:path*", destination: `${supabaseTarget}/:path*` }];
  },
};

export default config;
