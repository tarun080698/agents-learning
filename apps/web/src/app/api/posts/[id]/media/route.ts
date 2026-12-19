import { MAX_IMAGE_BYTES, MAX_UPLOAD_BYTES, SocialError, addMedia, assertCanAddMedia, postMediaPath, scrubMedia, uploadObject } from "@trip/social";
import { json } from "@/lib/server/http";
import { intField, readUpload, textField } from "@/lib/server/media";
import { withMember } from "@/lib/server/social";
import { removeStored } from "@/lib/server/socialMedia";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { params: Promise<{ id: string }> };

/** Author: adds a photo or clip. Location data is stripped here, whatever the browser already did. */
export async function POST(request: Request, ctx: P) {
  const { id } = await ctx.params;
  return withMember(async ({ db, user }) => {
    // Before reading 50 MB: is this the author's post, and does it have room?
    await assertCanAddMedia(db, user.id, id);
    const { file, form } = await readUpload(request, MAX_UPLOAD_BYTES, "Photos and clips can be up to 50 MB.");
    const clean = scrubMedia(new Uint8Array(await file.arrayBuffer()), file.type);
    if (clean.kind === "image" && clean.bytes.length > MAX_IMAGE_BYTES) throw new SocialError("too_large", "Photos can be up to 15 MB.", 413);
    const alt = textField(form, "alt");
    const dayIndex = intField(form, "dayIndex");
    const path = postMediaPath(id, clean.mime);
    await uploadObject(path, clean.bytes, clean.mime);
    try {
      const media = await addMedia(db, {
        userId: user.id, postId: id, kind: clean.kind, path, mime: clean.mime, alt, dayIndex,
        width: clean.width, height: clean.height, durationMs: clean.durationMs,
      });
      return json(media, { status: 201 });
    } catch (err) {
      await removeStored([path]);
      throw err;
    }
  });
}
