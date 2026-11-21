import type { Db } from "./contracts";
import type { Tx } from "./db";

/** Uploaded booking confirmations (PDF, image, .eml, text). Stored privately; only the server reads the bytes. */
export const BOOKING_FILE_MAX_BYTES = 8 * 1024 * 1024;
export const BOOKING_FILE_TYPES: Readonly<Record<string, string>> = {
  pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", eml: "message/rfc822", txt: "text/plain",
};

/** The media type the file is treated as, from its extension (the browser's own claim is not trusted). Null = not accepted. */
export function bookingFileType(name: string): string | null {
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  return BOOKING_FILE_TYPES[ext] ?? null;
}

/** The readable part of an email file: headers that matter and the first text body, with markup and encodings undone. */
export function emailText(raw: string): string {
  const text = raw.replace(/\r\n/g, "\n");
  const split = text.indexOf("\n\n");
  const head = split >= 0 ? text.slice(0, split) : "";
  let body = split >= 0 ? text.slice(split + 2) : text;
  const header = (name: string): string | null => head.match(new RegExp(`^${name}:\\s*(.+(?:\\n[ \\t].+)*)`, "im"))?.[1]?.replace(/\n[ \t]+/g, " ").trim() ?? null;
  const boundary = head.match(/boundary="?([^";\n]+)"?/i)?.[1];
  if (boundary) {
    const parts = body.split(`--${boundary}`).map((p) => p.trim()).filter((p) => p && p !== "--");
    const pick = parts.find((p) => /content-type:\s*text\/plain/i.test(p)) ?? parts.find((p) => /content-type:\s*text\/html/i.test(p)) ?? parts[0] ?? "";
    const cut = pick.indexOf("\n\n");
    const partHead = cut >= 0 ? pick.slice(0, cut) : "";
    body = cut >= 0 ? pick.slice(cut + 2) : pick;
    if (/content-transfer-encoding:\s*base64/i.test(partHead)) { try { body = Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8"); } catch { /* keep as is */ } }
    else if (/content-transfer-encoding:\s*quoted-printable/i.test(partHead)) body = unquote(body);
  } else if (/content-transfer-encoding:\s*quoted-printable/i.test(head)) body = unquote(body);
  else if (/content-transfer-encoding:\s*base64/i.test(head)) { try { body = Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8"); } catch { /* keep as is */ } }
  body = body.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
  const lines = [header("Subject") ? `Subject: ${header("Subject")}` : null, header("From") ? `From: ${header("From")}` : null, body].filter(Boolean);
  return lines.join("\n").slice(0, 20_000);
}

function unquote(s: string): string {
  const bytes = s.replace(/=\n/g, "").replace(/=([0-9A-F]{2})/gi, (_m, h: string) => String.fromCharCode(Number.parseInt(h, 16)));
  try { return Buffer.from(bytes, "latin1").toString("utf8"); } catch { return bytes; }
}

/** Stores one uploaded confirmation for a trip the user owns. Returns null when the trip is not theirs. */
export async function saveBookingFile(db: Db, a: { tripId: string; userId: string; name: string; bytes: Uint8Array }): Promise<{ id: string; name: string; mime: string } | { error: string }> {
  const name = a.name.replace(/[\\/\u0000-\u001f]/g, "_").slice(-160) || "confirmation";
  const mime = bookingFileType(name);
  if (!mime) return { error: "That file type is not supported. Attach a PDF, an image, an .eml email or a text file." };
  if (a.bytes.byteLength === 0) return { error: "That file is empty." };
  if (a.bytes.byteLength > BOOKING_FILE_MAX_BYTES) return { error: "That file is too large. The limit is 8 MB." };
  const owner = await db`select 1 from trips where id = ${a.tripId} and owner_id = ${a.userId}`;
  if (owner.length === 0) return { error: "Trip not found." };
  const buf = Buffer.from(a.bytes);
  const text = mime === "message/rfc822" ? emailText(buf.toString("utf8")) : mime === "text/plain" ? buf.toString("utf8").slice(0, 20_000) : null;
  const rows = await db`
    insert into booking_files (trip_id, owner_id, name, mime, size, bytes, text)
    values (${a.tripId}, ${a.userId}, ${name}, ${mime}, ${buf.byteLength}, ${buf}, ${text}) returning id`;
  return { id: rows[0]?.id as string, name, mime };
}

export async function bookingFileInfo(db: Db | Tx, a: { tripId: string; fileId: string }): Promise<{ id: string; name: string; mime: string; text: string | null } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(a.fileId)) return null;
  const rows = await db`select id, name, mime, text from booking_files where id = ${a.fileId} and trip_id = ${a.tripId}`;
  const r = rows[0];
  return r ? { id: r.id as string, name: r.name as string, mime: r.mime as string, text: (r.text as string | null) ?? null } : null;
}

/** The owner downloads their own file back. */
export async function loadBookingFile(db: Db, a: { fileId: string; userId: string }): Promise<{ name: string; mime: string; bytes: Uint8Array } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(a.fileId)) return null;
  const rows = await db`select name, mime, bytes from booking_files where id = ${a.fileId} and owner_id = ${a.userId}`;
  const r = rows[0];
  return r ? { name: r.name as string, mime: r.mime as string, bytes: r.bytes as Uint8Array } : null;
}

/**
 * Worker side, real runs only: puts the file's bytes into the Booking Assistant's input just before the call (PDFs and
 * images are read by the model). The stored task input never carries them.
 */
export async function hydrateBookingInput(db: Db, input: unknown): Promise<unknown> {
  const file = (input as { file?: { id?: string; mime?: string } | null } | null)?.file;
  if (!file?.id || !/^[0-9a-f-]{36}$/i.test(file.id)) return input;
  const rows = await db`select mime, bytes from booking_files where id = ${file.id}`;
  const r = rows[0];
  if (!r) return input;
  const mime = r.mime as string;
  if (mime !== "application/pdf" && !mime.startsWith("image/")) return input;
  return { ...(input as object), file: { ...file, mime, dataBase64: Buffer.from(r.bytes as Uint8Array).toString("base64") } };
}
