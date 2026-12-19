import * as social from "@trip/social";

/**
 * Deletes stored files a removed post leaves behind. Best effort: a failure is logged, never shown, because the
 * post itself is already gone and the files are unreachable without it.
 */
export async function removeStored(paths: readonly string[]): Promise<void> {
  if (paths.length === 0) return;
  const remove = (social as unknown as { deleteObjects?: (p: readonly string[]) => Promise<unknown> }).deleteObjects;
  if (typeof remove !== "function") return;
  try {
    await remove(paths);
  } catch {
    console.error("[media] could not delete stored files for a removed post");
  }
}
