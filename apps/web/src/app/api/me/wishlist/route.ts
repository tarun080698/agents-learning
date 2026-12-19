import { z } from "zod";
import { addWish, removeWish, wishlist } from "@trip/social";
import { fail, json } from "@/lib/server/http";
import { body, withSession } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return withSession(async ({ db, user }) => json({ items: await wishlist(db, user.id) }));
}

const Add = z.object({ destination: z.string().trim().min(2).max(80) });

export async function POST(request: Request) {
  const b = await body(request, (r) => Add.safeParse(r));
  if (!b) return fail(400, "Name a place.");
  return withSession(async ({ db, user }) => json({ items: await addWish(db, user.id, b.destination) }));
}

export async function DELETE(request: Request) {
  const key = new URL(request.url).searchParams.get("key") ?? "";
  if (!key || key.length > 120) return fail(400, "Which place?");
  return withSession(async ({ db, user }) => json({ items: await removeWish(db, user.id, key) }));
}
