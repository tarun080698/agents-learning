import { devRoutesEnabled } from "@/lib/devRoutes";
import { fail, json } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Fixture sink for the booking upload: checks that one file arrived in the "file" field, stores nothing, and answers like the real route. */
export async function POST(request: Request) {
  if (!devRoutesEnabled()) return fail(404, "Not found.");
  let file: FormDataEntryValue | null = null;
  try { file = (await request.formData()).get("file"); } catch { file = null; }
  if (!(file instanceof File) || file.size === 0) return fail(400, "Attach one file.");
  return json({ ok: true, fileId: "00000000-0000-4000-8000-00000000f11e", name: file.name });
}
