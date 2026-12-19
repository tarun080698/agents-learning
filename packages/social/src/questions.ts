import type { Question } from "@trip/protocol";
import { SocialError, iso, isoOrNull, isUuid, type Db } from "./db";
import { toCard, type ProfileRow } from "./profiles";
import { destinationKey, slugKey } from "./text";

/** How many unanswered questions one traveler may have open on one trip: enough to be useful, not enough to spam. */
const OPEN_PER_ASKER = 5;

interface QuestionRow {
  id: string; post_id: string; asker_id: string; body: string; place: string | null; answer: string | null;
  answered_at: Date | null; status: "open" | "answered" | "hidden"; created_at: Date; asker: ProfileRow;
}

const toQuestion = (r: QuestionRow, viewer: string | null): Question => ({
  id: r.id, body: r.body, place: r.place, answer: r.answer, answeredAt: isoOrNull(r.answered_at), createdAt: iso(r.created_at),
  asker: toCard(r.asker), mine: viewer != null && viewer === r.asker_id,
});

async function questionRow(db: Db, id: string): Promise<(QuestionRow & { author_id: string; destination_key: string | null; trip_id: string }) | null> {
  if (!isUuid(id)) return null;
  const rows = await db<(QuestionRow & { author_id: string; destination_key: string | null; trip_id: string })[]>`
    select q.*, to_jsonb(pr) as asker, p.author_id, p.destination_key, p.trip_id
    from post_questions q join posts p on p.id = q.post_id join profiles pr on pr.user_id = q.asker_id
    where q.id = ${id}`;
  return rows[0] ?? null;
}

/** A post anyone may read: published and visible, or the viewer's own. */
async function readablePost(db: Db, postId: string, viewer: string | null): Promise<{ id: string; author_id: string; trip_id: string }> {
  if (!isUuid(postId)) throw new SocialError("not_found", "That trip is not here any more.", 404);
  const v = isUuid(viewer) ? viewer : null;
  const rows = await db<{ id: string; author_id: string; trip_id: string }[]>`
    select id, author_id, trip_id from posts
    where id = ${postId} and ((status = 'published' and visible_from <= now()) or author_id = ${v}::uuid)`;
  if (!rows[0]) throw new SocialError("not_found", "That trip is not here any more.", 404);
  return rows[0];
}

export async function listQuestions(db: Db, postId: string, viewer: string | null): Promise<Question[]> {
  await readablePost(db, postId, viewer);
  const rows = await db<QuestionRow[]>`
    select q.*, to_jsonb(pr) as asker from post_questions q join profiles pr on pr.user_id = q.asker_id
    where q.post_id = ${postId} and q.status <> 'hidden'
    order by (q.answer is null), q.answered_at desc nulls last, q.created_at desc
    limit 100`;
  return rows.map((r) => toQuestion(r, viewer));
}

/** "Ask the traveler": the author gets a notification. The asker needs a profile (the caller makes sure of it). */
export async function askQuestion(db: Db, args: { userId: string; postId: string; body: string; place?: string | null }): Promise<Question> {
  const body = args.body.trim().replace(/\s+/g, " ");
  const place = args.place?.trim().slice(0, 200) || null;
  if (body.length < 3) throw new SocialError("bad_question", "Ask a little more so they can answer.");
  if (body.length > 500) throw new SocialError("bad_question", "Keep the question under 500 characters.");
  const post = await readablePost(db, args.postId, null).catch(() => null);
  if (!post) throw new SocialError("not_found", "That trip is not taking questions.", 404);
  if (post.author_id === args.userId) throw new SocialError("own_post", "This is your trip: add what you know to the post instead.");
  const [{ n } = { n: 0 }] = await db<{ n: number }[]>`
    select count(*)::int as n from post_questions where post_id = ${args.postId} and asker_id = ${args.userId} and status = 'open'`;
  if (n >= OPEN_PER_ASKER) throw new SocialError("too_many", "Wait for an answer before asking more.", 429);
  const id = await db.begin(async (tx) => {
    const [row] = await tx<{ id: string }[]>`
      insert into post_questions (post_id, asker_id, body, place) values (${args.postId}, ${args.userId}, ${body}, ${place}) returning id`;
    await tx`
      insert into notifications (user_id, kind, actor_id, post_id, trip_id, data)
      values (${post.author_id}, 'question', ${args.userId}, ${args.postId}, ${post.trip_id}, ${tx.json({ questionId: row!.id, body: body.slice(0, 140) })})`;
    return row!.id;
  });
  const r = await questionRow(db, id);
  return toQuestion(r!, args.userId);
}

