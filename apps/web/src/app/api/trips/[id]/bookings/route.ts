import { BOOKING_FILE_MAX_BYTES, saveBookingFile } from "@trip/engine";
import { fail, json, withUser } from "@/lib/server/http";
import { guardAction } from "@/lib/server/limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Stores one uploaded booking confirmation (multipart field "file") for a trip the caller owns and returns its id.
 * Nothing is read here: the `booking_submit` action that follows hands the file to the Booking Assistant.
 */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withUser(async ({ db, userId }) => {
    // An upload counts against the same per-minute limit as an action; it never starts an agent by itself.
    const refused = await guardAction(db, userId, id, { type: "booking_remove", bookingId: "upload" });
    if (refused) return refused;
    let file: FormDataEntryValue | null = null;
    try { file = (await request.formData()).get("file"); } catch { file = null; }
    if (!(file instanceof File)) return fail(400, "Attach one file.");
    if (file.size > BOOKING_FILE_MAX_BYTES) return fail(413, "That file is too large. The limit is 8 MB.");
    const saved = await saveBookingFile(db, { tripId: id, userId, name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
    if ("error" in saved) return fail(saved.error === "Trip not found." ? 404 : 400, saved.error);
    return json({ ok: true, fileId: saved.id, name: saved.name });
  });
}
