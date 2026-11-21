// Creates the local test user (idempotent). Run: node --env-file=.env.local scripts/seed-user.mjs
const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
const res = await fetch(`${url}/auth/v1/admin/users`, {
  method: "POST",
  headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
  body: JSON.stringify({ email: "test@trip.local", password: "trip-test-1234", email_confirm: true }),
});
const body = await res.json();
console.log(res.ok ? `created ${body.id}` : `skipped: ${body.msg ?? body.error_code ?? res.status}`);
