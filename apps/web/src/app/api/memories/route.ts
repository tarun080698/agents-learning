import { fail, json, withUser } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return withUser(async ({ engine, db, userId }) => json({ memories: await engine.listMemories(db, { userId }) }));
}

export async function DELETE(request: Request) {
  const url = new URL(request.url);
  let id = url.searchParams.get("id");
  if (!id) {
    const body = (await request.json().catch(() => null)) as { id?: unknown } | null;
    if (body && typeof body.id === "string") id = body.id;
  }
  if (!id) return fail(400, "Which memory?");
  const memoryId = id;
  return withUser(async ({ engine, db, userId }) => {
    await engine.deleteMemory(db, { userId, id: memoryId });
    return json({ ok: true });
  });
}