/**
 * The author answers. The answer also becomes a place note (when the question named a place, or the answer is about
 * the destination as a whole), which the planning agents read when that place comes up for someone else.
 */
export async function answerQuestion(db: Db, args: { userId: string; questionId: string; answer: string }): Promise<Question> {
  const answer = args.answer.trim();
  if (answer.length < 2) throw new SocialError("bad_answer", "Write an answer first.");
  if (answer.length > 1000) throw new SocialError("bad_answer", "Keep the answer under 1,000 characters.");
  const q = await questionRow(db, args.questionId);
  if (!q || q.author_id !== args.userId) throw new SocialError("not_found", "That question is not here any more.", 404);
  await db.begin(async (tx) => {
    await tx`update post_questions set answer = ${answer}, answered_at = now(), status = 'answered' where id = ${q.id}`;
    await tx`delete from place_notes where question_id = ${q.id}`;
    const place = q.place ?? q.destination_key ?? null;
    if (place) {
      await tx`
        insert into place_notes (place_key, place, destination_key, note, post_id, question_id)
        values (${slugKey(place)}, ${place}, ${q.destination_key}, ${`${q.body} — ${answer}`.slice(0, 1000)}, ${q.post_id}, ${q.id})`;
    }
    if (q.asker_id !== args.userId) {
      await tx`
        insert into notifications (user_id, kind, actor_id, post_id, trip_id, data)
        values (${q.asker_id}, 'answer', ${args.userId}, ${q.post_id}, ${q.trip_id}, ${tx.json({ questionId: q.id, body: answer.slice(0, 140) })})`;
    }
  });
  const r = await questionRow(db, q.id);
  return toQuestion(r!, args.userId);
}

export async function hideQuestion(db: Db, args: { userId: string; questionId: string }): Promise<void> {
  const q = await questionRow(db, args.questionId);
  if (!q || q.author_id !== args.userId) throw new SocialError("not_found", "That question is not here any more.", 404);
  await db.begin(async (tx) => {
    await tx`update post_questions set status = 'hidden' where id = ${q.id}`;
    await tx`delete from place_notes where question_id = ${q.id}`;
  });
}

/** What travelers who went said about a destination or place, newest first (for the planning agents). */
export async function placeNotes(db: Db, args: { destinationKey?: string | null; places?: readonly string[]; limit?: number }): Promise<{ place: string; note: string; at: string }[]> {
  const keys = [...new Set((args.places ?? []).map(slugKey).filter(Boolean))];
  if (!args.destinationKey && keys.length === 0) return [];
  const rows = await db<{ place: string; note: string; created_at: Date }[]>`
    select n.place, n.note, n.created_at from place_notes n
    join posts p on p.id = n.post_id and p.status = 'published'
    where ${args.destinationKey ? db`n.destination_key = ${args.destinationKey}` : db`false`}
       or ${keys.length ? db`n.place_key in ${db(keys)}` : db`false`}
    order by n.created_at desc limit ${Math.max(1, Math.min(args.limit ?? 12, 40))}`;
  return rows.map((r) => ({ place: r.place, note: r.note, at: iso(r.created_at) }));
}

const NOTE_AGENTS = new Set(["experience_curator", "food_scout", "discovery_scout"]);

/**
 * Adds what earlier travelers said about this destination and its bases to a planning agent's input (the curator,
 * the food scout and the discovery scout read them). Anything else passes through unchanged, and so does any input
 * when the lookup fails: notes help, they are never required.
 */
export async function withTravelerNotes(db: Db, agent: string, input: unknown): Promise<unknown> {
  if (!NOTE_AGENTS.has(agent) || !input || typeof input !== "object") return input;
  const i = input as { brief?: { destination?: { query?: string | null } | null }; route?: { bases?: { name?: string }[] }; travelerNotes?: unknown };
  if (Array.isArray(i.travelerNotes)) return input;
  try {
    const query = i.brief?.destination?.query ?? null;
    const places = (i.route?.bases ?? []).flatMap((b) => (b.name ? [b.name] : []));
    const notes = await placeNotes(db, { destinationKey: query ? destinationKey(query) : null, places, limit: 12 });
    return notes.length ? { ...i, travelerNotes: notes.map((n) => ({ place: n.place.slice(0, 200), note: n.note.slice(0, 1000) })) } : input;
  } catch {
    return input;
  }
}
