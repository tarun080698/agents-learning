// Copies local Supabase keys from `supabase status` into .env.local without touching other values.
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
const status = JSON.parse(execSync("supabase status -o json", { encoding: "utf8" }));
const map = {
  NEXT_PUBLIC_SUPABASE_URL: status.API_URL,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: status.ANON_KEY,
  SUPABASE_SERVICE_ROLE_KEY: status.SERVICE_ROLE_KEY,
  DATABASE_URL: status.DB_URL,
};
let env = readFileSync(".env.local", "utf8");
for (const [k, v] of Object.entries(map)) {
  if (!v) continue;
  const re = new RegExp(`^${k}=.*$`, "m");
  env = re.test(env) ? env.replace(re, `${k}=${v}`) : env + `\n${k}=${v}`;
}
writeFileSync(".env.local", env);
console.log("Synced Supabase keys into .env.local:", Object.keys(map).join(", "));
