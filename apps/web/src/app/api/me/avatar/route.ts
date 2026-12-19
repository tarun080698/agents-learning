import { MAX_AVATAR_BYTES, SocialError, avatarMediaPath, clearAvatar, scrubMedia, setAvatar, uploadObject } from "@trip/social";
import { json } from "@/lib/server/http";
import { readUpload } from "@/lib/server/media";
import { withMember } from "@/lib/server/social";
import { removeStored } from "@/lib/server/socialMedia";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Sets the profile photo (an image up to 5 MB, location data stripped). The old one is deleted. */
export async function POST(request: Request) {
  return withMember(async ({ db, user }) => {
    const { file } = await readUpload(request, MAX_AVATAR_BYTES, "Profile photos can be up to 5 MB.");
    const clean = scrubMedia(new Uint8Array(await file.arrayBuffer()), file.type);
    if (clean.kind !== "image") throw new SocialError("not_image", "A profile photo has to be a photo: JPEG, PNG or WebP.", 415);
    const path = avatarMediaPath(user.id, clean.mime);
    await uploadObject(path, clean.bytes, clean.mime);
    let result: Awaited<ReturnType<typeof setAvatar>>;
    try {
      result = await setAvatar(db, user.id, path);
    } catch (err) {
      await removeStored([path]);
      throw err;
    }
    if (result.previous) await removeStored([result.previous]);
    return json({ avatarUrl: result.avatarUrl });
  });
}

export async function DELETE() {
  return withMember(async ({ db, user }) => {
    const { previous } = await clearAvatar(db, user.id);
    if (previous) await removeStored([previous]);
    return json({ avatarUrl: null });
  });
}
