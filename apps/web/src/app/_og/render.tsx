import { ImageResponse } from "next/og";
import { Card } from "./cards";
import { ogFonts, type OgFont } from "./fonts";
import { OG_H, OG_W, type CardData } from "./text";

export const OG_SIZE = { width: OG_W, height: OG_H };
/** JPEG, not PNG: a photo card is about a tenth of the size, and chat apps drop large preview images. */
export const OG_TYPE = "image/jpeg";

/**
 * Draws a card. A trip's stamp, counts and cover change after it is shared, so previews are cached for an hour
 * (a day while revalidating) rather than for a year; a card that found nothing is cached for five minutes.
 */
export async function renderCard(d: CardData, o: { found?: boolean } = {}): Promise<Response> {
  let fonts: OgFont[] = [];
  try {
    fonts = await ogFonts();
  } catch (err) {
    // The card still draws in the renderer's own face rather than fail the preview.
    console.error("[og] fonts:", err instanceof Error ? err.message : "unreadable");
  }
  const found = o.found ?? d.kind !== "plain";
  const headers = process.env.NODE_ENV === "development"
    ? undefined
    : { "cache-control": found ? "public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400" : "public, max-age=300, s-maxage=300" };
  const png = new ImageResponse(<Card d={d} />, { ...OG_SIZE, fonts, headers });
  try {
    const { default: sharp } = await import("sharp");
    const jpeg = await sharp(Buffer.from(await png.arrayBuffer())).jpeg({ quality: 82, mozjpeg: true, chromaSubsampling: "4:4:4" }).toBuffer();
    return new Response(new Uint8Array(jpeg), { headers: { ...(headers ?? {}), "content-type": OG_TYPE } });
  } catch (err) {
    // Without the encoder the PNG still makes a preview, only a heavier one.
    console.error("[og] jpeg:", err instanceof Error ? err.message : "failed");
    return new ImageResponse(<Card d={d} />, { ...OG_SIZE, fonts, headers });
  }
}
