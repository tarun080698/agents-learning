import type { Dossier, PostDetail } from "@trip/protocol";
import { checkPrintRenderKey, postForShareToken, printOrderForRender } from "@trip/social";
import { getEngine } from "@/lib/server/engine";
import { loadDossier, origin } from "../bookData";

/*
 * The print-mode pages open for our worker's headless browser only: a paid order's id with its render key, for
 * the post that order is for, while the order is being sent to the printer. The post is read as a guest, so only
 * a live post prints. Anything else is a 404.
 */

export interface RenderTarget { post: PostDetail; dossier: Dossier | null; base: string; billedPages: number }

/** True when orders go to the real Lulu print API (production keys), not the mock or the sandbox. */
function liveLulu(): boolean {
  return process.env.PRINT_ORDERS === "1" && !!process.env.LULU_CLIENT_KEY?.trim() && !!process.env.LULU_CLIENT_SECRET?.trim() && process.env.LULU_SANDBOX !== "1";
}

export async function renderTarget(token: string, search: Record<string, string | string[] | undefined>): Promise<RenderTarget | null> {
  const order = typeof search.order === "string" ? search.order : "";
  const key = typeof search.k === "string" ? search.k : "";
  if (!token || token.length > 200 || !order) return null;
  try {
    if (!checkPrintRenderKey(order, key)) return null;
    const { db } = getEngine();
    const target = await printOrderForRender(db, order);
    if (!target || target.shareToken !== token) return null;
    const post = await postForShareToken(db, token, null);
    if (!post || post.id !== target.postId) return null;
    // The printed back cover names the public address, not the one the worker reached us on.
    const configured = process.env.PUBLIC_APP_ORIGIN?.trim().replace(/\/+$/, "");
    if (!configured && liveLulu()) return null; // never print a local address on a book that goes to a real printer
    const base = configured || (await origin());
    return { post, dossier: await loadDossier(token), base, billedPages: target.billedPages };
  } catch {
    return null;
  }
}
